import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DL_MEDIA_FETCH_CHANNEL, FILE_PEER_CHANNEL, FILE_PEER_WRITE_BATCH_BYTES, parseFilePeerRequest } from '@cindy/device-link';
import { device, stamp, task } from './test-support/web-device-page.mjs';
import { renderer } from './test-support/web-device-renderer.mjs';
import { invokeWebDevice } from './web-device-invoke.ts';

const unregistered = { success: false, error: 'Register this project directory to scan resources', items: [], truncated: false };
const avatar = 'cindy-media://blobs/' + 'a'.repeat(64) + '.png';

async function workspace(t, respond, timers) {
  const p = renderer(t, { timers, respond(body, signal) {
    if (!body.channel) return;
    assert.equal(body.deviceId, device.deviceId);
    const reply = respond(body.channel, body.args, signal);
    if (reply === undefined) return;
    return invokeWebDevice(body, async () => ({ ok: true, result: await reply }), () => {});
  } });
  p.ui.setDataOwnerGeneration(stamp.dataOwnerId, stamp.ownerGeneration);
  await p.flush();
  await p.session.select(device.deviceId);
  await p.flush();
  return p;
}

for (const enabled of [true, false]) {
  test('the desktop shortcut finishes checking a selected computer with sharing ' + (enabled ? 'on' : 'off'), async t => {
    const p = await workspace(t, (channel, [input]) => {
      if (channel === 'device-link:remote-desktop:v1' && input.op === 'capabilities')
        return { version: 1, enabled, displays: [{ id: 'display', width: 1024, height: 768 }] };
    });
    assert.equal(typeof p.api.deviceLink, 'object');
    p.ui.probe(device.deviceId);
    await t.waitFor(() => assert.deepEqual({ ...p.window.probe }, {
      checking: false, available: enabled, reason: enabled ? null : 'remoteDesktop.disabled',
    }));
    assert.equal(p.calls.filter(call => call.channel === 'device-link:remote-desktop:v1').length, 1);
    assert.equal(p.tabs.length, 0);
  });
}

test('a stalled capability check stops, lets the user retry and keeps the selected computer connected', async t => {
  const timers = [];
  let attempts = 0;
  const p = await workspace(t, (channel, [input], signal) => {
    if (channel !== 'device-link:remote-desktop:v1' || input.op !== 'capabilities') return;
    if (++attempts === 1) return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return { version: 1, enabled: true, displays: [{ id: 'display', width: 1024, height: 768 }] };
  }, timers);
  p.ui.probe(device.deviceId);
  await t.waitFor(() => assert.equal(attempts, 1));
  assert.equal(p.window.probe.checking, true);
  timers.find(timer => timer.ms === 15_000).run();
  await t.waitFor(() => assert.equal(p.window.probe.checking, false));
  assert.equal(p.window.probe.reason, 'remoteDesktop.shortcut.checkInterrupted');
  assert.equal(p.session.getSnapshot().phase, 'connected');
  p.window.retryProbe();
  await t.waitFor(() => assert.equal(p.window.probe.available, true));
  assert.equal(attempts, 2);
  assert.ok(!timers.some(timer => timer.ms === 15_000));
});

test('the selected computer supplies installed plugin engines without a local catalogue', async t => {
  const engine = { providerId: 'acp-plugin:agy:agy', key: 'agy:agy', ghostId: 'agy', harnessId: 'agy',
    name: 'Antigravity', models: [{ id: 'gemini' }], remoteUse: { enabled: false, supported: true } };
  const p = await workspace(t, channel => channel === 'maker:list-plugin-engines' ? [engine] : undefined);
  p.ui.installed(device.deviceId);
  await t.waitFor(() => assert.equal(p.window.pluginCatalogue.settled, true));
  assert.equal(p.window.pluginCatalogue.engines[0]?.harnessBrand, 'antigravity');
  assert.equal(p.window.pluginCatalogue.engines[0]?.models[0]?.id, 'gemini');
  assert.equal(p.calls.filter(c => c.channel === 'maker:list-plugin-engines').length, 1);
  assert.ok(!p.window.__cindyCalls.includes('maker.listPluginEngines'));
});

