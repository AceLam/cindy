import type { AgentNetClient } from '@cindy/agent-net-relay/client';
import { mergeAgentNetDeviceRow, type DeviceView } from '@cindy/device-link';
import type { DeviceLinkDeviceView } from '../../desktop/src/shared/deviceLinkIpc.js';
import type { DeviceDirectoryReadGuard } from './server-api.js';
import { WebDeviceError } from './web-device-invoke.js';

type List = { devices: DeviceLinkDeviceView[]; accountDirectory?: true };
type Directory = Pick<AgentNetClient, 'directory' | 'certificate'>;
type Ports = {
  member(): Directory | null;
  onlyEncrypted: boolean;
  disabled: ReadonlySet<string>;
  account(): Promise<List>;
  guard: DeviceDirectoryReadGuard;
};

export async function readWebDeviceDirectory(ports: Ports): Promise<List> {
  const { guard } = ports;
  guard.assertCurrent();
  const member = ports.member();
  if (!member) {
    if (ports.onlyEncrypted) throw new WebDeviceError('DEVICE_LINK_NOT_CONNECTED');
    return ports.account();
  }
  const [account, encrypted] = await Promise.allSettled([
    ports.onlyEncrypted ? null : ports.account(),
    member.directory(AbortSignal.any([guard.signal, AbortSignal.timeout(10_000)])),
  ]);
  guard.signal.throwIfAborted();
  guard.assertCurrent();
  if (member !== ports.member()) throw new WebDeviceError('DEVICE_LINK_NOT_CONNECTED');
  if (encrypted.status === 'rejected') {
    const error = encrypted.reason;
    if (error?.status === 401 || error?.status === 403 || error?.code === 'DEVICE_REVOKED'
      || error?.message === 'UNTRUSTED_DIRECTORY') throw new WebDeviceError('DEVICE_LINK_ACCESS_REVOKED');
    if (account.status === 'fulfilled' && account.value) return { devices: account.value.devices };
    throw new WebDeviceError('DEVICE_LINK_NOT_CONNECTED');
  }
  const listed = account.status === 'fulfilled' ? account.value : null;
  const merged = new Map(listed?.devices.map(row => [row.deviceId, row]));
  const { networkId, subject, deviceId: selfId } = member.certificate;
  for (const row of encrypted.value) {
    const { certificate, lastSeenAt } = row;
    if (certificate.networkId !== networkId || certificate.subject !== subject || certificate.deviceId === selfId) continue;
    const deviceId = certificate.deviceId;
    const projected: DeviceView = {
      deviceId, name: row.name || row.selfName || deviceId.slice(0, 8), selfName: row.selfName ?? null,
      platform: row.platform ?? null, app: row.app, appVersion: row.appVersion ?? null, isSelf: false,
      online: row.online, remoteControlEnabled: row.remoteControlEnabled, busy: row.busy === true,
      lastSeenAt: typeof lastSeenAt === 'number' && Number.isFinite(new Date(lastSeenAt).getTime())
        ? new Date(lastSeenAt).toISOString() : null,
      ...(typeof row.remoteDesktopEnabled === 'boolean' ? { remoteDesktopEnabled: row.remoteDesktopEnabled } : {}),
    };
    const previous = merged.get(deviceId);
    const { device } = mergeAgentNetDeviceRow(previous, projected);
    merged.set(deviceId, { ...device, controlEnabled: previous?.controlEnabled !== false && !ports.disabled.has(deviceId) });
  }
  return { devices: [...merged.values()], ...(listed?.accountDirectory || ports.onlyEncrypted ? { accountDirectory: true } : {}) };
}
