import type { SettingsWebReadResult } from '../../../shared/settingsWeb';
import type { SettingsEditableValue } from '../../../shared/settingsEditableCatalog';

type ReadState = Extract<SettingsWebReadResult, { ok: true }>['settings'];
export type PreferenceDomain = ReadState['domain'];
export type DevicePreference = Extract<ReadState, { status: 'ready' }>;
export type PreferenceValue = SettingsEditableValue;
export interface WebPreferences {
  available(): Promise<ReadonlySet<string>>;
  read(domain: PreferenceDomain, workspaceId?: string): Promise<DevicePreference | null>;
  save(
    state: DevicePreference,
    set: Record<string, unknown>,
    clear?: string[],
  ): Promise<{ state: DevicePreference; application: string }>;
}

export const webPreferencesByTab = {
  general: ['linuxWindow', 'desktopNotifications'],
  appearance: ['appearance', 'desktopGeneral', 'desktopChat'],
  personalization: ['claudeCompaction', 'piCompaction'],
  shortcuts: ['shortcuts'],
  workspace: ['workspaceTools'],
  models: ['modelVisibility', 'modelFavorites', 'modelEngines', 'modelContext', 'modelAccess', 'providerNames', 'modelPrices'],
  plugins: ['pluginCindy', 'pluginSidebar', 'pluginErrand'],
  messaging: ['imGlobal', 'imSlack', 'imWorkspaceProviders', 'imWorkspaces', 'officialHooks', 'telegramPersona'],
  memory: [],
  dictionary: [],
  remoteControl: [],
  usage: [],
} as const satisfies Record<string, readonly PreferenceDomain[]>;

export type PreferenceTab = keyof typeof webPreferencesByTab;
export type PreferenceChoice = {
  value: PreferenceValue;
  label: string;
  efforts?: string[];
  supportsFast?: boolean;
};
export type PreferenceRecord = Record<string, PreferenceValue>;
export function asRecord(value: PreferenceValue | undefined): PreferenceRecord {
  return typeof value === 'object' && value && !Array.isArray(value) ? value : {};
}
export function choicesFor(state: DevicePreference, key: string): PreferenceChoice[] {
  return 'choices' in state ? state.choices?.[key] ?? [] : [];
}

export const tabLabels: Record<PreferenceTab, string> = {
  general: 'settings.tabs.general',
  appearance: 'settings.tabs.appearance',
  personalization: 'settings.tabs.personalization',
  shortcuts: 'settings.tabs.shortcuts',
  workspace: 'settings.tabs.builtinTools',
  models: 'settings.tabs.providers',
  plugins: 'settings.tabs.ghosts',
  messaging: 'settings.tabs.imBot',
  memory: 'settings.sections.memory',
  dictionary: 'settings.voiceInput.refinement.dictionary.label',
  remoteControl: 'settings.tabs.remoteControl',
  usage: 'usageDashboard.title',
};

export const domainLabels = {
  desktopGeneral: 'settings.appearance.title',
  appearance: 'settings.appearance.font.title',
  desktopChat: 'settings.composer.title',
  desktopNotifications: 'settings.notifications.title',
  linuxWindow: 'settings.windowBehavior.title',
  claudeCompaction: 'Claude Code',
  piCompaction: 'Pi',
  shortcuts: 'settings.tabs.shortcuts',
  workspaceTools: 'settings.tabs.builtinTools',
  modelVisibility: 'skillhub.publishDialog.visibilityLabel',
  modelFavorites: 'newChat.modelSelector.unified.railFavorites',
  modelEngines: 'settings.providers.models.advanced.engines',
  modelContext: 'settings.providers.models.advanced.contextLimit',
  modelAccess: 'settings.providers.models.disabledGroup',
  modelPrices: 'settings.providers.models.advanced.pricingLabel',
  providerNames: 'settings.providers.import.local.name',
  pluginCindy: 'Cindy API',
  pluginSidebar: 'cloudSettings.desktop.hiddenPlugins',
  pluginErrand: 'settings.ghosts.detail.errandPrefs.title',
  imGlobal: 'settings.imBot.defaults.title',
  imSlack: 'Slack',
  imWorkspaceProviders: 'settings.providers.models.advanced.providerLabel',
  imWorkspaces: 'settings.imBot.defaults.modelLabel',
  officialHooks: 'settings.tabs.connections',
  telegramPersona: 'Telegram',
} satisfies Record<typeof webPreferencesByTab[PreferenceTab][number], string>;

