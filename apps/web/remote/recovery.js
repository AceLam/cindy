import { tr } from './ui.js';

const denied = error => ['DEVICE_LINK_ACCESS_REVOKED', 'DEVICE_LINK_REMOTE_DISABLED', 'OWNER_CHANGED'].includes(error?.code);
export const interrupted = error => error?.name === 'TypeError' || error?.name === 'AbortError'
  || ['DEVICE_LINK_NOT_CONNECTED', 'DEVICE_LINK_DEVICE_OFFLINE', 'DEVICE_LINK_DEVICE_UNRESPONSIVE',
    'DEVICE_LINK_TIMEOUT', 'HTTP_502', 'HTTP_503', 'HTTP_504'].includes(error?.code);

export function reconnectDevice({ link, deviceId, current, connected, retryHost, pause, restore, revoked }) {
  let retryTimer;
  let count = 0;
  let pending = false;
  let paused = false;
  let epoch = 0;

  function schedule() {
    if (!current() || !paused || pending || retryTimer) return;
    const delay = Math.min(30, 2 ** Math.min(count, 5));
    pause(tr('连接中断，' + delay + ' 秒后自动重试。', 'Disconnected. Retrying in ' + delay + 's.'), retry);
    retryTimer = setTimeout(() => { retryTimer = null; void recover(); }, delay * 1000);
  }

  function retry() {
    if (!current() || !paused || pending) return;
    clearTimeout(retryTimer);
    retryTimer = null;
    if (!connected()) retryHost();
    void recover();
  }

  async function recover() {
    if (!current() || !paused || pending) return;
    if (!connected()) { count++; schedule(); return; }
    const start = epoch;
    const valid = () => current() && start === epoch;
    pending = true;
    count++;
    pause(tr('正在重新连接…', 'Reconnecting…'));
    try {
      const state = await link.getState();
      if (!valid() || state.linkStatus !== 'online') return;
      const result = await link.listDevices();
      if (!valid()) return;
      const selected = result.devices.find(d => d.deviceId === deviceId && !d.isSelf);
      if (!selected) {
        if (result.accountDirectory) revoked();
        return;
      }
      if (selected.controlEnabled === false || (selected.online && selected.remoteControlEnabled === false)) return revoked();
      if (!selected.online || !selected.remoteControlEnabled) return;
      await link.openLink(deviceId);
      if (!valid()) return;
      await link.subscribe(deviceId, ['sessions']);
      if (!valid()) return;
      paused = false;
      await restore(selected);
      if (valid() && !paused) count = 0;
    } catch (error) {
      if (!valid()) return;
      if (denied(error) || error?.code === 'PERMISSION_DENIED') return revoked();
      paused = true;
    } finally {
      pending = false;
      schedule();
    }
  }

  return {
    retry,
    lost(error) {
      if (!current()) return;
      if (denied(error)) return revoked();
      if (!paused) {
        paused = true;
        epoch++;
        if (pending) pause(tr('连接中断，等待重试…', 'Disconnected. Waiting to retry…'));
      } else if (pending && !error) epoch++;
      schedule();
    },
    get paused() { return paused; },
    get epoch() { return epoch; },
    dispose() { epoch++; clearTimeout(retryTimer); },
  };
}
