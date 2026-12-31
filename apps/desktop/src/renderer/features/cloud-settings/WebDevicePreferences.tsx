import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AiVirtualDisplaySetting } from '@/components/settings/AiVirtualDisplaySetting';
import { TelegramRemoteDevices } from '@/components/settings/TelegramRemoteDevices';
import { Button } from '@/components/ui/button';
import { RestoreDefaultButton } from '@/components/ui/reset-buttons';
import { Select } from '@/components/ui/select';
import { SettingsCard, SettingsNotice, SettingsRow, SettingsSection } from '@/components/ui/settings-rows';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { toast } from '@/lib/toast';
import { settingsValuesEqual } from '../../../shared/settingsEditableCatalog';
import type { ManagementItem } from '../../../shared/settingsManagement';
import { settingsWebUpdateSchema } from '../../../shared/settingsWeb';
import type { CloudSettingsClient } from './client';
import {
  asRecord, choicesFor, domainLabels, tabLabels, webPreferencesByTab,
  type DevicePreference, type PreferenceRecord, type PreferenceTab,
  type PreferenceValue, type WebPreferences,
} from './webPreferences';
import { PreferenceInput, PreferenceSelect, WebShortcuts, preferenceFieldName } from './WebPreferenceControls';
import { WebDeviceDictionary } from './WebDeviceDictionary';
import { WebDeviceUsage } from './WebDeviceUsage';
import { WebPreferenceList, WebRouteField } from './WebPreferenceList';

interface Props {
  client: CloudSettingsClient;
  tab: PreferenceTab;
  select(tab: PreferenceTab): void;
  changed(scope: string, value: boolean): void;
  disabled: boolean;
  refresh: number;
  writing(value: boolean): void;
}

