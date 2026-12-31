import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEVICE_LINK_USAGE_WIDGET_SNAPSHOT_CHANNEL, type MobileUsageWidgetSnapshot } from '@cindy/maker-shared/device-link-contract';
import { UsageDailyBars } from '@/components/new-chat/UsageDailyBars';
import { Button } from '@/components/ui/button';
import { SettingsCard, SettingsRow, SettingsSection, SettingsNotice } from '@/components/ui/settings-rows';
import { formatCompactTokens, formatMoney } from '@/lib/usageFormat';
import { gatewayMoney } from '../../../shared/regionalMoney';
import { webDevice } from '../device-link/webDevice';

const positive = (value: number) => Number.isFinite(value) && value >= 0;

function valid(snapshot: MobileUsageWidgetSnapshot) {
  const usage = snapshot?.usage;
  return snapshot?.version === 1 && ['¥', '$'].includes(snapshot.moneySymbol)
    && Array.isArray(usage?.days) && usage.days.length <= 30 && usage.days.every(day => /^\d{4}-\d{2}-\d{2}$/.test(day))
    && Array.isArray(usage.daily) && usage.days.length === usage.daily.length && ['all', 'local'].includes(usage.scope)
    && usage.daily.every(day => positive(day?.paid) && Array.isArray(day.tokens) && day.tokens.every(positive))
    && Array.isArray(snapshot.sources) && snapshot.sources.every(item => item && typeof item.name === 'string'
      && typeof item.when === 'string' && [item.value, item.unit, item.label].every(v => v == null || typeof v === 'string'))
    && (snapshot.providerBalances === undefined || Array.isArray(snapshot.providerBalances)
      && snapshot.providerBalances.every(item => item && typeof item.name === 'string'
        && typeof item.totalBalance === 'string' && typeof item.currency === 'string'));
}

export function WebDeviceUsage({ refresh, disabled }: { refresh: number; disabled: boolean }) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<MobileUsageWidgetSnapshot | null>();
  const [version, reload] = useState(0);
  const device = webDevice();
  useEffect(() => {
    let live = true;
    setSnapshot(undefined);
    if (!device) return;
    void window.electronAPI.deviceLink.invoke(device.deviceId, DEVICE_LINK_USAGE_WIDGET_SNAPSHOT_CHANNEL, [])
      .then(raw => {
        const result = raw as { ok: boolean; snapshot: MobileUsageWidgetSnapshot };
        if (live) setSnapshot(result?.ok && valid(result.snapshot) ? result.snapshot : null);
      }).catch(() => { if (live) setSnapshot(null); });
    return () => { live = false; };
  }, [device, refresh, version]);
  const usage = snapshot?.usage;
  const currency = snapshot?.moneySymbol === '¥' ? 'CNY' : 'USD';
  const days = usage?.daily.map((day, index) => ({
    day: usage.days[index]!, money: gatewayMoney(day.paid, currency),
    tokens: day.tokens.reduce<number>((total, count) => total + count, 0),
  })) ?? [];
  const total = days.reduce((sum, day) => sum + day.money.amount, 0);
  const tokens = days.reduce((sum, day) => sum + day.tokens, 0);
  const today = days.at(-1);
  return <SettingsSection title={t('usageDashboard.title')}
    action={<Button size="sm" variant="secondary" disabled={disabled || snapshot === undefined}
      onClick={() => reload(version + 1)}>{t('menubar.ui.refresh')}</Button>}>
    {snapshot === undefined ? <SettingsNotice>{t('cloudSettings.loading')}</SettingsNotice>
      : !snapshot ? <SettingsNotice>{t('cloudSettings.desktop.unavailable')}</SettingsNotice> : <>
        {today && <SettingsCard className="p-4">
          <SettingsRow title={snapshot.usage.scope === 'all' ? t('usageHistory.device.all') : device?.name}
            hint={t('usageDashboard.tokensCell') + ' · ' + formatCompactTokens(today.tokens) + ' / ' + formatCompactTokens(tokens)}
            trailing={t('menubar.ui.paid') + ' · ' + t('usageDashboard.collapsedLast30', { v: formatMoney(gatewayMoney(total, currency)) })} />
          <UsageDailyBars days={days} modelDaily={[]} colorOrder={[]} todayKey={today.day} />
        </SettingsCard>}
        {typeof snapshot.localTokens7d === 'number' && positive(snapshot.localTokens7d) && <SettingsCard>
          <SettingsRow title={device?.name} hint={t('menubar.fact.last7Days')}
            trailing={t('usageDashboard.tokensOnly', { tokens: formatCompactTokens(snapshot.localTokens7d) })} />
        </SettingsCard>}
        {!!snapshot.sources.length && <SettingsCard>
          {snapshot.sources.map((item, index) => <SettingsRow key={index} title={item.name}
            hint={[item.label, item.when].filter(Boolean).join(' · ')}
            trailing={[item.value, item.unit].filter(Boolean).join(' ') || '—'} />)}
        </SettingsCard>}
        {!!snapshot.providerBalances?.length && <SettingsCard>
          {snapshot.providerBalances.map((item, index) => <SettingsRow key={index} title={item.name}
            trailing={item.totalBalance + ' ' + item.currency} />)}
        </SettingsCard>}
        {!today && !snapshot.sources.length && !snapshot.providerBalances?.length && snapshot.localTokens7d == null &&
          <SettingsNotice>{t('cloudSettings.desktop.unavailable')}</SettingsNotice>}
      </>}
  </SettingsSection>;
}
