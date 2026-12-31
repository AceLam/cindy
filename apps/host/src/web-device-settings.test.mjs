import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AI_VIRTUAL_DISPLAY_CHANNEL as display, DEVICE_REMOTE_SETTINGS_CHANNEL as channel } from '@cindy/device-link';
import { settingsWebCommandSchema } from '../../desktop/src/shared/settingsWeb.ts';
import { renderer } from './test-support/web-device-renderer.mjs';
import { device } from './test-support/web-device-page.mjs';
import { invokeWebDevice } from './web-device-invoke.ts';

const linux = { linuxCloseBehavior: 'quit' };
const notices = {
  notificationsEnabled: true, feishuNotificationsEnabled: false,
  swallowActivationClick: false, networkDebugEnabled: false,
};
const tools = { browser: true, wechat: true, slack: false, feishu_bot: false, ssh: false, docs: true, collab: true };
function initial(domain, value, extra = {}) {
  return {
    status: 'ready', domain, operationId: randomUUID(), revision: 'r1',
    customizedKeys: [], isCustomized: false, defaults: value, value, ...extra,
  };
}

async function settings(t, options = {}) {
  const state = options.state ?? initial('linuxWindow', linux);
  const scope = {
    version: 1, runtimeId: 'remote-instance', ownerGeneration: 91, domains: [state.domain],
    managementV1: false, runtimeKind: 'desktop',
  };
  const commands = [];
  const p = renderer(t, { respond(body) {
    if (body.channel !== channel) return options.extra?.(body);
    assert.equal(body.deviceId, device.deviceId);
    return invokeWebDevice(body, async (name, args) => {
      assert.equal(name, channel);
      if (args[0].op === 'open') return { ok: true, result: scope };
      const command = settingsWebCommandSchema.parse(args[0].command);
      commands.push(command);
      const custom = await options.onCommand?.(command, state);
      if (custom) return { ok: true, result: custom };
      if (command.kind === 'read') return { ok: true, result: { ok: true, settings: state } };
      assert.equal(command.kind, 'update');
      const { set, clear, domain, operationId, expectedRevision } = command.change;
      assert.equal(domain, state.domain);
      assert.equal(operationId, state.operationId);
      assert.equal(expectedRevision, state.revision);
      assert.equal(command.change.workspaceId, state.workspaceId);
      state.value = { ...state.value, ...set };
      for (const key of clear) state.value[key] = state.defaults[key];
      state.customizedKeys = Object.keys(set);
      state.isCustomized = !!state.customizedKeys.length;
      state.revision += '-next';
      state.operationId = randomUUID();
      return { ok: true, result: { ok: true, receipt: {
        domain, operationId, status: 'saved', application: 'applied', saved: true, revision: state.revision,
      } } };
    }, () => {});
  } });
  await p.flush();
  await p.session.select(device.deviceId);
  const client = p.ui.settings();
  return { ...p, commands, state, scope, client, settings: client.webPreferences };
}

function typeInput(p, element, value) {
  const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value');
  p.ui.flush(() => {
    own.set.call(element, value);
    element.dispatchEvent(new p.window.Event('input', { bubbles: true }));
  });
}

test('the Linux virtual display component only acts on the chosen computer and validates its answers', async t => {
  const commands = [];
  const info = {
    displayId: 'screen-a', backend: 'linux-xvfb', label: 'Agent', createdAt: 100,
    geometry: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 }, x11Display: ':99',
  };
  const status = {
    supported: true, active: false, display: null, platform: 'linux', backend: info.backend,
    capabilities: { create: true, routeWindow: false, routeBrowser: true, remoteDesktopView: true, nonFocusStealing: true },
  };
  const p = await settings(t, { extra(body) {
    if (body.channel !== display) return;
    assert.equal(body.deviceId, device.deviceId);
    const [request] = body.args;
    commands.push(request);
    const { op } = request;
    if (op === 'status') return { op, ok: true, status };
    if (op === 'create') return { op, ok: true, created: true, status: { ...status, active: true, display: info } };
    if (op === 'route-window') return { op, ok: true,
      result: { target: 'browser', moved: false, focusPreserved: true, displayId: info.displayId, x11Display: ':99' } };
    if (op === 'destroy') return { op, ok: true, status, destroyed: true };
    throw new Error('Unexpected display command');
  } });
  p.ui.preferences(p.client, 'remoteControl');
  await p.flush();
  assert.deepEqual(commands, [{ op: 'status' }]);
  await p.press('aiVirtualDisplay.start');
  await p.press('aiVirtualDisplay.routeBrowser');
  await p.press('aiVirtualDisplay.stop');
  assert.deepEqual(commands, [
    { op: 'status' }, { op: 'create' }, { op: 'route-window', target: 'browser' }, { op: 'destroy' },
  ]);
  assert.ok(p.button('aiVirtualDisplay.start'));
  status.display = { ...info, geometry: null };
  await assert.rejects(p.api.aiVirtualDisplay.status(), /VIRTUAL_DISPLAY_UNAVAILABLE/);
  await assert.rejects(p.api.deviceLink.invoke('another-device', display, [{ op: 'create' }]), /PERMISSION_DENIED/);
});

