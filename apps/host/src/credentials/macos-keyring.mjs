import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const DEFAULT_MACOS_KEYRING_APPLICATION = 'CindyHost';
const SAFE_APPLICATION_RE = /^[A-Za-z0-9 ._+-]{1,64}$/;
const SAFE_SECRET_RE = /^[A-Za-z0-9+/=_-]+$/;
const SECURITY_BIN = '/usr/bin/security';
const SECURITY_TIMEOUT_MS = 15_000;

export class MacKeychainUnavailableError extends Error {
  code = 'CREDENTIAL_STORE_UNAVAILABLE';

  constructor(message) {
    super(message);
    this.name = 'MacKeychainUnavailableError';
  }
}

export async function readOrCreateMacKeyringSecret(application = DEFAULT_MACOS_KEYRING_APPLICATION, options = {}) {
  const app = typeof application === 'string' && application.trim() ? application.trim() : DEFAULT_MACOS_KEYRING_APPLICATION;
  if (!SAFE_APPLICATION_RE.test(app)) {
    throw new MacKeychainUnavailableError(`Invalid macOS Keychain application name "${app}"`);
  }
  const service = `${app} Safe Storage`;
  const account = app;
  const run = options.spawnSync ?? spawnSync;
  const generateSecret = options.generateSecret ?? (() => crypto.randomBytes(32).toString('base64'));

  const find = () => run(SECURITY_BIN, ['find-generic-password', '-w', '-s', service, '-a', account], {
    encoding: 'utf8',
    timeout: SECURITY_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const existing = find();
  if (!existing.error && existing.status === 0) {
    const value = typeof existing.stdout === 'string' ? existing.stdout.trim() : '';
    if (value) return value;
  }

  if (!existing.error && existing.status === 44) {
    const secret = generateSecret();
    if (typeof secret !== 'string' || !secret || !SAFE_SECRET_RE.test(secret)) {
      throw new MacKeychainUnavailableError('Generated macOS Keychain secret is invalid');
    }
    const created = run(SECURITY_BIN, ['-i'], {
      input: `add-generic-password -s "${service}" -a "${account}" -w "${secret}"\n`,
      encoding: 'utf8',
      timeout: SECURITY_TIMEOUT_MS,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (!created.error && created.status === 0) {
      return secret;
    }
    if (!created.error && (created.status === 45 || created.status !== 0)) {
      const retry = find();
      if (!retry.error && retry.status === 0) {
        const value = typeof retry.stdout === 'string' ? retry.stdout.trim() : '';
        if (value) return value;
      }
    }
    const detail = created.error?.message ?? (typeof created.stderr === 'string' && created.stderr.trim() ? created.stderr.trim() : `exit ${created.status}`);
    throw new MacKeychainUnavailableError(
      `Could not store macOS Keychain secret for "${service}" (${detail}); unlock the login keychain and retry`,
    );
  }

  const detail = existing.error?.message ?? (typeof existing.stderr === 'string' && existing.stderr.trim() ? existing.stderr.trim() : `exit ${existing.status}`);
  throw new MacKeychainUnavailableError(
    `macOS Keychain is not available for "${service}" (${detail}); unlock the login keychain and retry`,
  );
}
