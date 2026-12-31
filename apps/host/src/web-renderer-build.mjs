import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { acquireLocalWorkBudget } from '../../../scripts/shared/local-work-budget.mjs';
import { hasWebDeviceRenderer } from './runtime-layout.mjs';

const marker = '.host-web-build';
const workspaceInputs = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'appicon/computer.png',
  'config/endpoint.json', 'config/endpoint.global.json', 'config/endpoint-manifest-mirrors.json',
  'packages/maker-shared/inbox-art', 'packages/maker-shared/app-icons',
  'packages/auth-client/fixtures/loginScenarios.production-stub.ts',
];
const desktopInputs = [
  'src/renderer', 'src/shared', 'package.json', 'tsconfig.json', 'vite.renderer.config.ts',
  'main-ascii.ts', 'zod-locale-side-effects.ts', 'postcss.config.js', 'tailwind.config.ts',
  'native/menubar', 'resources/app-icons', 'resources/legacy-teammate-avatars',
  'resources/icon.png', 'resources/icon-dock.png', 'resources/teammate-portrait-gallery.png',
  '.env', '.env.local', '.env.production', '.env.production.local',
];

function sourceDigest(root, env) {
  const hash = createHash('sha256');
  const flags = Object.keys(env).filter(key => key.startsWith('VITE_')).sort().map(key => [key, env[key]]);
  hash.update(JSON.stringify([env.ELECTRON_FORGE_PLATFORM || process.platform, env.NODE_ENV, flags]));
  function add(relative) {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) {
        if (['__tests__', '__snapshots__', 'node_modules', '.git', '.vite', '.DS_Store'].includes(name)
            || /\.(test|spec)\./.test(name)) continue;
        add(path.join(relative, name));
      }
    } else if (stat?.isSymbolicLink()) {
      hash.update(JSON.stringify([relative, fs.readlinkSync(file)]));
    } else if (stat?.isFile()) {
      hash.update(JSON.stringify([relative, stat.size])).update(fs.readFileSync(file));
    }
  }
  for (const file of workspaceInputs) add(file);
  for (const input of desktopInputs) add(path.join('apps/desktop', input));
  const packages = fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true });
  for (const name of packages.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
    for (const input of ['package.json', 'tsconfig.json', 'src']) add(path.join('packages', name, input));
  }
  return hash.digest('hex');
}

function outputDigest(dir) {
  const entry = path.join(dir, 'index.html');
  if (!fs.existsSync(entry)) return null;
  const html = fs.readFileSync(entry, 'utf8');
  if (!hasWebDeviceRenderer(html) || !html.includes('src="/assets/')) return null;
  for (const [, asset] of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) {
    if (!fs.statSync(path.join(dir, asset), { throwIfNoEntry: false })?.isFile()) return null;
  }
  const hash = createHash('sha256').update(html);
  for (const file of fs.readdirSync(dir, { recursive: true }).sort()) {
    if (path.basename(file) === '.DS_Store') continue;
    const stat = fs.statSync(path.join(dir, file));
    if (stat.isFile()) hash.update(JSON.stringify([file, stat.size, stat.mtimeMs]));
  }
  return hash.digest('hex');
}

async function buildRenderer({ root, env, outDir }) {
  const args = ['--filter', 'desktop', 'exec', 'vite', 'build', '--config', 'vite.renderer.config.ts',
    '--outDir', outDir, '--logLevel', 'error'];
  const pnpm = env.npm_execpath;
  const child = spawn(pnpm ? process.execPath : 'pnpm', pnpm ? [pnpm, ...args] : args,
    { cwd: root, env, stdio: 'inherit', windowsHide: true });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0) throw new Error('WEB_BUILD_FAILED');
}

async function prepareRenderer({ root, webDir, env, build, log }) {
  const inputs = sourceDigest(root, env);
  const parent = path.dirname(webDir);
  const stamp = path.join(parent, marker);
  if (fs.existsSync(stamp)) {
    const outputs = outputDigest(webDir);
    if (outputs && fs.readFileSync(stamp, 'utf8') === inputs + outputs) return;
  }
  log('正在构建 Cindy 网页，完成后将自动打开浏览器…');
  const staging = fs.mkdtempSync(path.join(parent, '.host-web-'));
  const next = path.join(staging, 'next');
  const nextStamp = path.join(staging, marker);
  const previous = path.join(staging, 'previous');
  let published = false;
  try {
    await build({ root, env, outDir: next });
    const outputs = outputDigest(next);
    if (!outputs) throw new Error('WEB_BUILD_OUTDATED');
    if (inputs !== sourceDigest(root, env)) throw new Error('WEB_SOURCE_CHANGED');
    fs.writeFileSync(nextStamp, inputs + outputs, { mode: 0o600 });
    if (fs.existsSync(webDir)) fs.renameSync(webDir, previous);
    fs.renameSync(next, webDir);
    try {
      fs.renameSync(nextStamp, stamp);
    } catch (error) {
      fs.renameSync(webDir, next);
      throw error;
    }
    published = true;
  } finally {
    if (!published && fs.existsSync(previous)) fs.renameSync(previous, webDir);
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export async function ensureWebRenderer({ root, webDir, env = process.env, build = buildRenderer, log = console.log }) {
  const lock = await acquireLocalWorkBudget({
    label: 'host:open', requested: 1, capacity: () => 1, env: {},
    lockDir: path.join(path.dirname(webDir), '.host-web-lock'),
    signal: AbortSignal.timeout(15 * 60_000),
    onWait: () => log('正在等待另一个 Cindy 网页构建完成…'),
  });
  try {
    await prepareRenderer({ root, webDir, env, build, log });
  } finally {
    await lock.release();
  }
}
