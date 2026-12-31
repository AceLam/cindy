import { resolveHostDataDir } from './profile-path.mjs';
import { openHostBrowser } from './browser-open.mjs';
import { openDeviceWeb, WebLaunchError } from './open-web.mjs';

const deviceLink = process.argv.includes('--device-link');
try {
  if (deviceLink) {
    const { started } = await openDeviceWeb();
    console.log(started ? 'Cindy Host 已在后台启动，已打开网页。' : '已打开正在运行的 Cindy Host 网页。');
    console.log('登录目标 Cindy 所用的账号即可选择设备。停止服务可运行 pnpm start-host stop。');
  } else {
    await openHostBrowser(resolveHostDataDir());
    console.log('Opened Cindy Host in your browser.');
  }
} catch (error) {
  console.error(error instanceof WebLaunchError ? error.message : deviceLink
    ? '无法打开定制版 Cindy Host。请检查配置目录和服务状态后重试。'
    : 'Cannot open Cindy Host. Start it first and use the same CINDY_HOST_DATA_DIR.');
  process.exitCode = 1;
}
