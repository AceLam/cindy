import {
  DL_MEDIA_FETCH_CHANNEL, FILE_PEER_CHANNEL, FILE_PEER_MAX_BYTES, FILE_PEER_WRITE_BATCH_BYTES, parseFilePeerFile,
} from '@cindy/device-link';
import { BOT_AVATAR_MAX_BYTES, isManagedBotAvatarUrl } from '../desktop/src/shared/botAvatarValue.ts';
import { toWorkdirRel } from '../desktop/src/shared/workdirPath.ts';

const blobLimit = 64 * 1024 * 1024;
const previewTypes = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};
function previewStore(workspace) {
  const entries = new Map();
  let bytes = 0;
  function drop(path) {
    bytes -= entries.get(path).blob.size;
    entries.delete(path);
    URL.revokeObjectURL(path);
  }
  function clear() {
    for (const key of entries.keys()) drop(key);
  }
  workspace.api.subscribe(() => {
    if (workspace.api.getSnapshot().phase === 'closed') clear();
  });
  window.addEventListener('pagehide', event => { if (!event.persisted) clear(); });
  return {
    put(name, parts) {
      const extension = name.split('.').at(-1).toLowerCase();
      const type = Object.hasOwn(previewTypes, extension) ? previewTypes[extension] : 'application/octet-stream';
      const blob = new Blob(parts, { type });
      while (entries.size && (entries.size >= 16 || bytes + blob.size > blobLimit)) drop(entries.keys().next().value);
      const cachePath = URL.createObjectURL(blob);
      entries.set(cachePath, { blob, name });
      bytes += blob.size;
      return { ok: true, cachePath, size: blob.size, stale: false };
    },
    get(path) {
      const entry = entries.get(path);
      if (!entry || !workspace.active()) fail('NOT_FOUND');
      entries.delete(path);
      entries.set(path, entry);
      return entry;
    },
  };
}
const fail = code => { throw Object.assign(new Error(code), { code }); };
const sameFile = (meta, current) => current?.type === 'file' && current.size === meta.size && current.mtimeMs === meta.mtimeMs;

function decodeBlock(encoded, count) {
  if (typeof encoded !== 'string' || encoded.length !== Math.ceil(count / 3) * 4) fail('FETCH_FAILED');
  const raw = atob(encoded);
  if (raw.length !== count) fail('FETCH_FAILED');
  return Uint8Array.from(raw, ch => ch.charCodeAt(0));
}

async function readStream(peer, connection, source, check, consume) {
  let offset = 0;
  while (true) {
    check();
    const count = Math.min(FILE_PEER_WRITE_BATCH_BYTES, source.size - offset);
    const encoded = await peer({
      action: 'stream-read', connection, ticket: source.ticket, offset, maxBytes: Math.max(1, count),
    });
    check();
    const bytes = decodeBlock(encoded, count);
    if (count === 0) return;
    offset += count;
    await consume(bytes, offset);
  }
}

