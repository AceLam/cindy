import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dictionaryTermKey } from '@cindy/voice-input-core';
import {
  DEVICE_LINK_VOICE_DICTIONARY_GET_CHANNEL, DEVICE_LINK_VOICE_DICTIONARY_MUTATE_CHANNEL,
  type MobileVoiceCredentialSyncDictionaryEntry as Entry, type MobileVoiceDictionarySnapshotResult,
  type MobileVoiceDictionaryMutateRequest, type MobileVoiceDictionaryMutateResult,
} from '@cindy/maker-shared/device-link-contract';
import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { Input, Textarea } from '@/components/ui/input';
import { SettingsCard, SettingsRow, SettingsNotice, SettingsSection } from '@/components/ui/settings-rows';
import { toast } from '@/lib/toast';
import { parseVoiceInputDictionaryAliasDraft } from '@/voice-input/dictionaryEditor';
import { MAX_VOICE_INPUT_DICTIONARY_ENTRY_CHARS, normalizeVoiceInputDictionaryEntryText } from '../../../shared/voiceInputData';
import { webDevice } from '../device-link/webDevice';

const label = 'settings.voiceInput.refinement.dictionary.';
const terms = (entry: Entry) => (entry.aliases ?? []).map(item => item.text);
const find = (entries: Entry[], text: string) => entries.find(item => dictionaryTermKey(item.text) === dictionaryTermKey(text));
const matches = (entry: Entry | undefined, original: Entry) =>
  !!entry && entry.text === original.text && JSON.stringify(terms(entry)) === JSON.stringify(terms(original));

function unpack(result: MobileVoiceDictionarySnapshotResult) {
  if (!result?.ok || !Array.isArray(result.entries) || result.entries.some(item =>
    !item || typeof item.text !== 'string' || (item.aliases !== undefined &&
      (!Array.isArray(item.aliases) || item.aliases.some(alias => typeof alias?.text !== 'string'))))) {
    throw new Error('INVALID_DICTIONARY');
  }
  return result.entries;
}

