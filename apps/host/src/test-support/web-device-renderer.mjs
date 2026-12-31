import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { runInContext } from 'node:vm';
import { page } from './web-device-page.mjs';

const desktop = fileURLToPath(new URL('../../../desktop/', import.meta.url));
const { outputFiles } = await build({
  bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022',
  tsconfig: desktop + 'tsconfig.json', jsx: 'automatic', logLevel: 'silent',
  loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  stdin: {
    resolveDir: desktop + 'src/renderer', loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { useState, useSyncExternalStore } from 'react';
      import { initReactI18next } from 'react-i18next';
      import i18n from 'i18next';
      import { WebDeviceGate, WebDeviceStatus } from './features/device-link/WebDeviceGate';
      import * as machineStore from './features/device-link/selectedMachineStore';
      import { saveWebFile } from './features/device-link/webFileSave';
      import { followWebPresentation } from './features/device-link/webPresentation';
      import { webDeviceRoute } from './features/device-link/webDevice';
      import { createDeviceLinkSettingsClient } from './features/cloud-settings/deviceLinkClient';
      import { CloudProviderAuthorization } from './features/cloud-settings/CloudProviderAuthorization';
      import { useCloudAuthorization } from './features/cloud-settings/useCloudAuthorization';
      import { WebDevicePreferences } from './features/cloud-settings/WebDevicePreferences';
      import { ConfirmDialogProvider } from './components/ui/confirm-dialog-provider';
      i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } }, initImmediate: false });
      const session = window.__cindyWebDevice;
      const root = createRoot(document.getElementById('root'));
      const status = createRoot(document.body.appendChild(document.createElement('div')));
      const show = element => flushSync(() => root.render(element));
      function SignIn({ client }) {
        const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
        window.auth = useCloudAuthorization({
          client, name: state.device?.name, active: true, online: state.phase === 'connected',
        }, 'providers');
        return null;
      }
      const drafts = new Set();
      const changed = (key, value) => { if (value) drafts.add(key); else drafts.delete(key); };
      function Preferences({ client, initial, refresh }) {
        const [tab, select] = useState(initial);
        const [disabled, writing] = useState(false);
        return <WebDevicePreferences client={client} tab={tab} select={select}
          disabled={disabled} refresh={refresh} writing={writing} changed={changed} />;
      }
      window.ui = {
        drafts,
        preferences(client, tab = 'general', refresh = 0) {
          show(<ConfirmDialogProvider><Preferences client={client} initial={tab} refresh={refresh} /></ConfirmDialogProvider>);
        },
        followWebPresentation,
        gate() { show(<WebDeviceGate session={session} />); },
        status() { flushSync(() => status.render(<WebDeviceStatus session={session} failed={false} />)); },
        settings() {
          const id = session.getSnapshot().device.deviceId;
          return createDeviceLinkSettingsClient(id, () => {
            if (id !== session.getSnapshot().device?.deviceId) throw new Error('CLOUD_SETTINGS_SCOPE_CHANGED');
          });
        },
        machineStore,
        route: webDeviceRoute,
        saveWebFile,
        providers(client) {
          show(<ConfirmDialogProvider><CloudProviderAuthorization client={client}
            name={session.getSnapshot().device.name} active online /></ConfirmDialogProvider>);
        },
        auth(client) { show(<ConfirmDialogProvider><SignIn client={client} /></ConfirmDialogProvider>); },
        flush: fn => flushSync(fn),
        dispose() { root.unmount(); status.unmount(); },
      };
    `,
  },
});

export function renderer(t, options) {
  const p = page(t, options);
  p.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  runInContext(outputFiles[0].text, p.dom.getInternalVMContext());
  const { ui, __cindyWebDevice: session, electronAPI: api } = p.window;
  const button = text => p.all('button').find(item => item.textContent.includes(text));
  const press = async text => {
    const target = button(text);
    if (!target) throw new Error('No button ' + text);
    ui.flush(() => target.click());
    await p.flush();
  };
  return { ...p, api, session, ui, button, press };
}
