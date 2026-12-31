import { webDevice } from './webDevice';

type FileApi = Pick<typeof window.electronAPI.fileBrowser, 'readFile' | 'writeFile'>;
type Write = Parameters<FileApi['writeFile']>[0];

export async function saveWebFile(
  api: FileApi,
  deviceId: string | null,
  request: Write,
  expectedContent: string,
  current: () => boolean,
  conflict: string,
) {
  const { workdir, remoteHostId, relPath, expectedResolvedPath } = request;
  const selected = () => !!deviceId && webDevice()?.deviceId === deviceId
    && window.__cindyWebDevice?.getSnapshot().phase === 'connected' && current();
  const denied = { ok: false as const, message: conflict };
  if (!selected()) return denied;
  const latest = await api.readFile({ workdir, remoteHostId, relPath });
  if (!selected() || !latest.ok || latest.data.truncated || latest.data.notUtf8
    || latest.data.content !== expectedContent
    || (expectedResolvedPath && expectedResolvedPath !== latest.data.resolvedPath)) return denied;
  return api.writeFile({ ...request, expectedResolvedPath: latest.data.resolvedPath ?? expectedResolvedPath });
}
