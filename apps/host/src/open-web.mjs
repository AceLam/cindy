import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureBackgroundHost, existingHost } from './background.mjs';
import { openHostBrowser } from './browser-open.mjs';
import { controlRequest } from './control.mjs';
import { resolveHostDataDir, resolveHostRegion } from './profile-path.mjs';
import { hasAgentNetRuntimeAssets, hasWebDeviceRenderer, hostRuntimeLayout } from './runtime-layout.mjs';
import { ensureWebRenderer } from './web-renderer-build.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const startupTimeout = 120_000;

export class WebLaunchError extends Error {}

function checkHost(host, region) {
  if (!host.webDeviceLink || (host.region && host.region !== region))
    throw new WebLaunchError('此配置已有普通版、旧版或其他区域的 Host 在运行。请确认任务结束后运行 pnpm start-host stop，再运行 pnpm host:open。');
}

export async function openDeviceWeb({
  env = process.env, inspect = existingHost, start = ensureBackgroundHost, exists = existsSync, read = readFileSync,
  request = controlRequest, open = openHostBrowser, prepare = ensureWebRenderer,
} = {}) {
  const region = resolveHostRegion(env.CINDY_HOST_REGION);
  const profile = resolveHostDataDir({ env });
  let host = await inspect(profile);
  if (host) checkHost(host, region);
  const layout = hostRuntimeLayout();
  if (!host && !hasAgentNetRuntimeAssets(layout, exists))
    throw new WebLaunchError('请先在仓库根目录运行 pnpm --filter @cindy/agent-net prepare-core，再运行 pnpm host:open。');
  const customDir = env.CINDY_HOST_WEB_DIR?.trim();
  if (customDir || layout.packaged) {
    const entry = path.resolve(root, customDir || layout.webDir, 'index.html');
    if (!exists(entry) || !hasWebDeviceRenderer(read(entry, 'utf8')))
      throw new WebLaunchError('指定的 Cindy 网页资源缺失或过期。请更新资源，或取消 CINDY_HOST_WEB_DIR 后运行 pnpm host:open。');
  } else if (!host?.commit) {
    try {
      await prepare({ root, webDir: layout.webDir, env });
    } catch (error) {
      if (error?.name === 'TimeoutError')
        throw new WebLaunchError('等待另一次网页构建超时。请确认构建结束后重试 pnpm host:open。');
      if (error?.message === 'WEB_SOURCE_CHANGED')
        throw new WebLaunchError('构建期间网页源码发生了变化。请等代码更新完成后重试 pnpm host:open。');
      throw new WebLaunchError('Cindy 网页构建失败。请检查依赖和源码后重试 pnpm host:open。也可在仓库根目录单独运行构建命令。\npnpm --filter desktop exec vite build --config vite.renderer.config.ts');
    }
  }
  if (!host) {
    try {
      host = await start({
        profile, cwd: root, command: process.execPath, timeoutMs: startupTimeout,
        args: ['--import', 'tsx', '--import', './apps/host/src/loaders/register-raw.mjs', 'apps/host/src/main.ts', 'serve'],
        env: { ...env, CINDY_HOST_REGION: region, CINDY_HOST_WEB_DEVICE_LINK: '1' },
      });
    } catch {
      throw new WebLaunchError(`Host 未能就绪。请检查依赖和端口，查看 ${path.join(profile, 'host-background.log')}。`);
    }
    checkHost(host, region);
  }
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
