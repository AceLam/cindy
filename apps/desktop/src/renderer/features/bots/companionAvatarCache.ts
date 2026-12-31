import { useEffect, useState } from 'react';

import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

export interface CompanionAvatarSource {
  avatar: string;
  deviceId: string | null;
}

type Api = { resolveCompanionAvatar?: (request: { avatar: string; deviceId?: string | null; fetch?: boolean }) => Promise<string | null> };

let ownerKey = '';
let resolved = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();
type WebAvatarCopy = { users: number; ready: Promise<string | null> };
const webCopies = new WeakMap<DeviceLinkDeviceView, Map<string, WebAvatarCopy>>();

function api(): Api['resolveCompanionAvatar'] | null {
  if (typeof window === 'undefined') return null;
  const maker = (window as { electronAPI?: { maker?: Api } }).electronAPI?.maker;
  return typeof maker?.resolveCompanionAvatar === 'function' ? maker.resolveCompanionAvatar.bind(maker) : null;
}

function scoped(): Map<string, string | null> {
  const owner = getDataOwnerGeneration();
  const key = `${owner.dataOwnerId}:${owner.generation}`;
  if (key !== ownerKey) { ownerKey = key; resolved = new Map(); pending.clear(); }
  return resolved;
}

const keyOf = (source: CompanionAvatarSource) => `${source.deviceId ?? ''}\n${source.avatar}`;

function watchWebAvatar(source: CompanionAvatarSource, show: (url: string | null) => void) {
  const session = window.__cindyWebDevice!;
  const resolve = api();
  let release: (() => void) | undefined;
  let device: DeviceLinkDeviceView | null = null;
  const sync = () => {
    const state = session.getSnapshot();
    if (state.phase === 'closed') {
      release?.();
      release = undefined;
      show(null);
      return;
    }
    if (state.phase !== 'connected' || !state.device || device === state.device) return;
    device = state.device;
    release?.();
    release = undefined;
    if (!resolve || source.deviceId !== device.deviceId) return show(null);
    const owner = getDataOwnerGeneration();
    const copies = webCopies.get(device) ?? new Map<string, WebAvatarCopy>();
    webCopies.set(device, copies);
    const key = JSON.stringify([owner.dataOwnerId, owner.generation, keyOf(source)]);
    const copy = copies.get(key) ?? { users: 0, ready: resolve(source).catch(() => null) };
    copies.set(key, copy);
    copy.users++;
    let live = true;
    void copy.ready.then(url => { if (live) show(url); });
    release = () => {
      live = false;
      if (--copy.users) return;
      copies.delete(key);
      void copy.ready.then(url => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); });
    };
  };
  sync();
  const unsubscribe = session.subscribe(sync);
  return () => { unsubscribe(); release?.(); };
}

function lookup(source: CompanionAvatarSource): Promise<string | null> {
  const resolve = api();
  const map = scoped();
  const key = keyOf(source);
  if (!resolve) return Promise.resolve(null);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const run = resolve({ avatar: source.avatar, deviceId: source.deviceId }).catch(() => null).then((url) => {
    if (scoped() === map) map.set(key, url);
    if (!url) void resolve({ avatar: source.avatar, deviceId: source.deviceId, fetch: true }).catch(() => null)
      .then((copy) => { if (scoped() !== map) return; if (copy) map.set(key, copy); else map.delete(key); });
    return url;
  }).finally(() => { pending.delete(key); });
  pending.set(key, run);
  return run;
}

export function useCachedCompanionAvatar(source: CompanionAvatarSource | null): string | null | undefined {
  const avatar = source?.avatar;
  const deviceId = source?.deviceId;
  const key = source ? keyOf(source) : null;
  const [value, setValue] = useState(() => ({ key, url: key && api() ? scoped().get(key) : null }));
  useEffect(() => {
    const show = (url: string | null | undefined) =>
      setValue(previous => previous.key === key && previous.url === url ? previous : { key, url });
    if (!key || avatar === undefined || deviceId === undefined) { show(null); return; }
    const request = { avatar, deviceId };
    if (window.__cindyWebDevice) return watchWebAvatar(request, show);
    const hit = api() ? scoped().get(key) : null;
    show(hit);
    if (hit !== undefined) return;
    let live = true;
    void lookup(request).then((url) => { if (live) show(url); });
    return () => { live = false; };
  }, [avatar, deviceId, key]);
  return source ? value.key === key ? value.url : undefined : null;
}

export function resetCompanionAvatarCacheForTests(): void {
  ownerKey = '';
  resolved = new Map();
  pending.clear();
}
