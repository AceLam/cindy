import {
  DL_SUBSCRIBE_CHANNEL, DL_UNSUBSCRIBE_CHANNEL, isBotGroupViewTopic, isScopedPeer, parseFsWatchTopic,
  DL_REMOTE_TERMINAL_CHANNEL, DL_REMOTE_TERMINAL_EVENT_CHANNEL, parseRemoteTerminalPushPayload,
  parseRemoteTerminalRequest, parseRemoteTerminalOpenReply,
  PUSH_FORWARD_ALLOWLIST, topicForPush, type PresenceSnapshot, type PushOwnerStamp, type PushPayload,
} from '@cindy/device-link';
import { isCindyApp } from '@cindy/maker-shared/device-list';
import { DEVICE_LINK_INVOKE as op, DEVICE_LINK_PUSH as push } from '../../desktop/src/shared/deviceLinkIpc.js';
import { deviceView, stoppedState } from './assembly/device-link-reads.js';
import type { createHostDeviceLink } from './device-link.js';
import { decodeWebDeviceReply, invokeWebDevice, WebDeviceError, webDeviceFailure } from './web-device-invoke.js';
import { createWebViewer, type LoadViewerIce } from './web-device-viewer.js';

export type WebDeviceEvent =
  | { kind: 'status'; status: string }
  | { kind: 'presence' } & Pick<PresenceSnapshot, 'deviceId' | 'online' | 'platform' | 'remoteControlEnabled' | 'appVersion'>
  | { kind: 'reset'; deviceId: string }
  | { kind: 'close'; deviceId: string; revoked: boolean }
  | { kind: 'push'; deviceId: string; push: PushPayload };

type Link = Pick<ReturnType<typeof createHostDeviceLink>,
  'desktopState' | 'listAccountDevices' | 'webController' | 'getSelfDeviceId'>;
type Ports = { link(): Link | null; owner(): PushOwnerStamp | null; ice?: LoadViewerIce; signedIn?(): boolean };
type Delivery = { ownerStamp: PushOwnerStamp; channel: string; payload: unknown };
type Stream = {
  caller: string;
  send(event: Delivery): boolean;
  authorized(): boolean;
  binding?: Binding;
  closeEpoch: number;
};
type Binding = {
  owner: PushOwnerStamp;
  link: Link;
  stop(): void;
  peers: Map<string, Peer>;
};
type Peer = {
  connected: boolean;
  access: ReturnType<Link['webController']['capture']>;
  topics: Set<string>;
  viewer?: ReturnType<typeof createWebViewer>;
  terminal?: { sessionId: string; generation: string };
  terminalBusy?: boolean;
};
type WebRequest = {
  caller: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
  authorized(): boolean;
  deliver(status: number, body: unknown): void;
};

function sameOwner(a: unknown, b: PushOwnerStamp | null): a is PushOwnerStamp {
  return !!b?.dataOwnerId && !!a && typeof a === 'object'
    && 'dataOwnerId' in a && a.dataOwnerId === b.dataOwnerId
    && 'ownerGeneration' in a && a.ownerGeneration === b.ownerGeneration;
}

function topicsFrom(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 128 || !value.every(topic =>
    typeof topic === 'string' && topic.length <= 4096 && !/[\x00-\x1f]/.test(topic)
      && (topic === 'sessions' || /^session:.+/.test(topic) || parseFsWatchTopic(topic) || isBotGroupViewTopic(topic))))
    throw new WebDeviceError('INVALID_PARAMS');
  return [...new Set<string>(value)];
}