export function WebDeviceDictionary({ disabled, changed, writing, refresh }: {
  disabled: boolean;
  changed(scope: string, value: boolean): void;
  writing(value: boolean): void;
  refresh: number;
}) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const [entries, setEntries] = useState<Entry[]>();
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const [retry, reload] = useState(0);
  const [edit, setEdit] = useState<{ original?: Entry; text: string; aliases: string }>();
  const editing = !!edit;
  useEffect(() => {
    changed('web:dictionary', editing);
    return () => changed('web:dictionary', false);
  }, [changed, editing]);
  const generation = useRef(0);
  const busy = useRef(false);
  const id = webDevice()?.deviceId;
  const read = async () => {
    if (!id || webDevice()?.deviceId !== id) throw new Error('OFFLINE');
    return unpack(await window.electronAPI.deviceLink.invoke(id, DEVICE_LINK_VOICE_DICTIONARY_GET_CHANNEL, []) as MobileVoiceDictionarySnapshotResult);
  };
  useEffect(() => {
    const version = ++generation.current;
    setFailed(false);
    void read().then(value => {
      if (generation.current === version) setEntries(value);
    }).catch(() => { if (generation.current === version) setFailed(true); });
    return () => { generation.current++; };
  }, [id, refresh, retry]);

  const submit = async (remove?: Entry) => {
    if (!id || !entries || busy.current || disabled || (!edit && !remove)) return;
    const current = generation.current;
    const valid = () => current === generation.current && webDevice()?.deviceId === id;
    busy.current = true;
    try {
      if (remove && !await confirm({
        title: t(label + 'delete'), description: remove.text, confirmText: t(label + 'delete'),
        cancelText: t(label + 'cancel'),
      })) return;
      if (!valid()) return;
      writing(true);
      const original = remove ?? edit?.original;
      const text = remove?.text ?? normalizeVoiceInputDictionaryEntryText(edit!.text);
      if (!text) return;
      const latest = await read();
      if (!valid()) return;
      const occupied = find(latest, text);
      if ((original && !matches(find(latest, original.text), original))
        || (occupied && (!original || occupied.text !== original.text))) {
        setEntries(latest);
        toast.error(t('cloudSettings.sync.conflict'));
        return;
      }
      const aliases = parseVoiceInputDictionaryAliasDraft(edit?.aliases ?? '', text);
      const request: MobileVoiceDictionaryMutateRequest = remove ? { action: 'delete', text }
        : original ? { action: 'edit', originalText: original.text, text, aliases }
          : { action: 'add', text, aliases };
      const result = await window.electronAPI.deviceLink.invoke(id,
        DEVICE_LINK_VOICE_DICTIONARY_MUTATE_CHANNEL, [request]) as MobileVoiceDictionaryMutateResult;
      if (!valid()) return;
      if (!result?.ok) throw new Error('MUTATION_FAILED');
      const updated = unpack(result.snapshot);
      const saved = find(updated, text);
      if (remove ? !!saved : !saved || saved.text !== text) throw new Error('NOT_CONFIRMED');
      setEntries(updated);
      setEdit(undefined);
      toast.success(t('cloudSettings.saved'));
    } catch {
      if (valid()) {
        toast.error(t('hostSettings.saveFailed'));
        reload(value => value + 1);
      }
    } finally {
      writing(false);
      busy.current = false;
    }
  };
  const shown = entries?.filter(item => [item.text, ...terms(item)]
    .some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  return <SettingsSection title={t(label + 'label')} action={
    <Button size="sm" disabled={!entries || disabled || !!edit || failed}
      onClick={() => setEdit({ text: '', aliases: '' })}>{t(label + 'add')}</Button>
  }>
    {failed ? <SettingsNotice tone="error" action={
      <Button size="sm" variant="secondary" onClick={() => reload(value => value + 1)}>{t('cloudSettings.reload')}</Button>
    }>{t('cloudSettings.readFailed')}</SettingsNotice> : !shown
      ? <SettingsNotice>{t('cloudSettings.loading')}</SettingsNotice> : <>
        {edit && <SettingsCard className="flex flex-col gap-3 p-4">
          <Input ariaLabel={t(label + 'termLabel')} value={edit.text} maxLength={MAX_VOICE_INPUT_DICTIONARY_ENTRY_CHARS}
            autoComplete="off" disabled={disabled} onChange={text => setEdit({ ...edit, text })} />
          <Textarea aria-label={t(label + 'aliasesEditLabel')} placeholder={t(label + 'aliasesPlaceholder')}
            autoComplete="off" value={edit.aliases} disabled={disabled} onChange={aliases => setEdit({ ...edit, aliases })} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setEdit(undefined)}>{t(label + 'cancel')}</Button>
            <Button size="sm" disabled={disabled || !edit.text.trim()} onClick={() => void submit()}>{t(label + 'save')}</Button>
          </div>
        </SettingsCard>}
        <Input ariaLabel={t(label + 'searchAriaLabel')} placeholder={t(label + 'searchPlaceholder')}
          value={query} onChange={text => { setQuery(text); setLimit(30); }} />
        {!shown.length ? <SettingsNotice>{t(label + 'emptyAll')}</SettingsNotice> :
          <SettingsCard>{shown.slice(0, limit).map(item =>
            <SettingsRow key={item.text} title={item.text} wrap
              hint={item.aliases?.length ? t(label + 'aliases', { aliases: terms(item).join(', ') }) : undefined}
              trailing={<div className="flex gap-2">
                <Button variant="secondary" size="sm" disabled={disabled || !!edit}
                  onClick={() => setEdit({ original: item, text: item.text, aliases: terms(item).join('\n') })}>
                  {t(label + 'edit')}
                </Button>
                <Button variant="secondary" size="sm" disabled={disabled || !!edit}
                  onClick={() => void submit(item)}>{t(label + 'delete')}</Button>
              </div>} />)}</SettingsCard>}
        {shown.length > limit && <Button variant="secondary" size="sm"
          onClick={() => setLimit(limit + 30)}>{t('settings.voiceInput.history.loadMore', { count: shown.length - limit })}</Button>}
      </>}
  </SettingsSection>;
}
