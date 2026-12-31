import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, ChevronRight, LogOut, RefreshCw, UsersRound } from 'lucide-react';
import { CindyMark } from '@/components/icons/CindyMark';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { PlatformGlyph } from '@/features/remote-connection-v2/PlatformGlyph';
import type { WebDeviceSession } from './webDevice';

const row = 'flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-14 transition-colors enabled:hover:bg-[var(--folder-item-hover)] disabled:text-[var(--text-secondary)]';

export function WebDeviceGate({ session }: { session: WebDeviceSession }) {
  const { t } = useTranslation();
  const { devices, error, phase, device } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [name, setName] = useState('');
  const [accounts, setAccounts] = useState<DesktopAccountSwitcherSnapshot | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(() => new URLSearchParams(location.search).has('revoked')
    ? t('remotePluginCall.peerRevoked') : '');
  const api = window.electronAPI;
  const busy = pending || phase === 'opening';
  useEffect(() => {
    let current = true;
    const update = ({ user }: { user: AuthUser | null }) => setName(user?.name || user?.email || '');
    void api.authInitialize().then(auth => { if (current) update(auth); }).catch(() => {});
    const off = api.onAuthStateChange(auth => {
      current = false;
      update(auth);
    });
    return () => { current = false; off(); };
  }, [api]);

  const act = async (action: () => Promise<void>, message: string) => {
    if (busy) return;
    setPending(true);
    setNotice('');
    try {
      await action();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'PERMISSION_DENIED' || code === 'HTTP_401') setAccounts(null);
      if (code === 'HTTP_401') location.replace('/');
      else setNotice(message);
    } finally {
      setPending(false);
    }
  };
  const loadAccounts = (sync: boolean) => act(async () => {
    setAccounts(await (sync ? api.authSyncAccounts() : api.authListAccounts()));
  }, t('sidebar.accountSwitcher.syncFailed'));
  const refresh = () => accounts ? loadAccounts(true) : act(session.refresh, t('scheduler.devicePicker.loadFailedShort'));
  const message = notice || (error === 'connect' ? t('settings.remote.toast.connectFailed')
    : error === 'directory' ? t('scheduler.devicePicker.loadFailedShort')
    : error === 'stopped' ? t('remoteDesktop.connectionError') : '');
  if (phase === 'closed') return null;
  return (
    <main className="flex h-full flex-col overflow-auto bg-[var(--surface)] text-[var(--text-primary)]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] px-5 py-3">
        <span className="flex items-center gap-2 text-15 font-semibold"><CindyMark size={22} />Cindy</span>
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-13 text-[var(--text-secondary)]">{name}</span>
          {!accounts && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void loadAccounts(false)}>
            <UsersRound size={14} />{t('sidebar.accountSwitcher.title')}
          </Button>}
          <Button variant="secondary" size="sm" disabled={busy}
            onClick={() => void act(() => api.authLogout(), t('sidebar.accountSwitcher.switchFailed'))}>
            <LogOut size={14} />{t('settings.logout.button')}
          </Button>
        </div>
      </header>
      <section className="mx-auto my-auto w-full max-w-xl px-6 py-10">
        <div className="mb-4 flex items-center gap-2">
          {accounts && <Button variant="secondary" size="sm" disabled={busy} aria-label={t('settings.back')}
            onClick={() => { setAccounts(null); setNotice(''); }}><ArrowLeft size={14} /></Button>}
          <h1 className="flex-1 text-20 font-semibold">
            {accounts ? t('sidebar.accountSwitcher.title') : t('setupMigration.steps.source')}
          </h1>
          <Button variant="secondary" size="sm" disabled={busy} loading={pending} onClick={() => void refresh()}>
            <RefreshCw size={14} />{t('menubar.ui.refresh')}
          </Button>
        </div>
        {message && <p role="alert" className="mb-3 text-13 text-[var(--text-secondary)]">{message}</p>}
        {accounts ? (
          <div className="divide-y divide-[var(--border-default)]">
            {accounts.accounts.map(account => (
              <button key={account.accountKey} type="button" className={row}
                disabled={busy || account.isCurrent || !accounts.mutationAllowed}
                onClick={() => void act(async () => {
                  await api.authSwitchAccount(account.accountKey, { interruptConfirmed: true });
                  setAccounts(null);
                  await session.refresh();
                }, t('sidebar.accountSwitcher.switchFailed'))}>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate font-medium">{account.displayName || account.email}</strong>
                  <span className="block truncate text-12 text-[var(--text-secondary)]">
                    {[account.orgName, account.email].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {account.isCurrent ? <><Check size={16} />{t('sidebar.accountSwitcher.current')}</> : <ChevronRight size={16} />}
              </button>
            ))}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-default)]">
            {devices.map(item => {
              const opening = device?.deviceId === item.deviceId;
              const enabled = item.online && item.remoteControlEnabled && item.controlEnabled !== false;
              return (
                <button key={item.deviceId} type="button" className={row} disabled={!enabled || busy || phase !== 'ready'}
                  onClick={() => { setNotice(''); void session.select(item.deviceId); }}>
                  <PlatformGlyph platform={item.platform} isMobile={false} size={22} />
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate font-medium">{item.name}</strong>
                    <span className="text-12 text-[var(--text-secondary)]">
                      {[item.platform === 'darwin' ? 'macOS' : item.platform === 'win32' ? 'Windows' : 'Linux', item.appVersion].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {opening && <Spinner size={14} />}
                  {opening ? t('remoteDesktop.connecting') : !item.online ? t('taskMove.offline')
                    : !enabled ? t('taskMove.dialog.unavailable.remoteControl') : t('remoteDesktop.connect')}
                  {enabled && <ChevronRight size={16} />}
                </button>
              );
            })}
            {!devices.length && !error && <p role="status" className="flex items-center gap-2 text-14 text-[var(--text-secondary)]">
              {phase === 'waiting' && <Spinner size={16} />}
              {phase === 'waiting' ? t('ccAgent.sidebar.machineSwitcher.devicesLoading') : t('setupMigration.source.empty')}
            </p>}
          </div>
        )}
      </section>
    </main>
  );
}

export function WebDeviceStatus({ session, failed }: { session: WebDeviceSession; failed: boolean }) {
  const { t } = useTranslation();
  const { phase, device, seconds } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const paused = failed || phase === 'reconnecting';
  useEffect(() => {
    const root = document.getElementById('root');
    if (root) root.inert = paused;
    return () => { if (root) root.inert = false; };
  }, [paused]);
  if (!paused) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-0 z-modal flex flex-wrap items-center justify-center gap-3 border-b border-[var(--border-default)] bg-[var(--surface-elevated)] p-3 text-13 text-[var(--text-primary)]">
      {!failed && <Spinner size={14} />}
      <span>{device?.name} · {failed ? t('update.notice.loadFailed') : t('remoteDesktop.reconnecting')}</span>
      {!failed && <Button size="sm" variant="secondary" disabled={!seconds} onClick={session.retry}>{t('remoteDesktop.reconnect')}</Button>}
      <Button variant="secondary" size="sm" onClick={session.leave}>{t('bots.devicePicker.title')}</Button>
    </div>
  );
}
