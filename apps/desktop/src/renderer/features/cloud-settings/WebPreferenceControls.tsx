import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { RestoreDefaultButton } from '@/components/ui/reset-buttons';
import { SettingsCard, SettingsRow } from '@/components/ui/settings-rows';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { FontFamilyPicker } from '@/components/settings/FontFamilyPicker';
import { appearanceSettings, UI_FONT_PRESETS, CODE_FONT_PRESETS } from '@/components/settings/AppearanceSection.settings-search';
import { createAppShortcutComboFromEvent, formatAppShortcutCombo, isAppShortcutComboBindable } from '../../../shared/appShortcuts';
import { settingsValuesEqual } from '../../../shared/settingsEditableCatalog';
import { toast } from '@/lib/toast';
import { asRecord, choicesFor, fieldLabels, type DevicePreference, type PreferenceChoice, type PreferenceValue } from './webPreferences';

export function PreferenceSelect({ title, choices, value, change, disabled }: {
  title: string;
  disabled?: boolean;
  choices: PreferenceChoice[];
  value: PreferenceValue;
  change(value: PreferenceValue): void;
}) {
  const current = choices.findIndex(item => settingsValuesEqual(item.value, value));
  return <Select
    label={title} size="compact" width="sm" truncateOptions disabled={disabled || !choices.length}
    value={current < 0 ? '' : String(current)}
    placeholder={typeof value === 'string' && value ? value : title}
    onValueChange={index => { if (choices[Number(index)]) change(choices[Number(index)]!.value); }}
    options={choices.map((item, index) => ({ value: String(index), label: item.label }))}
  />;
}

export function preferenceFieldName(key: string) {
  return fieldLabels[key] ?? ('settings.builtinTools.plugins.' + key + '.name');
}

export function PreferenceInput({ field, title, value, options = [], change }: {
  field: string;
  title: string;
  value: PreferenceValue;
  options?: PreferenceChoice[];
  change(value: PreferenceValue): void;
}) {
  const { t } = useTranslation();
  const variants = (keys: string[], prefix: string): PreferenceChoice[] =>
    keys.map(key => ({ value: key, label: t(prefix + '.' + key) }));
  const automatic = { value: null, label: t('hostSettings.card.automatic') };
  if (field === 'uiFamily' || field === 'codeFamily') {
    const code = field === 'codeFamily';
    return <FontFamilyPicker
      ariaLabel={title} value={String(value)} presets={code ? CODE_FONT_PRESETS : UI_FONT_PRESETS}
      previewSample={code ? 'const value = 42' : t('settings.appearance.font.previewSamples.ui')}
      previewFallbackFamily={code ? 'var(--app-font-code-default)' : 'var(--app-font-ui-default)'}
      onChange={change}
    />;
  }
  if (field === 'streamFadePreference' || typeof value === 'boolean') {
    return <Switch
      aria-label={title} checked={value === true || value === 'on'}
      onCheckedChange={next => change(field === 'streamFadePreference' ? next ? 'on' : 'off' : next)}
    />;
  }
  if (field === 'soul') return <Textarea
    className="w-full" value={String(value)} aria-label={title} autoComplete="off" maxLength={4000}
    placeholder={t('cloudSettings.desktop.replacePersona')} onChange={change}
  />;
  if (field === 'theme') options = variants(['system', 'light', 'dark'], 'settings.appearance.theme');
  if (field === 'linuxCloseBehavior') options = [automatic, ...variants(['minimize', 'quit'], 'settings.windowBehavior.closeBehavior')];
  if (['webLinkOpenPreference', 'localLinkOpenPreference'].includes(field)) options = variants(['external', 'sidebar'], 'settings.linkOpen.options');
  if (field === 'composerSendShortcut') options = [
    ...variants(['enter', 'smart'], 'settings.composer.sendShortcut.options'),
    { value: 'modifier-enter', label: window.electronAPI.platform === 'darwin' ? '⌘ Enter' : 'Ctrl Enter' },
  ];
  if (field === 'sidebarMainMode' || field === 'sidebarPinnedMode') {
    const setting = field === 'sidebarMainMode' ? appearanceSettings.sidebarMainListModeLabel : appearanceSettings.sidebarCardModeLabel;
    options = setting.options.map(item => ({ value: item.value, label: t(item.labelKey) }));
  }
  if (['telegramDefaultWorkspace', 'xDefaultWorkspace', 'modelGroup'].includes(field)) options = [automatic, ...options];
  if (options.length || ['themeFamilyId', 'workspaceId', 'providerId', 'permissionMode', 'agentKind', 'effort'].includes(field)) {
    return <PreferenceSelect title={title} choices={options} value={value} change={change} />;
  }
  const percent = field.endsWith('AutoCompactPct');
  const zoom = field === 'windowZoom';
  const numeric = percent || zoom || field.endsWith('Size') || field.endsWith('PerMtok') || typeof value === 'number';
  return <Input
    size="sm" ariaLabel={title} className={numeric ? 'w-28' : 'w-full max-w-xs'} autoComplete="off"
    type={numeric ? 'number' : 'text'} value={value === null ? '' : String(value)}
    step={zoom ? 0.1 : field.endsWith('PerMtok') ? 'any' : 1}
    min={percent ? 50 : zoom ? 0.5 : field === 'uiSize' ? 12 : field === 'codeSize' ? 10 : numeric ? 0 : undefined}
    max={percent ? 95 : zoom ? 3 : field.endsWith('Size') ? 24 : undefined}
    trailing={percent ? '%' : undefined}
    onChange={next => change(numeric ? next === '' ? null : Number(next) : next)}
  />;
}

