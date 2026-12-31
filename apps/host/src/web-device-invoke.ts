import {
  DL_SUBSCRIBE_CHANNEL, DL_UNSUBSCRIBE_CHANNEL, DL_VOICE_CREDENTIAL_SYNC_CHANNEL,
  INPUT_HANDOFF_LOCAL_CHANNEL, INPUT_HANDOFF_REMOTE_LOCAL_CHANNEL, INPUT_HANDOFF_LOCAL_PICTURE_CHANNEL,
  INPUT_HANDOFF_LOCAL_RAISE_CHANNEL, INPUT_HANDOFF_REMOTE_PICTURE_CHANNEL, INPUT_HANDOFF_REMOTE_PICTURE_ANSWER_CHANNEL,
  PLUGIN_OAUTH_CHANNEL, PLUGIN_SECRET_LOCAL_CHANNEL, PLUGIN_CONNECTION_LOCAL_CHANNEL, REMOTE_DESKTOP_CHANNEL,
  REMOTE_INVOKE_ALLOWLIST, REMOTE_PLUGIN_CALL_INVOKE_CHANNEL, SETUP_TRANSFER_CHANNEL, SSH_ACCESS_CHANNEL,
  REMOTE_RESOURCE_INVOKE_CHANNEL, REMOTE_RESOURCE_PROTOCOL_VERSION,
  parseRemoteDesktopRequest,
  SSH_TUNNEL_CHANNEL, WEB_TUNNEL_CHANNEL, SESSION_DELETE_STATUS_CHANNEL, confirmRemoteSessionDeletion,
  decodeModelSpeedPayload, remoteSessionDeleteTarget, unwrapSessionDeletionInvoke, type InvokeResultPayload,
} from '@cindy/device-link';
import { confirmRemoteSkillMutation, isRemoteSkillApproval } from '../../desktop/src/main/device-link/remoteSkillConfirmation.js';
import { isGithubPluginWriteInvoke } from '../../desktop/src/shared/githubReadInvoke.js';
import { MCP_APPS_INVOKE } from '../../desktop/src/shared/mcpApps.js';
import { CLOUD_PROVIDER_SETTINGS_CHANNEL, cloudProviderSettingsRequestSchema } from '../../desktop/src/shared/cloudProviderSettings.js';
import { CLOUD_IM_SETTINGS_CHANNEL, cloudImSettingsRequestSchema } from '../../desktop/src/shared/cloudImSettings.js';
import { CLOUD_MODEL_GROUPS_CHANNEL, cloudModelGroupsRequestSchema } from '../../desktop/src/shared/cloudModelGroups.js';
import { CLOUD_PERSONALIZATION_CHANNEL, cloudPersonalizationRequestSchema } from '../../desktop/src/shared/cloudPersonalization.js';
import { CLOUD_STORAGE_USAGE_CHANNEL, cloudStorageUsageRequestSchema } from '../../desktop/src/shared/cloudStorageUsage.js';

const desktopSettings = new Map<string, {
  safeParse(value: unknown): { success: true; data: unknown } | { success: false };
}>([
  [CLOUD_PROVIDER_SETTINGS_CHANNEL, cloudProviderSettingsRequestSchema],
  [CLOUD_IM_SETTINGS_CHANNEL, cloudImSettingsRequestSchema],
  [CLOUD_MODEL_GROUPS_CHANNEL, cloudModelGroupsRequestSchema],
  [CLOUD_PERSONALIZATION_CHANNEL, cloudPersonalizationRequestSchema],
  [CLOUD_STORAGE_USAGE_CHANNEL, cloudStorageUsageRequestSchema],
]);

const reserved = new Set([
  DL_SUBSCRIBE_CHANNEL, DL_UNSUBSCRIBE_CHANNEL, MCP_APPS_INVOKE, PLUGIN_OAUTH_CHANNEL,
  PLUGIN_SECRET_LOCAL_CHANNEL, PLUGIN_CONNECTION_LOCAL_CHANNEL, INPUT_HANDOFF_LOCAL_CHANNEL,
  INPUT_HANDOFF_REMOTE_LOCAL_CHANNEL, INPUT_HANDOFF_LOCAL_PICTURE_CHANNEL, INPUT_HANDOFF_LOCAL_RAISE_CHANNEL,
  INPUT_HANDOFF_REMOTE_PICTURE_CHANNEL, INPUT_HANDOFF_REMOTE_PICTURE_ANSWER_CHANNEL,
  REMOTE_DESKTOP_CHANNEL, REMOTE_PLUGIN_CALL_INVOKE_CHANNEL,
  SSH_ACCESS_CHANNEL, SSH_TUNNEL_CHANNEL, WEB_TUNNEL_CHANNEL, SETUP_TRANSFER_CHANNEL,
  DL_VOICE_CREDENTIAL_SYNC_CHANNEL,
]);

