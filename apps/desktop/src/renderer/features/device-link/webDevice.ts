export interface WebDeviceSnapshot {
  phase: 'waiting' | 'ready' | 'opening' | 'connected' | 'reconnecting' | 'closed';
  device: DeviceLinkDeviceView | null;
  devices: readonly DeviceLinkDeviceView[];
  error: 'stopped' | 'directory' | 'connect' | null;
  seconds?: number;
}

export interface WebDeviceSession {
  getSnapshot(): WebDeviceSnapshot;
  subscribe(callback: () => void): () => void;
  select(id: string): Promise<void> | undefined;
  refresh(): Promise<void>;
  reflect(domain: 'appearance' | 'shortcuts', value: Record<string, unknown>): void;
  retry(): void;
  leave(): void;
}

declare global {
  interface Window {
    __cindyWebDevice?: WebDeviceSession;
  }
}

export function webDevice(): DeviceLinkDeviceView | null {
  if (typeof window === 'undefined') return null;
  return window.__cindyWebDevice?.getSnapshot().device ?? null;
}

export function deviceSettingsPath(deviceId: string, tab?: string): string {
  const params = new URLSearchParams({ deviceId });
  if (tab) params.set('tab', tab);
  return '/device-settings?' + params.toString();
}

export function webDeviceRoute(path: string, search: string, id: string): string | null {
  const params = new URLSearchParams(search);
  if (['/settings', '/cloud-settings', '/device-settings'].includes(path)) {
    if (path === '/device-settings' && params.get('deviceId') === id) return null;
    return deviceSettingsPath(id, params.get('tab') ?? undefined);
  }
  if (path === '/cc-agent/scheduled' || path.startsWith('/cc-agent/files/') || path.startsWith('/cc-agent/orca/') || /^\/cc-agent\/(?!new$|boot$)[^/]+$/.test(path)) {
    if (params.get('device') === id) return null;
    params.set('device', id);
    return path + '?' + params.toString();
  }
  if (path.startsWith('/bots/remote/')) return path.split('/')[3] === encodeURIComponent(id) ? null : '/bots';
  if (/^\/bots\/[^/]+\/direct\//.test(path)) {
    if (params.get('deviceId') === id) return null;
    params.set('deviceId', id);
    return path + '?' + params.toString();
  }
  if (/^\/bots\/(?!list$|roster$|market(?:\/|$)|groups\/)[^/]+(?:\/(?:session|history)\/[^/]+)?$/.test(path))
    return '/bots/remote/' + encodeURIComponent(id) + path.slice('/bots'.length) + search;
  if (['/messages', '/issues', '/billing', '/maker-experimental'].includes(path)) return '/cc-agent/new';
  if (path === '/add-account' || path === '/sidebar-window' || path === '/') return '/cc-agent/new';
  return null;
}
