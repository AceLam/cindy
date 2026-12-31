import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, stamp, device, task, taskRow, file } from './test-support/web-device-page.mjs';

test('sign-in shows only other computers. Opening a computer binds every data call to that device', async t => {
  const p = page(t);
  await p.flush();
  assert.equal(p.get('.workspace'), null);
  assert.equal(p.all('.device-row').length, 3);
  assert.equal(p.all('.device-row').at(-1).disabled, true);
  assert.equal(p.calls.some(body => body.channel), false);
  await p.click('.device-row');
  assert.equal(p.get('.message .body').textContent, 'From A');
  assert.equal(p.tabs.length, 0);
  p.type('.compose textarea', 'A remote question');
  await p.click('.send');
  const [id, input] = p.calls.find(call => call.channel === 'maker:input:enqueue').args;
  assert.equal(id, task.id);
  assert.equal(input.text, 'A remote question');
  assert.equal(input.createOpts.resumeSessionId, task.sdkSessionId);
  assert.equal(input.createOpts.agentKind, 'claude-code');
  assert.equal(input.createOpts.workingDir, task.workingDir);
  assert.equal(p.calls.filter(call => call.channel).every(call => call.deviceId === device.deviceId), true);
  assert.deepEqual([...new Set(p.urls.filter(path => !path.startsWith('/events')))], ['/api/auth/state', '/api/web-device-link']);
  await p.click('.tools button:nth-child(3)');
  assert.match(p.tabs[0], /deviceTerminal=1/);
  assert.doesNotMatch(p.tabs[0], /device-a|account|remote-session/);
  await p.click('.switch');
  assert.equal(p.get('.message'), null);
  assert.equal(p.all('.device-row').length, 3);
  assert.equal(p.window.__cindyErrors.length, 0);
});

test('a late answer, old task events and an authorization change cannot populate a different device', async t => {
  const delayed = Promise.withResolvers();
  const p = page(t, { respond(body) {
    if (body.channel === 'local-db:messages:list' && body.deviceId === device.deviceId) return delayed.promise;
  } });
  await p.flush();
  await p.click('.device-row');
  await p.click('.switch');
  await p.click('.device-row:nth-child(2)');
  delayed.resolve([{ ...taskRow, content: 'old response' }]);
  const live = { sessionId: task.id, event: { type: 'text', data: { text: 'obsolete', isFinal: false } } };
  p.update('device-link:remote-push', { deviceId: device.deviceId, channel: 'maker:event', payload: live });
  p.update('device-link:remote-push', { deviceId: 'device-b', channel: 'maker:event', payload: live }, { ...stamp, ownerGeneration: 1 });
  await p.flush();
  assert.doesNotMatch(p.get('main').textContent, /old response|obsolete/);
  assert.equal(p.get('.identity').textContent, 'Remote B');
  p.update('device-link:access-revoked', { deviceId: 'device-b' });
  await p.flush();
  assert.equal(p.get('.workspace'), null);
  assert.equal(p.get('.message'), null);
  assert.match(p.get('.picker .notice').textContent, /Access to this device has expired/);
  await p.click('.chooser button');
  assert.equal(p.get('.picker .notice').textContent, '');
});

test('a new task uses the selected device’s model and receives an independent first message', async t => {
  const p = page(t);
  await p.flush();
  await p.click('.device-row');
  await p.click('.new-task');
  p.type('.compose textarea', 'Create a project task');
  await p.click('.send');
  const creates = p.calls.filter(call => call.channel === 'maker:session:create-and-enqueue');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].deviceId, device.deviceId);
  const [input] = creates[0].args;
  assert.equal(input.agentKind, 'codex');
  assert.equal(input.model, 'from-desktop');
  assert.equal(input.firstMessage.createOpts.model, input.model);
  assert.notEqual(input.firstMessage.clientId, input.id);
  assert.equal(input.firstMessage.text, 'Create a project task');
  assert.equal(p.calls.some(call => call.channel === 'maker:input:enqueue'), false);
});

test('remote text files preserve the target workdir and reject conflicting and truncated writes', async t => {
  for (const scenario of ['edit', 'conflict', 'truncated']) {
    let count = 0;
    const p = page(t, { respond(body) {
      const action = body.args?.[0]?.op;
      if (action === 'readFile') {
        count++;
        return { ok: true, data: { ...file, content: count === 1 || scenario !== 'conflict' ? 'first' : 'other edit',
          mtimeMs: 10, truncated: scenario === 'truncated', resolvedPath: '/remote/project/notes.txt' } };
      }
    } });
    await p.flush();
    await p.click('.device-row');
    await p.click('.tools button:nth-child(2)');
    await p.click('.entry');
    assert.equal(p.get('.source').value, 'first');
    if (scenario === 'truncated') {
      assert.equal(p.get('.source').readOnly, true);
      assert.equal(p.get('.file-top .accent'), null);
    } else {
      p.type('.source', 'new content');
      await p.click('.file-top .accent');
    }
    const writes = p.calls.filter(call => call.args?.[0]?.op === 'writeFile');
    assert.equal(writes.length, scenario === 'edit' ? 1 : 0);
    if (scenario === 'edit') assert.deepEqual(writes[0].args[0], {
      op: 'writeFile', workdir: task.workingDir, relPath: file.relPath,
      content: 'new content', expectedResolvedPath: '/remote/project/notes.txt',
    });
  }
});

