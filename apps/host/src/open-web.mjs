import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureBackgroundHost, existingHost } from './background.mjs';
import { openHostBrowser } from './browser-open.mjs';
import { controlRequest } from './control.mjs';
import { resolveHostDataDir, resolveHostRegion } from './profile-path.mjs';
import { hasAgentNetRuntimeAssets, hasWebDeviceRenderer, hostRuntimeLayout } from './runtime-layout.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const startupTimeout = 120_000;

export class WebLaunchError extends Error {}

function checkAssets(exists, read) {
  const layout = hostRuntimeLayout();
  const missing = [];
  if (!hasAgentNetRuntimeAssets(layout, exists)) missing.push('pnpm --filter @cindy/agent-net prepare-core');
  const entry = path.join(layout.webDir, 'index.html');
  if (!exists(entry) || !hasWebDeviceRenderer(read(entry, 'utf8')))
    missing.push('pnpm --filter desktop exec vite build --config vite.renderer.config.ts');
  if (missing.length) throw new WebLaunchError(['请先在仓库根目录准备缺少的文件，再运行 pnpm host:open。', ...missing].join('\n'));
}

export async function openDeviceWeb({
  env = process.env, inspect = existingHost, start = ensureBackgroundHost, exists = existsSync, read = readFileSync,
  request = controlRequest, open = openHostBrowser,
} = {}) {
  const region = resolveHostRegion(env.CINDY_HOST_REGION);
  const profile = resolveHostDataDir({ env });
  let host = await inspect(profile);
  if (!host) {
    checkAssets(exists, read);
    try {
      host = await start({
        profile, cwd: root, command: process.execPath, timeoutMs: startupTimeout,
        args: ['--import', 'tsx', '--import', './apps/host/src/loaders/register-raw.mjs', 'apps/host/src/main.ts', 'serve'],
        env: { ...env, CINDY_HOST_REGION: region, CINDY_HOST_WEB_DEVICE_LINK: '1' },
      });
    } catch {
      throw new WebLaunchError(`Host 未能就绪。请检查依赖和端口，查看 ${path.join(profile, 'host-background.log')}。`);
    }
  }
  if (!host.webDeviceLink || (host.region && host.region !== region))
    throw new WebLaunchError('此配置已有普通版、旧版或其他区域的 Host 在运行。请确认任务结束后运行 pnpm start-host stop，再运行 pnpm host:open。');
  const auth = await request(profile, host, '/api/auth/state', {}, startupTimeout);
  if (auth.hostUnavailable || auth.mode === 'local')
    throw new WebLaunchError('Host 账号暂时不可用。请检查 pnpm start-host status 并使用独立的云账号配置。');
  try {
    await open(profile, undefined, host.instanceId);
  } catch {
    throw new WebLaunchError('Host 已启动，但网页配对或浏览器打开失败。请重新运行 pnpm host:open。');
  }
  return { started: host.started === true };
}