test('the original Telegram device row uses the selected bot ID when going offline', async t => {
  const updates = [];
  const p = await settings(t, { extra(body) {
    if (!body.channel?.startsWith('device-link:telegram:')) return;
    assert.equal(body.deviceId, device.deviceId);
    if (body.channel === 'device-link:telegram:set-online') updates.push(body.args[0]);
    return { kind: updates.length ? 'offline' : 'connected', appId: '1234567', reason: null, code: null };
  } });
  p.ui.preferences(p.client, 'messaging');
  await p.flush();
  assert.ok(p.button('settings.telegramBot.remoteDevices.takeOffline'), p.get('body').textContent);
  assert.deepEqual(updates, []);
  await p.press('settings.telegramBot.remoteDevices.takeOffline');
  assert.deepEqual(updates, [{ online: false, expectedAppId: '1234567' }]);
  assert.equal(p.button('settings.telegramBot.remoteDevices.takeOffline'), undefined);
});

test('the dictionary reads back the new word and normalized aliases from the connected desktop', async t => {
  let entries = [];
  const writes = [];
  const p = await settings(t, { extra(body) {
    if (body.channel === 'device-link:voice:dictionary:get') return { ok: true, entries };
    if (body.channel !== 'device-link:voice:dictionary:mutate') return;
    assert.equal(body.deviceId, device.deviceId);
    const [edit] = body.args;
    writes.push(edit);
    entries = [{ text: edit.text, aliases: edit.aliases.map(text => ({ text })) }];
    return { ok: true, snapshot: { ok: true, entries } };
  } });
  p.ui.preferences(p.client, 'dictionary');
  await p.flush();
  await p.press('dictionary.add');
  typeInput(p, p.get('input[aria-label$="termLabel"]'), 'Example');
  typeInput(p, p.get('textarea'), 'first alias\nfirst alias\nExample\nsecond alias');
  await p.press('dictionary.save');
  assert.deepEqual(writes, [{ action: 'add', text: 'Example', aliases: ['first alias', 'second alias'] }]);
  assert.match(p.get('body').textContent, /Example/);
  await p.press('dictionary.edit');
  typeInput(p, p.get('input[aria-label$="termLabel"]'), 'Changed');
  entries = [{ text: 'Example', aliases: [{ text: 'changed outside' }] }];
  await p.press('dictionary.save');
  assert.equal(writes.length, 1);
  assert.equal(p.get('input[aria-label$="termLabel"]').value, 'Changed');
  assert.equal(p.persistent.local.length, 0);
});

test('the usage panel takes quota, costs and token totals only from the selected desktop', async t => {
  const p = await settings(t, { extra(body) {
    if (body.channel !== 'device-link:usage-widget:snapshot:v1') return;
    assert.equal(body.deviceId, device.deviceId);
    return { ok: true, snapshot: {
      version: 1, localTokens7d: 32, moneySymbol: '$',
      usage: { scope: 'local', days: ['2026-12-01'], daily: [{ paid: 5, money: [5, 0, 0], tokens: [3, 4, 0] }] },
      sources: [{ name: 'Remote quota', value: '89%', unit: '', label: null, when: 'Tomorrow' }],
      providerBalances: [{ name: 'Sample', currency: 'USD', totalBalance: '25.89' }],
    } };
  } });
  p.ui.preferences(p.client, 'usage');
  await p.flush();
  const text = p.get('body').textContent;
  assert.match(text, /Remote quota/);
  assert.match(text, /89%/);
  assert.match(text, /25.89 USD/);
  assert.match(text, /7 \/ 7/);
  assert.ok(!p.urls.some(url => /usage|billing/.test(url)));
});

