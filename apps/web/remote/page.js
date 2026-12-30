import { button, el, empty, icon, problem, tr } from './ui.js';
import { styles } from './styles.js';
import { mountWorkspace } from './workspace.js';
import { interrupted, reconnectDevice } from './recovery.js';

const platform = device => ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' })[device.platform] || device.platform;
const allowed = device => device.online && device.remoteControlEnabled && device.controlEnabled !== false;

export function startDevicePage(root, api) {
  const sheet = el('style', '', styles);
  document.head.append(sheet);
  const link = api.deviceLink;
  let choice;
  let lifetime = 0;
  let reading = 0;
  let workspace;
  let recovery;
  let account;
  let opening = false;
  let online = false;
  let devices = [];
  let notice = '';
  let exitReason = '';
  let disconnected = false;
  const available = () => online && !disconnected;
  const brand = () => el('div', 'brand', icon('tasks'), 'Cindy');
  const reload = () => { void refresh(); };
  const revoked = () => leave(tr('此设备的访问权限已失效。', 'Access to this device has expired.'));

  function picker() {
    if (workspace) return;
    document.title = tr('选择设备', 'Select device') + ' · Cindy';
    const responsive = el('div', 'device-list');
    for (const device of devices) {
      const enabled = allowed(device);
      const label = !device.online ? tr('离线', 'Offline') : !enabled ? tr('未允许控制', 'Control disabled')
        : choice === device ? tr('连接中…', 'Connecting…') : tr('连接', 'Connect');
      const row = el('button', 'device-row', el('span', 'glyph-box', icon('desktop')),
        el('span', 'device-meta', el('strong', 'ellipsis', device.name),
          el('small', '', [platform(device), device.appVersion].filter(Boolean).join(' · '))),
        el('span', 'row-action', enabled && el('i', 'dot'), label, enabled && icon('right')));
      row.disabled = !enabled || opening || !available();
      row.addEventListener('click', () => { void select(device); });
      responsive.append(row);
    }
    const refreshButton = button(tr('刷新', 'Refresh'), () => { exitReason = ''; reload(); }, 'refresh', 'quiet');
    refreshButton.disabled = opening || disconnected;
    const status = el('div', 'notice', notice || exitReason);
    status.setAttribute('role', 'status');
    if (!devices.length && !notice) responsive.append(empty(
      online ? tr('没有其他电脑', 'No other computers') : tr('正在连接 Agent-Net…', 'Connecting to Agent-Net…'),
      online ? tr('在另一台电脑登录同一账号，并允许远程控制。', 'Sign in on another computer and enable remote control.') : '',
      'desktop'));
    root.replaceChildren(el('section', 'picker',
      el('header', 'page-top', brand(), button(tr('退出登录', 'Sign out'), () => {
        void api.authLogout().catch(() => { notice = tr('退出失败，请重试', 'Could not sign out'); picker(); });
      }, 'exit', 'quiet')),
      el('div', 'chooser', el('div', 'kicker', 'Agent-Net'),
        el('div', 'spread', el('h1', '', tr('选择设备', 'Select a device')), refreshButton),
        el('p', 'muted', tr('选择要使用的电脑，查看它的任务和文件。', 'Choose a computer to access its tasks and files.')),
        status, responsive)));
  }

  async function refresh() {
    if (choice || disconnected) return;
    const seq = ++reading;
    try {
      const state = await link.getState();
      if (seq !== reading || choice) return;
      online = state.linkStatus === 'online';
      if (!online) {
        devices = [];
        notice = state.linkStatus === 'stopped' ? tr('Agent-Net 尚未就绪。请检查 Host 登录状态和 Agent-Net 开关。',
          'Agent-Net is unavailable. Check your Host sign-in and Agent-Net settings.') : '';
        picker();
        return;
      }
      const result = await link.listDevices();
      if (seq !== reading || choice) return;
      devices = result.devices.filter(d => !d.isSelf && ['darwin', 'win32', 'linux'].includes(d.platform))
        .sort((a, b) => Number(allowed(b)) - Number(allowed(a)) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
      notice = '';
    } catch (error) {
      if (seq !== reading || choice) return;
      devices = [];
      notice = problem(error);
    }
    picker();
  }

  function leave(reason, close = true) {
    const previous = choice;
    lifetime++;
    reading++;
    recovery?.dispose();
    recovery = null;
    workspace?.dispose();
    workspace = null;
    choice = null;
    opening = false;
    devices = [];
    exitReason = previous ? reason : '';
    notice = reason;
    if (close && previous) void link.closeLink(previous.deviceId).catch(() => {});
    picker();
    if (available()) void refresh();
  }

  async function select(device) {
    if (choice || !available() || !allowed(device)) return;
    const epoch = ++lifetime;
    reading++;
    choice = device;
    opening = true;
    exitReason = '';
    notice = '';
    picker();
    const id = device.deviceId;
    const current = () => epoch === lifetime && choice === device;
    const invoke = async (channel, args = [], scheduling) => {
      const generation = recovery?.epoch;
      if (!current() || recovery?.paused) throw new Error('DEVICE_CHANGED');
      try {
        const result = await link.invoke(id, channel, args, scheduling);
        if (!current() || recovery?.epoch !== generation) throw new Error('DEVICE_CHANGED');
        return result;
      } catch (error) {
        if (current() && generation === recovery?.epoch) {
          if (interrupted(error)) recovery?.lost(error);
          else if (['DEVICE_LINK_ACCESS_REVOKED', 'DEVICE_LINK_REMOTE_DISABLED', 'OWNER_CHANGED'].includes(error?.code))
            leave(problem(error));
        }
        throw error;
      }
    };
    try {
      await link.openLink(id);
      if (!current()) return;
      await link.subscribe(id, ['sessions']);
      if (!current()) return;
      opening = false;
      document.title = device.name + ' · Cindy';
      recovery = reconnectDevice({
        link, deviceId: id, current, connected: () => !disconnected, revoked,
        retryHost: () => api.hostConnection.retry(),
        pause: (message, retry) => workspace?.pause(message, retry),
        restore: selected => {
          Object.assign(device, selected);
          document.title = device.name + ' · Cindy';
          return workspace?.resume();
        },
      });
      workspace = mountWorkspace({
        root, api, device, invoke, current, leave: () => leave(''),
        subscribe: topic => current() && !recovery.paused ? link.subscribe(id, [topic]) : Promise.resolve(false),
        unsubscribe: topic => current() && !recovery.paused ? link.unsubscribe(id, [topic]) : Promise.resolve(),
      });
    } catch (error) {
      if (!current()) return;
      choice = null;
      opening = false;
      notice = problem(error);
      void link.closeLink(id).catch(() => {});
      picker();
    }
  }

  picker();
  const lost = tr('连接已断开。', 'Disconnected.');
  const interruptedConnection = () => recovery ? recovery.lost() : leave(lost, false);
  api.hostConnection.onStateChanged(({ status }) => {
    if (status === 'connected') disconnected = false;
    else if (status === 'authorization-required') {
      disconnected = true;
      leave(tr('浏览器配对已过期，请重新配对。', 'Pair this browser again to continue.'), false);
    } else if (status === 'disconnected') {
      disconnected = true;
      interruptedConnection();
    }
  });
  link.onStatusChanged(({ status }) => {
    online = status === 'online';
    if (online && recovery?.paused) recovery.retry();
    else if (online) reload();
    else if (choice) interruptedConnection();
    else if (!disconnected) reload();
  });
  link.onPresenceChanged(event => {
    if (event.deviceId === choice?.deviceId) {
      if (!event.online) interruptedConnection();
      else if (event.remoteControlEnabled === false) revoked();
      else recovery?.retry();
    }
    else if (!choice) reload();
  });
  link.onAccessRevoked(event => { if (event.deviceId === choice?.deviceId) revoked(); });
  link.onPeerLinkReset(event => { if (event.deviceId === choice?.deviceId) interruptedConnection(); });
  link.onRemotePush(event => {
    if (!recovery?.paused && choice?.deviceId === event.deviceId) workspace?.receive(event);
  });
  api.onAuthStateChange(auth => {
    if (!auth.dataOwnerId) { leave(lost, false); location.replace('/'); return; }
    if (account && (account.dataOwnerId !== auth.dataOwnerId || account.ownerGeneration !== auth.ownerGeneration))
      leave(lost, false);
    account = auth;
  });
  window.addEventListener('online', () => recovery?.retry());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recovery?.retry(); });
}
