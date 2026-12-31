import './boot-settings.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentNetWorkerSocket } from '@cindy/agent-net';
import { createPrivateNetwork, generateIdentity, issueCertificate } from '@cindy/agent-net-relay';
import { DEVICE_REMOTE_SETTINGS_CHANNEL, DeviceLinkClient, PROTOCOL_VERSION } from '@cindy/device-link';
import { commitVolatileAppSession } from '../../desktop/src/main/appSessionState.ts';
import { configureAppDataDir } from '../../desktop/src/main/userDataPath.ts';
import { DEVICE_LINK_INVOKE as op, DEVICE_LINK_PUSH as push } from '../../desktop/src/shared/deviceLinkIpc.ts';
import { configureHostOwner } from './agent/claude-auth.mjs';
import { createHostWorktreeLifecycle } from './agent/worktree-lifecycle.ts';
import { createHostDeviceLink } from './device-link.ts';
import { createWebDeviceLink } from './web-device-link.ts';
import { readWebDeviceDirectory } from './web-device-directory.ts';

const owner = { dataOwnerId: 'web-device-transport-test', ownerGeneration: 1 };
const target = { deviceId: 'desktop', name: 'Desk', platform: 'linux', app: 'cindy', appVersion: '1.0',
  online: true, remoteControlEnabled: true, busy: false };

class Wire extends EventEmitter {
  sent = [];
  bufferedAmount = 0;
  constructor(id = 'host') {
    super();
    this.id = id;
    setImmediate(() => this.emit('open'));
  }
  send(data) {
    const frame = JSON.parse(data);
    this.sent.push(frame);
    const reply = (kind, payload) => queueMicrotask(() => this.push({ kind, id: frame.id, src: frame.dst, payload }));
    if (frame.kind === 'hello') reply('hello-ack', {
      serverProtocolVersion: PROTOCOL_VERSION, deviceId: this.id, userId: owner.dataOwnerId,
    });
    if (this.other && frame.dst === this.other.id) {
      queueMicrotask(() => this.other.push({ ...frame, src: this.id }));
      return;
    }
    if (frame.kind === 'link-open') reply('link-accept', { appVersion: target.appVersion, allowlistHash: 'test', capabilities: [] });
    if (frame.kind === 'invoke') reply('invoke-result', { ok: true,
      result: frame.payload.channel === 'local-db:messages:list' ? [{ sessionId: 'a', content: 'sent by selected device' }] : { ok: true } });
  }
  push(frame) { this.emit('message', JSON.stringify({ v: PROTOCOL_VERSION, ...frame })); }
  close(code = 1000) { this.emit('close', code); }
  knowsPeer(peer) { return peer === target.deviceId; }
  supports(peer) { return this.knowsPeer(peer); }
  pathTo(peer) { return this.knowsPeer(peer) ? 'direct' : null; }
  peerSnapshot(peer) { return this.knowsPeer(peer) ? { rttMs: 5 } : null; }
}

