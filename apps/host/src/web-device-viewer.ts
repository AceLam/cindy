import {
  isRemoteDesktopConnectionRoute, isRemoteDesktopIdleMinutes, REMOTE_DESKTOP_CHANNEL,
  type DesktopVideoIceConfig, type InvokeResultPayload, type RemoteDesktopRequest,
} from '@cindy/device-link';
import { RemoteViewerConnection, viewerFailure } from '../../desktop/src/main/remote-desktop-viewer/connection.js';
import {
  DEFAULT_VIEWER_PREFERENCES, type RememberedViewerResolution, type RemoteViewerPreferences,
} from '../../desktop/src/shared/remoteDesktopViewer.js';
import type { DeviceDirectoryReadGuard } from './server-api.js';
import { WebDeviceError } from './web-device-invoke.js';

export type LoadViewerIce = (deviceId: string) => Promise<DesktopVideoIceConfig>;
type ViewerPorts = {
  deviceId: string;
  isOwner(): boolean;
  assertCurrent(): void;
  ice?: LoadViewerIce;
  invoke(channel: string, args: unknown[], background: boolean, guard: DeviceDirectoryReadGuard): Promise<InvokeResultPayload>;
};

export function createWebViewer(ports: ViewerPorts, name: unknown, handoff: unknown) {
  let preferences = { ...DEFAULT_VIEWER_PREFERENCES, captureSystemShortcuts: false, clipboardSync: false };
  const resolutions = new Map<string, RememberedViewerResolution>();
  let text = '';
  let focused = true;
  const connection = new RemoteViewerConnection({
    owner: () => ports.isOwner() ? 'current' : 'expired',
    focused: () => focused,
    readClipboard: () => text,
    writeClipboard: value => { text = value; },
    preferences: () => preferences,
    async savePreferences(_device, patch: Partial<RemoteViewerPreferences>) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.entries(patch).some(([key, value]) =>
        !Object.hasOwn(DEFAULT_VIEWER_PREFERENCES, key) || (key === 'idleTimeoutMinutes'
          ? !isRemoteDesktopIdleMinutes(value) : key === 'connectionRoute'
            ? !isRemoteDesktopConnectionRoute(value) : typeof value !== 'boolean')))
        throw new Error('INVALID_REQUEST');
      preferences = { ...preferences, ...patch, clipboardSync: false, captureSystemShortcuts: false };
      return preferences;
    },
    resolution: (_device, id) => resolutions.get(id) ?? null,
    async saveResolution(_device, id, value) {
      if (value) resolutions.set(id, value);
      else resolutions.delete(id);
    },
    async request(id: string, message: RemoteDesktopRequest, check, signal) {
      const assertCurrent = () => {
        if (id !== ports.deviceId || !ports.isOwner()) throw new Error('DESKTOP_STOPPED');
        if (message.op !== 'stop') ports.assertCurrent();
        check();
      };
      assertCurrent();
      const reply = await ports.invoke(REMOTE_DESKTOP_CHANNEL, [message], false, {
        signal: signal ?? AbortSignal.timeout(90_000), assertCurrent,
      });
      if (!reply.ok) {
        const code = /\b(?:DESKTOP|CLIPBOARD)_[A-Z0-9_]{1,64}\b/.exec(reply.error.message)?.[0];
        throw new Error(code ?? reply.error.code);
      }
      return reply.result;
    },
  });
  connection.bind({
    deviceId: ports.deviceId,
    name: typeof name === 'string' && name.length <= 256 ? name : ports.deviceId,
    ...(typeof handoff === 'string' && handoff.length <= 512 ? { handoff } : {}),
  });
  connection.setActive(true);

  return {
    dispose: () => connection.deactivate(),
    async run(body: Record<string, unknown>) {
      const { action, generation, value, attempt } = body;
      if (action === 'state') return connection.snapshot();
      if (typeof generation !== 'number') throw new WebDeviceError('INVALID_PARAMS');
      try {
        connection.check(generation);
        switch (action) {
          case 'request': return await connection.request(generation, value, typeof attempt === 'string' ? attempt : undefined);
          case 'ice': {
            const peer = connection.beginMedia(generation, attempt);
            const result = value === true || !ports.ice ? { kind: 'stun' } : await ports.ice(peer);
            connection.checkMedia(generation, attempt);
            return result;
          }
          case 'close': await connection.closeAndWait(generation); return null;
          case 'focus': focused = value === true; await connection.focusChanged(); return null;
          case 'preferences': return await connection.preferences(generation, value as Partial<RemoteViewerPreferences> | undefined);
          case 'resolution': return await connection.resolution(generation, body.displayId, value);
          case 'safety': return await connection.safety(generation, value === true);
          case 'clipboard': {
            if (value !== 'copy' && value !== 'paste') throw new Error('INVALID_REQUEST');
            text = value === 'paste' && typeof body.text === 'string' ? body.text : '';
            try {
              const reply = await connection.clipboard(generation, value);
              return reply.ok ? { ok: true, result: value === 'copy' ? text : null } : reply;
            } finally { text = ''; }
          }
          default: throw new Error('INVALID_REQUEST');
        }
      } catch (error) {
        const failure = viewerFailure(error);
        throw new WebDeviceError('PRECONDITION_FAILED', failure.ok ? 'DESKTOP_UNAVAILABLE' : failure.code);
      }
    },
  };
}
