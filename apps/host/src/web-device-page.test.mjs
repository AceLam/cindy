import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, stamp, device, task, taskRow, file } from './test-support/web-device-page.mjs';
import { renderer } from './test-support/web-device-renderer.mjs';

const id = device.deviceId;
const opened = p => p.calls.filter(c => c.method === 'device-link:open-link');
const invoke = (p, channel, args = []) => p.api.deviceLink.invoke(id, channel, args);
const phase = p => p.session.getSnapshot().phase;

async function connected(t, options = {}) {
  const p = renderer(t, options);
  await p.flush();
  await p.session.select(id);
  await p.flush();
  assert.equal(phase(p), 'connected');
  return p;
}

test('the React picker offers only other computers and binds calls and tabs to the selection', async t => {
  const p = renderer(t);
  await p.flush();
  p.ui.gate();
  await p.flush();
  assert.equal(p.get('.workspace'), null);
  assert.equal(p.all('section strong').length, 3);
  assert.equal(p.button('Offline').disabled, true);
  assert.equal(p.button('Local Host'), undefined);
  assert.equal(p.calls.some(body => body.channel), false);
  await assert.rejects(invoke(p, 'local-db:messages:list', [task.id]), /PERMISSION_DENIED/);
  await p.press('Remote A');
  assert.equal(phase(p), 'connected');
  assert.equal(opened(p).length, 1);
  assert.equal(p.api.platform, device.platform);
  assert.equal(p.api.firstServiceConnection, false);
  assert.equal(p.api.appDisplayVersion, device.appVersion);
  assert.equal((await p.api.remoteOutbox.list()).length, 0);
  assert.deepEqual(Array.from((await p.api.deviceLink.listDevices()).devices, d => d.deviceId), [id]);
  assert.equal((await invoke(p, 'local-db:messages:list', [task.id]))[0].content, taskRow.content);
  await invoke(p, 'maker:input:enqueue', [task.id, { text: 'A remote question', createOpts: {} }]);
  const [sessionId, input] = p.calls.find(call => call.channel === 'maker:input:enqueue').args;
  assert.equal(sessionId, task.id);
  assert.equal(input.text, 'A remote question');
  assert.equal(input.createOpts.resumeSessionId, task.sdkSessionId);
  assert.equal(input.createOpts.agentKind, 'claude-code');
  assert.equal(input.createOpts.workingDir, task.workingDir);
  assert.ok(p.calls.filter(c => c.channel).every(c => c.deviceId === id));
  assert.deepEqual([...new Set(p.urls.filter(path => !path.startsWith('/events')))].sort(),
    ['/api/auth/state', '/api/web-device-link']);
  assert.equal(p.tabs.length, 0);
  await p.api.openDeviceTerminal({ deviceId: id, name: device.name });
  await p.api.openRemoteDesktop({ deviceId: id, name: device.name });
  assert.match(p.tabs[0], /deviceTerminal=1/);
  assert.match(p.tabs[1], /remoteDesktopViewer=1/);
  assert.doesNotMatch(p.tabs.join(' '), /account|device-a|Remote.A/);
  assert.equal(p.window.sessionStorage.length, 0);
});

test('an already loaded original sidebar can only select and display sessions from the connected peer', async t => {
  const p = await connected(t);
  const store = p.ui.machineStore;
  const bound = store.getSelectedMachineId();
  assert.deepEqual([...bound], [id]);
  store.setSelectedMachineIdTransient('all');
  store.setSelectedMachineIdTransient(['local', 'device-b']);
  assert.equal(store.getSelectedMachineId(), bound);
  assert.equal(store.normalizeSelectedMachineId('all', []), bound);
  const selected = { ...task, deviceLinkDeviceId: id };
  const other = { ...task, deviceLinkDeviceId: 'device-b' };
  const visible = store.selectVisibleSessions([task], [selected, other], 'all');
  assert.equal(visible.length, 1);
  assert.equal(visible[0].deviceLinkDeviceId, id);
});

