import './boot-settings.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  DEVICE_REMOTE_SETTINGS_CHANNEL, DL_SUBSCRIBE_CHANNEL, DL_UNSUBSCRIBE_CHANNEL, DL_REMOTE_TERMINAL_CHANNEL,
  DL_REMOTE_TERMINAL_EVENT_CHANNEL, REMOTE_RESOURCE_INVOKE_CHANNEL, REMOTE_DESKTOP_CHANNEL,
  type InvokeResultPayload, type PushPayload,
} from '@cindy/device-link';
import { DEVICE_LINK_INVOKE as op, DEVICE_LINK_PUSH as push } from '../../desktop/src/shared/deviceLinkIpc.js';
import { createWebDeviceLink, type WebDeviceEvent } from './web-device-link.js';
import type { readWebDeviceDirectory } from './web-device-directory.js';
import { createEventHub } from './events.mjs';
import { createHostServer } from './server.mjs';
import { createWebAuth } from './web-auth.mjs';
import { buildWebShim } from './web-client-build.mjs';
import type { DeviceDirectoryReadGuard } from './server-api.js';

const deviceId = 'test-desktop';
const initial = { dataOwnerId: 'test-account', ownerGeneration: 4 };
const state = {
  remoteControlEnabled: true, keepAwake: false, linkStatus: 'online' as const, connectionIssue: null,
  standby: false, controlledBy: [], revokedControllers: [], disabledControlDeviceIds: [], unresponsiveDeviceIds: [],
};
const device = {
  deviceId, name: 'Computer', platform: 'linux', app: 'cindy', appVersion: '0.1.216',
  lastSeenAt: null, online: true, busy: false, remoteControlEnabled: true, controlEnabled: true,
  remoteDesktopEnabled: true, isSelf: false,
};
type Call = { channel: string; args: unknown[]; background: boolean };
type ResponseBody = { error?: string; message?: string; [key: string]: unknown };
type RequestBody = Record<string, unknown>;

function fixture() {
  const observers = new Set<(event: WebDeviceEvent) => void>();
  const calls: Call[] = [];
  const context = {
    calls, observers, owner: { ...initial }, enabled: true, revoked: false, holds: 0, current: true,
    prepare: async () => {},
    respond: async (_call: Call, _guard: DeviceDirectoryReadGuard): Promise<InvokeResultPayload> =>
      ({ ok: true, result: { ok: true } }),
    emit(event: WebDeviceEvent) { for (const send of observers) send(event); },
    push(event: PushPayload, id = deviceId) { context.emit({ kind: 'push', deviceId: id, push: event }); },
  };
  const link = {
    getSelfDeviceId: () => 'self',
    desktopState: () => ({ ...state, revokedControllers: ['local-private-id'] }),
    listAccountDevices: async () => ({ devices: [{ ...device, extra: 'private' }, { ...device, deviceId: 'self', isSelf: true },
      { ...device, deviceId: 'phone', platform: 'ios' }, { ...device, deviceId: 'other', app: 'other' }], accountDirectory: true as const }),
    webController: {
      prepare: () => context.prepare(),
      enabled: () => context.enabled,
      directory: (_guard: DeviceDirectoryReadGuard, read: Parameters<typeof readWebDeviceDirectory>[0]['account']) => read(),
      subscription: (topics: string[]) => ({ topics, controllerName: 'Host', capabilities: [] as string[] }),
      observe(listener: (event: WebDeviceEvent) => void) {
        observers.add(listener);
        return () => { observers.delete(listener); };
      },
      capture(id: string) {
        const epoch = context.holds;
        function assertCurrent() {
          if (context.revoked || epoch !== context.holds || id !== deviceId)
            throw Object.assign(new Error('sensitive message'), { code: 'DEVICE_LINK_ACCESS_REVOKED' });
        }
        assertCurrent();
        return {
          assertCurrent,
          async open(check: () => void) {
            check();
            return { appVersion: device.appVersion, allowlistHash: 'hash', capabilities: ['test'] };
          },
          async invoke(channel: string, args: unknown[], background: boolean, guard: DeviceDirectoryReadGuard) {
            guard.assertCurrent();
            const call = { channel, args, background };
            calls.push(call);
            return context.respond(call, guard);
          },
        };
      },
    },
  };
  const service = createWebDeviceLink({ owner: () => context.owner, link: () => context.current ? link : null });
  function tab(caller = 'web:paired', streamId = randomUUID()) {
    const events: { channel: string; payload: unknown }[] = [];
    const active = { valid: true };
    const authorized = () => active.valid;
    const disconnect = service.connect(caller, streamId, event => { events.push(event); return true; }, authorized);
    async function request(method: string, fields: RequestBody = {}) {
      let response!: { status: number; body: ResponseBody };
      await service.request({
        caller, body: { streamId, ownerStamp: initial, method, deviceId, ...fields },
        signal: new AbortController().signal, authorized,
        deliver(status, body) { response = { status, body: body as ResponseBody }; },
      });
      return response;
    }
    return { events, request, streamId, active, disconnect,
      invoke: (channel: string, args: unknown[] = []) => request(op.INVOKE, { channel, args }) };
  }
  return { context, service, tab };
}

