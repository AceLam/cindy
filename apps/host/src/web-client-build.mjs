import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WEB_SHIM_DEFINE = {
  'import.meta.env.VITE_ENDPOINT_MANIFEST_BASE_URL': 'undefined',
  'import.meta.env.VITE_ENDPOINT_MANIFEST_PEER_BASE_URL': 'undefined',
};

export async function buildWebShim(entry, recordInputs) {
  const { build } = await import('esbuild');
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: Boolean(recordInputs),
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
    logLevel: 'silent',
    define: WEB_SHIM_DEFINE,
  });
  if (recordInputs) recordInputs(Object.keys(result.metafile.inputs).map(file => path.resolve(file)));
  return result.outputFiles[0].text;
}

function revision(file) {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat && [stat.ctimeNs, stat.mtimeNs, stat.size].join('/');
}

export function createWebShimReader({ shimPath, shimPrebuilt, webDeviceLink }) {
  let cached;
  let inputs = [];
  const recordInputs = files => { inputs = files.map(file => [file, revision(file)]); };
  return () => {
    if (cached && inputs.every(([file, stamp]) => stamp === revision(file))) return cached;
    inputs = [];
    cached = (shimPrebuilt
      ? fs.promises.readFile(shimPath, 'utf8')
      : buildWebShim(shimPath, webDeviceLink ? recordInputs : undefined))
      .catch(error => { cached = undefined; throw error; });
    return cached;
  };
}
