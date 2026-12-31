import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { SettingsCard, SettingsRow } from '@/components/ui/settings-rows';
import { settingsValuesEqual, PLUGIN_CINDY_FIELDS } from '../../../shared/settingsEditableCatalog';
import {
  asRecord, choicesFor, domainLabels, fieldLabels, type DevicePreference,
  type PreferenceChoice, type PreferenceRecord, type PreferenceValue,
} from './webPreferences';
import { PreferenceInput, PreferenceSelect } from './WebPreferenceControls';

const matches = (choice: PreferenceChoice, row: PreferenceValue) =>
  typeof choice.value === 'object' && choice.value !== null
    ? Object.entries(asRecord(choice.value)).every(([key, v]) => settingsValuesEqual(asRecord(row)[key], v))
    : settingsValuesEqual(choice.value, row);

const fieldsFor = (values: string[]) => values.map(value => ({ value, label: value }));

const baseRates = { inputPerMtok: 0, outputPerMtok: 0, cacheReadPerMtok: null, cacheCreatePerMtok: null };

function initialRow(state: DevicePreference, field: string, target: PreferenceValue): PreferenceValue {
  const id = asRecord(target);
  switch (state.domain) {
    case 'modelVisibility': return { ...id, enabled: true };
    case 'modelFavorites': return { ...id, effort: null, fast: false };
    case 'modelContext': return { ...id, limit: 128000 };
    case 'providerNames': return { ...id, name: '' };
    case 'modelPrices': return { ...id, currency: choicesFor(state, 'currency')[0]?.value ?? 'USD', ...baseRates };
    case 'imWorkspaceProviders': return { ...id, providerId: choicesFor(state, 'providers')[0]?.value ?? '' };
    case 'imWorkspaces': return { ...id, harness: null, modelId: null, effort: null, permissionMode: null };
    case 'pluginCindy':
      return field === 'inflightLimits' ? { ...id, limit: 1 }
        : { ...id, model: choicesFor(state, field + ':' + id.ghostId)[0]?.value ?? '' };
    case 'pluginErrand':
      if (field === 'permissions') return { ...id, permissionMode: 'plan' };
      if (field === 'workspaces') return { ...id, workspaceId: choicesFor(state, 'directories')[0]?.value ?? '' };
      return { ...id, ...asRecord(choicesFor(state, 'modelRoutes')[0]?.value), effort: null, fastMode: null };
    default: return target;
  }
}

export function WebRouteField({ state, field, value, change }: {
  state: DevicePreference; field: string; value: PreferenceRecord;
  change(value: PreferenceRecord): void;
}) {
  const { t } = useTranslation();
  const defaultChoice = { value: null, label: t('hostSettings.card.automatic') };
  const routes = choicesFor(state, field);
  const route = routes.find(option => {
    const item = asRecord(option.value);
    return item.providerId === value.providerId && item.modelId === value.modelId;
  });
  const title = fieldLabels[field] ?? field;
  return <div className="flex flex-wrap gap-2">
    <PreferenceSelect title={title} choices={[defaultChoice, ...routes]} value={route?.value ?? null}
      change={next => change(next === null ? { modelId: '', providerId: null, effort: value.effort ?? 'high' } : asRecord(next))} />
    {!!route?.efforts?.length && <PreferenceSelect title={t(fieldLabels.effort!)} choices={fieldsFor(route.efforts)}
      value={value.effort ?? null} change={effort => change({ ...value, effort })} />}
  </div>;
}

