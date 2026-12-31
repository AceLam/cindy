import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWebShimReader } from './web-client-build.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-shim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shimPath = path.join(dir, 'shim.js');
  const dependency = path.join(dir, 'connection.js');
  fs.writeFileSync(shimPath, 'import { version } from "./connection.js"; window.version = version;');
  fs.writeFileSync(dependency, 'export const version = "initial";');
  return { shimPath, dependency };
}

test('the same Host reuses a pending or current shim and rebundles after a dependency or entry edit', async t => {
  const { shimPath, dependency } = fixture(t);
  const read = createWebShimReader({ shimPath, webDeviceLink: true });
  const first = read();
  assert.equal(read(), first);
  assert.match(await first, /initial/);
  assert.equal(read(), first);
  fs.writeFileSync(dependency, 'export const version = "updated connection";');
  assert.match(await read(), /updated connection/);
  fs.writeFileSync(shimPath, 'window.version = "new entry";');
  assert.match(await read(), /new entry/);
});

test('a failed shim rebuild is retryable without a process restart', async t => {
  const { shimPath, dependency } = fixture(t);
  const read = createWebShimReader({ shimPath, webDeviceLink: true });
  assert.match(await read(), /initial/);
  fs.unlinkSync(dependency);
  await assert.rejects(read(), /Could not resolve/);
  fs.writeFileSync(dependency, 'export const version = "restored";');
  assert.match(await read(), /restored/);
});

test('a packaged Host still reads its prebuilt shim without loading a compiler', async t => {
  const { shimPath, dependency } = fixture(t);
  fs.unlinkSync(dependency);
  const read = createWebShimReader({ shimPath, webDeviceLink: true, shimPrebuilt: true });
  const first = read();
  assert.equal(await first, fs.readFileSync(shimPath, 'utf8'));
  assert.equal(read(), first);
});