export const fieldLabels: Record<string, string> = {
  notificationsEnabled: 'settings.notifications.sessionDoneLabel',
  swallowActivationClick: 'settings.windowBehavior.swallowActivationClickLabel',
  feishuNotificationsEnabled: 'settings.notifications.feishuLabel',
  linuxCloseBehavior: 'settings.windowBehavior.closeBehavior.label',
  uiFamily: 'settings.appearance.font.uiFamily.label',
  codeFamily: 'settings.appearance.font.codeFamily.label',
  uiSize: 'settings.appearance.font.uiSize.label',
  codeSize: 'settings.appearance.font.codeSize.label',
  windowZoom: 'settings.userProfile.edit.crop.zoomLabel',
  themeFamilyId: 'settings.appearance.themeLabel',
  theme: 'settings.appearance.modeLabel',
  sidebarPinnedMode: 'settings.appearance.sidebarCardMode.label',
  sidebarMainMode: 'settings.appearance.sidebarMainListMode.label',
  composerSendShortcut: 'settings.composer.sendShortcut.label',
  webLinkOpenPreference: 'settings.linkOpen.web.label',
  localLinkOpenPreference: 'settings.linkOpen.local.label',
  streamFadePreference: 'settings.streamFade.label',
  messageNavRailEnabled: 'settings.messageNavRail.cell.label',
  promptRecommendationEnabled: 'settings.promptRecommendation.label',
  claudeCodeAutoCompactPct: 'settings.compaction.card.label',
  piAutoCompactPct: 'settings.compaction.piCard.label',
  agentKind: 'settings.imBot.defaults.agentLabel',
  permissionMode: 'settings.wechatBot.permission.label',
  modelGroup: 'settings.tabs.modelGroups',
  claudeCode: 'Claude Code', pi: 'Pi', codex: 'Codex',
  botName: 'settings.remoteControl.relay.deploy.name',
  soul: 'settings.tabs.personalization',
  lifecycleAnnouncement: 'cloudSettings.desktop.lifecycleAnnouncement',
  telegramDefaultWorkspace: 'Telegram',
  xDefaultWorkspace: 'X',
  models: 'settings.providers.custom.runtimeFill.fields.models',
  providers: 'settings.providers.models.advanced.providerLabel',
  routes: 'settings.ghosts.detail.errandPrefs.model',
  permissions: 'settings.ghosts.detail.errandPrefs.permission',
  workspaces: 'settings.ghosts.detail.errandPrefs.workdir',
  hidden: 'bots.list.hide',
  inflightLimits: 'cloudSettings.desktop.concurrency',
  effort: 'settings.providers.models.advanced.defaultEffort',
  fast: 'setupMigration.settingsGroups.providerFastPolicy',
  fastMode: 'setupMigration.settingsGroups.providerFastPolicy',
  enabled: 'settings.shortcuts.workLouderCodex.connection.toggle.label',
  name: 'settings.providers.import.local.name',
  currency: 'settings.providers.models.priceOverride.currency',
  inputPerMtok: 'settings.providers.models.priceOverride.input',
  outputPerMtok: 'settings.providers.models.priceOverride.output',
  cacheReadPerMtok: 'settings.providers.models.priceOverride.cacheRead',
  cacheCreatePerMtok: 'settings.providers.models.priceOverride.cacheWrite',
  timeOfUse: 'settings.providers.models.priceOverride.offPeakRates',
};
