import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DEVICE_REMOTE_SETTINGS_CHANNEL as channel } from '@cindy/device-link';
import { createSettingsManagement } from '../../desktop/src/main/host-settings/management.ts';
import { openManagementAuthorization } from '../../desktop/src/main/host-settings/managementAuthorization.ts';
import { invokeWebDevice } from './web-device-invoke.ts';
import { device } from './test-support/web-device-page.mjs';
import { renderer } from './test-support/web-device-renderer.mjs';

const scope = { version: 1, runtimeId: 'remote-instance', ownerGeneration: 91, domains: [],
  managementV1: true, runtimeKind: 'desktop' };
const later = () => Date.now() + 120_000;
const action = (intent = 'authorize') => ({ id: randomUUID(), intent, label: 'Sign in', fields: [], expiresAt: later() });
const provider = () => ({
  id: 'add:openai', label: 'OpenAI', status: 'available', actions: [action()],
});
const callback = 'http://127.0.0.1:1455/auth/callback';
const login = (redirect = callback) =>
  'https://sign-in.example.invalid/authorize?redirect_uri=' + encodeURIComponent(redirect) + '&state=expected';
const prompt = () => ({ kind: 'callback', url: login(), expiresAt: later() });
const reply = (command, phase, prompt) => ({ kind: 'operation', operationId: command.operationId, phase, prompt });
const answer = callback + '?code=synthetic&state=expected';

async function setup(t, options = {}) {
  const commands = [];
  const timers = [];
  const item = provider();
  const challenge = options.prompt ?? prompt();
  const p = renderer(t, { timers, respond(body) {
    if (body.channel !== channel) return;
    return invokeWebDevice(body, async (name, args) => {
      assert.equal(name, channel);
      assert.equal(args.length, 1);
      if (args[0].op === 'open') return { ok: true, result: options.open?.() ?? scope };
      assert.equal(args[0].op, 'command');
      assert.equal(args[0].command.kind, 'manage');
      const command = args[0].command.command;
      commands.push(command);
      const code = options.reject?.(command);
      if (code) return { ok: true, result: { ok: false, code } };
      const result = await options.manage?.(command);
      const management = result ?? (command.operation === 'list'
        ? { kind: 'page', section: 'providers', items: [item] }
        : reply(command, command.operation === 'cancel' ? 'cancelled' : command.operation === 'respond' ? 'succeeded' : 'waiting',
          ['run', 'status'].includes(command.operation) ? challenge : undefined));
      return { ok: true, result: { ok: true, management } };
    }, () => {});
  } });
  await p.flush();
  await p.session.select(device.deviceId);
  const client = p.ui.settings();
  const auth = () => p.window.auth;
  const load = async () => {
    p.ui.auth(client);
    await p.flush();
  };
  const start = async () => {
    if (!auth()) await load();
    const item = auth().items[0];
    if (!item) throw new Error('Missing provider action');
    await auth().run(item, item.actions[0]);
    await p.flush();
  };
  const fill = value => p.ui.flush(() => auth().setCallback(value));
  return {
    ...p, timers, item, client, auth, load, start, fill,
    async submit(value) {
      fill(value);
      await auth().operate('respond');
      await p.flush();
    },
    sent: kind => commands.filter(c => c.operation === kind),
    async tick(ms) {
      const index = timers.findIndex(timer => timer.ms === ms);
      assert.notEqual(index, -1, 'missing ' + ms + ' ms timer among ' + timers.map(timer => timer.ms));
      timers.splice(index, 1)[0].run();
      await p.flush();
    },
    async visibility(visible) {
      const doc = p.window.document;
      Object.defineProperties(doc, {
        hidden: { configurable: true, value: !visible },
        visibilityState: { configurable: true, value: visible ? 'visible' : 'hidden' },
      });
      doc.dispatchEvent(new p.window.Event('visibilitychange'));
      await p.flush();
    },
  };
}

