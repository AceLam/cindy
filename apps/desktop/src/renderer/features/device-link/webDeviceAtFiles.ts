import { isScopedPeer } from '@cindy/device-link';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { fileBrowserApiFor } from '@/lib/fileBrowserTransport';
import { createOwnerScopedLruCache } from '@/lib/ownerScopedCache';
import { isWorkdirRoot } from '../../../shared/workdirPath';

type FileList = Awaited<ReturnType<typeof window.electronAPI.fileBrowser.listAllFiles>>;
type FileItem = { type: 'dir' | 'file'; name: string; relPath: string };

type MentionListing = { items: FileItem[]; truncated: boolean };
const listings = createOwnerScopedLruCache<string, Promise<MentionListing | null>>(4);
const ignored = new Set(['node_modules', 'venv', 'target', 'build', 'dist', 'out']);
const maxFiles = 12_000;

function fileItems({ files, truncated }: FileList): MentionListing {
  const entries = new Map<string, FileItem>();
  for (const path of files.slice(0, maxFiles)) {
    if (typeof path !== 'string' || path.length > 4096 || /\p{Cc}|^[A-Za-z]:/u.test(path)) continue;
    const parts = path.replaceAll('\\', '/').split('/');
    if (parts.length > 128 || parts.some((part, i) => !part || part.startsWith('.')
      || (i < parts.length - 1 && ignored.has(part)))) continue;
    let relPath = '';
    for (const [index, name] of parts.entries()) {
      relPath = relPath ? relPath + '/' + name : name;
      if (entries.size >= 2 * maxFiles) return { items: [...entries.values()], truncated: true };
      if (!entries.has(relPath)) entries.set(relPath, { type: index === parts.length - 1 ? 'file' : 'dir', name, relPath });
    }
  }
  return { items: [...entries.values()], truncated: truncated || files.length > maxFiles };
}

export async function webDeviceAtFiles(deviceId: string, workdir: string, sessionId?: string) {
  const web = window.__cindyWebDevice;
  const device = web?.getSnapshot().device;
  if (!web || !device || device.deviceId !== deviceId || isScopedPeer(deviceId)
    || !/^(?:\/|[A-Za-z]:[\\/])[^\\/]/.test(workdir)
    || /\p{Cc}/u.test(workdir) || workdir.split(/[\\/]/).some(part => part === '.' || part === '..')) return null;
  const owner = getDataOwnerGeneration();
  const current = () => isDataOwnerGenerationCurrent(owner) && web.getSnapshot().phase === 'connected'
    && web.getSnapshot().device === device;
  if (!current()) return null;
  const key = JSON.stringify([sessionId, workdir]);
  const cached = listings.getEntry(key, owner, device);
  const read = async () => {
    if (sessionId) {
      const task = await window.electronAPI.deviceLink.invoke(deviceId, 'local-db:sessions:get', [sessionId]) as
        { id?: string; workingDir?: string; remoteHostId?: string } | null;
      if (!current() || task?.id !== sessionId || !task.workingDir || !isWorkdirRoot(workdir, task.workingDir) || task.remoteHostId)
        return null;
    }
    const result = await fileBrowserApiFor(deviceId).listAllFiles({ workdir, cap: maxFiles });
    return current() && !result.error && Array.isArray(result.files) ? fileItems(result) : null;
  };
  const request = cached && Date.now() - cached.updatedAt < 15_000 ? cached.value : read().catch(() => null);
  if (request !== cached?.value) listings.set(key, request, owner, Date.now(), device);
  const result = await request;
  if (current() && result) return result;
  if (listings.get(key, owner, device) === request) listings.delete(key, owner, device);
  return null;
}
