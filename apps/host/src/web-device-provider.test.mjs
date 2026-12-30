import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DEVICE_REMOTE_SETTINGS_CHANNEL as channel } from '@cindy/device-link';
import { createSettingsManagement } from '../../desktop/src/main/host-settings/management.ts';
import { openManagementAuthorization } from '../../desktop/src/main/host-settings/managementAuthorization.ts';
import { invokeWebDevice } from './web-device-invoke.ts';
import { page, device } from './test-support/web-device-page.mjs';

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
  const p = page(t, { timers, respond(body) {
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
  await p.click('.device-row');
  return {
    ...p, timers, item,
    start: async () => { await p.click('.provider-button'); await p.click('.provider-start'); },
    sent: kind => commands.filter(c => c.operation === kind),
    async tick() {
      const timer = timers.shift();
      assert.equal(timer?.ms, 2000);
      timer.run();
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
  p.type('.compose textarea', 'Keep this draft');
  await p.start();
  await p.tick();
  const link = p.get('.provider-login');
  assert.equal(link.href, url);
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(link.referrerPolicy, 'no-referrer');
  assert.equal(p.get('.provider-destination strong').textContent, device.name);
  const input = p.get('.provider-response input');
  assert.equal(input.type, 'password');
  assert.equal(input.autocomplete, 'off');
  const value = endpoint + '?code=synthetic&state=expected';
  p.type('.provider-response input', value);
  await p.tick();
  assert.equal(p.get('.provider-response input'), input);
  assert.equal(input.value, value);
  const send = p.get('.provider-submit');
  send.click();
  send.click();
  assert.equal(input.value, '');
  await delivered.promise;
  await p.flush();
  assert.deepEqual(received, ['/callback?code=synthetic&state=expected']);
  assert.deepEqual(p.sent('respond'), [{ operation: 'respond', operationId: p.sent('run')[0].operationId, value }]);
  assert.equal(p.sent('run').length, 1);
  assert.match(p.get('.provider-status').textContent, /Signed in/);
  assert.equal(p.get('.provider-response'), null);
  assert.ok(p.calls.filter(c => c.channel === channel).every(c => c.deviceId === device.deviceId));
  assert.equal(p.window.localStorage.length + p.window.sessionStorage.length, 0);
  assert.doesNotMatch(JSON.stringify([p.urls, p.window.__cindyRpc, p.window.__cindyErrors, p.get('main').textContent]),
    /synthetic|private confirmation|state=expected/);
  await p.click('.provider-button');
  assert.equal(p.get('.compose textarea').value, 'Keep this draft');
});

test('provider pages expose only sign-in actions and new accounts are created only after an explicit click', async t => {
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
  await p.click('.provider-button');
  assert.deepEqual(p.sent('list').map(c => c.offset), [0, 4]);
  assert.deepEqual(p.all('.provider-start').map(b => b.textContent), ['Add and sign in', 'Reconnect']);
  assert.equal(p.sent('run').length, 0);
  p.all('.provider-start')[1].click();
  await p.flush();
  assert.equal(p.sent('run')[0].actionId, existing.actions[0].id);
  assert.deepEqual(p.sent('run')[0].values, {});
  const stale = p.get('.provider-submit');
  p.type('.provider-response input', answer);
  await p.click('.provider-cancel');
  assert.equal(p.sent('cancel')[0].operationId, p.sent('run')[0].operationId);
  stale.click();
  await p.flush();
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.get('.provider-login'), null);
  assert.match(p.get('.provider-status').textContent, /cancelled/);
});

test('a device code is completed by the selected computer without sending a callback', async t => {
  const p = await setup(t, {
    prompt: { kind: 'device', url: 'https://device.example.invalid/login', userCode: 'DEMO-ONLY', expiresAt: later() },
    manage: c => c.operation === 'status' ? reply(c, 'succeeded') : undefined,
  });
  await p.start();
  assert.equal(p.get('.provider-code code').textContent, 'DEMO-ONLY');
  assert.equal(p.get('.provider-response'), null);
  await p.tick();
  assert.match(p.get('.provider-status').textContent, /Signed in/);
  assert.equal(p.sent('list').length, 2);
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.get('.provider-code'), null);
  assert.equal(p.timers.length, 0);
});

test('browser sign-in checks the existing request on return without requesting a callback', async t => {
  const p = await setup(t, {
    prompt: { kind: 'browser', url: 'https://sign-in.example.invalid/login', expiresAt: later() },
    manage: c => c.operation === 'status' ? reply(c, 'succeeded') : undefined,
  });
  const doc = p.window.document;
  const visibility = async state => {
    Object.defineProperty(doc, 'visibilityState', { configurable: true, value: state });
    doc.dispatchEvent(new p.window.Event('visibilitychange'));
    await p.flush();
  };
  await p.start();
  assert.equal(p.get('.provider-login').hostname, 'sign-in.example.invalid');
  assert.equal(p.get('.provider-response'), null);
  await visibility('hidden');
  assert.equal(p.sent('status').length, 0);
  await visibility('visible');
  assert.equal(p.sent('status').length, 1);
  assert.equal(p.sent('status')[0].operationId, p.sent('run')[0].operationId);
  assert.equal(p.sent('respond').length, 0);
  assert.match(p.get('.provider-status').textContent, /Signed in/);
});

test('a list refresh failure cannot erase the sign-in receipt or retrigger login', async t => {
  let lists = 0;
  const p = await setup(t, { reject: c => c.operation === 'list' && ++lists === 2 ? 'MANAGEMENT_FAILED' : undefined });
  await p.start();
  p.type('.provider-response input', answer);
  await p.click('.provider-submit');
  assert.match(p.get('.provider-status').textContent, /Signed in/);
  assert.match(p.get('.provider-panel .notice').textContent, /reload providers/);
  assert.equal(p.get('.provider-cancel').hidden, true);
  await p.click('.provider-panel header button:last-child');
  assert.ok(p.get('.provider-start'));
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 1);
});