test('a paired browser reads the live state, directory, handshake and device channels', async () => {
  const { context, tab } = fixture();
  const page = tab();
  assert.deepEqual((await page.request(op.GET_STATE)).body, { ...state, remoteControlEnabled: false, remoteTerminalEnabled: false });
  assert.deepEqual((await page.request(op.LIST_DEVICES)).body, { devices: [device], accountDirectory: true });
  assert.equal((await page.request(op.OPEN_LINK)).body.appVersion, device.appVersion);
  const operations: [string, unknown[]][] = [
    ['local-db:sessions:list', [200, 'active']], ['local-db:sessions:get', ['s1']],
    ['local-db:messages:list', ['s1', { limit: 20 }]], ['maker:input:enqueue', ['s1', { text: 'Hello', clientId: 'test' }]],
    ['maker:input:stop', ['s1']], [DEVICE_REMOTE_SETTINGS_CHANNEL, [{ op: 'open' }]],
    ['file-browser:remote-op', [{ op: 'list' }]], ['maker:schedule:list', []],
  ];
  for (const [channel, args] of operations) {
    assert.equal((await page.invoke(channel, args)).status, 200, channel);
    assert.deepEqual(context.calls.at(-1), { channel, args, background: false });
  }
  context.enabled = false;
  assert.equal((await page.request(op.GET_STATE)).body.linkStatus, 'stopped');
  assert.equal((await page.invoke('maker:input:stop')).body.error, 'DEVICE_LINK_NOT_CONNECTED');
  assert.equal(context.observers.size, 0);
});

test('the five same-account settings handlers accept only their original typed requests on the selected link', async () => {
  const { context, tab } = fixture();
  const page = tab();
  const commands: [string, Record<string, unknown>][] = [
    ['cloud:provider-settings:v1', { op: 'list' }],
    ['cloud:provider-settings:v1', { op: 'visibility-set', ownerGeneration: 1, revision: 'a',
      providerId: 'sample', enabled: true, targets: [{ agent: 'pi', modelId: 'example' }] }],
    ['cloud:model-groups:v1', { op: 'save', ownerGeneration: 1, revision: 'a', update: { routes: [] } }],
    ['cloud:personalization:v1', { op: 'save', ownerGeneration: 1, revision: 'b', userPrompt: 'Sample' }],
    ['cloud:im-settings:v1', { call: 'telegramBot:get-status', args: [] }],
    ['cloud:storage-usage:v1', { op: 'read' }],
  ];
  assert.equal((await page.invoke(commands[0]![0], [commands[0]![1]])).status, 403);
  assert.equal((await page.request(op.OPEN_LINK)).status, 200);
  for (const [channel, command] of commands) {
    assert.equal((await page.invoke(channel, [command])).status, 200, channel);
    assert.deepEqual(context.calls.at(-1), { channel, args: [command], background: false });
    assert.equal((await page.invoke(channel, [command, {}])).status, 400);
    assert.equal((await page.invoke(channel, [{ ...command, extra: 'unexpected' }])).status, 400);
    assert.equal((await page.request(op.INVOKE, { deviceId: 'other', channel, args: [command] })).status, 403);
  }
  assert.equal((await page.invoke('cloud:im-settings:v1', [{ call: 'auth:logout', args: [] }])).status, 400);
  assert.equal((await page.invoke('cloud:storage-usage:v1', [{ op: 'delete' }])).status, 400);
  assert.equal((await page.invoke('cloud:other:v1', [{ op: 'read' }])).status, 403);
  assert.equal(context.calls.length, commands.length);
});

test('web startup requires a live paired stream and rechecks its owner before opening a connection', async () => {
  const { context, tab } = fixture();
  const page = tab();
  let starts = 0;
  context.prepare = async () => { starts++; context.owner.ownerGeneration++; };
  const stale = await page.request(op.GET_STATE, { ownerStamp: { ...initial, ownerGeneration: 0 } });
  assert.equal(stale.body.error, 'OWNER_CHANGED');
  assert.equal(starts, 0);
  assert.equal((await page.request(op.GET_STATE)).body.error, 'OWNER_CHANGED');
  assert.equal(starts, 1);
  assert.equal(context.observers.size, 0);
  context.owner = { ...initial };
  context.prepare = async () => { page.disconnect?.(); };
  assert.equal((await page.request(op.GET_STATE)).body.error, 'PERMISSION_DENIED');
  assert.equal(context.observers.size, 0);
});

