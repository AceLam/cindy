import { hasProxyEnvConfig } from '@cindy/anthropic-compat-proxy';

import {
  createOutboundProxyResolver,
  type OutboundProxyResolverPorts,
} from '../../desktop/src/main/maker-host/outboundProxyResolverCore.ts';
import { explicitPorts } from './agent/explicit-ports.ts';
import { createChromiumProxyHelper, type ChromiumProxyHelper, type ChromiumProxyHelperState } from './chromium-proxy.ts';
import {
  createMacSystemProxySession,
  readScutilProxyOutput,
  type ReadSystemProxySettings,
  type SystemProxySession,
} from './macos-system-proxy.ts';
import { resolveHostDataDir } from './profile-path.mjs';

let systemProxySession: SystemProxySession | null = null;
let chromiumHelper: ChromiumProxyHelper | null = null;

const hostOutboundProxyResolver = createOutboundProxyResolver(explicitPorts<OutboundProxyResolverPorts>({
  isAppReady: () => true,
  getProxySession: () => systemProxySession,
}));

export const resolveHostOutboundProxy = hostOutboundProxyResolver.resolveDesktopOutboundProxy;
export const getHostOutboundPathSnapshotFor = hostOutboundProxyResolver.getOutboundPathSnapshotFor;

export function useHostSystemProxySettings(readSettings: ReadSystemProxySettings | null, chromium: SystemProxySession | null = null): void {
  systemProxySession = readSettings ? createMacSystemProxySession(readSettings, chromium) : null;
}

export function useHostChromiumProxySession(chromium: SystemProxySession | null): void {
  systemProxySession = chromium;
}

export async function startHostSystemProxySettings({
  platform = process.platform,
  readSettings = readScutilProxyOutput,
  makeHelper,
}: {
  platform?: NodeJS.Platform;
  readSettings?: ReadSystemProxySettings;
  makeHelper?: () => ChromiumProxyHelper;
} = {}): Promise<void> {
  if (platform !== 'darwin' && platform !== 'win32') return;
  if (platform === 'darwin' && !makeHelper) {
    useHostSystemProxySettings(readSettings, null);
    return;
  }
  const createHelper = makeHelper ?? (() => createChromiumProxyHelper({ profileDir: resolveHostDataDir() }));
  let helper: ChromiumProxyHelper;
  try {
    helper = chromiumHelper = createHelper();
  } catch (error) {
    if (platform === 'darwin') useHostSystemProxySettings(readSettings);
    throw error;
  }
  if (platform === 'darwin') {
    const session = createMacSystemProxySession(readSettings, helper);
    systemProxySession = session;
    if (hasProxyEnvConfig() || !await session.needsChromium().catch(() => false)) return;
  } else {
    systemProxySession = helper;
    if (hasProxyEnvConfig()) return;
  }
  await helper.warmUp();
}

export async function stopHostSystemProxySettings(): Promise<void> {
  await chromiumHelper?.close();
}

export function describeHostOutboundProxy(): {
  environmentVariables: boolean;
  systemSettings: 'static' | 'static-and-chromium-helper' | 'chromium-helper' | 'not-read';
  helper: ChromiumProxyHelperState | 'none';
} {
  return {
    environmentVariables: hasProxyEnvConfig(),
    systemSettings: process.platform === 'darwin'
      ? (chromiumHelper ? 'static-and-chromium-helper' : 'static')
      : process.platform === 'win32' ? 'chromium-helper' : 'not-read',
    helper: chromiumHelper?.state() ?? 'none',
  };
}

export function describeOutboundProxyLine(value: unknown): string {
  const state = value as Partial<ReturnType<typeof describeHostOutboundProxy>> | null;
  const environment = state?.environmentVariables ? 'proxy environment variables (used first)' : 'no proxy environment variables';
  const system = state?.systemSettings === 'static'
    ? 'system settings (static)'
    : state?.systemSettings === 'static-and-chromium-helper'
      ? `system settings (static; PAC and auto-discovery through the Chromium helper, ${state.helper ?? 'none'})`
      : state?.systemSettings === 'chromium-helper'
        ? `system settings through the Chromium helper (${state.helper ?? 'none'})`
        : 'system proxy settings and PAC are not read on this platform';
  return `${environment}; ${system}`;
}