test('a long-running device tab bounds diagnostic history and omits private data', async t => {
  const p = await connected(t);
  for (let i = 0; i < 250; i++) await p.api.logToMain('error', 'private-scope', 'private draft');
  const { __cindyCalls: calls, __cindyErrors: errors } = p.window;
  assert.equal(calls.length, 200);
  assert.equal(errors.length, 200);
  assert.doesNotMatch(JSON.stringify([calls, errors, p.window.__cindyRpcFailures]), /private/);
});

test('an unselected or local target cannot read, write, open a viewer or change subscriptions', async t => {
  const p = await connected(t);
  const calls = p.calls.length;
  const other = 'device-b';
  await assert.rejects(p.api.deviceLink.invoke(other, 'local-db:sessions:list', []), /PERMISSION_DENIED/);
  await assert.rejects(p.api.deviceLink.subscribe(other, ['sessions']), /PERMISSION_DENIED/);
  await assert.rejects(p.api.deviceLink.confirmSkillMutation(other, 'operation'), /PERMISSION_DENIED/);
  await assert.rejects(p.api.openDeviceTerminal({ deviceId: other }), /PERMISSION_DENIED/);
  await assert.rejects(p.api.openRemoteDesktop({ deviceId: other }), /PERMISSION_DENIED/);
  await assert.rejects(p.api.deviceLink.openLink(other));
  await assert.rejects(p.api.maker.send(task.id, 'local'));
  await assert.rejects(p.api.modelGroups.set({ routes: [] }));
  assert.equal((await p.api.localDb.sessions.list()).length, 0);
  assert.equal(await p.api.localDb.sessions.get(task.id), null);
  assert.equal(p.session.select(other), undefined);
  assert.equal(p.calls.length, calls);
  assert.equal(p.tabs.length, 0);
  assert.equal(p.urls.filter(u => u.startsWith('/api/') && !['/api/auth/state', '/api/web-device-link'].includes(u)).length, 0);
});

test('pending creations and messages use only the live tab and are forgotten when leaving it', async t => {
  const p = await connected(t);
  const queue = p.api.remoteOutbox;
  const creation = { kind: 'creation', deviceId: id, sessionId: 'new-session', clientId: 'first',
    localSeq: 1, firstMessage: { content: 'only while open' } };
  await queue.upsert(creation);
  await queue.upsert({ ...creation, kind: 'message', localSeq: 2, queued: creation.firstMessage });
  creation.firstMessage.content = 'changed';
  const first = await queue.list();
  assert.equal(first[0].firstMessage.content, 'only while open');
  first[0].firstMessage.content = 'also changed';
  assert.equal((await queue.list())[0].firstMessage.content, 'only while open');
  assert.equal(await queue.remove(creation), true);
  assert.equal((await queue.list())[0].kind, 'message');
  assert.equal(await queue.removeSession('new-session'), 1);
  await assert.rejects(queue.upsert({ ...creation, deviceId: 'device-b' }), /INVALID_PARAMS/);
  await queue.upsert(creation);
  assert.equal(p.persistent.local.length + p.persistent.session.length, 0);
  assert.ok(!JSON.stringify(p.calls).includes('only while open'));
  p.session.leave();
  assert.equal((await queue.list()).length, 0);
  await assert.rejects(queue.upsert(creation), /INVALID_PARAMS/);
});