test('Host control, arbitrary IPC, self, inactive streams and forged subscriptions are refused', async () => {
  const { context, tab } = fixture();
  const first = tab();
  const second = tab('web:other');
  assert.equal((await first.invoke('local-db:sessions:list')).status, 403);
  assert.equal((await first.request(op.OPEN_LINK)).status, 200);
  assert.equal((await first.request(op.INVOKE, { deviceId: 'other', channel: 'maker:input:stop', args: ['s1'] })).status, 403);
  for (const channel of ['host:stop', 'auth:logout', 'shell:open', 'device-link:invoke', DL_SUBSCRIBE_CHANNEL,
    DL_UNSUBSCRIBE_CHANNEL, 'device-link:plugin-oauth:v3', 'maker:mcp-apps:v1']) {
    assert.equal((await first.invoke(channel)).status, 403, channel);
  }
  assert.equal((await first.request(op.OPEN_LINK, { deviceId: 'self' })).status, 400);
  assert.equal((await first.request(op.OPEN_LINK, { deviceId: 'other' })).status, 403);
  assert.equal((await first.request(op.SUBSCRIBE, { topics: ['*'] })).status, 400);
  assert.equal((await second.request(op.GET_STATE, { streamId: first.streamId })).status, 403);
  assert.equal((await first.request(op.GET_STATE, { ownerStamp: { ...initial, ownerGeneration: 0 } })).status, 409);
  first.disconnect?.();
  assert.equal((await first.request(op.GET_STATE)).status, 403);
  assert.equal(context.calls.length, 0);
});

test('loss of pairing, account, device or runtime invalidates both dispatch and delivery', async () => {
  for (const kind of ['pairing', 'owner', 'generation', 'revocation', 'hold', 'link', 'closed']) {
    const { context, tab } = fixture();
    const page = tab();
    await page.request(op.OPEN_LINK);
    context.respond = async (_call, guard) => {
      if (kind === 'pairing') page.active.valid = false;
      if (kind === 'owner') context.owner.dataOwnerId = 'next';
      if (kind === 'generation') context.owner.ownerGeneration++;
      if (kind === 'revocation') context.revoked = true;
      if (kind === 'hold') context.holds++;
      if (kind === 'link') context.current = false;
      if (kind === 'closed') page.disconnect?.();
      assert.throws(guard.assertCurrent);
      return { ok: true, result: { text: 'sensitive message' } };
    };
    const reply = await page.invoke('local-db:messages:list', ['s1']);
    assert.notEqual(reply.status, 200, kind);
    assert.doesNotMatch(JSON.stringify(reply), /sensitive/);
  }
});

test('private pushes use the live subscription and the last subscriber releases each topic', async () => {
  const { context, tab } = fixture();
  const first = tab();
  const second = tab();
  await first.request(op.OPEN_LINK);
  await second.request(op.OPEN_LINK);
  await first.request(op.SUBSCRIBE, { topics: ['sessions', 'session:s1'] });
  await second.request(op.SUBSCRIBE, { topics: ['session:s1'] });
  const event = { channel: 'maker:event', payload: { sessionId: 's1', event: 'answer' }, ownerStamp: initial };
  context.push(event, 'other');
  context.push({ ...event, ownerStamp: { ...initial, dataOwnerId: 'foreign' } });
  context.push({ ...event, channel: 'host:secret' });
  context.push({ ...event, payload: { sessionId: 's2' } });
  assert.equal(first.events.length, 0);
  context.push(event);
  assert.equal(first.events[0].channel, push.REMOTE_PUSH);
  assert.deepEqual(first.events[0].payload, { deviceId, ...event });
  assert.equal(second.events.length, 1);
  await first.request(op.UNSUBSCRIBE, { topics: ['session:s1'] });
  assert.equal(context.calls.length, 2);
  context.push(event);
  assert.equal(first.events.length, 1);
  assert.equal(second.events.length, 2);
  first.disconnect?.();
  second.disconnect?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(context.calls.slice(2).map(call => [call.channel, call.args]), [
    [DL_UNSUBSCRIBE_CHANNEL, [{ topics: ['sessions'] }]], [DL_UNSUBSCRIBE_CHANNEL, [{ topics: ['session:s1'] }]],
  ]);
  assert.equal(context.observers.size, 0);
});

