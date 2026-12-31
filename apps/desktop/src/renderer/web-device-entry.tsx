import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles/globals.css';
import './themes/colors';
import { presentTheme } from './appearance/AppearancePresenter';
import { getInitialThemeVariant } from './hooks/useTheme';
import { WebDeviceGate, WebDeviceStatus } from './features/device-link/WebDeviceGate';
import type { WebDeviceSession } from './features/device-link/webDevice';

export function startWebDevice(session: WebDeviceSession) {
  const mount = document.getElementById('root');
  if (!mount) throw new Error('Missing #root element');
  presentTheme(getInitialThemeVariant().theme, false);
  const root = createRoot(mount);
  const off = session.subscribe(() => {
    if (session.getSnapshot().phase !== 'connected') return;
    off();
    root.unmount();
    history.replaceState(null, '', '/#/cc-agent/new');
    const status = createRoot(document.body.appendChild(document.createElement('div')));
    status.render(<WebDeviceStatus session={session} failed={false} />);
    void import('./main-entry').catch(() => status.render(<WebDeviceStatus session={session} failed />));
  });
  root.render(<WebDeviceGate session={session} />);
}