test('the desktop status controls use only the selected peer and respect its power capabilities', async t => {
  const power = 'device-link:wol:wake:v1';
  const update = 'device-link:peer-app-update:v1';
  let allowed = true;
  const p = await connected(t, { respond(body) {
    if (body.channel === power) {
      const request = body.args[0];
      if (request.op === 'probe') return { version: 1, selfSubnets: [], wakeableTargets: [],
        remotePowerEnabled: allowed, supportedPowerActions: ['sleep'] };
      return { version: 1, action: request.action, accepted: true, scheduledAt: 42 };
    }
    if (body.channel === update) return { version: 1, state: 'available', currentVersion: '1.0.0', targetVersion: '1.1.0' };
  } });
  const status = await p.api.deviceLink.getWolStatus();
  assert.deepEqual([...status.remotePowerActionsByDeviceId[id]], ['sleep']);
  await assert.rejects(p.api.deviceLink.remotePowerDevice('device-b', 'sleep'), /PERMISSION_DENIED/);
  assert.equal((await p.api.deviceLink.remotePowerDevice(id, 'shutdown')).ok, false);
  assert.equal((await p.api.deviceLink.remotePowerDevice(id, 'sleep')).ok, true);
  allowed = false;
  assert.equal((await p.api.deviceLink.remotePowerDevice(id, 'sleep')).ok, false);
  assert.equal(p.calls.filter(c => c.channel === power && c.args[0].op === 'power').length, 1);
  const query = { type: 'peer-app-update', deviceId: id, request: { action: 'status' } };
  assert.equal((await p.api.selfHostedRelay.command(query)).peerUpdate.result.state, 'available');
  assert.equal((await p.api.selfHostedRelay.command({ ...query, type: 'self-app-update' })).ok, false);
  await assert.rejects(p.api.selfHostedRelay.command({ ...query, deviceId: 'device-b' }), /PERMISSION_DENIED/);
  assert.equal(p.calls.filter(c => c.channel === update).length, 1);
  assert.ok(p.calls.filter(c => c.channel).every(c => c.deviceId === id));
});

test('routes for tasks, schedules, files, settings and companions always name the selected desktop', async t => {
  const { ui } = await connected(t);
  for (const path of ['/cc-agent/task-a', '/cc-agent/files/task-a', '/cc-agent/orca/task-a', '/cc-agent/scheduled']) {
    assert.equal(ui.route(path, '?device=other&project=p', id), path + '?device=device-a&project=p');
    assert.equal(ui.route(path, '?device=device-a', id), null);
  }
  for (const path of ['/settings', '/device-settings', '/cloud-settings'])
    assert.equal(ui.route(path, '?deviceId=other&tab=providers', id), '/device-settings?deviceId=device-a&tab=providers');
  assert.equal(ui.route('/bots/buddy/history/task-a', '', id), '/bots/remote/device-a/buddy/history/task-a');
  assert.equal(ui.route('/bots/buddy/direct/thread', '', id), '/bots/buddy/direct/thread?deviceId=device-a');
  assert.equal(ui.route('/bots/remote/other/buddy', '', id), '/bots');
  assert.equal(ui.route('/cc-agent/new', '', id), null);
});

test('events, late answers and the authenticated owner cannot cross device or account boundaries', async t => {
  const delayed = Promise.withResolvers();
  const p = await connected(t, { respond(body) {
    if (body.channel === 'local-db:messages:list') return delayed.promise;
  } });
  const events = [];
  p.api.deviceLink.onRemotePush(event => events.push(event.deviceId));
  const live = { deviceId: id, channel: 'maker:event', payload: { sessionId: task.id } };
  p.update('device-link:remote-push', live);
  p.update('device-link:remote-push', { ...live, deviceId: 'device-b' });
  p.update('device-link:remote-push', live, { ...stamp, ownerGeneration: 1 });
  p.update('device-link:access-revoked', { deviceId: 'device-b' });
  await p.flush();
  assert.deepEqual(events, [id]);
  const result = invoke(p, 'local-db:messages:list', [task.id]);
  await p.flush();
  p.emit({ seq: 1, type: 'auth_changed', authenticated: true, dataOwnerId: 'new', ownerGeneration: 8 });
  await p.flush();
  delayed.resolve([taskRow]);
  await assert.rejects(result);
  assert.equal(phase(p), 'closed');
  assert.equal(p.session.getSnapshot().device, null);
  assert.equal(p.session.select('device-b'), undefined);
});