test('the original renderer follows remote theme, language, chat preferences, fonts and shortcuts in memory', async t => {
  const desktop = {
    themeFamilyId: 'cindy', theme: 'dark', locale: 'en', sidebarPinnedMode: 'card',
    sidebarMainMode: 'text', ghostPanelRestoreMode: 'bubble',
  };
  const font = { uiFamily: 'Inter', codeFamily: '', codeSize: 14, uiSize: 17, windowZoom: 1 };
  const chat = { composerSendShortcut: 'smart', webLinkOpenPreference: 'external', localLinkOpenPreference: 'sidebar',
    streamFadePreference: 'off', messageNavRailEnabled: true, promptRecommendationEnabled: false };
  const states = [initial('desktopGeneral', desktop), initial('appearance', font), initial('desktopChat', chat),
    initial('shortcuts', { entries: [] })];
  const updates = [];
  const p = await settings(t, { onCommand(command) {
    if (command.kind === 'readBatch') return { ok: true, remainingDomains: [],
      entries: states.map(settings => ({ domain: settings.domain, result: { ok: true, settings } })) };
  } });
  const stop = p.ui.followWebPresentation(p.session, (patch, current) => {
    assert.equal(current(), true);
    updates.push(patch);
  });
  await p.flush();
  assert.equal(updates[0]?.theme, 'dark');
  assert.equal(updates[0].sidebarPinned, 'card');
  assert.equal(updates[1].sendShortcut, 'smart');
  assert.equal(updates[1].promptRecommendations, false);
  assert.equal(p.api.appearanceSettings.getSync().uiSize, 17);
  assert.equal(p.api.appShortcuts.getState().platform, device.platform);
  assert.equal(p.window.localStorage.getItem('language'), 'en');
  assert.equal(p.persistent.local.length, 0);
  p.window.document.dispatchEvent(new p.window.Event('visibilitychange'));
  await p.flush();
  assert.equal(updates.length, 2);
  states[0].revision = 'later';
  states[0].value = { ...desktop, theme: 'light' };
  p.window.document.dispatchEvent(new p.window.Event('visibilitychange'));
  await p.flush();
  assert.equal(updates[2].theme, 'light');
  stop();
  assert.ok(p.commands.every(c => c.kind === 'readBatch'));
});

test('an original React switch saves only the changed field and reads back the selected computer', async t => {
  const p = await settings(t, { state: initial('desktopNotifications', notices) });
  p.ui.preferences(p.client);
  await p.flush();
  const toggle = p.get('[role="switch"][aria-label="settings.notifications.sessionDoneLabel"]');
  assert.ok(toggle, p.window.document.body.textContent);
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  p.ui.flush(() => toggle.click());
  assert.deepEqual(p.commands.map(c => c.kind), ['read']);
  await p.press('common.save');
  assert.deepEqual(p.commands.map(c => c.kind), ['read', 'update', 'read']);
  assert.deepEqual(p.commands[1].change.set, { notificationsEnabled: false });
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(p.button('common.save'), undefined);
  assert.equal(p.persistent.local.length + p.persistent.session.length, 0);
  assert.ok(!p.urls.some(path => path.startsWith('/api/') && !['/api/auth/state', '/api/web-device-link'].includes(path)));
});

test('switching back to the tab protects a draft until it is saved or discarded and reread', async t => {
  const p = await settings(t, { state: initial('desktopNotifications', notices) });
  p.ui.preferences(p.client);
  await p.flush();
  const toggle = () => p.get('[role="switch"][aria-label="settings.notifications.sessionDoneLabel"]');
  p.ui.flush(() => toggle().click());
  assert.equal(p.ui.drafts.has('web:desktopNotifications'), true);
  p.ui.preferences(p.client, 'general', 1);
  await p.flush();
  assert.equal(toggle().getAttribute('aria-checked'), 'false');
  assert.deepEqual(p.commands.map(c => c.kind), ['read']);
  await p.press('cloudSettings.discard');
  assert.equal(toggle().getAttribute('aria-checked'), 'true');
  assert.deepEqual(p.commands.map(c => c.kind), ['read', 'read']);
  assert.equal(p.ui.drafts.size, 0);
});