export function WebShortcuts({ state, value, change }: {
  state: DevicePreference;
  value: PreferenceValue[];
  change(value: PreferenceValue[]): void;
}) {
  const { t } = useTranslation();
  const [recording, setRecording] = useState<string>();
  const [filter, setFilter] = useState('');
  const platform = window.electronAPI.platform;
  const options = choicesFor(state, 'entries');
  const rest = (id: string) => value.filter(row => asRecord(row).id !== id);
  useEffect(() => {
    if (!recording) return;
    const record = (event: KeyboardEvent) => {
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.key === 'Escape') return setRecording(undefined);
      if (event.repeat) return;
      const combo = createAppShortcutComboFromEvent(event);
      if (!combo) return;
      if (!isAppShortcutComboBindable(combo)) {
        toast.error(t('cloudSettings.invalid'));
        return;
      }
      const { code, ctrl, shift, meta, alt } = combo;
      change([...rest(recording), { id: recording, code, ctrl, shift, meta, alt }]);
      setRecording(undefined);
    };
    const stop = () => setRecording(undefined);
    window.addEventListener('keydown', record, true);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keydown', record, true);
      window.removeEventListener('blur', stop);
    };
  }, [recording, value, change, t]);
  return <div className="flex flex-col gap-3">
    <Input value={filter} onChange={setFilter} placeholder={t('settings.shortcuts.searchPlaceholder')}
      ariaLabel={t('settings.shortcuts.searchPlaceholder')} />
    <SettingsCard>
      {options.map(item => {
        const id = String(asRecord(item.value).id);
        const label = t('settings.shortcuts.items.' + id + '.label', { defaultValue: item.label });
        if (!label.toLowerCase().includes(filter.trim().toLowerCase())) return null;
        const override = value.find(row => asRecord(row).id === id);
        const combo = asRecord(override ?? item.value);
        const shown = typeof combo.code === 'string'
          ? formatAppShortcutCombo({ code: combo.code, ctrl: !!combo.ctrl, meta: !!combo.meta, shift: !!combo.shift, alt: !!combo.alt }, platform)
          : t('settings.shortcuts.none');
        return <SettingsRow key={id} title={label} wrap trailing={<div className="flex items-center gap-2">
          {override && <RestoreDefaultButton onClick={() => change(rest(id))} />}
          <Button size="sm" variant="secondary" onClick={() => setRecording(recording === id ? undefined : id)}>
            {recording === id ? t('settings.shortcuts.recording') : shown}
          </Button>
          {combo.code && <Button size="sm" variant="secondary" tone="quiet"
            onClick={() => change([...rest(id), { id, code: null, ctrl: false, shift: false, meta: false, alt: false }])}>
            {t('settings.shortcuts.delete')}
          </Button>}
        </div>} />;
      })}
    </SettingsCard>
  </div>;
}