test('automatic approval is tied to the live operation and never trusts a browser-supplied request id', async () => {
  const { context, tab } = fixture();
  const page = tab();
  await page.request(op.OPEN_LINK);
  const operationId = 'test-operation';
  const confirmation = { requestId: 'from-target', kind: 'install', name: 'Example' };
  context.respond = async ({ channel, args }) => {
    assert.equal(channel, REMOTE_RESOURCE_INVOKE_CHANNEL);
    const { input, actionId } = args[0] as { input: unknown; actionId: string };
    if (actionId === 'management:operation') {
      assert.deepEqual(input, { operationId });
      return { ok: true, result: { result: { operationId, phase: 'confirmation', confirmation } } };
    }
    assert.equal(actionId, 'management:answer');
    assert.deepEqual(input, { operationId, requestId: confirmation.requestId, accepted: true });
    return { ok: true, result: { result: { operationId, phase: 'succeeded' } } };
  };
  const forged = { actionId: 'management:answer', collectionId: 'skills', input: { accepted: true } };
  assert.equal((await page.invoke(REMOTE_RESOURCE_INVOKE_CHANNEL, [forged])).status, 403);
  const result = await page.request('device-link:confirm-skill-mutation', { operationId, requestId: 'untrusted' });
  assert.deepEqual(result.body, { operationId, phase: 'succeeded' });
  assert.equal(context.calls.length, 2);
});

test('closing a page returns only its own remote viewer lease', async () => {
  const { context, tab } = fixture();
  const page = tab();
  const other = tab();
  await page.request(op.OPEN_LINK);
  await other.request(op.OPEN_LINK);
  const start = { op: 'start', displayId: 'display-1', control: true };
  const lease = 'screen-lease-1';
  context.respond = async ({ args }) => {
    const message = args[0] as { op: string };
    if (message.op === 'start') return { ok: true, result: { lease, controlling: true } };
    return { ok: true, result: { platform: 'linux', displays: [{ id: start.displayId }] } };
  };
  assert.equal((await page.invoke(REMOTE_DESKTOP_CHANNEL, [start])).status, 403);
  const state = await page.request('web-viewer', { action: 'state', name: device.name });
  assert.equal(state.body.active, true);
  const generation = state.body.generation;
  const request = (value: unknown) => page.request('web-viewer', { action: 'request', generation, value });
  assert.equal((await request({ op: 'capabilities' })).body.ok, true);
  assert.equal((await request(start)).body.ok, true);
  assert.equal((await request({ op: 'heartbeat', lease: 'wrong-lease' })).body.ok, false);
  assert.equal((await request({ op: 'heartbeat', lease })).body.ok, true);
  const mismatch = await other.request('web-viewer', { action: 'request', generation, value: { op: 'heartbeat', lease } });
  assert.notEqual(mismatch.status, 200);
  page.disconnect?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(context.calls.at(-1)?.args, [{ op: 'stop', lease }]);
});

const opened = {
  version: 1, sessionId: 'test-terminal', generation: 'run1', shellId: 'bash', shellDisplayName: 'bash',
  pid: 1, cwd: '/test', cols: 80, rows: 24, cursor: 0, status: 'running', exit: null, reattached: false,
};

test('terminal input and output are isolated by tab, device, session and terminal generation', async () => {
  const { context, tab } = fixture();
  const page = tab();
  const other = tab();
  await page.request(op.OPEN_LINK);
  await other.request(op.OPEN_LINK);
  context.respond = async () => ({ ok: true, result: opened });
  assert.equal((await page.invoke(DL_REMOTE_TERMINAL_CHANNEL, [{ op: 'open' }])).status, 200);
  const write = { op: 'write', sessionId: opened.sessionId, data: 'x' };
  assert.equal((await other.invoke(DL_REMOTE_TERMINAL_CHANNEL, [write])).status, 403);
  assert.equal((await page.invoke(DL_REMOTE_TERMINAL_CHANNEL, [write])).status, 200);
  const payload = { sessionId: opened.sessionId, generation: 'run1', event: { type: 'data', seq: 1, chunk: 'x' } };
  context.push({ channel: DL_REMOTE_TERMINAL_EVENT_CHANNEL, payload: { ...payload, generation: 'run0' } });
  context.push({ channel: DL_REMOTE_TERMINAL_EVENT_CHANNEL, payload });
  assert.deepEqual(other.events, []);
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].channel, DL_REMOTE_TERMINAL_EVENT_CHANNEL);
  page.disconnect?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(context.calls.at(-1)?.args, [{ op: 'close', sessionId: opened.sessionId }]);
});

test('delivery never retries a remote write or echoes a peer diagnostic', async () => {
  const { context, tab } = fixture();
  const page = tab();
  await page.request(op.OPEN_LINK);
  context.respond = async () => ({ ok: false, error: { code: 'INVOKE_TIMEOUT', message: 'private error' } });
  const reply = await page.invoke('maker:input:enqueue', ['s1', { text: 'message', clientId: 'test' }]);
  assert.equal(context.calls.length, 1);
  assert.equal(reply.body.error, 'DEVICE_LINK_TIMEOUT');
  assert.doesNotMatch(JSON.stringify(reply), /private error/);
});