const codes = new Map([
  ['DEVICE_OFFLINE', 'DEVICE_LINK_DEVICE_OFFLINE'], ['REMOTE_DISABLED', 'DEVICE_LINK_REMOTE_DISABLED'],
  ['CHANNEL_NOT_ALLOWED', 'DEVICE_LINK_CHANNEL_NOT_ALLOWED'], ['ACCESS_REVOKED', 'DEVICE_LINK_ACCESS_REVOKED'],
  ['INVOKE_TIMEOUT', 'DEVICE_LINK_TIMEOUT'], ['DEVICE_UNRESPONSIVE', 'DEVICE_LINK_DEVICE_UNRESPONSIVE'],
  ['VERSION_MISMATCH', 'DEVICE_LINK_VERSION_MISMATCH'], ['BACKPRESSURE', 'DEVICE_LINK_BUSY'],
  ['NOT_CONNECTED', 'DEVICE_LINK_NOT_CONNECTED'], ['LINK_NOT_OPEN', 'DEVICE_LINK_NOT_CONNECTED'],
  ['PEER_RESET', 'DEVICE_LINK_NOT_CONNECTED'],
]);
const publicCodes = new Set([
  ...codes.values(), 'INVALID_PARAMS', 'PERMISSION_DENIED', 'OWNER_CHANGED', 'UNSUPPORTED_CAPABILITY',
  'PRECONDITION_FAILED', 'NOT_FOUND', 'REMOTE_RESULT_UNKNOWN', 'CONFLICT', 'CANCELLED', 'INTERNAL',
]);

export class WebDeviceError extends Error {
  constructor(readonly code: string, message = 'Device Link request failed') { super(message); }
}

export function webDeviceFailure(error: unknown) {
  const raw = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
  const code = codes.get(raw) ?? (publicCodes.has(raw) ? raw : 'INTERNAL');
  const message = error instanceof WebDeviceError ? error.message : 'Device Link request failed';
  const status = code === 'INVALID_PARAMS' ? 400 : code === 'OWNER_CHANGED' ? 409 :
    ['PERMISSION_DENIED', 'DEVICE_LINK_ACCESS_REVOKED', 'DEVICE_LINK_CHANNEL_NOT_ALLOWED'].includes(code) ? 403 : 502;
  return { status, body: { error: code, message } };
}

export function decodeWebDeviceReply(channel: string, reply: InvokeResultPayload): unknown {
  if (reply.ok) return decodeModelSpeedPayload(channel, reply.result);
  const { code, message } = reply.error;
  const ipc = code === 'IPC_ERROR' && /^\[([A-Z0-9_]+)\]/.exec(message);
  const mapped = codes.get(code) ?? (ipc ? ipc[1] : code);
  if (mapped === 'DEVICE_LINK_CHANNEL_NOT_ALLOWED')
    throw new WebDeviceError(mapped, "channel '" + channel + "' not allowed remotely");
  const missing = "no local IPC handler for channel '" + channel + "'";
  if (mapped === 'NOT_FOUND' && (message === missing || message === '[NOT_FOUND] ' + missing))
    throw new WebDeviceError(mapped, missing);
  throw new WebDeviceError(mapped);
}

export async function invokeWebDevice(
  input: Record<string, unknown>,
  invoke: (channel: string, args: unknown[], background: boolean) => Promise<InvokeResultPayload>,
  assertCurrent: () => void,
) {
  if (input.method === 'device-link:confirm-skill-mutation') {
    const id = input.operationId;
    if (typeof id !== 'string' || !id.trim() || id.length > 256) throw new WebDeviceError('INVALID_PARAMS');
    return confirmRemoteSkillMutation({
      current: assertCurrent,
      invoke: async (action, args) => {
        const reply = await invoke(REMOTE_RESOURCE_INVOKE_CHANNEL, [{
          collectionId: 'skills', actionId: 'management:' + action,
          client: { protocolVersion: REMOTE_RESOURCE_PROTOCOL_VERSION, primitives: [] }, input: args,
        }], false);
        const value = decodeWebDeviceReply(REMOTE_RESOURCE_INVOKE_CHANNEL, reply);
        return (value as { result?: unknown } | null)?.result;
      },
      prompt: async () => true,
    }, id);
  }
  const { channel, args, scheduling } = input;
  if (typeof channel !== 'string' || !Array.isArray(args) || args.length > 128)
    throw new WebDeviceError('INVALID_PARAMS');
  const schema = desktopSettings.get(channel);
  if (schema) {
    const request = args.length === 1 && schema.safeParse(args[0]);
    if (!request || !request.success) throw new WebDeviceError('INVALID_PARAMS');
    assertCurrent();
    return decodeWebDeviceReply(channel, await invoke(channel, [request.data], false));
  }
  if (channel === REMOTE_DESKTOP_CHANNEL && args.length === 1) {
    const probe = parseRemoteDesktopRequest(args[0]);
    if (['capabilities', 'sessions', 'screens', 'forceStop', 'lockScreen'].includes(probe.op))
      return decodeWebDeviceReply(channel, await invoke(channel, [probe], false));
  }
  if (!REMOTE_INVOKE_ALLOWLIST.has(channel) || reserved.has(channel)
    || isRemoteSkillApproval(channel, args) || isGithubPluginWriteInvoke(channel, args))
    throw new WebDeviceError('DEVICE_LINK_CHANNEL_NOT_ALLOWED');
  const deletion = remoteSessionDeleteTarget(channel, args);
  if (deletion) {
    const send = async (name: string, params: unknown[]) => unwrapSessionDeletionInvoke(await invoke(name, params, false));
    return confirmRemoteSessionDeletion(deletion, {
      assertCurrent, write: () => send(channel, args),
      readStatus: () => send(SESSION_DELETE_STATUS_CHANNEL, [deletion]),
    });
  }
  const background = !!scheduling && typeof scheduling === 'object'
    && 'background' in scheduling && scheduling.background === true;
  return decodeWebDeviceReply(channel, await invoke(channel, args, background));
}
