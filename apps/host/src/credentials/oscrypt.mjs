import crypto from 'node:crypto';

export const OSCryptPrefix = 'v11';
export const MACOS_OSCRYPT_PREFIX = 'v10';

const PREFIX_LENGTH = 3;
const IV = Buffer.alloc(16, ' ');
const SALT = 'saltysalt';

function deriveKey(secret, iterations) {
  return crypto.pbkdf2Sync(secret, SALT, iterations, 16, 'sha1');
}

function decryptPayload(base64Payload, key, prefix) {
  const blob = Buffer.from(base64Payload.trim(), 'base64');
  if (blob.subarray(0, PREFIX_LENGTH).toString('latin1') !== prefix) {
    throw new Error('unsupported safeStorage payload prefix');
  }
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, IV);
  return Buffer.concat([decipher.update(blob.subarray(PREFIX_LENGTH)), decipher.final()]).toString('utf8');
}

function encryptPayload(plaintext, key, prefix) {
  const cipher = crypto.createCipheriv('aes-128-cbc', key, IV);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from(prefix, 'latin1'), body]).toString('base64');
}

export function deriveLinuxOsCryptKey(secret) {
  return deriveKey(secret, 1);
}

export function decryptOsCryptPayload(base64Payload, key) {
  return decryptPayload(base64Payload, key, OSCryptPrefix);
}

export function encryptOsCryptPayload(plaintext, key) {
  return encryptPayload(plaintext, key, OSCryptPrefix);
}

export function deriveMacOsCryptKey(secret) {
  return deriveKey(secret, 1003);
}

export function decryptMacOsCryptPayload(base64Payload, key) {
  return decryptPayload(base64Payload, key, MACOS_OSCRYPT_PREFIX);
}

export function encryptMacOsCryptPayload(plaintext, key) {
  return encryptPayload(plaintext, key, MACOS_OSCRYPT_PREFIX);
}