test('new task defaults, first messages and goal controls belong to the chosen computer', async t => {
  const p = await connected(t);
  const defaults = await p.api.maker.getNewMakerDefaults();
  const [agentKind] = await p.api.maker.listAvailableAgents();
  const firstMessage = { clientId: p.window.crypto.randomUUID(), text: 'Create a project task', createOpts: { ...defaults, agentKind } };
  const value = { ...defaults, agentKind, id: p.window.crypto.randomUUID(), firstMessage };
  const reply = await invoke(p, 'maker:session:create-and-enqueue', [value]);
  assert.equal(reply.sessionId, value.id);
  const creates = p.calls.filter(call => call.channel === 'maker:session:create-and-enqueue');
  assert.equal(creates.length, 1);
  const [input] = creates[0].args;
  assert.equal(input.agentKind, 'codex');
  assert.equal(input.model, 'from-desktop');
  assert.equal(input.firstMessage.createOpts.model, input.model);
  assert.notEqual(input.firstMessage.clientId, input.id);
  assert.equal(input.firstMessage.text, 'Create a project task');
  await p.api.maker.setGoal({ sessionId: value.id, objective: 'Test' });
  await p.api.maker.updateGoal(value.id, { maxTurns: 5 });
  await p.api.maker.setPlanMode(value.id, true);
  assert.deepEqual(p.calls.find(c => c.channel === 'maker:goal:update').args, [{ sessionId: value.id, patch: { maxTurns: 5 } }]);
  assert.deepEqual(p.calls.find(c => c.channel === 'maker:set-plan-mode').args, [value.id, true]);
  assert.ok(p.calls.filter(c => c.channel).every(c => c.deviceId === id));
  assert.equal(p.calls.some(call => call.channel === 'maker:input:enqueue'), false);
});

test('the desktop’s latest configuration governs submission and archived tasks receive no writes', async t => {
  let remoteTask = task;
  const p = await connected(t, { respond(body) {
    if (body.channel === 'local-db:sessions:get') return remoteTask;
  } });
  const old = await invoke(p, 'local-db:sessions:get', [task.id]);
  remoteTask = { ...task, model: 'next', workingDir: '/remote/new', providerId: 'new' };
  const send = () => invoke(p, 'maker:input:enqueue', [old.id, { model: old.model, createOpts: { workingDir: old.workingDir } }]);
  await send();
  const input = p.calls.find(c => c.channel === 'maker:input:enqueue').args[1];
  assert.equal(input.model, remoteTask.model);
  assert.equal(input.createOpts.workingDir, remoteTask.workingDir);
  assert.equal(input.createOpts.providerId, 'new');
  remoteTask = { ...remoteTask, status: 'archived' };
  await assert.rejects(send(), /PRECONDITION_FAILED/);
  assert.equal(p.calls.filter(c => c.channel === 'maker:input:enqueue').length, 1);
});

test('file save rechecks contents, complete UTF-8 and target even after a network interruption', async t => {
  const p = await connected(t, { respond(body) {
    if (body.args?.[0]?.op === 'readFile') return { ok: true, data: disk };
  } });
  const original = { ...file, content: 'before', mtimeMs: 10, resolvedPath: '/remote/project/notes.txt' };
  let disk = original;
  const api = Object.fromEntries(['readFile', 'writeFile'].map(op =>
    [op, params => invoke(p, 'file-browser:remote-op', [{ op, ...params }])]));
  const request = { workdir: task.workingDir, relPath: file.relPath, content: 'after', expectedResolvedPath: original.resolvedPath };
  const save = () => p.ui.saveWebFile(api, id, request, original.content, () => true, 'changed');
  assert.equal((await save()).ok, true);
  const write = p.calls.find(c => c.args?.[0]?.op === 'writeFile');
  assert.equal(write.deviceId, id);
  assert.deepEqual(write.args[0], { op: 'writeFile', ...request, expectedResolvedPath: original.resolvedPath });
  p.update('device-link:peer-link-reset', { deviceId: id });
  await p.flush();
  assert.equal((await save()).ok, false);
  p.session.retry();
  await p.flush();
  for (const change of [{ content: 'concurrent' }, { truncated: true }, { notUtf8: true }, { resolvedPath: '/elsewhere' }]) {
    disk = { ...original, ...change };
    assert.equal((await save()).message, 'changed');
  }
  assert.equal(request.content, 'after');
  assert.equal(p.calls.filter(c => c.args?.[0]?.op === 'writeFile').length, 1);
});