export function WebDevicePreferences({ client, tab, select, changed, disabled, refresh, writing }: Props) {
  const { t } = useTranslation();
  const api = client.webPreferences!;
  const [available, setAvailable] = useState<ReadonlySet<string>>();
  const [memory, setMemory] = useState(false);
  const [failed, setFailed] = useState(false);
  const [version, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setFailed(false);
    void Promise.all([api.available(), client.connect()]).then(([all, scope]) => {
      if (!current) return;
      setAvailable(all);
      setMemory(!!scope.providerAuthorization && !!client.manage);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [client, refresh, version]);
  if (failed && !available) return <SettingsNotice tone="error"
    action={<Button size="sm" onClick={() => retry(version + 1)}>{t('cloudSettings.reload')}</Button>}>
    {t('cloudSettings.readFailed')}
  </SettingsNotice>;
  if (!available) return <SettingsNotice>{t('cloudSettings.loading')}</SettingsNotice>;
  const tabs = (Object.keys(webPreferencesByTab) as PreferenceTab[]).filter(key =>
    key === 'memory' ? memory : key === 'messaging' || !webPreferencesByTab[key].length
      || webPreferencesByTab[key].some(domain => available.has(domain)));
  const active = tabs.includes(tab) ? tab : tabs[0];
  if (!active) return <SettingsNotice>{t('cloudSettings.desktop.unavailable')}</SettingsNotice>;
  return <SettingsSection variant="page" title={t('cloudSettings.moreSettings')}
    action={<Select size="compact" label={t('cloudSettings.moreSettings')} value={active} disabled={disabled}
      options={tabs.map(value => ({ value, label: t(tabLabels[value]) }))}
      onValueChange={next => select(next as PreferenceTab)} />}>
    {active === 'messaging' && <SettingsCard className="p-4"><TelegramRemoteDevices selfAppId={null} /></SettingsCard>}
    {active === 'remoteControl' ? <AiVirtualDisplaySetting key={refresh} />
      : active === 'usage' ? <WebDeviceUsage refresh={refresh} disabled={disabled} />
      : active === 'dictionary' ? <WebDeviceDictionary changed={changed} disabled={disabled} writing={writing} refresh={refresh} />
      : active === 'memory'
      ? <MemoryControls client={client} disabled={disabled} writing={writing} refresh={refresh} />
      : webPreferencesByTab[active].filter(domain => available.has(domain)).map(domain =>
        <DomainSection key={domain} changed={changed} api={api} domain={domain} disabled={disabled} writing={writing} refresh={refresh} />)}
  </SettingsSection>;
}

type Controls = Pick<Props, 'disabled' | 'refresh' | 'writing'>;

function DomainSection({ api, domain, changed, disabled, refresh, writing }: Controls & {
  api: WebPreferences;
  changed: Props['changed'];
  domain: keyof typeof domainLabels;
}) {
  const { t } = useTranslation();
  const [generation, retry] = useState(0);
  const [workspace, setWorkspace] = useState<string>();
  const [state, setState] = useState<DevicePreference | null>();
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<PreferenceRecord>({});
  const [clear, setClear] = useState<string[]>([]);
  const epoch = useRef(0);
  const submitting = useRef(false);
  const dirty = !!(Object.keys(draft).length || clear.length);
  const editing = useRef(false);
  editing.current = dirty;
  useEffect(() => {
    changed('web:' + domain, dirty);
    return () => changed('web:' + domain, false);
  }, [changed, domain, dirty]);
  const reset = (next: DevicePreference | null) => {
    setDraft({});
    setClear([]);
    setState(next);
  };
  useEffect(() => () => { epoch.current++; }, []);
  useEffect(() => {
    if (editing.current || submitting.current) return;
    const current = ++epoch.current;
    setState(undefined);
    setFailed(false);
    void api.read(domain, workspace).then(next => {
      if (current === epoch.current) reset(next);
    }).catch(() => { if (current === epoch.current) setFailed(true); });
  }, [api, domain, workspace, generation, refresh]);
  const titleKey = domainLabels[domain];
  const title = titleKey.includes('.') ? t(titleKey) : titleKey;
  if (state === null) return <SettingsRow title={title} hint={t('cloudSettings.desktop.unavailable')} />;
  if (failed) return <SettingsNotice tone="error"
    action={<Button size="sm" variant="secondary" disabled={disabled}
      onClick={() => retry(generation + 1)}>{t('cloudSettings.reload')}</Button>}>
    {title} · {t('cloudSettings.readFailed')}
  </SettingsNotice>;
  if (!state) return <SettingsRow title={title} hint={t('cloudSettings.loading')} />;
  const original = state.value as PreferenceRecord;
  const defaults = state.defaults as PreferenceRecord;
  const customized = state.customizedKeys;
  const discard = () => {
    reset(state);
    retry(value => value + 1);
  };
  const submit = async () => {
    if (disabled || !dirty || submitting.current) return;
    const change = settingsWebUpdateSchema.safeParse({
      domain, operationId: state.operationId, expectedRevision: state.revision, set: draft, clear,
      ...('workspaceId' in state && state.workspaceId ? { workspaceId: state.workspaceId } : {}),
    });
    if (!change.success) return toast.error(t('cloudSettings.invalid'));
    const current = epoch.current;
    submitting.current = true;
    writing(true);
    try {
      const reply = await api.save(state, draft, clear);
      if (current !== epoch.current) return;
      reset(reply.state);
      if (reply.application === 'failed') toast.warning(t('hostSettings.savedApplyFailed'));
      else toast.success(t('cloudSettings.saved'));
    } catch (error) {
      if (current !== epoch.current) return;
      const conflict = error instanceof Error && /CONFLICT|CHANGED/.test(error.message);
      toast.error(t(conflict ? 'cloudSettings.sync.conflict' : 'hostSettings.saveFailed'));
      if (conflict) discard();
    } finally {
      submitting.current = false;
      writing(false);
    }
  };
  const cards: ReactNode[] = [];
  const rows: ReactNode[] = [];
  if (domain === 'workspaceTools' && 'workspaceId' in state && state.workspaceId) {
    rows.push(<SettingsRow key="workspace" title={t('settings.ghosts.detail.errandPrefs.workdir')} wrap
      trailing={<PreferenceSelect title={t('settings.ghosts.detail.errandPrefs.workdir')}
        choices={choicesFor(state, 'workspaceIds')} disabled={dirty} value={state.workspaceId}
        change={next => { if (typeof next === 'string') setWorkspace(next); }} />} />);
  }
  for (const key of Object.keys(original)) {
    if (['locale', 'ghostPanelRestoreMode', 'networkDebugEnabled'].includes(key)) continue;
    const value = (clear.includes(key) ? defaults[key] : Object.hasOwn(draft, key) ? draft[key] : original[key]) ?? null;
    const change = (next?: PreferenceValue) => {
      const set = { ...draft };
      if (next === undefined || settingsValuesEqual(next, original[key])) delete set[key];
      else set[key] = next;
      setDraft(set);
      setClear([...clear.filter(field => field !== key), ...(next === undefined && customized.includes(key) ? [key] : [])]);
    };
    if (Array.isArray(value)) {
      cards.push(domain === 'shortcuts'
        ? <WebShortcuts key={key} state={state} value={value} change={change} />
        : <WebPreferenceList key={key} state={state} field={key} value={value} change={change} />);
      continue;
    }
    const labelKey = preferenceFieldName(key);
    const label = labelKey.includes('.') ? t(labelKey) : labelKey;
    rows.push(<SettingsRow key={key} title={label} wrap trailing={<div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      {customized.includes(key) && !clear.includes(key) && <RestoreDefaultButton onClick={() => change()} />}
      {typeof value === 'object' && value !== null
        ? <WebRouteField state={state} field={key} value={asRecord(value)} change={change} />
        : <PreferenceInput field={key} title={label} value={value} options={choicesFor(state, key)} change={change} />}
    </div>} />);
  }
  return <SettingsSection title={title} wrapHeader action={dirty && <>
    <Button size="sm" variant="secondary" disabled={disabled} onClick={discard}>{t('cloudSettings.discard')}</Button>
    <Button size="sm" disabled={disabled} onClick={() => void submit()}>{t('common.save')}</Button>
  </>}>
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3 border-0 p-0">
      {!!rows.length && <SettingsCard>{rows}</SettingsCard>}
      {cards}
    </fieldset>
  </SettingsSection>;
}

function MemoryControls({ client, refresh, disabled, writing }: Controls & { client: CloudSettingsClient }) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const [items, setItems] = useState<ManagementItem[]>();
  const [failed, setFailed] = useState(false);
  const [version, reload] = useState(0);
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    void client.manage!({ operation: 'list', section: 'memory', offset: 0 }).then(page => {
      if (live && page.kind === 'page') setItems(page.items);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [client, version, refresh]);
  const reset = async (item: ManagementItem) => {
    const action = item.actions.find(entry => entry.intent === 'reset' && !entry.fields.length);
    if (!action || disabled || pending.current) return;
    const key = item.id === 'memory:cindy' ? 'maker' : 'agent';
    const prefix = 'settings.memory.' + key + '.resetConfirm.';
    pending.current = true;
    try {
      if (!await confirm({
        title: t(prefix + 'title', { label: item.label }),
        description: t(prefix + 'description', { label: item.label }),
        confirmText: t(prefix + 'confirm'),
      })) return;
      if (action.expiresAt <= Date.now()) throw new Error('EXPIRED');
      writing(true);
      const operationId = crypto.randomUUID();
      let result = await client.manage!({ operation: 'run', operationId, actionId: action.id, values: {} });
      for (let i = 0; i < 10 && result.kind === 'operation' && result.phase === 'running'; i++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        result = await client.manage!({ operation: 'status', operationId });
      }
      if (result.kind !== 'operation' || result.phase !== 'succeeded') throw new Error('UNCONFIRMED');
      toast.success(t('settings.memory.agent.toast.resetSuccessGeneric', { label: item.label }));
      reload(version + 1);
    } catch {
      toast.error(t('hostSettings.saveFailed'));
      reload(version + 1);
    } finally {
      writing(false);
      pending.current = false;
    }
  };
  if (failed) return <SettingsNotice tone="error"
    action={<Button variant="secondary" size="sm" onClick={() => reload(version + 1)}>{t('cloudSettings.reload')}</Button>}>
    {t('cloudSettings.readFailed')}
  </SettingsNotice>;
  if (!items) return <SettingsNotice>{t('cloudSettings.loading')}</SettingsNotice>;
  if (!items.length) return <SettingsNotice>{t('cloudSettings.desktop.unavailable')}</SettingsNotice>;
  return <SettingsCard>{items.map(item => <SettingsRow key={item.id} title={item.label} trailing={
    <Button size="sm" variant="secondary" disabled={disabled || !item.actions.some(action => action.intent === 'reset')}
      onClick={() => void reset(item)}>{t('settings.memory.agent.resetConfirm.confirm')}</Button>
  } />)}</SettingsCard>;
}