test('an explicitly rejected callback may be corrected without automatically resending it', async t => {
  const p = await setup(t, {
    reject: c => c.operation === 'respond' && c.value !== answer ? 'MANAGEMENT_AUTH_CALLBACK_INVALID' : undefined,
  });
  await p.start();
  p.type('.provider-response input', answer.replace('synthetic', 'rejected'));
  await p.click('.provider-submit');
  assert.match(p.get('.provider-panel .notice').textContent, /does not match/);
  assert.equal(p.get('.provider-response input').value, '');
  assert.equal(p.get('.provider-submit').disabled, true);
  assert.equal(p.sent('respond').length, 1);
  p.type('.provider-response input', answer);
  await p.click('.provider-submit');
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 2);
  assert.equal(p.sent('respond')[1].operationId, p.sent('run')[0].operationId);
  assert.match(p.get('.provider-status').textContent, /Signed in/);
});

test('a wrong target, ambiguous state, token or fragment cannot leave the browser', async t => {
  const p = await setup(t);
  await p.start();
  for (const invalid of [
    answer.replace('1455', '1456'), answer.replace('127.0.0.1', 'example.invalid'), answer.replace('auth/', ''),
    answer.replace('expected', 'wrong'), answer + '&state=expected', answer + '#private',
    answer + '&access_token=private', answer + '&code=duplicate', answer + '&error=ambiguous', 'not-a-callback',
  ]) {
    p.type('.provider-response input', invalid);
    await p.click('.provider-submit');
    assert.equal(p.get('.provider-response input').value, '');
    assert.match(p.get('.provider-panel .notice').textContent, /does not match/);
  }
  assert.equal(p.sent('respond').length, 0);
  p.type('.provider-response input', answer);
  await p.click('.provider-submit');
  assert.equal(p.sent('respond').length, 1);
});

test('the official CLI code form checks the original state before forwarding the complete code', async t => {
  const p = await setup(t, { prompt: { ...prompt(), url: login('https://sign-in.example.invalid/finish') } });
  await p.start();
  p.type('.provider-response input', 'synthetic#incorrect');
  await p.click('.provider-submit');
  assert.equal(p.sent('respond').length, 0);
  p.type('.provider-response input', 'synthetic#expected');
  await p.click('.provider-submit');
  assert.equal(p.sent('respond')[0].value, 'synthetic#expected');
});

test('an operation cannot follow a device switch while a callback is being checked', async t => {
  const verification = Promise.withResolvers();
  let delay = false;
  const p = await setup(t, { open: () => delay ? verification.promise : scope });
  await p.start();
  delay = true;
  p.type('.provider-response input', answer);
  await p.click('.provider-submit');
  await p.click('.switch');
  await p.click('.device-row:nth-child(2)');
  verification.resolve(scope);
  await p.flush();
  assert.equal(p.get('.identity').textContent, 'Remote B');
  assert.equal(p.sent('respond').length, 0);
  assert.equal(p.get('.provider-login'), null);
  assert.ok(p.calls.filter(c => c.channel === channel).every(c => c.deviceId === device.deviceId));
});

