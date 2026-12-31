import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openHostBrowser } from './browser-open.mjs';
import { publishHostEndpoint } from './control.mjs';
import { openDeviceWeb } from './open-web.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const renderer = () => fs.readFileSync(path.join(root, 'apps/desktop/src/renderer/index.html'), 'utf8');
const profile = path.resolve('fixture/Library/Application Support/CindyHost/global');
const env = { CINDY_HOST_DATA_DIR: profile, CINDY_HOST_REGION: 'global', CINDY_HOST_PORT: '0' };
const host = { webDeviceLink: true, instanceId: 'fixture', region: 'global', running: true };
const unexpected = () => assert.fail('Unexpected launcher operation');

test('host:open starts the source Host in device mode and waits for startup before pairing a signed-out browser', async () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts['host:open'], 'node apps/host/src/open-client.mjs --device-link');
  const calls = [];
  const result = await openDeviceWeb({
    env, inspect: async dir => { assert.equal(dir, profile); return null; },
    exists: () => true,
    prepare: async options => {
      assert.equal(options.root, root);
      assert.equal(options.webDir, path.join(root, 'apps/desktop/.vite/renderer/main_window'));
      assert.equal(options.env, env);
      calls.push('prepare');
    },
    start: async options => {
      calls.push('serve');
      assert.equal(options.command, process.execPath);
      assert.equal(options.cwd, root);
      assert.equal(options.profile, profile);
      assert.equal(['node', ...options.args].join(' '), scripts['start-host'] + ' serve');
      assert.deepEqual(options.env, { ...env, CINDY_HOST_WEB_DEVICE_LINK: '1' });
      return { ...host, started: true };
    },
    request: async (dir, instance, route, body) => {
      assert.equal(dir, profile);
      assert.equal(instance.instanceId, host.instanceId);
      assert.deepEqual(body, {});
      calls.push(route);
      return { authenticated: false, mode: 'signed-out' };
    },
    open: async (dir, _open, instanceId) => {
      assert.equal(dir, profile);
      assert.equal(instanceId, host.instanceId);
      calls.push('open');
    },
  });
  assert.deepEqual(calls, ['prepare', 'serve', '/api/auth/state', 'open']);
  assert.deepEqual(result, { started: true });
  assert.equal(env.CINDY_HOST_WEB_DEVICE_LINK, undefined);
});

test('a running Host is reused and the authenticated pairing request stays pinned to its process', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-web-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseUrl = 'http://127.0.0.1:3456';
  const previous = process.env.CINDY_HOST_WEB_DEVICE_LINK;
  try {
    process.env.CINDY_HOST_WEB_DEVICE_LINK = '1';
    publishHostEndpoint(dir, baseUrl, host.instanceId);
  } finally {
    if (previous === undefined) delete process.env.CINDY_HOST_WEB_DEVICE_LINK;
    else process.env.CINDY_HOST_WEB_DEVICE_LINK = previous;
  }
  fs.writeFileSync(path.join(dir, 'host-api-token'), 'test-only');
  const routes = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers, redirect }) => {
    assert.equal(headers.authorization, 'Bearer test-only');
    assert.equal(headers['x-cindy-host-instance'], host.instanceId);
    assert.equal(redirect, 'error');
    const route = new URL(url).pathname;
    routes.push(route);
    if (route === '/health') return Response.json({ pid: process.pid, clientProtocol: 1, instanceId: host.instanceId, region: 'cn' });
    if (route === '/api/auth/state') return Response.json({ authenticated: true, mode: 'cloud' });
    assert.equal(route, '/web/pair');
    return Response.json({ code: 'test+code' });
  });
  const opened = [];
  const result = await openDeviceWeb({
    env: { XDT_USER_DATA_DIR: dir, CINDY_HOST_REGION: 'cn' }, exists: unexpected, start: unexpected,
    prepare: async () => routes.push('prepare'),
    open: (directory, _open, instance) => openHostBrowser(directory, url => opened.push(url), instance),
  });
  assert.deepEqual(result, { started: false });
  assert.deepEqual(routes, ['/health', 'prepare', '/api/auth/state', '/health', '/web/pair']);
  assert.deepEqual(opened, [baseUrl + '/connect#pair=test%2Bcode']);
  await assert.rejects(openHostBrowser(dir, unexpected, 'previous-instance'), /restarted/);
  assert.equal(routes.filter(route => route === '/web/pair').length, 1);
});