export function createWebDeviceLink(ports: Ports) {
  const streams = new Map<string, Stream>();
  const changes = new Map<string, Promise<void>>();
  const current = (binding: Binding) => ports.link() === binding.link && sameOwner(binding.owner, ports.owner())
    && binding.link.webController.enabled();
  function serialize(deviceId: string, run: () => Promise<void>) {
    const work = (changes.get(deviceId) ?? Promise.resolve()).then(run);
    const tail = work.catch(() => {}).finally(() => { if (changes.get(deviceId) === tail) changes.delete(deviceId); });
    changes.set(deviceId, tail);
    return work;
  }

  function unused(binding: Binding, deviceId: string, topics: string[]) {
    const remaining = new Set(topics);
    for (const { binding: other } of streams.values()) {
      if (other?.link !== binding.link || !sameOwner(binding.owner, other.owner)) continue;
      for (const topic of other.peers.get(deviceId)?.topics ?? []) remaining.delete(topic);
    }
    return [...remaining];
  }

  function closeTerminal(binding: Binding, peer: Peer, sessionId: string) {
    void peer.access.invoke(DL_REMOTE_TERMINAL_CHANNEL, [{ op: 'close', sessionId }], true, {
      signal: AbortSignal.timeout(8_000),
      assertCurrent() {
        if (!current(binding)) throw new WebDeviceError('OWNER_CHANGED');
      },
    }).catch(() => {});
  }

  function release(binding: Binding, id: string, peer: Peer) {
    binding.peers.delete(id);
    void peer.viewer?.dispose().catch(() => {});
    if (peer.terminal) closeTerminal(binding, peer, peer.terminal.sessionId);
    if (!peer.topics.size) return;
    void serialize(id, async () => {
      const topics = unused(binding, id, [...peer.topics]);
      if (!topics.length || !current(binding)) return;
      const guard = {
        signal: AbortSignal.timeout(10_000),
        assertCurrent() {
          if (!current(binding)) throw new WebDeviceError('OWNER_CHANGED');
        },
      };
      await peer.access.invoke(DL_UNSUBSCRIBE_CHANNEL, [{ topics }], true, guard);
    }).catch(() => {});
  }

  function retire(stream: Stream) {
    const binding = stream.binding;
    stream.binding = undefined;
    if (!binding) return;
    binding.stop();
    for (const [id, peer] of binding.peers) release(binding, id, peer);
  }

  function observe(stream: Stream, binding: Binding, event: WebDeviceEvent) {
    if (stream.binding !== binding) return;
    if (!stream.authorized() || !sameOwner(binding.owner, ports.owner())) return retire(stream);
    const emit = (channel: string, payload: unknown) => {
      if (!stream.send({ channel, payload, ownerStamp: binding.owner })) retire(stream);
    };
    if (!current(binding)) {
      emit(push.STATUS_CHANGED, { status: 'stopped' });
      retire(stream);
      return;
    }
    if (event.kind === 'status') {
      if (event.status !== 'online') {
        for (const [id, peer] of binding.peers) release(binding, id, peer);
      }
      emit(push.STATUS_CHANGED, { status: event.status });
      return;
    }
    const { deviceId } = event;
    if (isScopedPeer(deviceId) || deviceId === binding.link.getSelfDeviceId()) return;
    const peer = binding.peers.get(deviceId);
    if (event.kind === 'presence') {
      if (peer && (!event.online || !event.remoteControlEnabled)) release(binding, deviceId, peer);
      emit(push.PRESENCE_CHANGED, event);
    } else if (event.kind === 'reset') {
      if (peer) emit(push.PEER_LINK_RESET, { deviceId });
    } else if (event.kind === 'close') {
      if (peer) release(binding, deviceId, peer);
      emit(push.PEER_LINK_CLOSED, { deviceId, closeEpoch: ++stream.closeEpoch });
      if (event.revoked) emit(push.ACCESS_REVOKED, { deviceId });
    } else if (peer) {
      const { channel, payload, ownerStamp } = event.push;
      if (ownerStamp && ownerStamp.dataOwnerId !== binding.owner.dataOwnerId) return;
      if (channel === DL_REMOTE_TERMINAL_EVENT_CHANNEL && peer.terminal) {
        const data = parseRemoteTerminalPushPayload(payload);
        if (data && peer.terminal.sessionId === data.sessionId && peer.terminal.generation === data.generation) {
          peer.access.assertCurrent();
          if (data.event.type === 'closed') peer.terminal = undefined;
          emit(channel, { deviceId, ...data });
        }
        return;
      }
      if (!PUSH_FORWARD_ALLOWLIST.has(channel)) return;
      const topic = topicForPush(channel, payload);
      if (!topic || !peer.topics.has(topic)) return;
      peer.access.assertCurrent();
      emit(push.REMOTE_PUSH, { deviceId, channel, payload, ...(ownerStamp ? { ownerStamp } : {}) });
    }
  }

  function bind(stream: Stream, owner: PushOwnerStamp, link: Link) {
    if (stream.binding && current(stream.binding)) return stream.binding;
    retire(stream);
    const binding: Binding = { owner, link, peers: new Map(), stop: () => {} };
    stream.binding = binding;
    binding.stop = link.webController.observe(event => {
      try { observe(stream, binding, event); }
      catch { if (stream.binding === binding) retire(stream); }
    });
    return binding;
  }

  async function request({ caller, body, signal, authorized, deliver }: WebRequest) {
    try {
      const streamId = body?.streamId;
      if (typeof streamId !== 'string') throw new WebDeviceError('PERMISSION_DENIED');
      const stream = streams.get(streamId);
      if (!stream || stream.caller !== caller || !stream.authorized() || !authorized())
        throw new WebDeviceError('PERMISSION_DENIED');
      const activeOwner = ports.owner();
      if (!activeOwner || !sameOwner(body.ownerStamp, activeOwner)) throw new WebDeviceError('OWNER_CHANGED');
      const owner = { ...activeOwner };
      const { method, deviceId } = body;
      const link = ports.link();
      if (link && method === op.GET_STATE) {
        const checkStartup = () => {
          signal.throwIfAborted();
          if (link !== ports.link() || !sameOwner(owner, ports.owner())) throw new WebDeviceError('OWNER_CHANGED');
          if (streams.get(streamId) !== stream || !authorized() || !stream.authorized()) throw new WebDeviceError('PERMISSION_DENIED');
        };
        signal.throwIfAborted();
        await link.webController.prepare(checkStartup);
        checkStartup();
      }
      if (!link?.webController.enabled()) {
        retire(stream);
        if (method === op.GET_STATE) return deliver(200, stoppedState());
        if (method === op.LIST_DEVICES) return deliver(200, { devices: [] });
        throw new WebDeviceError('DEVICE_LINK_NOT_CONNECTED');
      }
      const binding = bind(stream, owner, link);
      const check = () => {
        signal.throwIfAborted();
        if (stream.binding !== binding || !current(binding)) throw new WebDeviceError('OWNER_CHANGED');
        if (!authorized() || !stream.authorized()) throw new WebDeviceError('PERMISSION_DENIED');
      };
      check();
      if (method === op.GET_STATE) return deliver(200, { ...stoppedState(), linkStatus: link.desktopState().linkStatus });
      if (method === op.LIST_DEVICES) {
        const guard = { signal, assertCurrent: check };
        const result = await link.webController.directory(guard, () => link.listAccountDevices(guard));
        check();
        return deliver(200, {
          devices: result.devices.filter(device => !device.isSelf && device.deviceId !== link.getSelfDeviceId()
            && !isScopedPeer(device.deviceId) && isCindyApp(device.app)
            && (device.platform === 'linux' || device.platform === 'darwin' || device.platform === 'win32'))
            .map(device => deviceView({ ...device })),
          ...(result.accountDirectory ? { accountDirectory: true } : {}),
        });
      }
      if (typeof deviceId !== 'string' || !deviceId || deviceId.trim() !== deviceId || deviceId.length > 256
          || isScopedPeer(deviceId) || deviceId === link.getSelfDeviceId())
        throw new WebDeviceError('INVALID_PARAMS');
      let peer = binding.peers.get(deviceId);
      if (method === op.CLOSE_LINK) {
        if (peer) release(binding, deviceId, peer);
        return deliver(200, { ok: true, closeEpoch: ++stream.closeEpoch });
      }
      if (!peer) {
        if (method !== op.OPEN_LINK || binding.peers.size) throw new WebDeviceError('PERMISSION_DENIED');
        peer = { access: link.webController.capture(deviceId), topics: new Set(), connected: false };
        binding.peers.set(deviceId, peer);
      } else if (!peer.connected) {
        throw new WebDeviceError('DEVICE_LINK_BUSY');
      }
      const target = peer;
      const assertCurrent = () => {
        check();
        if (binding.peers.get(deviceId) !== target) throw new WebDeviceError('DEVICE_LINK_NOT_CONNECTED');
        target.access.assertCurrent();
      };
      const invoke = (channel: string, args: unknown[], background: boolean) =>
        target.access.invoke(channel, args, background, { assertCurrent, signal });
      assertCurrent();
      let result: unknown;
      if (method === op.OPEN_LINK) {
        try {
          result = await target.access.open(assertCurrent);
          assertCurrent();
          target.connected = true;
        } catch (error) {
          if (binding.peers.get(deviceId) === target) release(binding, deviceId, target);
          throw error;
        }
      } else if (method === 'web-viewer') {
        if (!target.viewer && body.action === 'state') {
          target.viewer = createWebViewer({
            deviceId, ice: ports.ice, invoke: target.access.invoke,
            isOwner: () => current(binding),
            assertCurrent() {
              if (stream.binding !== binding || !stream.authorized() || binding.peers.get(deviceId) !== target)
                throw new WebDeviceError('PERMISSION_DENIED');
            },
          }, body.name, body.handoff);
        }
        if (!target.viewer) throw new WebDeviceError('DEVICE_LINK_NOT_CONNECTED');
        result = await target.viewer.run(body);
        if (body.action === 'close') target.viewer = undefined;
      } else if (method === op.INVOKE && body.channel === DL_REMOTE_TERMINAL_CHANNEL) {
        const message = Array.isArray(body.args) && body.args.length === 1 && parseRemoteTerminalRequest(body.args[0]);
        if (!message) throw new WebDeviceError('INVALID_PARAMS');
        if (target.terminalBusy) throw new WebDeviceError('DEVICE_LINK_BUSY');
        if (message.op === 'open') {
          if (target.terminal || message.sessionId) throw new WebDeviceError('PERMISSION_DENIED');
        } else if (message.op !== 'status' && target.terminal?.sessionId !== message.sessionId) {
          throw new WebDeviceError('PERMISSION_DENIED');
        }
        const exclusive = message.op === 'open' || message.op === 'restart' || message.op === 'close';
        if (exclusive) target.terminalBusy = true;
        try {
          result = decodeWebDeviceReply(DL_REMOTE_TERMINAL_CHANNEL, await invoke(DL_REMOTE_TERMINAL_CHANNEL, [message], false));
          if (message.op === 'open' || message.op === 'restart') {
            const opened = parseRemoteTerminalOpenReply(result);
            if (!opened) throw new WebDeviceError('INTERNAL');
            try { assertCurrent(); }
            catch (error) { closeTerminal(binding, target, opened.sessionId); throw error; }
            target.terminal = { sessionId: opened.sessionId, generation: opened.generation };
          } else if (message.op === 'close') target.terminal = undefined;
        } finally {
          if (exclusive) target.terminalBusy = false;
        }
      } else if (method === op.INVOKE || method === 'device-link:confirm-skill-mutation') {
        result = await invokeWebDevice(body, invoke, assertCurrent);
      } else if (method === op.SUBSCRIBE || method === op.UNSUBSCRIBE) {
        const topics = topicsFrom(body.topics);
        await serialize(deviceId, async () => {
          assertCurrent();
          if (method === op.SUBSCRIBE) {
            const added = topics.filter(topic => !target.topics.has(topic));
            if (added.length + target.topics.size > 512) throw new WebDeviceError('DEVICE_LINK_BUSY');
            for (const topic of added) target.topics.add(topic);
            try {
              const args = [link.webController.subscription(topics)];
              decodeWebDeviceReply(DL_SUBSCRIBE_CHANNEL, await invoke(DL_SUBSCRIBE_CHANNEL, args, false));
            } catch (error) {
              for (const topic of added) target.topics.delete(topic);
              throw error;
            }
          } else {
            const removed = topics.filter(topic => target.topics.delete(topic));
            const drop = unused(binding, deviceId, removed);
            if (drop.length)
              decodeWebDeviceReply(DL_UNSUBSCRIBE_CHANNEL, await invoke(DL_UNSUBSCRIBE_CHANNEL, [{ topics: drop }], true));
          }
        });
        result = { ok: true };
      } else throw new WebDeviceError('INVALID_PARAMS');
      assertCurrent();
      deliver(200, result ?? null);
    } catch (error) {
      const failure = webDeviceFailure(error);
      deliver(failure.status, failure.body);
    }
  }

  return {
    request,
    signedIn: () => ports.signedIn?.() ?? Boolean(ports.owner()?.dataOwnerId),
    connect(caller: string, id: string | null, send: Stream['send'], authorized: Stream['authorized']) {
      if (!caller.startsWith('web:') || !id || !/^[a-zA-Z0-9_-]{16,80}$/.test(id) || !authorized()) return;
      const previous = streams.get(id);
      if (previous && previous.caller !== caller) return;
      if (previous) retire(previous);
      else if (streams.size >= 128) return;
      const stream: Stream = { caller, send, authorized, closeEpoch: previous?.closeEpoch ?? 0 };
      streams.set(id, stream);
      return () => {
        if (streams.get(id) === stream) streams.delete(id);
        retire(stream);
      };
    },
    revoke(caller: string) {
      for (const [id, stream] of streams) {
        if (stream.caller !== caller) continue;
        streams.delete(id);
        retire(stream);
      }
    },
  };
}
