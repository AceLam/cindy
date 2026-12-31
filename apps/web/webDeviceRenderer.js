import {
  AI_VIRTUAL_DISPLAY_CHANNEL, parseAiVirtualDisplayRequest, parseAiVirtualDisplayStatus,
  isAiVirtualDisplayErrorCode, WOL_WAKE_CHANNEL, PEER_APP_UPDATE_CHANNEL, isWolPowerAction, parseWolProbeReply,
  parseWolPowerReply, parsePeerAppUpdateRequest, resolveSupportedWolPowerActions,
} from '@cindy/device-link';
import { webDeviceFiles } from './webDeviceFiles.js';
import { ComposerClipboardStore, parseComposerClipboardEntry } from '../desktop/src/shared/composerClipboard.ts';
import {
  isValidDesktopRemoteOutboxSessionId, isValidDesktopRemoteOutboxClientId,
} from '../desktop/src/shared/desktopRemoteOutboxContract.ts';
import { createDefaultLayout } from '../desktop/src/shared/layoutTree.ts';
import { unsupportedHostChannel } from '@cindy/maker-shared/host-channel-contract';

export function deviceClipboard() {
  const store = new ComposerClipboardStore();
  return {
    prepare() {},
    register(kind, content) {
      const id = window.crypto.randomUUID().replaceAll('-', '');
      const entry = parseComposerClipboardEntry({ id, kind, content, createdAt: Date.now() });
      return entry && store.add(entry) ? id : null;
    },
    resolve: (kind, id) => store.resolve(kind, id),
  };
}

function pendingInputs(api) {
  const records = new Map();
  const key = (kind, sessionId, clientId) => JSON.stringify([kind, sessionId, clientId]);
  api.subscribe(() => {
    if (api.getSnapshot().phase === 'closed') records.clear();
  });
  return {
    async list() {
      return structuredClone([...records.values()].sort((a, b) => a.localSeq - b.localSeq));
    },
    async upsert(record) {
      const { device, phase } = api.getSnapshot();
      if (!device || device.deviceId !== record?.deviceId || !['connected', 'reconnecting'].includes(phase)
        || !['message', 'creation'].includes(record.kind) || !isValidDesktopRemoteOutboxSessionId(record.sessionId)
        || !isValidDesktopRemoteOutboxClientId(record.clientId)) throw new Error('INVALID_PARAMS');
      const id = key(record.kind, record.sessionId, record.clientId);
      if (records.size >= 200 && !records.has(id)) throw new Error('DEVICE_LINK_BUSY');
      const stored = structuredClone(record);
      stored.localSeq = records.get(id)?.localSeq ?? record.localSeq;
      records.set(id, stored);
      return structuredClone(stored);
    },
    async remove({ sessionId, clientId, kind }) {
      let removed = false;
      for (const type of kind ? [kind] : ['message', 'creation']) {
        if (records.delete(key(type, sessionId, clientId))) removed = true;
      }
      return removed;
    },
    async removeSession(sessionId) {
      const before = records.size;
      for (const [id, record] of records) if (record.sessionId === sessionId) records.delete(id);
      return before - records.size;
    },
  };
}

function ephemeralStorage() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(String(key)) ?? null,
    setItem(key, value) { values.set(String(key), String(value)); },
    removeItem(key) { values.delete(String(key)); },
    clear() { values.clear(); },
  };
}

function openExternal([value]) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      const tab = window.open('about:blank', '_blank');
      if (tab) {
        tab.opener = null;
        if (tab.document) {
          const policy = tab.document.createElement('meta');
          policy.name = 'referrer';
          policy.content = 'no-referrer';
          tab.document.head.appendChild(policy);
        }
        tab.location.replace(url.href);
        return { success: true };
      }
    }
  } catch {}
  return { success: false };
}