test('message history remains paged, with no writes to persistent browser storage', async t => {
  const p = await connected(t, { respond(body) {
    if (body.channel === 'local-db:messages:list') return [{ ...taskRow, id: body.args[1].before ?? 'latest' }];
  } });
  const pageOf = before => invoke(p, 'local-db:messages:list', [task.id, { limit: 100, before }]);
  assert.equal((await pageOf())[0].id, 'latest');
  assert.equal((await pageOf('previous'))[0].id, 'previous');
  await p.api.deviceLink.mirrorCache.putMessages({ messages: [taskRow] });
  assert.equal((await p.api.deviceLink.mirrorCache.getMessages()).messages.length, 0);
  assert.equal(p.window.localStorage.length + p.window.sessionStorage.length, 0);
  assert.equal(p.calls.filter(c => c.channel === 'local-db:messages:list').length, 2);
});

test('an idle tab freezes the original React workspace, refreshes subscriptions and resumes the same task', async t => {
  const timers = [];
  const p = await connected(t, { timers });
  p.ui.status();
  p.window.history.replaceState(null, '', '/#/cc-agent/task-a?device=device-a');
  const draft = p.window.document.createElement('textarea');
  draft.value = 'Still drafting';
  p.get('#root').appendChild(draft);
  const reopened = [];
  p.api.deviceLink.onPeerLinkReopened(event => reopened.push(event.deviceId));
  await p.api.deviceLink.subscribe(id, ['session:task-a', 'session:removed']);
  await p.api.deviceLink.unsubscribe(id, ['session:removed', 'sessions']);
  p.update('device-link:peer-link-reset', { deviceId: 'device-b' });
  await p.flush();
  assert.equal(phase(p), 'connected');
  p.update('device-link:peer-link-reset', { deviceId: id });
  await p.flush();
  assert.equal(phase(p), 'reconnecting');
  assert.equal(p.get('#root').inert, true);
  assert.deepEqual(timers.map(timer => timer.ms), [1000]);
  await assert.rejects(invoke(p, 'maker:input:enqueue', [task.id, { text: draft.value }]));
  timers.shift().run();
  await p.flush();
  assert.equal(phase(p), 'connected');
  assert.equal(p.get('#root').inert, false);
  assert.deepEqual(reopened, [id]);
  assert.equal(p.window.location.hash, '#/cc-agent/task-a?device=device-a');
  assert.equal(p.get('textarea').value, 'Still drafting');
  assert.equal(opened(p).length, 2);
  assert.deepEqual(p.calls.filter(c => c.method === 'device-link:topic-subscribe').at(-1).topics,
    ['sessions', 'session:task-a']);
  assert.equal(p.calls.find(c => c.channel === 'local-db:sessions:list').args[2].fresh, true);
  assert.equal(p.calls.some(c => c.channel === 'maker:input:enqueue'), false);
});

test('a second interruption while refreshing keeps writes blocked and continues backing off', async t => {
  const timers = [];
  let interrupted = true;
  const p = await connected(t, { timers, respond(body) {
    if (interrupted && body.channel === 'local-db:sessions:list') throw new TypeError('lost');
  } });
  p.update('device-link:peer-link-reset', { deviceId: id });
  await p.flush();
  for (const delay of [1000, 2000, 4000]) {
    assert.deepEqual(timers.map(timer => timer.ms), [delay]);
    timers.shift().run();
    await p.flush();
    assert.equal(phase(p), 'reconnecting');
    await assert.rejects(invoke(p, 'maker:set-plan-mode', [task.id, true]));
  }
  interrupted = false;
  assert.deepEqual(timers.map(timer => timer.ms), [8000]);
  timers.shift().run();
  await p.flush();
  assert.equal(phase(p), 'connected');
  assert.equal(p.calls.some(c => c.channel === 'maker:set-plan-mode'), false);
  p.update('device-link:peer-link-reset', { deviceId: id });
  await p.flush();
  assert.deepEqual(timers.map(timer => timer.ms), [1000]);
});

test('a dropped browser stream uses a fresh id and never repeats a write without a receipt', async t => {
  const write = Promise.withResolvers();
  const p = await connected(t, { respond(body) {
    if (body.channel === 'maker:input:enqueue') return write.promise;
  } });
  const result = invoke(p, 'maker:input:enqueue', [task.id, { text: 'Question' }]);
  const rejected = assert.rejects(result);
  await p.flush();
  p.drop();
  await p.flush();
  assert.equal(phase(p), 'reconnecting');
  p.session.retry();
  await p.flush();
  write.resolve({ sessionId: task.id, turnInProgress: true });
  await rejected;
  await p.flush();
  assert.equal(opened(p).length, 2);
  assert.notEqual(opened(p)[0].streamId, opened(p)[1].streamId);
  assert.equal(p.calls.filter(c => c.channel === 'maker:input:enqueue').length, 1);
  assert.equal(p.session.getSnapshot().device.deviceId, id);
});

