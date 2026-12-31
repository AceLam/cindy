import type { ManagementPrompt, ManagementResult } from '../../../shared/settingsManagement';

export function callbackTarget(prompt: ManagementPrompt) {
  if (prompt.kind !== 'callback') return null;
  try {
    const login = new URL(prompt.url);
    if (login.protocol !== 'https:' || login.username || login.password) return null;
    const redirects = [...login.searchParams.getAll('redirect_uri'), ...login.searchParams.getAll('callback_url')];
    if (redirects.length !== 1 || login.searchParams.getAll('state').length > 1) return null;
    const url = new URL(redirects[0]);
    const state = login.searchParams.get('state') ?? url.searchParams.get('state');
    if (
      !state || url.username || url.password || url.hash || url.searchParams.getAll('state').length > 1
      || (url.searchParams.has('state') && url.searchParams.get('state') !== state)
    ) return null;
    if (url.protocol === 'https:') return { kind: 'code' as const, state };
    if (url.protocol === 'http:' && url.port && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      return { kind: 'url' as const, url, state };
  } catch {
    return null;
  }
  return null;
}

export function validResponse(prompt: ManagementPrompt, value: string) {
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
  } catch {
    return false;
  }
}

export function matchesChallenge(result: ManagementResult, prompt: ManagementPrompt) {
  return result.kind === 'operation' && result.phase === 'waiting'
    && result.prompt?.kind === 'callback' && result.prompt.url === prompt.url
    && result.prompt.expiresAt === prompt.expiresAt && result.prompt.expiresAt > Date.now();
}
