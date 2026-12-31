import { createWebDeviceTerminal } from './webDeviceTerminal.js';

function takeTarget() {
  const url = new URL(location.href);
  const id = url.searchParams.get('deviceTab');
  if (!id || !/^[\w-]{16,80}$/.test(id)) return null;
  const key = 'cindy-device-tab-' + id;
  const target = JSON.parse(window.sessionStorage.getItem(key) ?? 'null');
  window.sessionStorage.removeItem(key);
  if (!target || url.searchParams.get(target.view) !== '1') return null;
  window.opener = null;
  return target;
}

function unwrap(reply) {
  if (!reply?.ok) throw new Error(reply?.code ?? 'DESKTOP_UNAVAILABLE');
  return reply.result;
}

export function createWebDeviceWindows({ ownerStamp, invoke, remote, emit, listen, ready }) {
  const handoffs = window.sessionStorage;
  const target = takeTarget();
  const viewers = new Map();
  const active = () => {
    for (const [id, tab] of viewers) if (tab.closed) viewers.delete(id);
    return [...viewers.keys()];
  };
  function open(view, { deviceId, name, handoff }) {
    if (!deviceId || !ownerStamp().dataOwnerId) throw new Error('DEVICE_LINK_NOT_CONNECTED');
    const viewer = view === 'remoteDesktopViewer';
    if (viewer && active().includes(deviceId)) {
      viewers.get(deviceId).focus();
      return;
    }
    const url = new URL('/', location.href);
    const id = window.crypto.randomUUID();
    const key = 'cindy-device-tab-' + id;
    url.searchParams.set(view, '1');
    url.searchParams.set('deviceTab', id);
    handoffs.setItem(key, JSON.stringify({ view, deviceId, name, handoff, owner: ownerStamp() }));
    try {
      const tab = window.open(url.href, '_blank');
      if (!tab) throw new Error('WINDOW_OPEN_FAILED');
      if (viewer) {
        viewers.set(deviceId, tab);
        emit('onActiveRemoteDesktopTargetsChanged', active());
      }
    } finally { handoffs.removeItem(key); }
  }
  let opening;
  async function wait() {
    await ready();
    const stamp = ownerStamp();
    if (!target || !stamp.dataOwnerId || stamp.dataOwnerId !== target.owner.dataOwnerId
      || stamp.ownerGeneration !== target.owner.ownerGeneration) throw new Error('OWNER_CHANGED');
    opening ??= remote.openLink(target.deviceId).catch(error => { opening = null; throw error; });
    await opening;
  }
  const viewer = target?.view === 'remoteDesktopViewer';
  const terminal = target?.view === 'deviceTerminal'
    ? createWebDeviceTerminal({ target: { deviceId: target.deviceId, name: target.name }, ready: wait,
        request: remote.invoke, emit, listen }) : null;
  function call(action, generation, value, extra) {
    return invoke('web-viewer', { deviceId: target.deviceId, action, generation, value, ...extra });
  }
  const fullscreen = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  const viewerApi = {
    async state() {
      await wait();
      return call('state', undefined, undefined, { name: target.name, handoff: target.handoff });
    },
    async rendererReady() {},
    async presentationReady() {},
    async resize() {},
    fullscreen,
    request: (generation, value, attempt) => call('request', generation, value, { attempt }).then(unwrap),
    ice: (generation, attempt, direct) => call('ice', generation, direct, { attempt }),
    inputFocus: (generation, focused) => call('focus', generation, focused),
    preferences: (generation, patch) => call('preferences', generation, patch),
    resolution: (generation, displayId, value) => call('resolution', generation, value, { displayId }),
    safety: (generation, retry) => call('safety', generation, retry),
    async clipboard(generation, action) {
      const text = action === 'paste' ? await navigator.clipboard.readText() : undefined;
      const result = unwrap(await call('clipboard', generation, action, { text }));
      if (action === 'copy') await navigator.clipboard.writeText(result);
    },
    async close(generation) {
      try { await call('close', generation); }
      finally { window.close(); }
    },
    onActive: cb => listen('remoteDesktopViewer.onActive', cb),
    onLocale: cb => listen('remoteDesktopViewer.onLocale', cb),
    onCloseRequested: cb => listen('remoteDesktopViewer.onCloseRequested', cb),
    onHidden(cb) {
      const update = () => cb(document.hidden);
      document.addEventListener('visibilitychange', update);
      return () => document.removeEventListener('visibilitychange', update);
    },
  };
  window.addEventListener('focus', () => {
    const count = viewers.size;
    const ids = active();
    if (count !== ids.length) emit('onActiveRemoteDesktopTargetsChanged', ids);
  });
  if (target) {
    document.addEventListener('fullscreenchange', () => emit('onFullscreenChange', !!document.fullscreenElement));
  }
  return {
    terminal,
    disconnect(deviceId) {
      if (deviceId && target?.deviceId !== deviceId) return;
      opening = null;
      terminal?.disconnect();
      if (viewer) emit('remoteDesktopViewer.onActive', { active: false, generation: Number.MAX_SAFE_INTEGER, target: null });
      viewers.clear();
    },
    values: {
      ...(viewer ? { remoteDesktopViewer: viewerApi } : {}),
      ...(terminal ? { deviceTerminal: terminal.api } : {}),
    },
    routes: {
      openDeviceTerminal: ([device]) => open('deviceTerminal', device),
      openRemoteDesktop: ([device]) => open('remoteDesktopViewer', device),
      getActiveRemoteDesktopTargets: active,
      ...(target ? {
        windowClose: () => window.close(),
        windowMaximize: fullscreen,
        windowMinimize: () => window.blur(),
        getWindowMaximizedState: () => !!document.fullscreenElement,
        getFullscreenState: () => !!document.fullscreenElement,
      } : {}),
    },
  };
}