test('a device change invalidates in-flight reconnects even if the original peer returns', async t => {
  const delayed = Promise.withResolvers();
  let delay = false;
  const p = await connected(t, { respond(body) {
    if (delay && body.method === 'device-link:list-devices') return delayed.promise;
  } });
  p.update('device-link:peer-link-closed', { deviceId: id, closeEpoch: 1 });
  await p.flush();
  delay = true;
  p.session.retry();
  await p.flush();
  p.session.leave();
  delayed.resolve({ devices: [device] });
  await p.flush();
  assert.equal(phase(p), 'closed');
  assert.equal(p.session.getSnapshot().device, null);
  assert.deepEqual(opened(p).map(b => b.deviceId), ['device-a']);
  const next = renderer(t);
  await next.flush();
  await next.session.select('device-b');
  assert.equal(next.session.getSnapshot().device.name, 'Remote B');
  assert.deepEqual(opened(next).map(b => b.deviceId), ['device-b']);
});

test('offline retries back off, automatically recover the same device, and stop on revocation', async t => {
  const timers = [];
  let online = true;
  const p = await connected(t, { timers, respond(body) {
    if (body.method === 'device-link:list-devices') return { devices: [{ ...device, online }], accountDirectory: true };
  } });
  online = false;
  p.update('device-link:presence-changed', { ...device, online: false });
  await p.flush();
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    assert.deepEqual(timers.map(timer => timer.ms), [delay]);
    timers.shift().run();
    await p.flush();
    assert.equal(phase(p), 'reconnecting');
    assert.equal(p.session.getSnapshot().device.deviceId, id);
  }
  online = true;
  timers.shift().run();
  await p.flush();
  assert.equal(phase(p), 'connected');
  assert.equal(timers.length, 0);
  assert.equal(opened(p).length, 2);
  p.update('device-link:peer-link-closed', { deviceId: id, closeEpoch: 2 });
  await p.flush();
  const stale = timers.shift();
  p.update('device-link:access-revoked', { deviceId: id });
  await p.flush();
  stale.run();
  await p.flush();
  assert.equal(phase(p), 'closed');
  assert.equal(opened(p).length, 2);
});

const accounts = [
  { accountKey: 'acc-1', displayName: 'Primary', email: 'a@example.test', isCurrent: true },
  { accountKey: 'acc-2', displayName: 'Secondary', email: 'b@example.test', isCurrent: false },
];

test('the original React picker lets the user inspect saved accounts and switch before connecting', async t => {
  const p = renderer(t, { authRespond: () => ({ mutationAllowed: true, accounts }) });
  await p.flush();
  p.ui.gate();
  assert.equal(p.calls.some(row => row.url === '/api/auth/web-device-accounts'), false);
  await p.press('sidebar.accountSwitcher.title');
  assert.equal(p.button('Primary').disabled, true);
  assert.equal(p.button('Secondary').disabled, false);
  await p.press('Secondary');
  assert.deepEqual(p.calls.filter(row => row.url === '/api/auth/web-device-accounts').map(({ op, accountKey, interruptConfirmed }) =>
    ({ op, accountKey, interruptConfirmed })), [
      { op: 'list', accountKey: undefined, interruptConfirmed: undefined },
      { op: 'switch', accountKey: 'acc-2', interruptConfirmed: true },
    ]);
  assert.equal(p.button('Secondary'), undefined);
  assert.ok(p.button(device.name));
  assert.equal(opened(p).length, 0);
});