test('the lead reveals one attached workers tab with the selected computer’s team', async t => {
  const p = await workspace(t, (channel, [lead]) => {
    if (channel === 'local-db:orca-workflows:list-workers-by-lead')
      return [{ id: 'member', sessionId: 'worker-task', leadSessionId: lead, status: 'working', agent: 'codex' }];
  });
  const first = await p.ui.team(device.deviceId, task.id);
  assert.deepEqual({ ...await p.api.rightSidebarWindow.getState() }, { detached: false, open: false, lastOpen: false });
  assert.equal(first.result, 'attached');
  assert.equal(first.tabs.find(tab => tab.id === first.activeTabId)?.kind, 'orca-workers');
  assert.equal(first.workers[0]?.workerId, 'member');
  assert.equal(first.workers[0]?.leadSessionId, task.id);
  const second = await p.ui.team(device.deviceId, task.id);
  assert.equal(second.tabs.length, 1);
  assert.equal(second.activeTabId, first.activeTabId);
  assert.ok(!p.window.__cindyRpcFailures?.some(call => call.path.startsWith('rightSidebarWindow.')));
  assert.deepEqual(Array.from(p.window.__cindyCalls).filter(path => path.startsWith('localDb.rightSidebarTabs.')
    && !path.includes('.on')), ['localDb.rightSidebarTabs.list']);
  assert.equal(p.tabs.length, 0);
});

test('unregistered task directories offer remote file and folder mentions alongside remote task matches', async t => {
  const p = await workspace(t, (channel, [input]) => {
    if (channel === 'maker:scan-at-resources') return unregistered;
    if (channel === 'file-browser:remote-op') {
      assert.equal(input.op, 'listAllFiles');
      assert.equal(input.workdir, task.workingDir);
      return { files: ['src/code.ts', 'src/tools/code.test.ts', '../escape', 'src/../secret',
        'node_modules/sdk/index.js', '.env', '/etc/profile', 'C:\\system', '.git/index'], truncated: false };
    }
    if (channel === 'local-db:conversations:search') return {
      results: [{ session: { ...task, id: 'prior', title: 'Code review' } }, { session: task }],
    };
  });
  const base = await p.ui.scanAtResources(task.workingDir, 'codex', 2000, undefined, device.deviceId, { sessionId: task.id });
  assert.equal(base.success, true);
  assert.equal(base.error, undefined);
  assert.deepEqual(Array.from(base.items, x => x.relPath), ['src', 'src/tools', 'src/code.ts', 'src/tools/code.test.ts']);
  const matches = await p.ui.scanAtResources(task.workingDir, 'codex', 1, 'code', undefined, {
    sessionId: task.id, includeLocalContext: true, includeTaskHistory: true,
  });
  assert.equal(matches.success, true);
  assert.equal(matches.truncated, true);
  assert.deepEqual(Array.from(matches.items, x => x.name), ['Code review', 'code.ts']);
  assert.match(matches.items[0].relPath, /device-a/);
  assert.equal(p.calls.filter(c => c.channel === 'file-browser:remote-op').length, 1);
  assert.ok(!p.window.__cindyCalls.includes('maker.listAtContext'));
});

test('the native resource catalogue wins and access denials or moved sessions never trigger a file walk', async t => {
  const normal = { success: true, items: [{ type: 'agent', name: 'QA', relPath: 'QA.md' }], truncated: false };
  const p = await workspace(t, (channel, [, args]) => {
    if (channel !== 'maker:scan-at-resources') return;
    if (args.query === 'registered') return normal;
    if (args.query === 'denied') return { ...unregistered, error: 'PERMISSION_DENIED' };
    return unregistered;
  });
  const scan = (dir, query) => p.ui.scanAtResources(dir, 'codex', 50, query, device.deviceId, { sessionId: task.id });
  assert.equal((await scan(task.workingDir, 'registered')).items[0]?.type, 'agent');
  assert.equal((await scan(task.workingDir, 'denied')).success, false);
  assert.equal((await scan('/other/project')).error, 'PROJECT_NOT_REGISTERED');
  assert.equal((await scan('/')).success, false);
  assert.ok(!p.calls.some(call => call.channel === 'file-browser:remote-op'));
});

