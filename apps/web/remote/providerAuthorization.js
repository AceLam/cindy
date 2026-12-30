import { DEVICE_REMOTE_SETTINGS_CHANNEL, DEVICE_REMOTE_SETTINGS_VERSION, parseDeviceRemoteSettingsOpenReply }
  from '../../../packages/device-link/src/deviceRemoteSettings.ts';
import { managementResultSchema } from '../../desktop/src/shared/settingsManagement.ts';

function fail(code) {
  throw Object.assign(new Error('Provider authorization unavailable'), { code });
}

export function providerClient(invoke, current) {
  async function request(input) {
    if (!current()) fail('DEVICE_CHANGED');
    const value = await invoke(DEVICE_REMOTE_SETTINGS_CHANNEL, [input]);
    if (!current()) fail('DEVICE_CHANGED');
    return value;
  }

  async function open(expected) {
    const reply = parseDeviceRemoteSettingsOpenReply(await request({ op: 'open' }));
    if (!reply?.managementV1 || reply.version !== DEVICE_REMOTE_SETTINGS_VERSION || reply.runtimeKind === 'host')
      fail('UNSUPPORTED_CAPABILITY');
    if (expected && (reply.runtimeId !== expected.runtimeId || reply.ownerGeneration !== expected.ownerGeneration))
      fail('PROVIDER_SCOPE_CHANGED');
    return { runtimeId: reply.runtimeId, ownerGeneration: reply.ownerGeneration };
  }

  async function manage(command) {
    const result = await request({ op: 'command', command: { kind: 'manage', command } });
    if (result?.ok !== true) {
      if (['MANAGEMENT_UNAVAILABLE', 'UNSUPPORTED_CAPABILITY'].includes(result?.code)) fail('UNSUPPORTED_CAPABILITY');
      if (['MANAGEMENT_ACTION_EXPIRED', 'MANAGEMENT_BUSY', 'MANAGEMENT_AUTH_CALLBACK_INVALID',
        'MANAGEMENT_OWNER_CHANGED', 'MANAGEMENT_EXPIRED', 'MANAGEMENT_NOT_FOUND'].includes(result?.code)) fail(result.code);
      fail('MANAGEMENT_FAILED');
    }
    let parsed;
    try { parsed = managementResultSchema.safeParse(result.management); }
    catch { fail('INVALID_MANAGEMENT_RESULT'); }
    if (!parsed.success) fail('INVALID_MANAGEMENT_RESULT');
    const value = parsed.data;
    if (command.operation === 'list') {
      if (value.kind !== 'page' || value.section !== 'providers' || (value.offset ?? 0) !== command.offset)
        fail('INVALID_MANAGEMENT_RESULT');
    } else if (value.kind !== 'operation' || value.operationId !== command.operationId) fail('INVALID_MANAGEMENT_RESULT');
    return value;
  }

  async function list() {
    const scope = await open();
    const items = new Map();
    let offset = 0;
    for (let page = 0; page < 128; page++) {
      const result = await manage({ operation: 'list', section: 'providers', offset });
      for (const item of result.items) {
        const action = item.actions.find(a => a.intent === 'authorize' && !a.fields.length && !a.confirmation);
        const add = item.id.startsWith('add:');
        if (!action || (!add && !item.id.startsWith('provider:'))) continue;
        if (items.has(item.id)) fail('INVALID_MANAGEMENT_RESULT');
        items.set(item.id, { add, name: item.label, connected: item.status === 'connected',
          actionId: action.id, expiresAt: action.expiresAt, scope });
      }
      if (result.nextOffset === undefined) return [...items.values()];
      if (result.nextOffset <= offset) break;
      offset = result.nextOffset;
    }
    fail('INVALID_MANAGEMENT_RESULT');
  }

  const status = operationId => manage({ operation: 'status', operationId });
  return {
    list, status, open,
    async start({ scope, actionId, expiresAt }, operationId) {
      await open(scope);
      if (expiresAt <= Date.now()) fail('MANAGEMENT_ACTION_EXPIRED');
      return manage({ operation: 'run', actionId, operationId, values: {} });
    },
    async cancel({ scope, operationId }) {
      await open(scope);
      return manage({ operation: 'cancel', operationId });
    },
    async respond({ scope, operationId }, prompt, value, submitting) {
      if (!validResponse(prompt, value)) fail('MANAGEMENT_AUTH_CALLBACK_INVALID');
      await open(scope);
      const latest = await status(operationId);
      if (!current()) fail('DEVICE_CHANGED');
      if (latest.phase !== 'waiting' || latest.prompt?.kind !== 'callback' || latest.prompt.url !== prompt.url
        || latest.prompt.expiresAt !== prompt.expiresAt) return latest;
      if (latest.prompt.expiresAt <= Date.now()) fail('MANAGEMENT_EXPIRED');
      submitting();
      return manage({ operation: 'respond', operationId, value });
    },
  };
}

export function callbackTarget(prompt) {
  if (prompt.kind !== 'callback') return null;
  try {
    const login = new URL(prompt.url);
    const redirects = [...login.searchParams.getAll('redirect_uri'), ...login.searchParams.getAll('callback_url')];
    if (redirects.length !== 1 || login.searchParams.getAll('state').length > 1) return null;
    const url = new URL(redirects[0]);
    const state = login.searchParams.get('state') ?? url.searchParams.get('state');
    if (!state || url.username || url.password || url.hash || url.searchParams.getAll('state').length > 1
      || (url.searchParams.has('state') && url.searchParams.get('state') !== state)) return null;
    if (url.protocol === 'https:') return { kind: 'code', state };
    if (url.protocol === 'http:' && url.port && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      return { kind: 'url', url, state };
  } catch {}
  return null;
}

function validResponse(prompt, value) {
  const target = callbackTarget(prompt);
  if (!target || !value || value.length > 16384 || /[\s\x00-\x1f]/.test(value)) return false;
  if (target.kind === 'code') {
    const parts = value.split('#');
    return parts.length === 2 && !!parts[0] && !parts[0].includes('://') && parts[1] === target.state;
  }
  try {
    const url = new URL(value);
    const params = url.searchParams;
    return url.origin === target.url.origin && url.pathname === target.url.pathname
      && !url.username && !url.password && !url.hash
      && params.getAll('state').length === 1 && params.get('state') === target.state
      && params.getAll('code').length + params.getAll('error').length === 1
      && !!(params.get('code') || params.get('error'))
      && !['access_token', 'id_token', 'refresh_token', 'client_secret', 'code_verifier'].some(key => params.has(key));
  } catch { return false; }
}