test('missing Agent-Net files stop startup before any renderer build', async () => {
  for (const missing of ['core.wasm', 'node-worker.mjs']) {
    await assert.rejects(openDeviceWeb({
      env, inspect: async () => null, exists: file => !file.endsWith(missing), prepare: unexpected, start: unexpected, open: unexpected,
    }), error => error.message.includes('prepare-core') && !error.message.includes('vite build'));
  }
});

test('build failures suppress startup and pairing on both fresh and already running Hosts', async () => {
  for (const running of [null, host]) {
    await assert.rejects(openDeviceWeb({
      env, inspect: async () => running, exists: () => true, prepare: async () => { throw new Error('private data'); },
      start: unexpected, request: unexpected, open: unexpected,
    }), error => error.message.includes('vite build') && !error.message.includes('prepare-core') && !error.message.includes('private data'));
  }
});

test('changes during a build and lock timeouts give distinct retry guidance', async () => {
  for (const [error, message] of [
    [new Error('WEB_SOURCE_CHANGED'), /代码更新完成后重试 pnpm host:open/],
    [new DOMException('private data', 'TimeoutError'), /等待另一次网页构建超时/],
  ]) {
    await assert.rejects(openDeviceWeb({
      env, inspect: async () => host, prepare: async () => { throw error; },
      start: unexpected, request: unexpected, open: unexpected,
    }), caught => message.test(caught.message) && !caught.message.includes('private data'));
  }
});

test('explicit Web resources and packaged Hosts never trigger a local renderer build', async () => {
  const options = {
    env: { ...env, CINDY_HOST_WEB_DIR: ' custom web ' }, inspect: async () => host,
    exists: file => file === path.join(root, 'custom web/index.html'), prepare: unexpected, start: unexpected,
    request: async () => ({ mode: 'cloud' }), open: async () => {},
  };
  await assert.rejects(openDeviceWeb({ ...options, exists: () => false, read: unexpected }), /CINDY_HOST_WEB_DIR/);
  await assert.rejects(openDeviceWeb({ ...options, read: () => '<html></html>' }), /CINDY_HOST_WEB_DIR/);
  assert.deepEqual(await openDeviceWeb({ ...options, read: renderer }), { started: false });
  assert.deepEqual(await openDeviceWeb({ ...options, env, inspect: async () => ({ ...host, commit: 'release' }) }), { started: false });
});

test('a regular, outdated or different-region Host never receives a pairing request or gets replaced', async () => {
  for (const running of [{ ...host, webDeviceLink: undefined }, { ...host, region: 'cn' }]) {
    await assert.rejects(openDeviceWeb({
      env, inspect: async () => running, start: unexpected, exists: unexpected, prepare: unexpected, request: unexpected, open: unexpected,
    }), /pnpm start-host stop/);
  }
  await assert.rejects(openDeviceWeb({
    env, inspect: async () => null, exists: () => true, prepare: async () => {}, start: async () => ({ ...host, webDeviceLink: false }),
    request: unexpected, open: unexpected,
  }), /pnpm start-host stop/);
});

test('startup and browser failures stay actionable without printing private diagnostics', async () => {
  const fail = async () => { throw new Error('private data'); };
  const options = { env, inspect: async () => host, request: async () => ({ authenticated: true }), prepare: async () => {}, start: unexpected, open: unexpected };
  await assert.rejects(openDeviceWeb({ ...options, inspect: async () => null, exists: () => true, start: fail }),
    error => error.message.includes('host-background.log') && !error.message.includes('private data'));
  for (const auth of [{ mode: 'local' }, { hostUnavailable: { reason: 'private data' } }])
    await assert.rejects(openDeviceWeb({ ...options, request: async () => auth }), /pnpm start-host status/);
  await assert.rejects(openDeviceWeb({ ...options, open: fail }),
    error => error.message.includes('pnpm host:open') && !error.message.includes('private data'));
});