test('reopening the same peer drops the previous file index and frees both stalled avatar readers', async t => {
  const timers = [];
  const pending = Promise.withResolvers();
  const meta = { mimeType: 'image/png', size: 3, inlineBase64: 'YWJj' };
  const revoked = [];
  let files = 0;
  let reads = 0;
  let blobs = 0;
  const p = await workspace(t, channel => {
    if (channel === DL_MEDIA_FETCH_CHANNEL) return ++reads <= 2 ? pending.promise : meta;
    if (channel === 'maker:scan-at-resources') return unregistered;
    if (channel === 'file-browser:remote-op') return { files: [`v${++files}.md`], truncated: false };
  }, timers);
  p.window.URL.createObjectURL = () => 'blob:current-' + ++blobs;
  p.window.URL.revokeObjectURL = url => revoked.push(url);
  const scan = () => p.ui.scanAtResources(task.workingDir, 'codex', 10, '', device.deviceId, { sessionId: task.id });
  p.ui.avatars(avatar, device.deviceId);
  assert.equal((await scan()).items[0].name, 'v1.md');
  await t.waitFor(() => assert.equal(reads, 1));
  const expired = p.api.maker.resolveCompanionAvatar({
    avatar: 'cindy-media://blobs/' + 'b'.repeat(64) + '.png', deviceId: device.deviceId,
  }).catch(error => error.code);
  await t.waitFor(() => assert.equal(reads, 2));
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  await p.flush();
  assert.equal(p.session.getSnapshot().phase, 'reconnecting');
  timers.shift().run();
  await p.flush();
  assert.equal(p.session.getSnapshot().phase, 'connected');
  assert.equal((await scan()).items[0].name, 'v2.md');
  await t.waitFor(() => assert.equal(p.all('[data-avatar="blob:current-1"]').length, 2));
  pending.resolve(meta);
  assert.equal(await expired, 'DEVICE_LINK_NOT_CONNECTED');
  await p.flush();
  assert.equal(reads, 3);
  assert.equal(blobs, 1);
  p.session.leave();
  await p.flush();
  assert.deepEqual(revoked, ['blob:current-1']);
});

for (const size of [12, FILE_PEER_WRITE_BATCH_BYTES + 3]) {
  test('a managed avatar of ' + size + ' bytes is shared while visible and released after unmount', async t => {
    const data = Buffer.alloc(size, 97);
    const version = 'e'.repeat(64);
    const connection = randomUUID();
    const ticket = randomUUID();
    const meta = { mimeType: 'image/png', size, version };
    const closed = [];
    const p = await workspace(t, (channel, [input]) => {
      if (channel === DL_MEDIA_FETCH_CHANNEL) {
        assert.equal(input.url, avatar);
        assert.equal(input.prepareOnly, true);
        return size < 65536 ? { ...meta, inlineBase64: data.toString('base64') } : { ...meta, transferRequired: true };
      }
      if (channel !== FILE_PEER_CHANNEL) return;
      const req = parseFilePeerRequest(input);
      if (req.action === 'stream-open') return { connection };
      assert.equal(req.connection, connection);
      if (req.action === 'close') { closed.push(connection); return { ok: true }; }
      if (req.action === 'open') { assert.equal(req.url, avatar); return { ...meta, ticket }; }
      assert.equal(req.action, 'stream-read');
      return data.subarray(req.offset, req.offset + req.maxBytes).toString('base64');
    });
    const revoked = [];
    p.window.URL.createObjectURL = blob => {
      assert.equal(blob.size, size);
      assert.equal(blob.type, 'image/png');
      return 'blob:peer-avatar';
    };
    p.window.URL.revokeObjectURL = url => revoked.push(url);
    p.ui.avatars(avatar, device.deviceId);
    await t.waitFor(() => assert.equal(p.all('[data-avatar="blob:peer-avatar"]').length, 2));
    assert.equal(p.calls.filter(c => c.channel === DL_MEDIA_FETCH_CHANNEL).length, 1);
    assert.equal(closed.length, size < 65536 ? 0 : 1);
    p.ui.avatars(null);
    await p.flush();
    assert.deepEqual(revoked, ['blob:peer-avatar']);
  });
}

test('foreign avatars, paths, oversized payloads and invalid image types cannot become browser URLs', async t => {
  let meta;
  const p = await workspace(t, channel => channel === DL_MEDIA_FETCH_CHANNEL ? meta : undefined);
  const resolve = p.api.maker.resolveCompanionAvatar;
  assert.equal(await resolve({ avatar, deviceId: 'device-b' }), null);
  assert.equal(await resolve({ avatar: 'xdt-file://open?path=/tmp/avatar.png', deviceId: device.deviceId }), null);
  assert.equal(p.calls.some(c => c.channel === DL_MEDIA_FETCH_CHANNEL), false);
  for (meta of [{ size: 7_000_000, mimeType: 'image/png' }, { size: 3, mimeType: 'image/svg+xml', inlineBase64: 'YWJj' }])
    assert.equal(await resolve({ avatar, deviceId: device.deviceId }), null);
  assert.equal(p.calls.some(c => c.channel === FILE_PEER_CHANNEL), false);
});
