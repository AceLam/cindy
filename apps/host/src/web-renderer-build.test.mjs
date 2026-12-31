import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureWebRenderer } from './web-renderer-build.mjs';

const html = '<meta name="cindy-web-device" content="react-v1"><script src="/assets/app.js"></script>';
const rendererDir = path.join('apps/desktop', 'src/renderer');
const renderer = path.join(rendererDir, 'entry.tsx');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Host Web test '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const webDir = path.join(root, 'apps/desktop/.vite/renderer/main_window');
  const edit = (name, value) => write(path.join(root, name), value);
  edit(renderer, 'original');
  edit('packages/ui/src/shared.ts', 'shared');
  const builds = [];
  async function build({ outDir }) {
    assert.notEqual(outDir, webDir);
    builds.push(outDir);
    write(path.join(outDir, 'index.html'), html);
    write(path.join(outDir, 'assets/app.js'), 'build ' + builds.length);
    write(path.join(outDir, 'assets/lazy.js'), 'lazy');
  }
  return {
    root, webDir, builds, edit, build,
    ensure: options => ensureWebRenderer({ root, webDir, env: {}, log: () => {}, build, ...options }),
    live: () => fs.readFileSync(path.join(webDir, 'assets/app.js'), 'utf8'),
  };
}

test('missing, unversioned, incompatible and incomplete bundles rebuild once and then stay current', async t => {
  const { ensure, builds, webDir } = fixture(t);
  const index = path.join(webDir, 'index.html');
  for (const damage of [
    () => assert.equal(fs.existsSync(index), false),
    () => fs.unlinkSync(path.join(path.dirname(webDir), '.host-web-build')),
    () => write(index, '<html></html>'),
    () => fs.unlinkSync(path.join(webDir, 'assets/app.js')),
    () => fs.unlinkSync(path.join(webDir, 'assets/lazy.js')),
    () => fs.unlinkSync(index),
  ]) {
    damage();
    const count = builds.length;
    await ensure();
    await ensure();
    assert.equal(builds.length, count + 1);
    assert.equal(fs.readFileSync(index, 'utf8'), html);
    assert.deepEqual(fs.readdirSync(webDir).sort(), ['assets', 'index.html']);
  }
});

test('local edits, additions, deletions, shared inputs, lockfiles and build flags invalidate the renderer', async t => {
  const { ensure, root, edit, builds } = fixture(t);
  await ensure();
  const original = fs.statSync(path.join(root, renderer));
  edit(renderer, 'modified');
  fs.utimesSync(path.join(root, renderer), original.atime, original.mtime);
  await ensure();
  assert.equal(builds.length, 2);
  for (const change of [
    () => edit(path.join(rendererDir, 'fresh.css'), 'body{}'),
    () => fs.unlinkSync(path.join(root, rendererDir, 'fresh.css')),
    () => edit('apps/desktop/src/shared/values.ts', 'value'),
    () => edit('packages/ui/src/shared.ts', 'new shared'),
    () => edit('packages/maker-shared/inbox-art/mood.webp', 'updated artwork'),
    () => edit('config/endpoint.global.json', '{}'),
    () => edit('apps/desktop/vite.renderer.config.ts', 'new config'),
    () => edit('pnpm-lock.yaml', 'updated lock'),
    () => edit('apps/desktop/.env.production.local', 'VITE_NAME=name'),
  ]) {
    const before = builds.length;
    change();
    await ensure();
    await ensure();
    assert.equal(builds.length, before + 1);
  }
  const count = builds.length;
  const env = { VITE_CINDY_AUTH_REGION: 'cn' };
  await ensure({ env });
  await ensure({ env });
  assert.equal(builds.length, count + 1);
});

test('unrelated documentation, tests, build outputs and unchanged file contents never force a build', async t => {
  const { edit, ensure, builds } = fixture(t);
  await ensure();
  edit('docs/host/web-device.md', 'changed');
  edit(path.join(rendererDir, '__tests__/helpers.ts'), 'changed');
  edit(path.join(rendererDir, 'entry.test.tsx'), 'changed');
  edit('packages/ui/dist/output.js', 'changed');
  edit('apps/host/src/main.ts', 'changed');
  edit('packages/.DS_Store', 'Finder metadata');
  edit('packages/README.md', 'package index');
  edit(renderer, 'original');
  await ensure({ env: { CINDY_HOST_DATA_DIR: 'another profile' } });
  assert.equal(builds.length, 1);
});

test('invalid results, interrupted builds and mid-build edits leave the running page intact and retryable', async t => {
  const { root, webDir, edit, ensure, live, build } = fixture(t);
  await ensure();
  edit(renderer, 'new code');
  for (const fail of [
    () => { throw new Error('compiler failure'); },
    dir => write(path.join(dir, 'index.html'), '<html></html>'),
    dir => fs.unlinkSync(path.join(dir, 'assets/app.js')),
    () => edit(renderer, 'changed while compiling'),
  ]) {
    await assert.rejects(ensure({ build: async options => {
      await build(options);
      assert.equal(live(), 'build 1');
      fail(options.outDir);
    } }), /compiler failure|WEB_BUILD_OUTDATED|WEB_SOURCE_CHANGED/);
    assert.equal(live(), 'build 1');
    assert.deepEqual(fs.readdirSync(path.dirname(webDir)).sort(), ['.host-web-build', '.host-web-lock', 'main_window']);
    assert.deepEqual(fs.readdirSync(path.join(webDir, '..', '.host-web-lock')), []);
  }
  await ensure();
  assert.equal(live(), 'build 6');
  assert.equal(fs.existsSync(path.join(root, renderer)), true);
});

test('concurrent launches share one build and recheck the output after acquiring the lock', async t => {
  const { ensure, builds, live } = fixture(t);
  await Promise.all([ensure(), ensure()]);
  assert.equal(builds.length, 1);
  assert.equal(live(), 'build 1');
});

test('a failed publication restores the prior bundle before releasing the build lock', async t => {
  const { ensure, edit, live } = fixture(t);
  await ensure();
  edit(renderer, 'new');
  const rename = fs.renameSync;
  for (const source of ['next', '.host-web-build']) {
    const mock = t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.basename(from) === source) throw new Error('publish failed');
      rename(from, to);
    });
    await assert.rejects(ensure(), /publish failed/);
    assert.equal(live(), 'build 1');
    mock.mock.restore();
  }
  await ensure();
  assert.equal(live(), 'build 4');
});

test('the source launcher runs the desktop Vite command using pnpm with a separate output directory', async t => {
  const { root, webDir, ensure } = fixture(t);
  const pnpm = path.join(root, 'pnpm fixture.mjs');
  write(pnpm, `
    import fs from 'node:fs';
    import path from 'node:path';
    const args = process.argv.slice(2);
    fs.writeFileSync('args.json', JSON.stringify(args));
    const dir = args[args.indexOf('--outDir') + 1];
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), ${JSON.stringify(html)});
    fs.writeFileSync(path.join(dir, 'assets/app.js'), 'compiled');
  `);
  await ensure({ build: undefined, env: { ...process.env, npm_execpath: pnpm } });
  const args = JSON.parse(fs.readFileSync(path.join(root, 'args.json'), 'utf8'));
  assert.deepEqual(args.slice(0, 7), ['--filter', 'desktop', 'exec', 'vite', 'build', '--config', 'vite.renderer.config.ts']);
  assert.equal(args[7], '--outDir');
  assert.notEqual(args[8], webDir);
  assert.equal(fs.existsSync(args[8]), false);
  assert.equal(fs.readFileSync(path.join(webDir, 'assets/app.js'), 'utf8'), 'compiled');
});