test('the selected desktop receives one matching callback through its real management operation', { timeout: 20_000 }, async t => {
  const received = [];
  const completed = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const server = createServer((req, res) => {
    received.push(req.url);
    res.end('private confirmation page');
    completed.resolve();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/callback';
  const url = 'https://sign-in.example.invalid/authorize?callback_url=' + encodeURIComponent(endpoint + '?state=expected');
  const desktop = createSettingsManagement({
    async list(section) {
      assert.equal(section, 'providers');
      return [{ id: 'add:openrouter', label: 'OpenRouter', status: 'available', actions: [{
        resource: 'provider:new:openrouter', intent: 'authorize', label: 'Authorize',
        async run(values) {
          assert.deepEqual(values, {});
          await openManagementAuthorization(url, async () => assert.fail('unexpected remote browser'));
          await completed.promise;
        },
      }] }];
    },
  });
  t.after(() => desktop.stop());
  const p = await setup(t, { async manage(command) {
    const result = await desktop.execute({ key: 'test-controller', assertCurrent() {} }, command);
    if (command.operation === 'respond') delivered.resolve();
    return result;
  } });
  assert.equal(p.sent('list').length, 0);
  await p.start();
  if (!p.auth().prompt) await p.tick(1000);
  assert.equal(p.auth().prompt.url, url);
  assert.equal(p.tabs[0], url);
  const value = endpoint + '?code=synthetic&state=expected';
  p.fill(value);
  await p.tick(p.timers.some(timer => timer.ms === 1000) ? 1000 : 1500);
  assert.equal(p.auth().callback, value);
  const request = p.auth().operate('respond');
  await p.auth().operate('respond');
  await request;
  await p.flush();
  assert.equal(p.auth().callback, '');
  assert.equal(p.sent('respond').length, 1);
  await delivered.promise;
  await completed.promise;
  if (p.auth().busy) await p.tick(1000);
  assert.deepEqual(received, ['/callback?code=synthetic&state=expected']);
  assert.deepEqual(p.sent('respond'), [{ operation: 'respond', operationId: p.sent('run')[0].operationId, value }]);
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.auth().operation.phase, 'succeeded');
  assert.equal(p.auth().prompt, undefined);
  assert.ok(p.calls.filter(c => c.channel === channel).every(c => c.deviceId === device.deviceId));
  assert.equal(p.persistent.local.length + p.persistent.session.length, 0);
  assert.equal(p.window.localStorage.length, 1);
  assert.equal(p.window.localStorage.key(0), 'confirm-dialog.cleanup.v1');
  assert.equal(p.window.localStorage.getItem('confirm-dialog.cleanup.v1'), '1');
  assert.equal(p.window.sessionStorage.length, 0);
  assert.doesNotMatch(JSON.stringify([p.urls, p.window.__cindyRpc, p.window.__cindyErrors, p.get('body').textContent]),
    /synthetic|private confirmation|state=expected/);
});

test('the original provider panel names the remote computer and protects the callback field', async t => {
  const p = await setup(t);
  p.ui.providers(p.client);
  await p.flush();
  assert.match(p.get('section').textContent, /OpenAI/);
  assert.match(p.get('section').textContent, /Remote A/);
  assert.equal(p.sent('run').length, 0);
  await p.press('settings.providers.button.authorize');
  const input = p.get('#cloud-auth-callback');
  assert.equal(input.type, 'password');
  assert.equal(input.autocomplete, 'off');
  assert.equal(p.tabs[0], login());
  await p.press('settings.providers.button.cancel');
  assert.equal(p.get('#cloud-auth-callback'), null);
  assert.equal(p.sent('cancel')[0].operationId, p.sent('run')[0].operationId);
  assert.equal(p.sent('respond').length, 0);
});

test('provider pagination offers only eligible actions and requires an explicit sign-in', async t => {
  const available = provider();
  const existing = { ...provider(), id: 'provider:anthropic', label: 'Claude', status: 'connected' };
  const p = await setup(t, { manage(command) {
    if (command.operation !== 'list') return;
    const items = command.offset ? [available] : [
      existing, { ...provider(), id: 'add:apikey', actions: [action('connect'), action('delete')] },
      { ...provider(), id: 'add:other', actions: [{ ...action(), confirmation: 'Confirm' }] },
      { ...provider(), id: 'setup:apply' },
    ];
    return { kind: 'page', section: 'providers', offset: command.offset, items, nextOffset: command.offset ? undefined : 4 };
  } });
  await p.load();
  assert.deepEqual(p.sent('list').map(c => c.offset), [0, 4]);
  assert.deepEqual(Array.from(p.auth().items, item => item.id), [existing.id, available.id]);
  assert.equal(p.sent('run').length, 0);
  await p.start();
  assert.equal(p.sent('run')[0].actionId, existing.actions[0].id);
  assert.deepEqual(p.sent('run')[0].values, {});
  const stale = p.auth().operate;
  p.fill(answer);
  await p.auth().operate('cancel');
  await p.flush();
  await stale('respond');
  assert.equal(p.sent('cancel')[0].operationId, p.sent('run')[0].operationId);
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.auth().prompt, undefined);
});