test('extra Linux settings use the advertised desktop revision and cannot be saved twice', async t => {
  const p = await settings(t);
  const read = await p.settings.read('linuxWindow');
  const start = p.settings.save(read, { linuxCloseBehavior: 'minimize' });
  await assert.rejects(p.settings.save(read, { linuxCloseBehavior: 'minimize' }), /NOT_READY/);
  const result = await start;
  assert.equal(result.state.value.linuxCloseBehavior, 'minimize');
  assert.notEqual(result.state.operationId, read.operationId);
  const reset = await p.settings.save(result.state, {}, ['linuxCloseBehavior']);
  assert.equal(reset.state.value.linuxCloseBehavior, 'quit');
  await assert.rejects(p.settings.save(reset.state, { linuxCloseBehavior: 'invalid' }));
  assert.deepEqual(p.commands.map(c => c.kind), ['read', 'update', 'read', 'update', 'read']);
});

test('only the original opaque workspace can receive an update or supply the readback', async t => {
  const id = 'a'.repeat(43);
  const p = await settings(t, { state: initial('workspaceTools', tools, { workspaceId: id, workspaceLabel: 'Project' }) });
  const read = await p.settings.read('workspaceTools', id);
  await p.settings.save(read, { browser: false });
  assert.deepEqual(p.commands.map(c => c.workspaceId ?? c.change?.workspaceId), [id, id, id]);
  await assert.rejects(p.settings.read('workspaceTools', 'b'.repeat(43)), /SCOPE_CHANGED/);
});

test('changed owner, changed runtime, unadvertised domains and a closed client cannot receive edits', async t => {
  const p = await settings(t);
  assert.equal(await p.settings.read('desktopGeneral'), null);
  const read = await p.settings.read('linuxWindow');
  for (const change of [{ ownerGeneration: 99 }, { runtimeId: 'new' }, { runtimeKind: 'host' }]) {
    const saved = { ...p.scope };
    Object.assign(p.scope, change);
    await assert.rejects(p.settings.save(read, { linuxCloseBehavior: 'minimize' }), /SCOPE_CHANGED/);
    Object.assign(p.scope, saved);
  }
  p.client.close();
  await assert.rejects(p.settings.save(read, { linuxCloseBehavior: 'minimize' }), /SCOPE_CHANGED/);
  assert.deepEqual(p.commands.map(c => c.kind), ['read']);
});

test('desktop conflicts, unrelated receipts and mismatching revisions never report a save', async t => {
  for (const [failure, code] of [['conflict', /CONFLICT/], ['foreign', /UNCONFIRMED/], ['revision', /CHANGED/]]) {
    const p = await settings(t, { onCommand(command, state) {
      if (command.kind !== 'update') return;
      if (failure === 'conflict') return { ok: false, code: 'CONFLICT' };
      return { ok: true, receipt: {
        status: 'saved', saved: true, application: 'applied', revision: 'r2', domain: state.domain,
        operationId: failure === 'foreign' ? randomUUID() : state.operationId,
      } };
    } });
    const read = await p.settings.read('linuxWindow');
    await assert.rejects(p.settings.save(read, { linuxCloseBehavior: 'minimize' }), code);
    assert.equal(p.commands.filter(c => c.kind === 'update').length, 1);
  }
});

test('an interrupted settings write checks its receipt without repeating the update', async t => {
  const p = await settings(t, { onCommand(command, state) {
    if (command.kind === 'update') {
      state.revision = 'r2';
      state.operationId = randomUUID();
      state.value = { ...state.value, ...command.change.set };
      throw new Error('answer lost');
    }
    if (command.kind === 'receipt') return { ok: true, receipt: {
      status: 'saved', saved: true, application: 'applied', operationId: command.operationId,
      domain: state.domain, revision: state.revision,
    } };
  } });
  const read = await p.settings.read('linuxWindow');
  const result = await p.settings.save(read, { linuxCloseBehavior: 'minimize' });
  assert.equal(result.state.value.linuxCloseBehavior, 'minimize');
  assert.equal(p.commands[2].operationId, read.operationId);
  assert.deepEqual(p.commands.map(c => c.kind), ['read', 'update', 'receipt', 'read']);
});