test('a renewed runtime or changed remote account invalidates a pending sign-in', async t => {
  for (const change of [{ runtimeId: 'successor' }, { ownerGeneration: 92 }]) {
    let active = scope;
    const p = await setup(t, { open: () => active });
    await p.start();
    active = { ...scope, ...change };
    p.type('.provider-response input', answer);
    await p.click('.provider-submit');
    assert.equal(p.sent('respond').length, 0);
    assert.equal(p.get('.provider-response'), null);
    assert.match(p.get('.provider-panel .notice').textContent, /restarted or changed/);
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
    p.type('.provider-response input', answer);
    await p.click('.provider-submit');
    assert.equal(p.sent('respond').length, 0);
    if (mode === 'changed') assert.match(p.get('.provider-login').href, /state=new/);
    else assert.equal(p.get('.provider-login'), null);
  }
});

test('unsupported computers and malformed or non-HTTPS prompts expose no sign-in link', async t => {
  for (const reply of [{ ...scope, managementV1: false }, { ...scope, runtimeKind: 'host' }]) {
    const p = await setup(t, { open: () => reply });
    await p.click('.provider-button');
    assert.equal(p.sent('list').length, 0);
    assert.match(p.get('.provider-panel .notice').textContent, /does not support/);
  }
  for (const url of ['javascript:void(0)', 'http://example.invalid/', 'https://user@example.invalid/',
    login('http://example.invalid:8080/callback'), login() + '&state=other']) {
    const p = await setup(t, { prompt: { ...prompt(), url } });
    await p.start();
    assert.equal(p.get('.provider-login'), null);
    assert.equal(p.get('.provider-response input'), null);
    assert.ok(p.get('.provider-panel .notice').textContent);
  }
});

test('after a lost response the browser checks the same operation instead of repeating the callback', async t => {
  let accepted = false;
  const p = await setup(t, { manage(command) {
    if (command.operation === 'respond') {
      accepted = true;
      throw new TypeError('connection lost');
    }
    if (accepted && command.operation === 'status') return reply(command, 'succeeded');
  } });
  await p.start();
  const input = p.get('.provider-response input');
  p.type('.provider-response input', answer);
  await p.click('.provider-submit');
  assert.equal(p.get('.recovery').hidden, false);
  assert.equal(input.value, '');
  assert.equal(p.get('.provider-login'), null);
  await p.click('.recovery button');
  assert.equal(p.get('.recovery').hidden, true);
  assert.equal(p.get('.provider-panel').hidden, false);
  assert.match(p.get('.provider-status').textContent, /Signed in/);
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 1);
  assert.equal(p.sent('status').at(-1).operationId, p.sent('run')[0].operationId);
});

test('disconnect removes unsubmitted sensitive input, resumes only the live prompt, and never auto-submits', async t => {
  const p = await setup(t);
  await p.start();
  const input = p.get('.provider-response input');
  const link = p.get('.provider-login');
  p.type('.provider-response input', answer);
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  await p.flush();
  assert.equal(input.value, '');
  assert.equal(link.hasAttribute('href'), false);
  assert.equal(p.get('.provider-login'), null);
  await p.click('.recovery button');
  assert.equal(p.get('.provider-response input').value, '');
  assert.equal(p.get('.provider-login').href, login());
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.sent('respond').length, 0);
  p.update('device-link:access-revoked', { deviceId: device.deviceId });
  await p.flush();
  assert.equal(p.get('.provider-panel'), null);
});

test('the browser only polls a visible sign-in and does not retain its callback while away', async t => {
  const p = await setup(t);
  await p.start();
  const input = p.get('.provider-response input');
  p.type('.provider-response input', answer);
  await p.click('.provider-button');
  assert.equal(input.value, '');
  await p.tick();
  assert.equal(p.sent('status').length, 0);
  await p.click('.provider-button');
  assert.equal(p.sent('status').length, 1);
  assert.equal(p.sent('run').length, 1);
  assert.equal(p.get('.provider-response input').value, '');
  assert.equal(p.sent('respond').length, 0);
});