export function installDeviceRenderer({ workspace, routes, emit, settingsMirror, platform }) {
  const { api } = workspace;
  settingsMirror.layout = createDefaultLayout();
  platform.remoteOutbox = pendingInputs(api);
  for (const key of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, key, { value: ephemeralStorage(), configurable: true });
  }
  window.addEventListener('storage', event => event.stopImmediatePropagation(), true);
  api.subscribe(() => {
    const { device, phase } = api.getSnapshot();
    if (phase === 'closed') {
      window.localStorage.clear();
      window.sessionStorage.clear();
    }
    if (phase === 'connected') {
      platform.platform = device.platform;
      if (device.appVersion) {
        platform.appVersion = device.appVersion;
        platform.appDisplayVersion = device.appVersion;
        platform.appDisplayVersionDetail = device.name + ' (' + device.appVersion + ')';
      }
      document.title = device.name + ' · Cindy';
    }
  });
  const remote = channel => args => workspace.routes['deviceLink.invoke']([
    api.getSnapshot().device?.deviceId, channel, args,
  ]);
  const invoke = (id, channel, request) => workspace.routes['deviceLink.invoke']([id, channel, [request]]);
  const display = async input => {
    const request = parseAiVirtualDisplayRequest(input);
    const id = api.getSnapshot().device?.deviceId;
    const reply = await invoke(id, AI_VIRTUAL_DISPLAY_CHANNEL, request);
    if (reply?.ok !== true || reply.op !== request.op) {
      throw new Error(isAiVirtualDisplayErrorCode(reply?.errorCode) ? reply.errorCode : 'VIRTUAL_DISPLAY_UNAVAILABLE');
    }
    if (request.op === 'route-window') {
      const result = reply.result;
      if (result?.target !== request.target || typeof result.moved !== 'boolean'
        || typeof result.displayId !== 'string' || typeof result.focusPreserved !== 'boolean')
        throw new Error('VIRTUAL_DISPLAY_UNAVAILABLE');
      return result;
    }
    const status = parseAiVirtualDisplayStatus(reply.status);
    if (!status) throw new Error('VIRTUAL_DISPLAY_UNAVAILABLE');
    if (request.op === 'status') return status;
    const key = request.op === 'create' ? 'created' : 'destroyed';
    if (typeof reply[key] !== 'boolean' || status.active !== (request.op === 'create'))
      throw new Error('VIRTUAL_DISPLAY_UNAVAILABLE');
    emit('aiVirtualDisplay.onChanged', status);
    return { status, [key]: reply[key] };
  };
  const powerActions = async id => {
    const reply = parseWolProbeReply(await invoke(id, WOL_WAKE_CHANNEL, { op: 'probe' }));
    if (!reply) return null;
    return resolveSupportedWolPowerActions(reply.remotePowerEnabled, reply.supportedPowerActions);
  };
  const layout = value => {
    settingsMirror.layout = value;
    emit('layout.onChanged', { layout: value });
    return { layout: value, persisted: false };
  };
  Object.assign(routes, workspace.routes, webDeviceFiles(workspace, emit), {
    openExternal,
    'aiVirtualDisplay.status': () => display({ op: 'status' }),
    'aiVirtualDisplay.create': ([options]) => display({ ...options, op: 'create' }),
    'aiVirtualDisplay.destroy': () => display({ op: 'destroy' }),
    'aiVirtualDisplay.routeWindow': ([request]) => display({ ...request, op: 'route-window' }),
    'deviceLink.getPeerLinks': () => ({ links: [], relayRttMs: null }),
    'deviceLink.getWolStatus': async () => {
      const id = api.getSnapshot().device?.deviceId;
      const actions = await powerActions(id);
      return {
        offlineTargets: {},
        remotePowerEnabledDeviceIds: actions?.length ? [id] : [],
        remotePowerDisabledDeviceIds: actions?.length === 0 ? [id] : [],
        remotePowerActionsByDeviceId: actions ? { [id]: actions } : {},
        outdatedProxyDeviceIds: [],
      };
    },
    'deviceLink.remotePowerDevice': async ([id, action]) => {
      if (!isWolPowerAction(action) || !(await powerActions(id))?.includes(action))
        return { ok: false, errorCode: 'WOL_POWER_CONTROL_DISABLED' };
      const reply = parseWolPowerReply(await invoke(id, WOL_WAKE_CHANNEL, { op: 'power', action }));
      return reply?.action === action ? { ok: true, action } : { ok: false, errorCode: 'WOL_UNAVAILABLE' };
    },
    'selfHostedRelay.command': async ([command]) => {
      if (command?.type !== 'peer-app-update') return { ok: false, unsupported: true };
      const request = parsePeerAppUpdateRequest(command.request);
      if (!request) return { ok: false, error: 'INVALID_PARAMS' };
      const result = await invoke(command.deviceId, PEER_APP_UPDATE_CHANNEL, request);
      return { ok: true, peerUpdate: { ok: true, result } };
    },
    'maker.send': () => Promise.reject(unsupportedHostChannel('maker.send')),
    'modelGroups.get': remote('model-groups:get'),
    'modelGroups.resolve': remote('model-groups:resolve'),
    'modelGroups.commit': remote('model-groups:commit'),
    'modelGroups.bindSession': remote('model-groups:bind-session'),
    'modelGroups.unbindSession': remote('model-groups:unbind-session'),
    'modelGroups.getSessionBinding': remote('model-groups:get-session-binding'),
    'modelGroups.switchOffer': remote('model-groups:switch-offer'),
    'setSessionModelPref': remote('maker:set-session-model-pref'),
    'getNewMakerWorktreeBranchPreference': ([baseRepo]) =>
      remote('maker:get-new-maker-worktree-branch-pref')([{ baseRepo }]),
    'applyNewMakerWorktreeBranchPreference': ([baseRepo, sourceBranch]) =>
      remote('maker:apply-new-maker-worktree-branch-pref')([{ baseRepo, sourceBranch }]),
    'maker.setGoal': remote('maker:goal:set'),
    'maker.getGoalStatus': remote('maker:goal:get-status'),
    'maker.pauseGoal': remote('maker:goal:pause'),
    'maker.resumeGoal': remote('maker:goal:resume'),
    'maker.clearGoal': remote('maker:goal:clear'),
    'maker.updateGoal': ([sessionId, patch]) => remote('maker:goal:update')([{ sessionId, patch }]),
    'maker.setModel': remote('maker:set-model'),
    'maker.setPermissionMode': remote('maker:set-permission-mode'),
    'maker.setEffort': remote('maker:set-effort'),
    'maker.setThinkingEnabled': remote('maker:set-thinking-enabled'),
    'maker.setPlanMode': remote('maker:set-plan-mode'),
    'maker.setFastMode': remote('maker:set-fast-mode'),
    'maker.setContextWindowBudget': remote('maker:set-context-window-budget'),
    'maker.setExtraDirs': remote('maker:set-extra-dirs'),
    'maker.setWritableDirs': remote('maker:set-writable-dirs'),
    'maker.compactSession': remote('maker:compact-session'),
    'maker.getSessionTree': remote('maker:get-session-tree'),
    'maker.navigateSessionTree': remote('maker:navigate-session-tree'),
    'maker.plugins.getState': remote('maker:plugins:get-state'),
    'maker.plugins.list': remote('maker:plugins:list'),
    'maker.listAvailableAgents': remote('maker:list-available-agents'),
    'maker.getCapabilities': remote('maker:get-capabilities'),
    'maker.listPluginEngines': remote('maker:list-plugin-engines'),
    'maker.listProviders': remote('maker:provider:list'),
    'maker.getNewMakerDefaults': remote('maker:get-new-maker-defaults'),
    'maker.gitSafetyGet': remote('maker:git-safety:get'),
    'localDb.sessions.list': () => [],
    'localDb.sessions.get': () => null,
    'localDb.sessions.interruptedPending': () => [],
    'localDb.sessions.errorTailPending': () => [],
    'localDb.sessions.interruptedResumeCandidates': () => [],
    'localDb.projectAliases.list': () => [],
    'localDb.recentWorkdirs.list': () => [],
    'localDb.bots.list': () => [],
    'localDb.bots.get': () => null,
    'notification.listManualUnread': () => [],
    'maker.listActive': () => [],
    'maker.getPendingInteractions': () => [],
    'layout.set': ([value]) => layout(value),
    'layout.reset': () => layout(createDefaultLayout()),
    'rightSidebarWindow.getState': () => ({ detached: false, open: false, lastOpen: false }),
    'rightSidebarWindow.sendCommand': () => 'attached',
    'localDb.rightSidebarTabs.list': () => ({ tabs: [], activeTabId: null, persistable: false }),
    'restoreDisplayLanguage': () => null,
    'saveDisplayLanguage': ([language]) => language === window.localStorage.getItem('language'),
    'cindyMediaStorage.reportDraftUrls': () => undefined,
    'localAgent.notifyConfirmationReady': () => undefined,
    'mainConfirmation.notifyReady': () => undefined,
    'companionWallpapers.getSync': () => ({}),
    'companionWallpapers.get': () => ({}),
    'localDb.bots.workspaceMigration.getStartupProgress': () => null,
    'worktreeListProvisioning': () => [],
    'notificationListManualUnread': () => [],
    'composerDraft.list': () => ({ drafts: [], revision: 0 }),
    'cloudSettings.instanceAccess': () => ({ allowed: false }),
    'getStructuredDiagnosticsStatus': () => null,
    'localDb.sessions.interruptedAwaitingAnswer': () => [],
    'localDb.sessions.startupAutoResumeSummary': () => null,
    'maker.listSessionBackgroundWork': () => [],
    'ghosts.listEventSources': () => [],
    'ghosts.peekPendingInstall': () => null,
    'agentIsland.listRestoredAwaitingQuestions': () => [],
    'agentIsland.setSidebarVisibility': () => undefined,
    'setupMigration.host.ready': () => undefined,
    'setupMigration.reloadResume': () => undefined,
    'deviceLink.offlineInboxIntents.list': () => [],
    'consumeStartupResumeInterruptedTasks': () => false,
    'getCrashDiagnosis': () => null,
    'maker.schedule.listTemplates': remote('maker:schedule:list-templates'),
    'maker.schedule.list': () => [],
    'maker.listAgentSkills': remote('maker:list-agent-skills'),
    'maker.listAgentCommands': remote('maker:list-agent-commands'),
    'maker.auth.getState': remote('maker:auth:get-state'),
    'maker.agent.getStatus': remote('maker:agent:status'),
    'maker.memoryGetSettings': remote('maker:memory:get-settings'),
    'maker.memoryGet': remote('maker:memory:get'),
    'maker.usage.getToday': remote('maker:usage:today'),
    'maker.usage.getAccount': remote('maker:usage:account'),
    'maker.usage.getCodexRateLimits': remote('maker:usage:codex-rate-limits'),
    'maker.usage.setCodexResetAutoUse': remote('maker:usage:codex-reset-auto-use'),
    'maker.usage.consumeCodexRateLimitReset': remote('maker:usage:codex-rate-limit-reset'),
    'maker.usage.getClaudeSubscription': remote('maker:usage:claude-subscription'),
    'maker.usage.getXaiSubscription': remote('maker:usage:xai-subscription'),
    'maker.usage.getModelPricing': remote('maker:usage:model-pricing'),
  });
  return (domain, value) => {
    if (!workspace.active()) return;
    if (domain === 'appearance') {
      settingsMirror.appearance = { ...value };
      emit('appearanceSettings.onChanged', settingsMirror.appearance);
    } else if (domain === 'shortcuts') {
      const overrides = Object.fromEntries(value.entries.map(({ id, code, ...keys }) =>
        [id, code ? { code, ...keys } : null]));
      settingsMirror.appShortcuts = { overrides, globalFailures: [], platform: platform.platform };
      emit('appShortcuts.onChanged', settingsMirror.appShortcuts);
    }
  };
}