test('sign-out suppresses disconnect notices while the request is pending', async t => {
  const pendingLogout = Promise.withResolvers();
  const p = renderer(t, {
    user: { id: stamp.dataOwnerId, name: 'Alice Example', email: 'alice@example.test' },
    authRespond: () => pendingLogout.promise,
  });
  await p.flush();
  p.ui.gate();
  await p.flush();
  assert.match(p.get('header').textContent, /Alice Example/);
  await p.press('settings.logout.button');
  p.drop();
  await p.flush();
  assert.equal(p.get('[role=alert]'), null);
  pendingLogout.resolve({ signedOut: true, serverRevoked: false });
  await p.flush();
});

test('sign-out on 401 drops the session instead of offering an unsafe retry', async t => {
  const p = renderer(t, { authRespond: () => Response.json({ error: 'unauthorized' }, { status: 401 }) });
  await p.flush();
  p.ui.gate();
  await p.press('settings.logout.button');
  assert.equal(p.calls.filter(row => row.url === '/api/auth/logout').length, 1);
  assert.equal(phase(p), 'closed');
  assert.equal(p.get('[role=alert]'), null);
});

test('account refresh clears stale identities on PERMISSION_DENIED or 401', async t => {
  for (const status of [403, 401]) {
    const p = renderer(t, { authRespond(_url, body) {
      return body.op === 'list' ? { mutationAllowed: true, accounts }
        : Response.json({ error: 'PERMISSION_DENIED', message: 'Sign in required' }, { status });
    } });
    await p.flush();
    p.ui.gate();
    await p.press('sidebar.accountSwitcher.title');
    assert.ok(p.button('Primary'));
    await p.press('menubar.ui.refresh');
    assert.equal(p.button('Primary'), undefined);
    assert.equal(p.button('Secondary'), undefined);
  }
});

test('a terminal child tab binds before opening, fills output gaps and preserves write order', async t => {
  const opened = { version: 1, sessionId: 'test-shell-1', generation: 'run-a', shellId: 'bash', shellDisplayName: 'bash',
    pid: 1, cwd: '/test', cols: 80, rows: 24, cursor: 0, status: 'running', exit: null };
  const p = page(t, { view: 'deviceTerminal', respond(body) {
    const msg = body.args?.[0];
    if (msg?.op === 'open') return opened;
    if (msg?.op === 'read') return { ...opened, cursor: msg.cursor ? 3 : 1,
      chunks: msg.cursor ? [{ seq: 2, data: 'two' }, { seq: 3, data: 'three' }] : [{ seq: 1, data: 'one' }] };
  } });
  await p.flush();
  const api = p.window.electronAPI.deviceTerminal;
  const chunks = [];
  api.onData(event => chunks.push(event.chunk));
  assert.equal(p.window.sessionStorage.length, 0);
  const state = await api.state();
  assert.equal(state.target.deviceId, device.deviceId);
  await api.start(state.generation, 80, 24);
  const push = (seq, generation = opened.generation) => p.update('device-link:remote-terminal:event', {
    deviceId: device.deviceId, sessionId: opened.sessionId, generation, event: { type: 'data', seq, chunk: 'three' },
  });
  push(2, 'old-generation');
  push(3);
  await p.flush();
  assert.deepEqual(chunks, ['one', 'two', 'three']);
  api.write(state.generation, 'first');
  api.write(state.generation + 1, 'stale');
  api.write(state.generation, 'second');
  await p.flush();
  const calls = p.calls.filter(c => c.channel === 'device-link:remote-terminal:v1');
  assert.ok(p.calls.indexOf(calls[0]) > p.calls.findIndex(c => c.method === 'device-link:open-link'));
  assert.deepEqual(calls.filter(c => c.args[0].op === 'write').map(c => c.args[0].data), ['first', 'second']);
  assert.ok(calls.every(c => c.deviceId === device.deviceId));
  assert.ok(calls.slice(1).every(c => c.args[0].sessionId === opened.sessionId));
});

test('a viewer tab refuses a handoff from a different signed-in account generation', async t => {
  const p = page(t, { view: 'remoteDesktopViewer', owner: { ...stamp, ownerGeneration: 1 } });
  await p.flush();
  await assert.rejects(p.window.electronAPI.remoteDesktopViewer.state(), /OWNER_CHANGED/);
  assert.equal(p.calls.some(c => c.method === 'web-viewer' || c.method === 'device-link:open-link'), false);
});