test('a lost peer keeps the selected task and draft, then restores subscriptions and replaces stale history', async t => {
  const p = page(t, { respond(body) {
    if (body.channel === 'local-db:messages:list' && refreshed) return [{ ...taskRow, id: 'different', content: 'Fresh from A' }];
  } });
  let refreshed = false;
  await p.flush();
  await p.click('.device-row');
  p.type('.compose textarea', 'Unsent');
  p.update('device-link:presence-changed', { ...device, online: false, remoteControlEnabled: false });
  await p.flush();
  assert.equal(p.get('.recovery').hidden, false);
  assert.equal(p.get('.columns').inert, true);
  assert.equal(p.get('.message .body').textContent, 'From A');
  await p.click('.send');
  assert.equal(p.calls.some(body => body.channel === 'maker:input:enqueue'), false);
  refreshed = true;
  p.update('device-link:presence-changed', device);
  await p.flush();
  assert.equal(p.get('.columns').inert, false);
  assert.equal(p.get('.recovery').hidden, true);
  assert.equal(p.get('.compose textarea').value, 'Unsent');
  assert.deepEqual(p.all('.message .body').map(el => el.textContent), ['Fresh from A']);
  assert.deepEqual(p.calls.filter(b => b.method === 'device-link:open-link').map(b => b.deviceId), ['device-a', 'device-a']);
  assert.equal(p.calls.filter(b => b.topics?.includes('session:' + task.id)).length, 2);
});

test('an idle tab refreshes after a transport reset even when presence stays online', async t => {
  const timers = [];
  const p = page(t, { timers });
  await p.flush();
  await p.click('.device-row');
  p.type('.compose textarea', 'Still drafting');
  p.update('device-link:peer-link-reset', { deviceId: 'device-b' });
  await p.flush();
  assert.equal(timers.length, 0);
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  await p.flush();
  assert.equal(p.get('.columns').inert, true);
  assert.deepEqual(timers.map(t => t.ms), [1000]);
  timers.shift().run();
  await p.flush();
  assert.equal(p.get('.recovery').hidden, true);
  assert.equal(p.get('.compose textarea').value, 'Still drafting');
  assert.equal(p.calls.filter(c => c.method === 'device-link:open-link').length, 2);
  assert.equal(p.calls.filter(c => c.channel === 'local-db:messages:list').length, 2);
  assert.equal(p.calls.some(c => c.channel === 'maker:input:enqueue'), false);
});

test('a second interruption during refresh keeps the draft frozen and continues backing off', async t => {
  const timers = [];
  let interrupted = false;
  const p = page(t, { timers, respond(body) {
    if (interrupted && body.channel === 'local-db:sessions:list') throw new TypeError('connection lost');
  } });
  await p.flush();
  await p.click('.device-row');
  p.type('.compose textarea', 'Must not send');
  interrupted = true;
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  await p.flush();
  for (const delay of [1000, 2000, 4000]) {
    assert.deepEqual(timers.map(t => t.ms), [delay]);
    timers.shift().run();
    await p.flush();
    assert.equal(p.get('.columns').inert, true);
    assert.equal(p.get('.message .body').textContent, 'From A');
    assert.equal(p.get('.compose textarea').value, 'Must not send');
  }
  interrupted = false;
  assert.deepEqual(timers.map(t => t.ms), [8000]);
  timers.shift().run();
  await p.flush();
  assert.equal(p.get('.columns').inert, false);
  assert.equal(p.get('.compose textarea').value, 'Must not send');
  assert.equal(p.calls.some(c => c.channel === 'maker:input:enqueue'), false);
  p.update('device-link:peer-link-reset', { deviceId: device.deviceId });
  await p.flush();
  assert.deepEqual(timers.map(t => t.ms), [1000]);
});