function blobDownload(name, parts) {
  const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }));
  const anchor = document.createElement('a');
  try {
    anchor.href = url;
    anchor.download = name;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

export function webDeviceFiles(workspace, emit) {
  const transfers = new Map();
  const previews = previewStore(workspace);
  const avatarReaders = new WeakMap();
  const invoke = (id, channel, input) => workspace.routes['deviceLink.invoke']([id, channel, [input]]);
  function resolveAvatar(request) {
    const { device } = workspace.api.getSnapshot();
    const avatar = request?.avatar;
    if (!device || !workspace.active() || request?.deviceId !== device.deviceId || !isManagedBotAvatarUrl(avatar)) return null;
    const readers = avatarReaders.get(device) ?? [Promise.resolve(), Promise.resolve()];
    avatarReaders.set(device, readers);
    const next = readers.shift().then(() => readAvatar(device, avatar));
    readers.push(next.then(() => {}, () => {}));
    return next;
  }

  async function readAvatar(device, avatar) {
    const { deviceId } = device;
    const check = () => {
      if (!workspace.active() || workspace.api.getSnapshot().device !== device) fail('CANCELLED');
    };
    check();
    const type = previewTypes[avatar.split('.').at(-1)];
    const meta = await invoke(deviceId, DL_MEDIA_FETCH_CHANNEL, { url: avatar, prepareOnly: true });
    check();
    if (!Number.isSafeInteger(meta?.size) || meta.size < 1 || meta.size > BOT_AVATAR_MAX_BYTES || meta.mimeType !== type)
      return null;
    const parts = [];
    if (typeof meta.inlineBase64 === 'string') {
      parts.push(decodeBlock(meta.inlineBase64, meta.size));
    } else if (meta.transferRequired === true) {
      const peer = input => invoke(deviceId, FILE_PEER_CHANNEL, input);
      const { connection } = await peer({ action: 'stream-open' });
      if (typeof connection !== 'string' || !/^[a-f0-9-]{36}$/.test(connection)) return null;
      try {
        check();
        const file = parseFilePeerFile(await peer({ action: 'open', connection, url: avatar }));
        if (file.preview || file.size !== meta.size || file.mimeType !== type
          || (meta.version && file.version !== meta.version)) return null;
        await readStream(peer, connection, file, check, bytes => parts.push(bytes));
      } finally {
        await peer({ action: 'close', connection }).catch(() => {});
      }
    } else return null;
    check();
    return URL.createObjectURL(new Blob(parts, { type }));
  }

  const resolve = ({ origin, workdir, absPath }) => {
    const { device, phase } = workspace.api.getSnapshot();
    if (!device || phase !== 'connected' || origin?.kind !== 'device'
      || origin.deviceId !== device.deviceId || origin.ssh) fail('FORBIDDEN');
    if (typeof workdir !== 'string' || typeof absPath !== 'string' || /[\u0000-\u001f]/u.test(absPath)) fail('BAD_ARGS');
    const relPath = toWorkdirRel(workdir, absPath);
    if (!relPath || relPath.split(/[\\/]/).includes('..')) fail('OUTSIDE_WORKDIR');
    const name = relPath.split(/[\\/]/).at(-1);
    if (!name || name === '.') fail('BAD_ARGS');
    return {
      device, name,
      file: op => invoke(device.deviceId, 'file-browser:remote-op', { op, workdir, relPath }),
      peer: input => invoke(device.deviceId, FILE_PEER_CHANNEL, input),
      relPath,
    };
  };

  async function stat(request) {
    try {
      const { file } = resolve(request);
      const value = await file('stat');
      const range = request.modifiedWindow;
      if (range && (value?.type !== 'file' || !Number.isFinite(value.mtimeMs)
        || !Number.isFinite(range.startMs) || value.mtimeMs < range.startMs
        || (range.endMs !== null && (!Number.isFinite(range.endMs) || value.mtimeMs >= range.endMs))))
        return { verdict: 'nonfile' };
      return { verdict: ['file', 'directory'].includes(value?.type) ? value.type : 'nonfile' };
    } catch (error) {
      return { verdict: ['FORBIDDEN', 'OUTSIDE_WORKDIR'].includes(error?.code) ? 'forbidden' : 'unknown' };
    }
  }

  async function transferFile(request, preview) {
    const { requestId = window.crypto.randomUUID(), workdir } = request;
    if (!requestId || transfers.has(requestId)) return { ok: false, code: 'BAD_ARGS' };
    const transfer = { cancelled: false };
    transfers.set(requestId, transfer);
    let release;
    let output;
    try {
      const { device, name, file, peer, relPath } = resolve(request);
      const check = () => {
        if (transfer.cancelled || !workspace.active() || workspace.api.getSnapshot().device !== device) fail('CANCELLED');
      };
      const handle = preview ? null : await window.showSaveFilePicker?.({ suggestedName: name });
      check();
      const meta = await file('fileUrl');
      check();
      if (!meta?.ok || !Number.isSafeInteger(meta.size) || meta.size < 0 || meta.size > FILE_PEER_MAX_BYTES
        || !Number.isFinite(meta.mtimeMs)) fail('REMOTE_UNSUPPORTED');
      if (preview && request.size !== undefined && !sameFile(meta, { ...request, type: 'file' })) fail('FETCH_FAILED');
      const url = new URL(meta.url);
      if (url.protocol !== 'xdt-file:' || url.hostname !== 'open' || url.searchParams.get('baseDir') !== workdir
        || toWorkdirRel(workdir, url.searchParams.get('path')) !== relPath) fail('FORBIDDEN');
      if (!handle && meta.size > blobLimit) fail('REMOTE_UNSUPPORTED');
      const { connection } = await peer({ action: 'stream-open' });
      if (typeof connection !== 'string' || !/^[a-f0-9-]{36}$/.test(connection)) fail('FETCH_FAILED');
      release = () => peer({ action: 'close', connection }).catch(() => {});
      check();
      const source = parseFilePeerFile(await peer({ action: 'open', connection, url: meta.url }));
      check();
      if (source.size !== meta.size || source.preview) fail('FETCH_FAILED');
      const parts = [];
      if (handle) output = await handle.createWritable();
      await readStream(peer, connection, source, check, async (bytes, offset) => {
        if (output) await output.write(bytes);
        else parts.push(bytes);
        emit('fileBrowser.onTransferProgress', { requestId, phase: 'download', received: offset, total: source.size });
      });
      const latest = await file('stat');
      check();
      if (!sameFile(meta, latest)) fail('FETCH_FAILED');
      if (preview) return previews.put(name, parts);
      if (output) {
        await output.close();
        output = undefined;
      } else blobDownload(name, parts);
      return { ok: true, stale: false, skipped: 0, path: '' };
    } catch (error) {
      const code = error?.name === 'AbortError' || transfer.cancelled ? 'CANCELLED' : error?.code;
      return { ok: false, code: ['CANCELLED', 'BAD_ARGS', 'FORBIDDEN', 'OUTSIDE_WORKDIR', 'REMOTE_UNSUPPORTED', 'NOT_FOUND']
        .includes(code) ? code : 'FETCH_FAILED' };
    } finally {
      transfers.delete(requestId);
      if (output) await output.abort().catch(() => {});
      if (release) await release();
    }
  }

  return {
    'maker.resolveCompanionAvatar': ([request]) => resolveAvatar(request),
    'fileBrowser.chatStat': ([request]) => stat(request),
    'fileBrowser.chatDownload': ([request]) => transferFile(request, false),
    'fileBrowser.chatFetch': ([request]) => transferFile(request, true),
    'fileBrowser.fetchRemote': ([request]) => {
      if (request.remoteHostId || typeof request.relPath !== 'string') return { ok: false, code: 'REMOTE_UNSUPPORTED' };
      return transferFile({
        ...request, origin: { kind: 'device', deviceId: request.deviceId },
        absPath: request.workdir.replace(/[\\/]+$/, '') + '/' + request.relPath,
      }, true);
    },
    'readFileBytes': async ([{ filePath, maxSize }]) => {
      const { blob } = previews.get(filePath);
      if (maxSize !== undefined && blob.size > maxSize) fail('TOO_LARGE');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      previews.get(filePath);
      return { size: bytes.length, bytes };
    },
    'fileBrowser.readCached': async ([{ cachePath }]) => {
      const { blob } = previews.get(cachePath);
      const limit = 2 * 1024 * 1024;
      const bytes = await blob.slice(0, limit).arrayBuffer();
      previews.get(cachePath);
      try {
        const truncated = blob.size > limit;
        const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
        if (!content.includes('\u0000')) return { ok: true, kind: 'text', content, truncated };
      } catch {}
      return { ok: true, kind: 'binary' };
    },
    'fileBrowser.chatCancel': ([id]) => {
      const item = transfers.get(id);
      if (item) item.cancelled = true;
      return !!item;
    },
  };
}