for (const protocol of ['current', 'legacy']) test('Agent-Net web controller opens an outgoing-only link to a ' + protocol + ' desktop and honors revocation',
  { timeout: 25_000 }, async t => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'web-device-transport-'));
    configureAppDataDir(profile);
    configureHostOwner({ userDataDir: profile, ownerId: owner.dataOwnerId });
    commitVolatileAppSession('cloud', owner.dataOwnerId, true);
    const { root, bootstrap } = createPrivateNetwork('Test Agent-Net', generateIdentity('test-root'));
    const secrets = new Map();
    let primary;
    let desktop;
    let socket;
    const received = [];
    if (protocol === 'current') {
      desktop = new DeviceLinkClient({
        getWsUrl: () => 'ws://127.0.0.1:9', getToken: async () => 'synthetic-peer',
        getHello: () => ({ ...target, deviceName: target.name }), createWebSocket: () => (socket = new Wire(target.deviceId)),
      });
      desktop.onFrame(frame => {
        if (frame.kind === 'invoke') received.push(frame);
        if (frame.kind === 'link-open') desktop.sendLinkAccept('host', frame.id, { appVersion: target.appVersion, allowlistHash: 'test' });
        if (frame.kind === 'invoke') desktop.sendInvokeResult('host', frame.id, { ok: true,
          result: frame.payload.channel === 'local-db:messages:list' ? [{ sessionId: 'a', content: 'sent by selected device' }] : { ok: true } });
      });
      t.after(() => desktop.stop());
      desktop.start();
      await desktop.waitUntilOnline(4000);
    }
    t.mock.method(AgentNetWorkerSocket, 'open', async () => {
      primary = new Wire();
      if (socket) { primary.other = socket; socket.other = primary; }
      return primary;
    });
    const host = createHostDeviceLink({
      profileDir: profile, worktree: createHostWorktreeLifecycle(profile), version: 'test', sessionInTurn: () => false,
      getWsUrl: () => 'ws://127.0.0.1:9', getToken: async () => 'synthetic-host', canRegister: () => true,
      invoke: async () => assert.fail('Local Host IPC'), subscribe: () => () => {}, createWebSocket: () => new Wire(),
      createRuntimeSession: async () => ({}), closeRuntimeSession: async () => {}, disableShareAvailability: async () => {},
      listAccountDeviceViews: async guard => {
        guard.assertCurrent();
        return { devices: [target], accountDirectory: true };
      },
      agentNet: {
        base: () => 'https://agent-net.invalid', subject: () => owner.dataOwnerId, deviceId: () => 'host', deviceName: () => 'Host',
        readSecret: async key => secrets.get(key) ?? null,
        writeSecret: async (key, value) => { secrets.set(key, value); },
        enroll: async (_base, identity) => ({ rootPublicKey: bootstrap.rootPublicKey,
          certificate: issueCertificate(root, { networkId: 'account:test', subject: owner.dataOwnerId, identity, role: 'member' }) }),
        fetch: async () => new Response(null, { status: 404 }),
        createWebSocket: async () => assert.fail('Unexpected external connection'),
        workerFile: () => 'fixture-worker.mjs', coreModule: async () => ({}), log: { info() {}, warn() {} },
      },
    });
    const service = createWebDeviceLink({ owner: () => owner, link: () => host });
    const streamId = randomUUID();
    const caller = 'web:transport-test';
    const events = [];
    const online = Promise.withResolvers();
    const disconnect = service.connect(caller, streamId, event => {
      events.push(event);
      if (event.channel === push.STATUS_CHANGED && event.payload.status === 'online') online.resolve();
      return true;
    }, () => true);
    t.after(async () => {
      disconnect();
      await host.stop();
      commitVolatileAppSession('signed-out', null, true);
      fs.rmSync(profile, { recursive: true, force: true });
    });
    async function ask(method, fields = {}) {
      let reply;
      await service.request({
        caller, body: { method, ownerStamp: owner, streamId, deviceId: target.deviceId, ...fields },
        signal: AbortSignal.timeout(5000), authorized: () => true,
        deliver: (status, body) => { reply = { status, body }; },
      });
      return reply;
    }
    assert.equal(host.state().agentNet?.enabled, true);
    if (protocol === 'legacy') {
      await host.setAgentNetEnabled(false);
      assert.equal(host.state().agentNet.enabled, false);
    }
    if ((await ask(op.GET_STATE)).body.linkStatus !== 'online') await online.promise;
    assert.equal(host.state().agentNet.enabled, true);
    assert.equal((await ask(op.GET_STATE)).body.linkStatus, 'online');
    assert.equal(host.state().enabled, false);
    assert.equal(primary.sent.find(f => f.kind === 'hello').payload.remoteControlEnabled, false);
    const listed = await ask(op.LIST_DEVICES);
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(listed.body.devices.map(row => row.deviceId), [target.deviceId]);
    primary.push({ kind: 'presence-changed', payload: target });
    assert.ok(events.some(e => e.channel === push.PRESENCE_CHANGED));
    const handshake = await ask(op.OPEN_LINK);
    assert.equal(handshake.body.appVersion, target.appVersion, JSON.stringify(handshake));
    const subscribed = await ask(op.SUBSCRIBE, { topics: ['session:a'] });
    assert.equal(subscribed.status, 200, JSON.stringify(subscribed));
    const read = () => ask(op.INVOKE, { channel: 'local-db:messages:list', args: ['a', { limit: 50 }] });
    assert.deepEqual(await read(), { status: 200, body: [{ sessionId: 'a', content: 'sent by selected device' }] });
    const reads = (desktop ? received : primary.sent).filter(f => f.kind === 'invoke' && f.payload.channel === 'local-db:messages:list');
    assert.equal(reads.length, 1);
    assert.equal(reads[0].dst, target.deviceId);
    const command = { operation: 'respond', operationId: randomUUID(),
      value: 'http://127.0.0.1:1455/auth/callback?code=synthetic&state=test-only' };
    const authorize = () => ask(op.INVOKE, { channel: DEVICE_REMOTE_SETTINGS_CHANNEL,
      args: [{ op: 'command', command: { kind: 'manage', command } }] });
    const callbacks = () => (desktop ? received : primary.sent)
      .filter(f => f.kind === 'invoke' && f.payload.channel === DEVICE_REMOTE_SETTINGS_CHANNEL);
    assert.equal((await authorize()).status, 200);
    assert.equal(callbacks().length, 1);
    assert.equal(callbacks()[0].dst, target.deviceId);
    assert.deepEqual(callbacks()[0].payload.args[0].command.command, command);
    const payload = { sessionId: 'a', event: { type: 'text', data: { text: 'answer' } } };
    if (desktop) desktop.sendPush('host', 'maker:event', payload);
    else primary.push({ kind: 'push', src: target.deviceId, dst: 'host', payload: { channel: 'maker:event', payload } });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(events.some(e => e.channel === push.REMOTE_PUSH && e.payload.deviceId === target.deviceId));
    const start = events.length;
    primary.push({ kind: 'link-close', src: target.deviceId, dst: 'host', payload: { reason: 'transport-timeout' } });
    assert.deepEqual(events.slice(start).map(e => [e.channel, e.payload.deviceId]), [[push.PEER_LINK_RESET, target.deviceId]]);
    assert.equal((await ask(op.OPEN_LINK)).status, 200);
    assert.equal((await ask(op.SUBSCRIBE, { topics: ['session:a'] })).status, 200);
    assert.deepEqual(await read(), { status: 200, body: [{ sessionId: 'a', content: 'sent by selected device' }] });
    primary.push({ kind: 'presence-changed', payload: { ...target, remoteControlEnabled: false } });
    assert.equal((await read()).status, 403);
    assert.equal((await authorize()).status, 403);
    assert.equal(callbacks().length, 1);
    assert.notEqual((await ask(op.OPEN_LINK)).status, 200);
    await host.setAgentNetEnabled(false);
    assert.equal((await ask(op.GET_STATE)).body.linkStatus, 'stopped');
    assert.equal(host.state().agentNet.enabled, false);
  });