test('a dropped browser stream uses a fresh id and never repeats a write without a receipt', async t => {
  const write = Promise.withResolvers();
  const p = page(t, { respond(body) {
    if (body.channel === 'maker:input:enqueue') return write.promise;
  } });
  await p.flush();
  await p.click('.device-row');
  p.type('.compose textarea', 'Question');
  await p.click('.send');
  p.drop();
  await p.flush();
  assert.equal(p.get('.recovery').hidden, false);
  await p.click('.recovery button');
  await p.flush();
  write.resolve({ sessionId: task.id, turnInProgress: true });
  await p.flush();
  const opens = p.calls.filter(b => b.method === 'device-link:open-link');
  assert.equal(opens.length, 2);
  assert.notEqual(opens[0].streamId, opens[1].streamId);
  assert.equal(p.calls.filter(b => b.channel === 'maker:input:enqueue').length, 1);
  assert.equal(p.get('.compose textarea').value, 'Question');
  assert.match(p.get('.editor .notice').textContent, /uncertain/);
  assert.equal(p.get('.identity').textContent, device.name);
});

test('switching devices invalidates an in-flight reconnect even if the original device comes back', async t => {
  const delayed = Promise.withResolvers();
  let delay = false;
  const p = page(t, { respond(body) {
    if (delay && body.method === 'device-link:list-devices') return delayed.promise;
  } });
  await p.flush();
  await p.click('.device-row');
  p.update('device-link:peer-link-closed', { deviceId: device.deviceId, closeEpoch: 1 });
  await p.flush();
  delay = true;
  await p.click('.recovery button');
  delay = false;
  await p.click('.switch');
  await p.click('.device-row:nth-child(2)');
  delayed.resolve({ devices: [device] });
  await p.flush();
  assert.equal(p.get('.identity').textContent, 'Remote B');
  assert.deepEqual(p.calls.filter(b => b.method === 'device-link:open-link').map(b => b.deviceId), ['device-a', 'device-b']);
});

test('messages are paged from the desktop without accumulating history in browser storage', async t => {
  const p = page(t, { respond(body) {
    if (body.channel === 'local-db:messages:list') {
      const { before, limit } = body.args[1];
      const start = before ? Number(before) - 1 : 150;
      return Array.from({ length: limit }, (_, i) => ({ ...taskRow, id: String(start - i), content: 'Remote ' + (start - i) }));
    }
  } });
  await p.flush();
  await p.click('.device-row');
  assert.equal(p.get('.message .body').textContent, 'Remote 101');
  await p.click('.earlier');
  await p.click('.earlier');
  assert.equal(p.get('.message .body').textContent, 'Remote 1');
  assert.equal(p.all('.message .body').length, 50);
  await p.click('.latest');
  assert.equal(p.get('.message .body').textContent, 'Remote 101');
  assert.equal(p.window.localStorage.length, 0);
  assert.equal(p.window.sessionStorage.length, 0);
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

test('offline retries back off, automatically reconnect to the same device, and stop after revocation', async t => {
  const timers = [];
  let online = true;
  const p = page(t, { timers, respond(body) {
    if (body.method === 'device-link:list-devices') return { devices: [{ ...device, online }], accountDirectory: true };
  } });
  await p.flush();
  await p.click('.device-row');
  online = false;
  p.update('device-link:presence-changed', { ...device, online: false });
  await p.flush();
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, delay);
    timers.shift().run();
    await p.flush();
    assert.equal(p.get('.recovery').hidden, false);
  }
  online = true;
  timers.shift().run();
  await p.flush();
  assert.equal(p.get('.recovery').hidden, true);
  assert.equal(timers.length, 0);
  assert.equal(p.calls.filter(row => row.method === 'device-link:open-link').length, 2);
  p.update('device-link:peer-link-closed', { deviceId: device.deviceId, closeEpoch: 2 });
  await p.flush();
  const stale = timers.shift();
  p.update('device-link:access-revoked', { deviceId: device.deviceId });
  await p.flush();
  stale.run();
  await p.flush();
  assert.equal(p.get('.workspace'), null);
  assert.equal(p.calls.filter(row => row.method === 'device-link:open-link').length, 2);
});

test('file edits survive a network interruption and cannot overwrite a concurrent edit during recovery', async t => {
  let content = 'first';
  const p = page(t, { respond(body) {
    if (body.args?.[0]?.op === 'readFile') return { ok: true, data: { ...file,
      content, mtimeMs: 10, resolvedPath: '/remote/project/notes.txt' } };
  } });
  await p.flush();
  await p.click('.device-row');
  await p.click('.tools button:nth-child(2)');
  await p.click('.entry');
  p.type('.source', 'Still drafting');
  p.update('device-link:status-changed', { status: 'connecting' });
  await p.flush();
  content = 'Overlapping edit';
  p.update('device-link:status-changed', { status: 'online' });
  await p.flush();
  assert.equal(p.get('.source').value, 'Still drafting');
  assert.match(p.get('main').textContent, /file changed/);
  await p.click('.file-top .accent');
  assert.equal(p.calls.some(row => row.args?.[0]?.op === 'writeFile'), false);
});

