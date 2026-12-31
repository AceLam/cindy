const eligible = device => device.online && device.remoteControlEnabled && device.controlEnabled !== false;
const revoked = new Set(['DEVICE_LINK_ACCESS_REVOKED', 'DEVICE_LINK_REMOTE_DISABLED', 'OWNER_CHANGED']);
const interrupted = new Set(['DEVICE_LINK_NOT_CONNECTED', 'DEVICE_LINK_DEVICE_OFFLINE',
  'DEVICE_LINK_DEVICE_UNRESPONSIVE', 'DEVICE_LINK_TIMEOUT', 'HTTP_502', 'HTTP_503', 'HTTP_504']);

function unavailable(code = 'DEVICE_LINK_NOT_CONNECTED') {
  return Object.assign(new Error('[' + code + '] Remote workspace unavailable'), { code });
}

export function createWebDeviceWorkspace({ bridge, listen, emit, ownerStamp, retryHost, exit }) {
  const raw = bridge.routes;
  const getState = () => raw['deviceLink.getState']([]);
  const directory = () => raw['deviceLink.listDevices']([]);
  const listeners = new Set();
  const topics = new Set(['sessions']);
  let snapshot = { phase: 'waiting', devices: [], device: null, error: null };
  let online = false;
  let epoch = 0;
  let reading = 0;
  let attempts = 0;
  let connecting = false;
  let timer;
  let opened;
  const active = () => snapshot.phase === 'connected';
  const current = version => version === epoch && snapshot.phase !== 'closed';

  function publish(patch) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  function leave(reason) {
    if (snapshot.phase === 'closed') return;
    const id = snapshot.device?.deviceId;
    ++epoch;
    ++reading;
    clearTimeout(timer);
    topics.clear();
    publish({ phase: 'closed', device: null, devices: [] });
    if (id && online) void raw['deviceLink.closeLink']([id]).catch(() => {});
    exit(reason);
  }

  async function refresh() {
    if (!online || snapshot.device || snapshot.phase === 'closed') return;
    const seq = ++reading;
    const valid = () => seq === reading && online && !snapshot.device;
    try {
      const state = await getState();
      if (!valid()) return;
      if (state.linkStatus !== 'online') {
        publish({ phase: 'waiting', devices: [], error: state.linkStatus === 'stopped' ? 'stopped' : null });
        return;
      }
      const result = await directory();
      if (!valid()) return;
      const devices = result.devices.filter(d => !d.isSelf && ['darwin', 'win32', 'linux'].includes(d.platform))
        .sort((a, b) => Number(eligible(b)) - Number(eligible(a)) || Number(b.online) - Number(a.online)
          || a.name.localeCompare(b.name));
      publish({ phase: 'ready', devices, error: null });
    } catch {
      if (valid()) publish({ phase: 'ready', devices: [], error: 'directory' });
    }
  }

  function schedule() {
    if (snapshot.phase !== 'reconnecting' || connecting || timer) return;
    const seconds = Math.min(30, 2 ** Math.min(attempts, 5));
    timer = setTimeout(retry, seconds * 1000);
    publish({ seconds });
  }

  function lost() {
    if (!snapshot.device || snapshot.phase === 'closed') return;
    if (snapshot.phase !== 'reconnecting' || connecting) {
      ++epoch;
      publish({ phase: 'reconnecting', seconds: 0 });
    }
    schedule();
  }

  function retry() {
    if (snapshot.phase !== 'reconnecting' || connecting) return;
    clearTimeout(timer);
    timer = undefined;
    if (!online) {
      retryHost();
      ++attempts;
      schedule();
      return;
    }
    void connect(snapshot.device, true);
  }

  async function connect(device, recovering) {
    const id = device.deviceId;
    const version = ++epoch;
    ++reading;
    connecting = true;
    if (recovering) ++attempts;
    publish({ phase: recovering ? 'reconnecting' : 'opening', device, seconds: 0, error: null });
    try {
      if (recovering) {
        const state = await getState();
        if (!current(version) || state.linkStatus !== 'online') return;
        const result = await directory();
        if (!current(version)) return;
        const next = result.devices.find(item => item.deviceId === id && !item.isSelf);
        if (!next) {
          if (result.accountDirectory) leave('revoked');
          return;
        }
        if (next.controlEnabled === false || (next.online && !next.remoteControlEnabled)) return leave('revoked');
        if (!eligible(next)) return;
        device = next;
      }
      const accepted = await raw['deviceLink.openLink']([id]);
      if (!current(version)) return;
      const all = [...topics];
      for (let i = 0; i < all.length; i += 128) {
        await raw['deviceLink.subscribe']([id, all.slice(i, i + 128)]);
        if (!current(version)) return;
      }
      if (recovering) {
        await raw['deviceLink.invoke']([id, 'local-db:sessions:list', [1, 'active', { fresh: true }]]);
        if (!current(version)) return;
      }
      opened = accepted;
      attempts = 0;
      publish({ phase: 'connected', device: Object.freeze({ ...device }), devices: [] });
      if (recovering) {
        emit('deviceLink.onStatusChanged', { status: 'online' }, ownerStamp());
        emit('deviceLink.onPeerLinkReopened', { deviceId: id }, ownerStamp());
        emit('deviceLink.onDeviceDirectoryInvalidated', {}, ownerStamp());
      }
    } catch (error) {
      if (!current(version)) return;
      if (recovering) {
        if (revoked.has(error?.code) || error?.code === 'PERMISSION_DENIED') leave('revoked');
      } else {
        await raw['deviceLink.closeLink']([id]).catch(() => {});
        if (current(version)) publish({ phase: 'ready', device: null, error: 'connect' });
      }
    } finally {
      connecting = false;
      schedule();
    }
  }

  async function scoped(path, args) {
    const id = path.startsWith('deviceLink.') ? args[0] : args[0]?.deviceId;
    if (!id || snapshot.device?.deviceId !== id) throw unavailable('PERMISSION_DENIED');
    if (!active()) throw unavailable();
    const version = epoch;
    try {
      if (path === 'deviceLink.invoke' && args[1] === 'maker:input:enqueue') {
        const [sessionId, input] = args[2];
        const task = await raw[path]([id, 'local-db:sessions:get', [sessionId]]);
        if (!current(version)) throw unavailable();
        if (!task || task.id !== sessionId || task.status !== 'active') throw unavailable('PRECONDITION_FAILED');
        if (input?.createOpts) {
          const opts = { ...input.createOpts };
          if (task.workingDir) opts.workingDir = task.workingDir;
          if (task.sdkSessionId) opts.resumeSessionId = task.sdkSessionId;
          if (task.agentKind) opts.agentKind = task.agentKind === 'cc' ? 'claude-code' : task.agentKind;
          if (task.model) opts.model = task.model;
          if ('providerId' in task) opts.providerId = task.providerId;
          args = [id, args[1], [sessionId, { ...input, createOpts: opts, ...(task.model ? { model: task.model } : {}) },
            ...args[2].slice(2)], ...args.slice(3)];
        }
      }
      const result = await raw[path](args);
      if (!current(version)) throw unavailable();
      if (path === 'deviceLink.subscribe') for (const topic of args[1]) topics.add(topic);
      if (path === 'deviceLink.unsubscribe') for (const topic of args[1]) topics.delete(topic);
      return result;
    } catch (error) {
      if (current(version)) {
        if (revoked.has(error?.code)) leave('revoked');
        else if (interrupted.has(error?.code) || error?.name === 'TypeError' || error?.name === 'AbortError') lost();
      }
      throw error;
    }
  }

  listen('hostConnection.onStateChanged', ({ status }) => {
    online = status === 'connected';
    if (status === 'authorization-required') return leave('pairing');
    if (!online) {
      ++reading;
      if (snapshot.device) lost();
      else if (snapshot.phase !== 'closed') publish({ phase: 'waiting', devices: [] });
    } else if (snapshot.device) retry();
    else void refresh();
  });
  listen('deviceLink.onStatusChanged', ({ status }) => {
    if (status === 'online') {
      if (!connecting && snapshot.phase === 'reconnecting') retry();
      else if (!snapshot.device) void refresh();
    } else if (snapshot.device) lost();
    else if (snapshot.phase !== 'closed') {
      ++reading;
      publish({ phase: 'waiting', devices: [], error: status === 'stopped' ? 'stopped' : null });
    }
  });
  listen('deviceLink.onPresenceChanged', event => {
    if (!snapshot.device) void refresh();
    else if (event.deviceId === snapshot.device.deviceId) {
      if (!event.online) lost();
      else if (event.remoteControlEnabled === false) leave('revoked');
      else retry();
    }
  });
  listen('deviceLink.onDeviceDirectoryInvalidated', () => { if (!snapshot.device) void refresh(); });
  listen('deviceLink.onAccessRevoked', event => { if (event.deviceId === snapshot.device?.deviceId) leave('revoked'); });
  listen('deviceLink.onPeerLinkReset', event => { if (event.deviceId === snapshot.device?.deviceId) lost(); });
  window.addEventListener('online', retry);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) retry(); });

  const routes = {
    'deviceLink.listDevices': async () => {
      if (!active()) return { devices: snapshot.device ? [{ ...snapshot.device, online: false }] : [] };
      const version = epoch;
      const result = await directory();
      if (!current(version)) throw unavailable();
      const devices = result.devices.filter(item => item.deviceId === snapshot.device.deviceId && !item.isSelf);
      if (!devices.length && result.accountDirectory) leave('revoked');
      else if (devices[0]?.controlEnabled === false || (devices[0]?.online && !devices[0].remoteControlEnabled)) leave('revoked');
      else if (!devices[0]?.online) lost();
      if (!current(version)) throw unavailable();
      return { ...result, devices };
    },
    'deviceLink.openLink': async ([id]) => {
      if (!active() || snapshot.device.deviceId !== id) throw unavailable();
      return opened;
    },
    'deviceLink.closeLink': async ([id]) => {
      if (snapshot.device?.deviceId !== id) throw unavailable();
      leave();
      return { ok: true };
    },
    'deviceLink.unsubscribe': args => {
      const list = args[1].filter(topic => topic !== 'sessions');
      if (!list.length && active() && args[0] === snapshot.device.deviceId) return { ok: true };
      return scoped('deviceLink.unsubscribe', [args[0], list]);
    },
  };
  for (const key of ['deviceLink.invoke', 'deviceLink.subscribe', 'deviceLink.confirmSkillMutation',
    'openDeviceTerminal', 'openRemoteDesktop']) routes[key] = args => scoped(key, args);
  return {
    routes,
    accepts: event => !snapshot.device || event.deviceId === snapshot.device.deviceId,
    active,
    ownerChanged() {
      ++reading;
      if (snapshot.device) leave();
      else {
        publish({ phase: 'waiting', devices: [], error: null });
        void refresh();
      }
    },
    api: Object.freeze({
      getSnapshot: () => snapshot,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      refresh, retry, leave: () => leave(),
      select(id) {
        const device = snapshot.devices.find(item => item.deviceId === id);
        if (snapshot.phase === 'ready' && !connecting && online && device && eligible(device)) return connect(device, false);
      },
    }),
  };
}