test('the remote device completes the device-code flow without a callback', async t => {
  const p = await setup(t, {
    prompt: { kind: 'device', url: 'https://device.example.invalid/login', userCode: 'DEMO-ONLY', expiresAt: later() },
    manage: c => c.operation === 'status' ? reply(c, 'succeeded') : undefined,
  });
  await p.start();
  assert.equal(p.auth().prompt.userCode, 'DEMO-ONLY');
  assert.equal(p.tabs[0], 'https://device.example.invalid/login');
  await p.tick(1000);
  assert.equal(p.auth().operation.phase, 'succeeded');
  assert.equal(p.auth().prompt, undefined);
  assert.equal(p.sent('list').length, 2);
  assert.equal(p.sent('respond').length, 0);
});

test('returning to the browser resumes the existing authorization without a new login', async t => {
  const p = await setup(t, {
    prompt: { kind: 'browser', url: 'https://sign-in.example.invalid/login', expiresAt: later() },
    manage: c => c.operation === 'status' ? reply(c, 'succeeded') : undefined,
  });
  await p.start();
  assert.equal(new URL(p.tabs[0]).hostname, 'sign-in.example.invalid');
  await p.visibility(false);
  assert.equal(p.sent('status').length, 0);
  await p.visibility(true);
  await p.tick(1000);
  assert.equal(p.sent('status')[0].operationId, p.sent('run')[0].operationId);
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.auth().operation.phase, 'succeeded');
  assert.equal(p.tabs.length, 1);
});

test('a list refresh failure cannot erase the authorization receipt or retrigger login', async t => {
  let lists = 0;
  const p = await setup(t, { reject: c => c.operation === 'list' && ++lists === 2 ? 'MANAGEMENT_FAILED' : undefined });
  await p.start();
  await p.submit(answer);
  assert.equal(p.auth().operation.phase, 'succeeded');
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 1);
  assert.equal(p.auth().prompt, undefined);
  await p.auth().load();
  await p.flush();
  assert.equal(p.auth().operation.phase, 'succeeded');
  assert.equal(p.tabs.length, 1);
});

test('an explicitly rejected callback may be corrected without being replayed', async t => {
  const p = await setup(t, {
    reject: c => c.operation === 'respond' && c.value !== answer ? 'MANAGEMENT_AUTH_CALLBACK_INVALID' : undefined,
  });
  await p.start();
  await p.submit(answer.replace('synthetic', 'rejected'));
  assert.equal(p.auth().operation.phase, 'waiting');
  assert.equal(p.auth().callback, '');
  assert.equal(p.sent('respond').length, 1);
  await p.submit(answer);
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 2);
  assert.equal(p.sent('respond')[1].operationId, p.sent('run')[0].operationId);
  assert.equal(p.auth().operation.phase, 'succeeded');
});

test('a wrong target, ambiguous state, token or fragment cannot leave the browser', async t => {
  const p = await setup(t);
  await p.start();
  for (const invalid of [
    answer.replace('1455', '1456'), answer.replace('127.0.0.1', 'example.invalid'), answer.replace('auth/', ''),
    answer.replace('expected', 'wrong'), answer + '&state=expected', answer + '#private',
    answer + '&access_token=private', answer + '&code=duplicate', answer + '&error=ambiguous', 'not-a-callback',
  ]) {
    await p.submit(invalid);
    assert.equal(p.auth().callback, '');
    assert.equal(p.auth().operation.phase, 'waiting');
  }
  assert.equal(p.sent('respond').length, 0);
  await p.submit(answer);
  assert.equal(p.sent('respond').length, 1);
});

test('the official CLI code form checks state before forwarding the complete code', async t => {
  const p = await setup(t, { prompt: { ...prompt(), url: login('https://sign-in.example.invalid/finish') } });
  await p.start();
  await p.submit('synthetic#incorrect');
  assert.equal(p.sent('respond').length, 0);
  await p.submit('synthetic#expected');
  assert.equal(p.sent('respond')[0].value, 'synthetic#expected');
  assert.equal(p.auth().operation.phase, 'succeeded');
});

test('a device change while validating the callback cannot redirect the operation', async t => {
  const pending = Promise.withResolvers();
  const p = await setup(t, { manage: c => c.operation === 'status' ? pending.promise : undefined });
  await p.start();
  p.fill(answer);
  const writing = p.auth().operate('respond');
  await p.flush();
  assert.equal(p.sent('status').length, 1);
  p.session.leave();
  pending.resolve(reply(p.sent('run')[0], 'waiting', prompt()));
  await writing;
  await p.flush();
  assert.equal(p.auth().callback, '');
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.session.getSnapshot().phase, 'closed');
});