test('the desktop’s latest task configuration governs submission and an archived task receives no writes', async t => {
  let remoteTask = task;
  const p = page(t, { respond(body) {
    if (body.channel === 'local-db:sessions:get') return remoteTask;
  } });
  await p.flush();
  await p.click('.device-row');
  remoteTask = { ...task, model: 'changed-on-desktop', workingDir: '/another/project' };
  p.type('.compose textarea', 'First');
  await p.click('.send');
  const input = p.calls.find(b => b.channel === 'maker:input:enqueue').args[1];
  assert.equal(input.model, remoteTask.model);
  assert.equal(input.createOpts.workingDir, remoteTask.workingDir);
  remoteTask = { ...task, status: 'archived' };
  p.type('.compose textarea', 'Never send');
  await p.click('.send');
  assert.equal(p.calls.filter(b => b.channel === 'maker:input:enqueue').length, 1);
  assert.equal(p.get('.compose textarea').value, 'Never send');
  assert.match(p.get('.editor .notice').textContent, /not sent/);
});

test('the device picker lets the user inspect saved accounts and switch without leaving the page', async t => {
  const p = page(t, {
    authRespond(url, body) {
      if (url === '/api/auth/web-device-accounts' && body.op === 'list') {
        return {
          mutationAllowed: true,
          accounts: [
            { accountKey: 'acc-1', displayName: 'Primary', email: 'a@example.test', isCurrent: true },
            { accountKey: 'acc-2', displayName: 'Secondary', email: 'b@example.test', isCurrent: false },
          ],
        };
      }
      return { ok: true };
    },
  });
  await p.flush();
  assert.equal(p.calls.some(row => row.url === '/api/auth/web-device-accounts'), false);
  await p.click('.account-switch-btn');
  assert.equal(p.all('.account-row').length, 2);
  assert.equal(p.all('.account-row')[0].disabled, true);
  assert.equal(p.all('.account-row')[1].disabled, false);
  p.all('.account-row')[1].click();
  await p.flush();
  assert.deepEqual(
    p.calls.filter(row => row.url === '/api/auth/web-device-accounts').map(row => ({ op: row.op, accountKey: row.accountKey, interruptConfirmed: row.interruptConfirmed })),
    [
      { op: 'list', accountKey: undefined, interruptConfirmed: undefined },
      { op: 'switch', accountKey: 'acc-2', interruptConfirmed: true },
    ],
  );
  assert.equal(p.get('.account-panel'), null);
});

test('onAuthStateChange renders the account badge and sign-out suppresses disconnect notice', async t => {
  const pendingLogout = Promise.withResolvers();
  const p = page(t, {
    user: { id: stamp.dataOwnerId, name: 'Alice Example', email: 'alice@example.test' },
    authRespond(url) {
      if (url === '/api/auth/logout') return pendingLogout.promise;
      return { ok: true };
    },
  });
  await p.flush();
  assert.equal(p.get('.account-badge')?.textContent, 'Alice Example');
  await p.click('.sign-out-btn');
  p.drop();
  await p.flush();
  assert.doesNotMatch(p.get('.picker .notice')?.textContent ?? '', /Disconnected|连接已断开/);
  pendingLogout.resolve({ signedOut: true, serverRevoked: false });
  await p.flush();
});

test('sign-out on 401 redirects to / instead of showing a retry error', async t => {
  const p = page(t, {
    authRespond(url) {
      if (url === '/api/auth/logout') {
        return new Response(JSON.stringify({ error: 'unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return { ok: true };
    },
  });
  await p.flush();
  await p.click('.sign-out-btn');
  assert.equal(p.calls.filter(row => row.url === '/api/auth/logout').length, 1);
  assert.doesNotMatch(p.get('.picker .notice')?.textContent ?? '', /Could not sign out|退出失败/);
});

test('loadAccounts clears stale saved accounts on 401 or PERMISSION_DENIED', async t => {
  let fail = false;
  const p = page(t, {
    authRespond(url, body) {
      if (url === '/api/auth/web-device-accounts' && body.op === 'list') {
        return {
          mutationAllowed: true,
          accounts: [
            { accountKey: 'acc-1', displayName: 'Primary', email: 'a@example.test', isCurrent: true },
          ],
        };
      }
      if (url === '/api/auth/web-device-accounts' && body.op === 'sync' && fail) {
        return new Response(JSON.stringify({ error: 'PERMISSION_DENIED', message: 'Sign in required' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return { ok: true };
    },
  });
  await p.flush();
  await p.click('.account-switch-btn');
  assert.equal(p.all('.account-row').length, 1);
  fail = true;
  await p.click('.account-panel-top .icon-only');
  assert.equal(p.all('.account-row').length, 0);
  assert.match(p.get('.account-panel .notice')?.textContent ?? '', /Could not load saved accounts|无法读取已保存账号/);
});