export function WebPreferenceList({ state, field, value, change }: {
  state: DevicePreference; field: string; value: PreferenceValue[];
  change(value: PreferenceValue[]): void;
}) {
  const { t } = useTranslation();
  const domain = state.domain;
  const options = choicesFor(state, field);
  const remaining = options.filter(option => domain === 'modelFavorites' || !value.some(row => matches(option, row)));
  const defaultChoice = { value: null, label: t('hostSettings.card.automatic') };
  const labelKey = field === 'entries' ? domainLabels[domain as keyof typeof domainLabels] : fieldLabels[field];
  const title = labelKey ? t(labelKey) : PLUGIN_CINDY_FIELDS[field as keyof typeof PLUGIN_CINDY_FIELDS] ?? field;
  if (!options.length && !value.length) return null;
  return <SettingsCard>
    <SettingsRow title={title} wrap trailing={<PreferenceSelect
      title={t('settings.remote.button.add')} choices={remaining} value={null}
      change={next => change([...value, initialRow(state, field, next)])}
    />} />
    {value.map((row, index) => {
      const selected = options.find(option => matches(option, row));
      const record = asRecord(row);
      const label = selected?.label ?? (typeof row === 'string' ? row
        : [record.modelId, record.providerId, record.ghostId, record.workspaceId].filter(Boolean).join(' · '));
      const replace = (next: PreferenceRecord) => change(value.map((old, i) => i === index ? next : old));
      const patch = (set: PreferenceRecord) => replace({ ...record, ...set });
      const models = field === 'routes' ? choicesFor(state, 'modelRoutes')
        : domain === 'imWorkspaces' ? choicesFor(state, 'entries:' + record.workspaceId) : [];
      const activeModel = models.find(choice => matches(choice, row));
      const controls = (key: string, choices?: PreferenceChoice[]) => {
        const name = key === 'limit' ? title : t(fieldLabels[key] ?? key);
        return <SettingsRow key={key} title={name} wrap trailing={<PreferenceInput
          field={key} title={name} options={choices} value={record[key] ?? null}
          change={next => patch({ [key]: next })}
        />} />;
      };
      const pricing = (rates: PreferenceRecord, apply: (patch: PreferenceRecord) => void) =>
        Object.keys(baseRates).map(key => <SettingsRow key={key} title={t(fieldLabels[key]!)} wrap
          trailing={<PreferenceInput field={key} title={t(fieldLabels[key]!)} value={rates[key] ?? null}
            change={next => apply({ [key]: next })} />} />);
      const effortChoices = (activeModel ?? selected)?.efforts;
      const permissions = field === 'permissions' ? ['plan', 'acceptEdits', 'auto']
        : ['ask', 'default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
      return <div key={index} className="border-t border-[var(--settings-theme-card-border)]">
        <SettingsRow title={label} wrap trailing={<Button size="sm" variant="secondary" tone="quiet"
          onClick={() => change(value.filter((_, i) => i !== index))}>{t('settings.shortcuts.delete')}</Button>} />
        {domain === 'imWorkspaceProviders' && <SettingsRow title={t(fieldLabels.providers!)} wrap
          trailing={<PreferenceSelect title={t(fieldLabels.providers!)} value={record.providerId ?? ''}
            choices={choicesFor(state, 'providers')} change={providerId => patch({ providerId })} />} />}
        {field === 'workspaces' && <SettingsRow title={title} wrap trailing={
          <PreferenceSelect title={title} value={record.workspaceId ?? ''} choices={choicesFor(state, 'directories')}
            change={workspaceId => patch({ workspaceId })} />} />}
        {domain === 'pluginCindy' && field !== 'inflightLimits' && <SettingsRow title={title} wrap trailing={
          <PreferenceSelect title={title} value={record.model ?? ''} choices={choicesFor(state, field + ':' + record.ghostId)}
            change={model => patch({ model })} />} />}
        {!!models.length && <SettingsRow title={t(fieldLabels.models!)} wrap trailing={<PreferenceSelect
          title={t(fieldLabels.models!)} value={activeModel?.value ?? null}
          choices={domain === 'imWorkspaces' ? [defaultChoice, ...models] : models}
          change={next => patch({
            ...(next === null ? { harness: null, modelId: null } : asRecord(next)), effort: null,
            ...(field === 'routes' ? { fastMode: null } : {}),
          })} />} />}
        {'name' in record && controls('name')}
        {'limit' in record && controls('limit')}
        {'enabled' in record && controls('enabled')}
        {'permissionMode' in record && controls('permissionMode',
          [...(field === 'permissions' ? [] : [defaultChoice]), ...fieldsFor(permissions)])}
        {'effort' in record && !!effortChoices?.length && controls('effort', [defaultChoice, ...fieldsFor(effortChoices)])}
        {'fast' in record && (selected?.supportsFast || record.fast === true) && controls('fast')}
        {'fastMode' in record && (activeModel?.supportsFast || record.fastMode === true)
          && controls('fastMode', [defaultChoice, { label: t('settings.providers.button.showProvider'), value: true },
            { label: t('settings.providers.models.disabledGroup'), value: false }])}
        {domain === 'modelPrices' && <>
          {controls('currency', choicesFor(state, 'currency'))}
          {pricing(record, patch)}
          <SettingsRow title={t(fieldLabels.timeOfUse!)} trailing={<PreferenceInput
            field="timeOfUse" title={t(fieldLabels.timeOfUse!)} value={!!record.timeOfUse}
            change={enabled => {
              const next = { ...record };
              if (enabled) next.timeOfUse = { schedule: 'deepseek-official', offPeak: { ...baseRates } };
              else delete next.timeOfUse;
              replace(next);
            }} />} />
          {record.timeOfUse && pricing(asRecord(asRecord(record.timeOfUse).offPeak), values => patch({
            timeOfUse: { schedule: 'deepseek-official', offPeak: { ...asRecord(asRecord(record.timeOfUse).offPeak), ...values } },
          }))}
        </>}
      </div>;
    })}
  </SettingsCard>;
}