test('web startup shares a pending enable, checks pairing before saving, and never rejoins a removed device', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'web-agent-net-start-'));
  configureAppDataDir(profile);
  configureHostOwner({ userDataDir: profile, ownerId: owner.dataOwnerId });
  const directory = Promise.withResolvers();
  let reads = 0;
  const host = createHostDeviceLink({
    profileDir: profile, worktree: createHostWorktreeLifecycle(profile), version: 'test', sessionInTurn: () => false,
    getWsUrl: () => 'ws://127.0.0.1:9', getToken: async () => null, canRegister: () => true,
    invoke: async () => assert.fail('Local Host IPC'), subscribe: () => () => {},
    createWebSocket: async () => assert.fail('Unexpected socket'), createRuntimeSession: async () => ({}),
    closeRuntimeSession: async () => {}, disableShareAvailability: async () => {},
    agentNet: {
      base: () => 'https://agent-net.invalid', subject: () => owner.dataOwnerId, deviceId: () => 'host',
      deviceLinkDeviceIds: async () => ++reads === 1 ? directory.promise : [],
      readSecret: async () => null, log: { info() {}, warn() {} },
    },
  });
  t.after(async () => {
    await host.stop();
    commitVolatileAppSession('signed-out', null, true);
    fs.rmSync(profile, { recursive: true, force: true });
  });
  await host.setAgentNetEnabled(false);
  let paired = true;
  const check = () => { if (!paired) throw new Error('pairing expired'); };
  const first = host.webController.prepare(check);
  assert.equal(host.webController.prepare(check), first);
  paired = false;
  directory.resolve(['host']);
  await assert.rejects(first, /pairing expired/);
  assert.equal(host.state().agentNet.enabled, false);
  paired = true;
  await host.webController.prepare(check);
  assert.equal(reads, 2);
  assert.equal(host.state().agentNet.enabled, false);
  assert.equal(host.state().enabled, false);
});

test('the picker merges authenticated Agent-Net presence with the same-account list and respects encrypted-only mode', async () => {
  const identity = { networkId: 'test-network', subject: owner.dataOwnerId, deviceId: 'host' };
  const member = {
    certificate: identity,
    directory: async () => [
      { ...target, certificate: { ...identity, deviceId: target.deviceId } },
      { ...target, certificate: { ...identity, deviceId: 'encrypted-only' } },
      { ...target, certificate: { ...identity, deviceId: 'other', subject: 'other-account' } },
      { ...target, certificate: identity },
    ],
  };
  const options = {
    member: () => member, account: async () => ({ devices: [
      { ...target, online: false, controlEnabled: true, isSelf: false },
      { ...target, deviceId: 'listed', controlEnabled: true, isSelf: false },
    ], accountDirectory: true }),
    guard: { assertCurrent() {}, signal: new AbortController().signal }, disabled: new Set(['encrypted-only']),
    onlyEncrypted: false,
  };
  const merged = await readWebDeviceDirectory(options);
  assert.deepEqual(merged.devices.map(d => d.deviceId), [target.deviceId, 'listed', 'encrypted-only']);
  assert.equal(merged.devices[0].online, true);
  assert.equal(merged.devices[2].controlEnabled, false);
  const encrypted = await readWebDeviceDirectory({
    ...options, onlyEncrypted: true, account() { assert.fail('Encrypted-only must not contact the legacy directory'); },
  });
  assert.deepEqual(encrypted.devices.map(d => d.deviceId), [target.deviceId, 'encrypted-only']);
  let current = member;
  const inFlight = readWebDeviceDirectory({ ...options, member: () => current });
  current = { ...member };
  await assert.rejects(inFlight, { code: 'DEVICE_LINK_NOT_CONNECTED' });
  member.directory = async () => { throw new Error('UNTRUSTED_DIRECTORY'); };
  await assert.rejects(readWebDeviceDirectory(options), { code: 'DEVICE_LINK_ACCESS_REVOKED' });
});
