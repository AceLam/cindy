import { createRemoteReadBridge } from '../desktop/src/preload/remoteReadBridge.ts';
import { DEVICE_LINK_INVOKE as op, DEVICE_LINK_PUSH as push } from '../desktop/src/shared/deviceLinkIpc.ts';
import { DL_REMOTE_TERMINAL_EVENT_CHANNEL } from '../../packages/device-link/src/remoteTerminal.ts';
import { REMOTE_DESKTOP_CHANNEL } from '../../packages/device-link/src/remoteDesktop.ts';
import { createWebDeviceWindows } from './webDeviceWindows.js';

const events = new Map([
  [push.STATUS_CHANGED, 'deviceLink.onStatusChanged'],
  [push.PRESENCE_CHANGED, 'deviceLink.onPresenceChanged'],
  [push.ACCESS_REVOKED, 'deviceLink.onAccessRevoked'],
  [push.PEER_LINK_RESET, 'deviceLink.onPeerLinkReset'],
  [push.PEER_LINK_CLOSED, 'deviceLink.onPeerLinkReset'],
  [push.PEER_LINK_REOPENED, 'deviceLink.onPeerLinkReopened'],
  [push.REMOTE_PUSH, 'deviceLink.onRemotePush'],
  [push.DEVICE_DIRECTORY_INVALIDATED, 'deviceLink.onDeviceDirectoryInvalidated'],
]);

function offline() {
  return Object.assign(new Error('[DEVICE_LINK_NOT_CONNECTED] Browser Device Link is disconnected'), {
    code: 'DEVICE_LINK_NOT_CONNECTED',
  });
}

export function createWebDeviceLink({ requestHost, ownerStamp, emit, listen, stopped }) {
  let streamId;
  const listeners = new Map();
  let connected = false;
  let lifetime = new AbortController();
  let markReady;
  const ready = new Promise(resolve => { markReady = resolve; });

  function matches(stamp) {
    const current = ownerStamp();
    return !!stamp?.dataOwnerId && stamp.dataOwnerId === current.dataOwnerId
      && stamp.ownerGeneration === current.ownerGeneration;
  }

  async function checkDesktop(body, lifetimeSignal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    lifetimeSignal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('[DEVICE_LINK_TIMEOUT] Desktop capability check')), 15_000);
    try {
      return await requestHost('/api/web-device-link', body, 'POST', controller.signal);
    } finally {
      clearTimeout(timer);
      lifetimeSignal.removeEventListener('abort', cancel);
    }
  }

  async function invoke(method, input = {}) {
    const owner = ownerStamp();
    if (!connected || !owner.dataOwnerId) throw offline();
    const { signal } = lifetime;
    const body = { ...input, method, streamId, ownerStamp: owner };
    const result = method === op.INVOKE && input.channel === REMOTE_DESKTOP_CHANNEL && input.args?.[0]?.op === 'capabilities'
      ? await checkDesktop(body, signal)
      : await requestHost('/api/web-device-link', body, 'POST', signal);
    if (signal.aborted || !matches(owner)) throw offline();
    return result;
  }

  const remote = createRemoteReadBridge({
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(listener);
    },
    invoke,
  });
  const windows = createWebDeviceWindows({ ownerStamp, invoke, remote, emit, listen, ready: () => ready });

  function notify(channel, payload) {
    for (const listener of listeners.get(channel) ?? []) listener(undefined, payload);
    const event = events.get(channel);
    if (event) emit(event, payload, ownerStamp());
  }

  function reset() {
    windows.disconnect();
    lifetime.abort();
    lifetime = new AbortController();
    notify('auth:state-change');
  }

  async function refresh() {
    const { signal } = lifetime;
    if (!connected || !ownerStamp().dataOwnerId) return;
    try {
      const state = await invoke(op.GET_STATE);
      if (signal.aborted) return;
      notify(push.STATUS_CHANGED, { status: state.linkStatus });
    } catch {
      if (!signal.aborted) notify(push.STATUS_CHANGED, { status: 'stopped' });
    }
  }

  return {
    child: !!windows.terminal || !!windows.values.remoteDesktopViewer,
    streamId() { streamId = window.crypto.randomUUID(); return streamId; },
    values: windows.values,
    ownerChanged() {
      reset();
      if (connected) {
        notify(push.STATUS_CHANGED, { status: 'stopped' });
        void refresh();
      }
    },
    connection(status) {
      const wasConnected = connected;
      connected = status === 'connected';
      if (connected) markReady();
      if (connected && !wasConnected) void refresh();
      if (!connected && (wasConnected || status === 'authorization-required')) {
        reset();
        notify(push.STATUS_CHANGED, { status: status === 'authorization-required' ? 'stopped' : 'connecting' });
      }
    },
    event({ streamId: source, ownerStamp: stamp, channel, payload }) {
      if (!connected || source !== streamId || !matches(stamp)) return;
      if (channel === DL_REMOTE_TERMINAL_EVENT_CHANNEL) return windows.terminal?.event(payload);
      if (channel === push.ACCESS_REVOKED || channel === push.PEER_LINK_CLOSED
        || (channel === push.PRESENCE_CHANGED && (!payload.online || payload.remoteControlEnabled === false)))
        windows.disconnect(payload.deviceId);
      if (events.has(channel)) notify(channel, payload);
    },
    routes: {
      ...windows.routes,
      'deviceLink.getState': () => connected && ownerStamp().dataOwnerId ? invoke(op.GET_STATE) : stopped,
      'deviceLink.listDevices': () => connected && ownerStamp().dataOwnerId ? invoke(op.LIST_DEVICES) : { devices: [] },
      'deviceLink.openLink': ([id]) => remote.openLink(id),
      'deviceLink.closeLink': ([id]) => remote.closeLink(id),
      'deviceLink.invoke': ([id, channel, args, scheduling]) => remote.invoke(id, channel, args ?? [], scheduling),
      'deviceLink.subscribe': ([deviceId, topics]) => invoke(op.SUBSCRIBE, { deviceId, topics }),
      'deviceLink.unsubscribe': ([deviceId, topics]) => connected ? invoke(op.UNSUBSCRIBE, { deviceId, topics }) : { ok: true },
      'deviceLink.confirmSkillMutation': ([deviceId, operationId]) =>
        invoke('device-link:confirm-skill-mutation', { deviceId, operationId }),
      'deviceLink.mirrorCache.getSessionList': () => ({ devices: [] }),
      'deviceLink.mirrorCache.getMessages': () => ({ messages: [] }),
      'deviceLink.mirrorCache.getPluginIcons': () => ({ refs: [], icons: {} }),
      'deviceLink.mirrorCache.putMessages': () => undefined,
      'deviceLink.mirrorCache.putPluginIcons': () => undefined,
    },
  };
}
