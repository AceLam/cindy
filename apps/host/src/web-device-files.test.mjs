import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { FILE_PEER_CHANNEL, FILE_PEER_WRITE_BATCH_BYTES, parseFilePeerRequest } from '@cindy/device-link';
import { page, device } from './test-support/web-device-page.mjs';
import { invokeWebDevice } from './web-device-invoke.ts';

const workdir = '/remote/project';
const origin = { kind: 'device', deviceId: device.deviceId };
const request = { origin, workdir, absPath: workdir + '/notes.txt', requestId: 'test' };

async function files(t, options = {}) {
  const data = options.data ?? Buffer.from('remote text');
  const connection = randomUUID();
  const ticket = randomUUID();
  const calls = [];
  const url = new URL('xdt-file://open');
  url.searchParams.set('path', request.absPath);
  url.searchParams.set('baseDir', workdir);
  const p = page(t, { respond(body) {
    if (!body.channel) return;
    assert.equal(body.deviceId, origin.deviceId);
    return invokeWebDevice(body, async (channel, [input]) => {
      const reply = result => ({ ok: true, result });
      if (channel === 'file-browser:remote-op') {
        assert.equal(input.workdir, workdir);
        assert.equal(input.relPath, 'notes.txt');
        calls.push(input.op);
        if (input.op === 'stat') return reply({ type: 'file', mtimeMs: options.changed ? 11 : 10, size: data.length });
        assert.equal(input.op, 'fileUrl');
        return reply({ ok: true, url: options.url ?? url.href, size: data.length, mtimeMs: 10 });
      }
      assert.equal(channel, FILE_PEER_CHANNEL);
      const command = parseFilePeerRequest(input);
      calls.push(command.action);
      if (command.action === 'stream-open') return reply({ connection });
      assert.equal(command.connection, connection);
      if (command.action === 'open') {
        assert.equal(command.url, url.href);
        return reply({ ticket, size: data.length, mimeType: 'application/octet-stream' });
      }
      if (command.action === 'close') return reply({ ok: true });
      assert.equal(command.action, 'stream-read');
      assert.equal(command.ticket, ticket);
      const part = data.subarray(command.offset, command.offset + command.maxBytes);
      await options.onBlock?.(p.window);
      return reply(options.short && part.length ? '' : part.toString('base64'));
    }, () => {});
  } });
  await p.flush();
  await p.window.__cindyWebDevice.select(origin.deviceId);
  const state = { prompts: [], chunks: [], progress: [], closed: 0, aborted: 0 };
  p.window.showSaveFilePicker = async props => {
    state.prompts.push(props.suggestedName);
    if (options.cancelPicker) throw new DOMException('Cancelled', 'AbortError');
    return { createWritable: async () => ({
      async write(bytes) { state.chunks.push(Buffer.from(bytes)); },
      async close() { state.closed++; },
      async abort() { state.aborted++; },
    }) };
  };
  const api = p.window.electronAPI.fileBrowser;
  const stop = api.onTransferProgress(({ received }) => state.progress.push(received));
  t.after(stop);
  return { ...p, calls, state, api, data };
}

test('a browser download streams the selected file in bounded blocks, verifies EOF and completes only after checking its revision', async t => {
  const data = Buffer.alloc(FILE_PEER_WRITE_BATCH_BYTES + 1234, 245);
  const { api, state, calls } = await files(t, { data });
  assert.equal((await api.chatDownload(request)).ok, true);
  assert.deepEqual(calls, ['fileUrl', 'stream-open', 'open', 'stream-read', 'stream-read', 'stream-read', 'stat', 'close']);
  assert.deepEqual(state.prompts, ['notes.txt']);
  assert.equal(state.closed, 1);
  assert.equal(state.aborted, 0);
  assert.deepEqual(state.progress, [FILE_PEER_WRITE_BATCH_BYTES, data.length]);
  assert.deepEqual(Buffer.concat(state.chunks), data);
});