async function host(
  t: TestContext,
  remote = true,
  authAccounts?: Record<string, unknown>,
  logoutOverride?: (context: ReturnType<typeof fixture>['context']) => Promise<unknown>,
) {
  const { context, service } = fixture();
  const webAuth = createWebAuth();
  const events = createEventHub();
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-device-login-'));
  fs.writeFileSync(path.join(webDir, 'index.html'), '<html><head><meta name="cindy-web-device" content="react-v1" /></head><body>Original renderer</body></html>');
  t.after(() => fs.rmSync(webDir, { recursive: true, force: true }));
  const server = createHostServer({
    token: 'test-token', webAuth, events, readSessionOwnerStamp: () => context.owner,
    logout: logoutOverride
      ? () => logoutOverride(context)
      : async () => { context.owner.dataOwnerId = ''; return { authenticated: false }; },
    webDeviceLink: remote ? service : undefined,
    ...(authAccounts ? { authAccounts } : {}),
    bootValues: { sidebar: { text: 'local-only-sidebar' },
      auth: { user: { id: initial.dataOwnerId }, ownerId: initial.dataOwnerId } },
    webDir, shimPath: fileURLToPath(new URL('../../web/shim.js', import.meta.url)),
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server');
  const origin = 'http://127.0.0.1:' + address.port;
  const cookie = 'cindy_host_web=' + webAuth.exchange(webAuth.pair());
  const headers = { origin, cookie, 'content-type': 'application/json' };
  return { context, webAuth, events, origin, headers, cookie, webDir };
}

test('the opt-in page keeps sign-in intact and excludes local Host data after authentication', async t => {
  for (const remote of [true, false]) {
    const { origin, headers, context } = await host(t, remote);
    const get = (path: string) => fetch(origin + path, { headers: { ...headers, 'sec-fetch-site': 'same-origin' } });
    const entry = async () => (await get('/')).text();
    const boot = async () => (await get('/boot.js')).text();
    const html = await entry();
    assert.match(html, /Original renderer/);
    assert.match(html, /src="\/boot.js".*src="\/shim.js"/);
    assert.doesNotMatch(html, /cindy-device-page/);
    assert.equal((await boot()).includes('local-only-sidebar'), !remote);
    assert.equal((await boot()).includes('webDeviceLink'), remote);
    if (remote) {
      for (const path of ['/sessions', '/sessions/id', '/plugins', '/api/sessions/list', '/api/ipc/local-db:messages:list']) {
        const result = await fetch(origin + path, { headers, method: path.startsWith('/api/') ? 'POST' : 'GET' });
        assert.equal(result.status, 403, path);
      }
      const native = await fetch(origin + '/boot.js', { headers: { authorization: 'Bearer test-token' } });
      assert.match(await native.text(), /local-only-sidebar/);
      assert.match(await (await get('/?deviceTerminal=1&deviceTab=' + randomUUID())).text(), /Original renderer/);
      context.owner.dataOwnerId = '';
      assert.match(await entry(), /Original renderer/);
      assert.match(await boot(), /webDeviceLogin/);
    } else {
      assert.equal((await fetch(origin + '/api/web-device-link', { method: 'POST', headers, body: '{}' })).status, 404);
    }
  }
});

test('a stale renderer cannot open the local workspace in a device browser', async t => {
  const { origin, headers, webDir } = await host(t);
  fs.writeFileSync(path.join(webDir, 'index.html'), '<html><head></head><body>old workspace</body></html>');
  const entry = await fetch(origin + '/', { headers });
  assert.equal(entry.status, 503);
  const message = await entry.text();
  assert.match(message, /pnpm host:open/);
  assert.match(message, /vite build/);
  const native = await fetch(origin + '/', { headers: { authorization: 'Bearer test-token' } });
  assert.match(await native.text(), /old workspace/);
});

test('neither live nor replayed local task events reach the remote browser', { timeout: 5000 }, async t => {
  const { events, origin, headers } = await host(t);
  const local = () => events.publish({ type: 'message_created', sessionId: 'local-task', message: { id: 'local-message' }, ownerStamp: initial });
  local();
  const response = await fetch(origin + '/events?protocol=2&since=0', { headers, signal: AbortSignal.timeout(4000) });
  const reader = response.body!.getReader();
  const fence = local();
  let eventsText = '';
  try {
    while (!eventsText.includes('"seq":' + fence.seq)) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      eventsText += new TextDecoder().decode(value);
    }
    assert.match(eventsText, /host_event_hidden/);
    assert.doesNotMatch(eventsText, /local-task|local-message/);
  } finally { await reader.cancel(); }
});

test('only a paired, same-origin browser with a live stream can dispatch from HTTP', async t => {
  const { context, webAuth, origin, headers, cookie } = await host(t);
  const streamId = randomUUID();
  const body = JSON.stringify({ streamId, method: op.OPEN_LINK, deviceId, ownerStamp: initial });
  const call = (headers: Record<string, string>) => fetch(origin + '/api/web-device-link', { method: 'POST', headers, body });
  assert.equal((await call({})).status, 401);
  assert.equal((await call({ authorization: 'Bearer test-token' })).status, 403);
  assert.equal((await call({ ...headers, origin: 'https://example.org' })).status, 403);
  assert.equal((await call(headers)).status, 403);
  const response = await fetch(origin + '/events?protocol=2&webDeviceLink=' + streamId, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal((await call(headers)).status, 200);
  assert.equal((await call({ ...headers, cookie: 'cindy_host_web=' + webAuth.exchange(webAuth.pair()) })).status, 403);
  assert.equal((await call({ ...headers, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call({ cookie, origin })).status, 403);
  webAuth.clear();
  assert.equal((await call(headers)).status, 401);
  assert.equal(context.observers.size, 0);
  await response.body?.cancel();
});

test('the shipped browser bridge opens a live connection, reads, writes and receives private events', { timeout: 20_000 }, async t => {
  const { context, events, origin, headers, cookie } = await host(t);
  const listeners = new EventTarget();
  const window = {
    crypto: { randomUUID },
    addEventListener: listeners.addEventListener.bind(listeners),
  } as unknown as Window & { __hostEvents?: unknown[]; __cindyErrors?: unknown[];
    __cindyWebDevice: { refresh(): Promise<void>; select(id: string): Promise<void> };
  };
  const boot = await (await fetch(origin + '/boot.js', { headers: { cookie, 'sec-fetch-site': 'same-origin' } })).text();
  const script = await buildWebShim(fileURLToPath(new URL('../../web/shim.js', import.meta.url)));
  const page = vm.createContext({
    window, navigator: { language: 'en', platform: 'test', clipboard: { writeText() {} } },
    document: { addEventListener() {}, body: {}, createElement: () => ({ dataset: {} }), head: { appendChild() {} } },
    location: { href: origin + '/', replace() {} }, console, TextDecoder, TextEncoder, AbortController, URL, URLSearchParams, setTimeout, clearTimeout,
    fetch: async (path: string, options: RequestInit) => {
      if (path === '/api/auth/state') return Response.json({ authenticated: true, user: { id: initial.dataOwnerId }, ...initial });
      if (!path.startsWith('/events') && path !== '/api/web-device-link') return Response.json([]);
      return fetch(origin + path, { ...options, headers });
    },
  });
  t.after(() => { listeners.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false })); });
  vm.runInContext(boot + '\n' + script, page);
  const api = window.electronAPI.deviceLink;
  await new Promise<void>(resolve => {
    const off = api.onStatusChanged(value => { if (value.status === 'online') { off(); resolve(); } });
  });
  assert.equal((await api.getState()).linkStatus, 'online');
  assert.equal((await api.listDevices()).devices.length, 0);
  await window.__cindyWebDevice.refresh();
  await window.__cindyWebDevice.select(deviceId);
  assert.equal((await api.listDevices()).devices[0].name, device.name);
  await api.openLink(deviceId);
  await api.subscribe(deviceId, ['session:s1']);
  context.respond = async ({ channel }) => ({ ok: true, result: channel === 'local-db:messages:list'
    ? [{ sessionId: 's1', content: 'hello' }]
    : channel === 'local-db:sessions:get' ? { id: 's1', status: 'active' } : { accepted: true } });
  const result = await api.invoke(deviceId, 'local-db:messages:list', ['s1', { limit: 50 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [{ sessionId: 's1', content: 'hello' }]);
  await api.invoke(deviceId, 'maker:input:enqueue', ['s1', { text: 'question', clientId: 'a1' }]);
  const next = new Promise<unknown>(resolve => api.onRemotePush((message, stamp) => resolve({ message, stamp })));
  const event = { channel: 'maker:event', payload: { sessionId: 's1', text: 'answer' }, ownerStamp: initial };
  context.push(event);
  assert.deepEqual(JSON.parse(JSON.stringify(await next)), { message: { deviceId, ...event }, stamp: initial });
  assert.doesNotMatch(JSON.stringify(window.__hostEvents ?? []), /answer/);
  assert.doesNotMatch(JSON.stringify(events.getEventsSince(0)), /answer/);
  await api.unsubscribe(deviceId, ['session:s1']);
  await api.closeLink(deviceId);
  assert.equal(context.calls.filter(call => call.channel === 'maker:input:enqueue').length, 1);
  assert.equal(window.__cindyErrors?.length, 0);
});

test('paired browser can sign in via /api/auth/web-device-login only while signed out', async t => {
  const calls: Array<{ name: string; value?: unknown }> = [];
  const authAccounts = {
    getLoginState: async () => { calls.push({ name: 'state' }); return { success: true, state: { step: 'identifier' } }; },
    dispatchLoginAction: async (action: unknown) => {
      calls.push({ name: 'action', value: action });
      return { success: true, state: { step: 'browser-redirect' } };
    },
    getCaptchaChallengeUrl: () => { calls.push({ name: 'captcha-url' }); return 'https://auth.example.invalid/captcha'; },
    cancelAdd: () => { calls.push({ name: 'cancel' }); return { cancelled: true }; },
  };
  const disabled = await host(t, false, authAccounts);
  assert.equal((await fetch(disabled.origin + '/api/auth/web-device-login', {
    method: 'POST', headers: disabled.headers, body: JSON.stringify({ op: 'state' }),
  })).status, 404);
  const missingAccounts = await host(t, true);
  missingAccounts.context.owner.dataOwnerId = '';
  assert.equal((await fetch(missingAccounts.origin + '/api/auth/web-device-login', {
    method: 'POST', headers: missingAccounts.headers, body: JSON.stringify({ op: 'state' }),
  })).status, 404);

  const { context, webAuth, origin, headers, cookie } = await host(t, true, authAccounts);
  const post = (h: Record<string, string>, payload: unknown) =>
    fetch(origin + '/api/auth/web-device-login', { method: 'POST', headers: h, body: JSON.stringify(payload) });

  assert.equal((await post(headers, { op: 'state' })).status, 403);
  context.owner.dataOwnerId = '';
  assert.equal((await post({}, { op: 'state' })).status, 401);
  assert.equal((await post({ authorization: 'Bearer test-token' }, { op: 'state' })).status, 403);
  assert.equal((await post({ ...headers, origin: 'https://example.org' }, { op: 'state' })).status, 403);
  assert.equal((await post({ ...headers, 'sec-fetch-site': 'cross-site' }, { op: 'state' })).status, 403);
  assert.equal((await post({ cookie, origin }, { op: 'state' })).status, 403);
  assert.equal((await post(headers, { op: 'unknown' })).status, 400);

  const stateRes = await post(headers, { op: 'state' });
  assert.equal(stateRes.status, 200);
  assert.deepEqual(await stateRes.json(), { success: true, state: { step: 'identifier' } });

  const action = { type: 'start-browser', kind: 'social', providerId: 'google' };
  const actionRes = await post(headers, { op: 'action', action });
  assert.equal(actionRes.status, 200);
  assert.deepEqual(await actionRes.json(), { success: true, state: { step: 'browser-redirect' } });

  const captchaRes = await post(headers, { op: 'captcha-url' });
  assert.equal(captchaRes.status, 200);
  assert.equal(await captchaRes.json(), 'https://auth.example.invalid/captcha');

  assert.deepEqual(calls, [
    { name: 'state' },
    { name: 'action', value: action },
    { name: 'captcha-url' },
  ]);

  webAuth.clear();
  assert.deepEqual(calls.at(-1), { name: 'cancel' });

  context.owner.dataOwnerId = initial.dataOwnerId;
  const freshCookie = 'cindy_host_web=' + webAuth.exchange(webAuth.pair());
  assert.equal((await post({ ...headers, cookie: freshCookie }, { op: 'state' })).status, 403);
});

test('remote logout keeps the calling browser paired for login and /api/auth/web-device-accounts requires signed-in browser', async t => {
  const calls: Array<{ name: string; value?: unknown }> = [];
  const authAccounts = {
    list: async () => { calls.push({ name: 'list' }); return { accounts: [{ accountKey: 'a', isCurrent: true }], mutationAllowed: true }; },
    sync: async () => { calls.push({ name: 'sync' }); return { accounts: [{ accountKey: 'a', isCurrent: true }], mutationAllowed: true }; },
    switchAccount: async (input: unknown) => {
      calls.push({ name: 'switch', value: input });
      if ((input as { accountKey?: string }).accountKey === 'fail') {
        throw Object.assign(new Error('nope'), { code: 'ACCOUNT_BUSY', statusCode: 409 });
      }
      return { ok: true };
    },
  };
  const { context, webAuth, origin, headers, cookie } = await host(t, true, authAccounts);
  const postAccounts = (h: Record<string, string>, payload: unknown) =>
    fetch(origin + '/api/auth/web-device-accounts', { method: 'POST', headers: h, body: JSON.stringify(payload) });

  assert.equal((await postAccounts({}, { op: 'list' })).status, 401);
  assert.equal((await postAccounts({ authorization: 'Bearer test-token' }, { op: 'list' })).status, 403);
  assert.equal((await postAccounts({ ...headers, origin: 'https://example.org' }, { op: 'list' })).status, 403);
  assert.equal((await postAccounts({ ...headers, 'sec-fetch-site': 'cross-site' }, { op: 'list' })).status, 403);
  assert.equal((await postAccounts({ cookie, origin }, { op: 'list' })).status, 403);
  assert.equal((await postAccounts(headers, { op: 'bad' })).status, 400);

  assert.equal((await postAccounts(headers, { op: 'list' })).status, 200);
  assert.equal((await postAccounts(headers, { op: 'sync' })).status, 200);
  assert.equal((await postAccounts(headers, { op: 'switch', accountKey: 'b', interruptConfirmed: true })).status, 200);
  const failed = await postAccounts(headers, { op: 'switch', accountKey: 'fail' });
  assert.equal(failed.status, 409);
  assert.deepEqual(await failed.json(), { error: 'ACCOUNT_BUSY' });

  assert.deepEqual(calls, [
    { name: 'list' },
    { name: 'sync' },
    { name: 'switch', value: { accountKey: 'b', interruptConfirmed: true } },
    { name: 'switch', value: { accountKey: 'fail', interruptConfirmed: false } },
  ]);

  const logoutRes = await fetch(origin + '/api/auth/logout', { method: 'POST', headers, body: '{}' });
  assert.equal(logoutRes.status, 200);
  const setCookie = logoutRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^cindy_host_web=[^;]+;/);
  assert.doesNotMatch(setCookie, /Max-Age=0/);
  const refreshedCookie = setCookie.split(';')[0]!;
  assert.equal(webAuth.accepts(cookie), false);
  assert.equal(webAuth.accepts(refreshedCookie), true);

  context.owner.dataOwnerId = '';
  const refreshedHeaders = { ...headers, cookie: refreshedCookie };
  assert.equal((await postAccounts(refreshedHeaders, { op: 'list' })).status, 403);
  const pageHtml = await (await fetch(origin + '/', { headers: { cookie: refreshedCookie, 'sec-fetch-site': 'same-origin' } })).text();
  assert.match(pageHtml, /Original renderer/);
  const bootJs = await (await fetch(origin + '/boot.js', { headers: { cookie: refreshedCookie, 'sec-fetch-site': 'same-origin' } })).text();
  assert.match(bootJs, /webDeviceLogin/);
});

test('remote logout returns 200 and refreshes pairing cookie when cleanup throws after signing out', async t => {
  const { webAuth, origin, headers, cookie } = await host(
    t,
    true,
    undefined,
    async context => {
      context.owner.dataOwnerId = '';
      throw new Error('cleanup boom');
    },
  );
  const logoutRes = await fetch(origin + '/api/auth/logout', { method: 'POST', headers, body: '{}' });
  assert.equal(logoutRes.status, 200);
  const body = await logoutRes.json() as { signedOut?: boolean; serverRevoked?: boolean; warning?: string };
  assert.equal(body.signedOut, true);
  assert.equal(body.serverRevoked, false);
  assert.match(body.warning ?? '', /cleanup boom/);
  const setCookie = logoutRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^cindy_host_web=[^;]+;/);
  assert.doesNotMatch(setCookie, /Max-Age=0/);
  const refreshedCookie = setCookie.split(';')[0]!;
  assert.equal(webAuth.accepts(cookie), false);
  assert.equal(webAuth.accepts(refreshedCookie), true);
  const pageHtml = await (await fetch(origin + '/', { headers: { cookie: refreshedCookie, 'sec-fetch-site': 'same-origin' } })).text();
  assert.match(pageHtml, /Original renderer/);
  const bootJs = await (await fetch(origin + '/boot.js', { headers: { cookie: refreshedCookie, 'sec-fetch-site': 'same-origin' } })).text();
  assert.match(bootJs, /webDeviceLogin/);
});

test('remote logout returns 500 and still refreshes pairing cookie when logout fails while still signed in', async t => {
  const { webAuth, origin, headers, cookie } = await host(
    t,
    true,
    undefined,
    async () => {
      throw new Error('still signed in');
    },
  );
  const logoutRes = await fetch(origin + '/api/auth/logout', { method: 'POST', headers, body: '{}' });
  assert.equal(logoutRes.status, 500);
  const setCookie = logoutRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^cindy_host_web=[^;]+;/);
  assert.doesNotMatch(setCookie, /Max-Age=0/);
  const refreshedCookie = setCookie.split(';')[0]!;
  assert.equal(webAuth.accepts(cookie), false);
  assert.equal(webAuth.accepts(refreshedCookie), true);
});