test('a new desktop runtime or a changed remote account invalidates the pending sign-in', async t => {
  for (const change of [{ runtimeId: 'successor' }, { ownerGeneration: 92 }]) {
    let active = scope;
    const p = await setup(t, { open: () => active });
    await p.start();
    active = { ...scope, ...change };
    await p.submit(answer);
    assert.equal(p.sent('respond').length, 0);
    assert.equal(p.auth().prompt, undefined);
    assert.equal(p.auth().failure, 'authExpired');
  }
});

test('an expired or replaced prompt and an operation ID mismatch cannot receive a response', async t => {
  for (const mode of ['expired', 'changed', 'mismatch']) {
    const first = prompt();
    const p = await setup(t, { prompt: first, manage(command) {
      if (command.operation !== 'status') return;
      if (mode === 'expired') return reply(command, 'expired');
      if (mode === 'changed') return reply(command, 'waiting', { ...first, url: first.url.replace('expected', 'new') });
      return reply({ operationId: randomUUID() }, 'waiting', first);
    } });
    await p.start();
    await p.submit(answer);
    assert.equal(p.sent('respond').length, 0);
    if (mode === 'changed') assert.match(p.auth().prompt.url, /state=new/);
    else assert.equal(p.auth().prompt, undefined);
  }
});

test('unsupported computers and malformed or non-HTTPS prompts expose no sign-in link', async t => {
  for (const unsupported of [{ ...scope, managementV1: false }, { ...scope, version: 2 }, { ...scope, runtimeKind: 'host' }]) {
    const p = await setup(t, { open: () => unsupported });
    await p.load();
    assert.equal(p.sent('list').length, 0);
    assert.equal(p.auth().failure, 'readFailed');
    assert.equal(p.tabs.length, 0);
  }
  for (const url of ['javascript:void(0)', 'http://example.invalid/', 'https://user@example.invalid/',
    login('http://example.invalid:8080/callback'), login() + '&state=other']) {
    const p = await setup(t, { prompt: { ...prompt(), url } });
    await p.start();
    assert.equal(p.tabs.length, 0);
    assert.equal(p.auth().prompt, undefined);
    assert.equal(p.sent('respond').length, 0);
  }
});

test('a lost response is recovered by querying the same operation without repeating the callback', async t => {
  let accepted = false;
  const p = await setup(t, { manage(command) {
    if (command.operation === 'respond') {
      accepted = true;
      throw new TypeError('connection lost');
    }
    if (accepted && command.operation === 'status') return reply(command, 'succeeded');
  } });
  await p.start();
  await p.submit(answer);
  assert.equal(p.session.getSnapshot().phase, 'reconnecting');
  assert.equal(p.auth().callback, '');
  assert.equal(p.auth().prompt, undefined);
  p.session.retry();
  await p.flush();
  assert.equal(p.session.getSnapshot().phase, 'connected');
  const delay = p.timers.find(timer => [1000, 2000].includes(timer.ms));
  if (delay) await p.tick(delay.ms);
  assert.equal(p.auth().operation.phase, 'succeeded');
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 1);
  assert.equal(p.sent('status').at(-1).operationId, p.sent('run')[0].operationId);
});

test('disconnect clears sensitive input, then resumes only the live prompt without auto-submitting', async t => {
  const p = await setup(t);
  await p.start();
  p.fill(answer);
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  await p.flush();
  assert.equal(p.auth().callback, '');
  assert.equal(p.auth().prompt, undefined);
  p.session.retry();
  await p.flush();
  await p.tick(1000);
  assert.equal(p.auth().prompt.url, login());
  assert.equal(p.auth().callback, '');
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.tabs.length, 1);
});

test('only a visible sign-in is polled and the browser retains no callback while away', async t => {
  const p = await setup(t);
  await p.start();
  p.fill(answer);
  await p.visibility(false);
  assert.equal(p.auth().callback, '');
  assert.equal(p.sent('status').length, 0);
  assert.equal(p.timers.some(timer => [1000, 1500].includes(timer.ms)), false);
  await p.visibility(true);
  await p.tick(1000);
  assert.equal(p.sent('status').length, 1);
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.auth().callback, '');
  assert.equal(p.sent('respond').length, 0);
});