test('the browser fallback saves an empty file without exposing a path, credentials or a remote URL', async t => {
  const { api, window, calls } = await files(t, { data: Buffer.alloc(0) });
  delete window.showSaveFilePicker;
  let anchor;
  window.URL.createObjectURL = blob => {
    assert.equal(blob.size, 0);
    return 'blob:https://example.invalid/test';
  };
  window.HTMLAnchorElement.prototype.click = function () { anchor = [this.download, this.href]; };
  assert.equal((await api.chatDownload(request)).ok, true);
  assert.deepEqual(anchor, ['notes.txt', 'blob:https://example.invalid/test']);
  assert.deepEqual(calls, ['fileUrl', 'stream-open', 'open', 'stream-read', 'stat', 'close']);
});

test('selected peer previews stay in bounded browser memory and cannot be read after leaving', async t => {
  const { api, window, data, state } = await files(t);
  const live = new Set();
  window.Blob = Blob;
  window.URL.createObjectURL = () => {
    const value = 'blob:https://example.invalid/' + randomUUID();
    live.add(value);
    return value;
  };
  window.URL.revokeObjectURL = id => live.delete(id);
  const file = { workdir, deviceId: origin.deviceId, relPath: 'notes.txt', size: data.length, mtimeMs: 10 };
  const first = await api.fetchRemote(file);
  assert.equal(first.ok, true);
  assert.equal((await api.readCached(first)).content, data.toString());
  const read = path => window.electronAPI.readFileBytes({ filePath: path });
  assert.deepEqual(Buffer.from((await read(first.cachePath)).bytes), data);
  await assert.rejects(read('/home/private/file'), /NOT_FOUND/);
  for (let i = 0; i < 16; i++) assert.equal((await api.fetchRemote(file)).ok, true);
  assert.equal(live.size, 16);
  assert.equal(live.has(first.cachePath), false);
  assert.deepEqual(state.prompts, []);
  const [key] = live;
  window.__cindyWebDevice.leave();
  assert.equal(live.size, 0);
  await assert.rejects(read(key), /NOT_FOUND/);
});

test('a preview refuses a changed file, a different device and nested SSH paths', async t => {
  const { api, state, calls } = await files(t);
  const file = { workdir, deviceId: origin.deviceId, relPath: 'notes.txt', size: 1, mtimeMs: 2 };
  for (const attempt of [file, { ...file, deviceId: 'other' }, { ...file, remoteHostId: 'nested' }]) {
    assert.equal((await api.fetchRemote(attempt)).ok, false);
  }
  assert.deepEqual(calls, ['fileUrl']);
  assert.deepEqual(state.prompts, []);
});

test('invalid roots or other devices cannot open a file picker, and date probes filter stale references', async t => {
  const { api, calls, state } = await files(t);
  for (const arg of [{ ...request, origin: { ...origin, deviceId: 'other' } },
    { ...request, absPath: '/remote/project/../outside' }, { ...request, absPath: '/remote/elsewhere' }]) {
    assert.equal((await api.chatDownload(arg)).ok, false);
    assert.equal((await api.chatStat(arg)).verdict, 'forbidden');
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(state.prompts, []);
  const probe = startMs => api.chatStat({ ...request, modifiedWindow: { startMs, endMs: null } });
  assert.equal((await probe(10)).verdict, 'file');
  assert.equal((await probe(11)).verdict, 'nonfile');
});

test('changed or incomplete downloads abort the browser write and close the remote file without retrying', async t => {
  for (const options of [{ changed: true }, { short: true }, {
    onBlock: async window => window.electronAPI.fileBrowser.chatCancel(request.requestId),
  }]) {
    const { api, calls, state } = await files(t, options);
    const result = await api.chatDownload(request);
    assert.equal(result.ok, false);
    assert.equal(result.code, options.onBlock ? 'CANCELLED' : 'FETCH_FAILED');
    assert.equal(state.closed, 0);
    assert.equal(state.aborted, 1);
    assert.equal(calls.at(-1), 'close');
    assert.equal(calls.filter(action => action === 'stream-open').length, 1);
  }
});

test('cancelling the picker and an unexpected source URL never start a transfer', async t => {
  for (const options of [{ cancelPicker: true }, { url: 'https://example.invalid/secret' }]) {
    const { api, calls, state } = await files(t, options);
    const result = await api.chatDownload(request);
    assert.equal(result.ok, false);
    assert.equal(result.code, options.cancelPicker ? 'CANCELLED' : 'FORBIDDEN');
    assert.equal(state.closed, 0);
    assert.equal(calls.includes('stream-open'), false);
  }
});
