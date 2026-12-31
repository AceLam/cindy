import { DEVICE_REMOTE_SETTINGS_CHANNEL } from '@cindy/device-link';
import { appPreferenceSchema, type AppPreferencePatch } from '../../../shared/appPreferenceControl';
import { settingsWebBatchResultSchema } from '../../../shared/settingsWeb';
import type { WebDeviceSession } from './webDevice';

const fields = {
  desktopGeneral: {
    theme: 'theme', themeFamilyId: 'themeFamily', locale: 'language', sidebarPinnedMode: 'sidebarPinned',
    sidebarMainMode: 'sidebarTasks',
  },
  desktopChat: {
    composerSendShortcut: 'sendShortcut', webLinkOpenPreference: 'webLinks', localLinkOpenPreference: 'localLinks',
    streamFadePreference: 'streamFade', promptRecommendationEnabled: 'promptRecommendations',
    messageNavRailEnabled: 'messageNavigation',
  },
} as const satisfies Record<string, Record<string, keyof AppPreferencePatch>>;

const domains = ['desktopGeneral', 'desktopChat', 'appearance', 'shortcuts'] as const;
const refreshEvent = 'cindy-web-presentation-refresh';

export function refreshWebPresentation(domain: string) {
  if (domains.some(key => key === domain)) window.dispatchEvent(new Event(refreshEvent));
}

export function followWebPresentation(
  session: WebDeviceSession,
  apply: (patch: AppPreferencePatch, current: () => boolean) => void | Promise<void>,
) {
  let epoch = 0;
  let live = true;
  const revisions = new Map<string, string>();
  const refresh = async () => {
    const version = ++epoch;
    const { device, phase } = session.getSnapshot();
    if (!device || phase !== 'connected' || document.hidden) return;
    const current = () => live && epoch === version && session.getSnapshot().device === device
      && session.getSnapshot().phase === 'connected';
    let pending: string[] = [...domains];
    while (pending.length && current()) {
      const raw = await window.electronAPI.deviceLink.invoke(device.deviceId, DEVICE_REMOTE_SETTINGS_CHANNEL, [
        { op: 'command', command: { kind: 'readBatch', domains: pending } },
      ], { background: true });
      if (!current()) return;
      const result = settingsWebBatchResultSchema.safeParse(raw);
      if (!result.success || result.data.entries.some(entry => !pending.includes(entry.domain))) return;
      const remaining = result.data.remainingDomains;
      if (remaining.length >= pending.length || remaining.some(domain => !pending.includes(domain))) return;
      for (const entry of result.data.entries) {
        if (!entry.result.ok || !current()) continue;
        const state = entry.result.settings;
        if (state.status !== 'ready' || revisions.get(state.domain) === state.revision) continue;
        const value = state.value as Record<string, unknown>;
        if (state.domain === 'appearance' || state.domain === 'shortcuts') {
          session.reflect(state.domain, value);
        } else if (state.domain === 'desktopGeneral' || state.domain === 'desktopChat') {
          const patch = Object.fromEntries(Object.entries(fields[state.domain]).map(([key, name]) => [name, value[key]]));
          const parsed = appPreferenceSchema.safeParse(patch);
          if (!parsed.success) continue;
          if (parsed.data.language) localStorage.setItem('language', parsed.data.language);
          await apply(parsed.data, current);
        }
        if (current()) revisions.set(state.domain, state.revision);
      }
      pending = remaining;
    }
  };
  const sync = () => { void refresh().catch(() => {}); };
  const stop = session.subscribe(sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener(refreshEvent, sync);
  sync();
  return () => {
    live = false;
    stop();
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener(refreshEvent, sync);
  };
}
