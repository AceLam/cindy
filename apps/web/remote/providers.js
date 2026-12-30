import { button, el, empty, field, icon, problem, tr } from './ui.js';
import { callbackTarget, providerClient } from './providerAuthorization.js';

function message(error) {
  switch (error?.code) {
    case 'MANAGEMENT_BUSY':
      return tr('对端正在处理另一次授权，请稍后重试。', 'The computer is processing another sign-in. Try again shortly.');
    case 'PROVIDER_SCOPE_CHANGED':
    case 'MANAGEMENT_OWNER_CHANGED':
      return tr('对端已重启或切换账号，请重新选择供应商。', 'The computer restarted or changed accounts. Choose the provider again.');
    case 'MANAGEMENT_ACTION_EXPIRED':
    case 'MANAGEMENT_EXPIRED':
      return tr('授权已过期，请重新登录。', 'Authorization expired. Sign in again.');
    case 'MANAGEMENT_AUTH_CALLBACK_INVALID':
      return tr('回调与本次登录不匹配，请从刚打开的授权页重新复制。', 'This response does not match. Copy it again from this sign-in.');
    case 'INVALID_MANAGEMENT_RESULT':
      return tr('无法验证对端的授权信息，已停止登录。', 'The computer returned unexpected sign-in details. Sign-in stopped.');
    case 'MANAGEMENT_NOT_FOUND':
      return tr('这次授权已失效，请重新登录。', 'This sign-in is no longer available. Sign in again.');
    case 'UNSUPPORTED_CAPABILITY':
    case 'DEVICE_LINK_CHANNEL_NOT_ALLOWED':
      return tr('对端 Cindy 暂不支持远程供应商授权。', 'This Cindy version does not support remote provider sign-in.');
    default: return problem(error);
  }
}

export function mountProviders({ root, device, invoke, current, toggle }) {
  let generation = 0;
  let paused = false;
  let busy = false;
  let timer;
  let operation;
  let displayed;
  const status = el('p', 'provider-status');
  status.setAttribute('role', 'status');
  const content = el('div', 'provider-content');
  const notice = el('p', 'notice');
  notice.setAttribute('role', 'alert');
  const refresh = button(tr('刷新', 'Refresh'), () => void request('refresh'), 'refresh', 'quiet icon-only');
  const back = button(tr('返回工作区', 'Back to workspace'), hide, 'back', 'quiet icon-only');
  const heading = el('header', 'detail-top', back, el('strong', '', tr('模型供应商', 'Model providers')), refresh);
  root.replaceChildren(heading, el('div', 'provider-scroll', el('div', 'provider-body',
    el('div', 'provider-destination line', icon('desktop'), el('span', '', tr('授权目标', 'Destination')),
      el('strong', 'ellipsis', device.name)),
    el('p', 'muted', tr('在当前浏览器登录，凭据保存在远端电脑上。', 'Sign in here. The remote computer stores the credentials.')),
    status, notice, content)));
  const visible = () => current() && !root.hidden && !paused;

  function clear() {
    const input = content.querySelector('input');
    if (input) input.value = '';
    content.querySelector('a')?.removeAttribute('href');
    displayed = null;
    content.replaceChildren();
  }

  function list(items) {
    clear();
    if (!items.length) {
      content.append(empty(tr('没有可授权的供应商', 'No providers available for sign-in'),
        tr('此处只显示对端支持网页登录的供应商。', 'Only providers offering browser sign-in on this device appear here.'), 'providers'));
      return;
    }
    for (const add of [true, false]) {
      const group = items.filter(item => item.add === add);
      if (!group.length) continue;
      content.append(el('h2', '', add ? tr('添加模型供应商', 'Add a model provider') : tr('已有供应商', 'Existing providers')));
      for (const item of group) {
        const label = add ? tr('添加并登录', 'Add and sign in') : item.connected ? tr('重新授权', 'Reconnect') : tr('登录', 'Sign in');
        const action = button(label, () => {
          if (!visible() || busy || operation || !action.isConnected) return;
          operation = { operationId: window.crypto.randomUUID(), scope: item.scope, name: item.name };
          clear();
          status.textContent = tr('正在向对端请求授权…', 'Requesting sign-in from the computer…');
          void request('start', item);
        }, add ? 'plus' : null, 'provider-start quiet');
        content.append(el('div', 'provider-row spread',
          el('div', 'provider-name', el('strong', 'ellipsis', item.name), !add && el('small', '',
            item.connected ? tr('已连接', 'Connected') : tr('未连接', 'Not connected'))), action));
      }
    }
  }

  function showPrompt(prompt) {
    if (displayed && displayed.kind === prompt.kind && displayed.url === prompt.url
      && displayed.userCode === prompt.userCode && displayed.expiresAt === prompt.expiresAt) return;
    clear();
    const target = callbackTarget(prompt);
    if (prompt.kind === 'callback' && !target) {
      notice.textContent = tr('无法验证回调地址，请取消本次授权。', 'Cannot verify this callback. Cancel this sign-in.');
      return;
    }
    displayed = prompt;
    const url = new URL(prompt.url);
    const link = el('a', 'provider-login line', tr('打开授权页', 'Open sign-in page'), icon('external'));
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.addEventListener('click', event => {
      if (!visible() || busy || displayed !== prompt || prompt.expiresAt <= Date.now()) {
        event.preventDefault();
        if (visible() && !busy) void request('refresh');
      }
    });
    content.append(el('div', 'provider-login-row line', link, el('small', '', url.host)));
    if (prompt.kind === 'device' && prompt.userCode) {
      const code = el('code', '', prompt.userCode);
      const copy = button(tr('复制设备码', 'Copy code'), async () => {
        try {
          await navigator.clipboard.writeText(prompt.userCode);
          copy.textContent = tr('已复制', 'Copied');
        } catch { copy.textContent = tr('请手动复制', 'Copy manually'); }
      }, 'copy', 'quiet');
      content.append(el('p', 'muted', tr('在授权页输入设备码，完成后返回此页。', 'Enter this code on the sign-in page, then return here.')),
        el('div', 'provider-code line', code, copy));
    }
    if (!target) {
      content.append(el('p', 'muted', tr('等待对端确认登录…', 'Waiting for the computer to confirm sign-in…')));
      return;
    }
    const isUrl = target.kind === 'url';
    const title = isUrl ? tr('粘贴完整回调链接', 'Paste the full callback URL') : tr('粘贴授权码', 'Paste the authorization code');
    const input = field(title, 'password');
    input.maxLength = 16384;
    input.spellcheck = false;
    input.autocapitalize = 'off';
    const submit = button(tr('提交给远端 Cindy', 'Send to remote Cindy'), send, 'send', 'accent provider-submit');
    submit.disabled = true;
    function send() {
      if (busy || displayed !== prompt || !visible() || !input.value.trim()) return;
      const value = input.value.trim();
      input.value = '';
      submit.disabled = true;
      void request('respond', { prompt, value });
    }
    input.addEventListener('input', () => { submit.disabled = !input.value.trim(); });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); send(); }
    });
    content.append(el('p', 'muted', isUrl
      ? tr('完成授权后，复制地址栏中的完整网址。即使浏览器提示本机地址无法访问，也可复制并粘贴到这里。',
        'After signing in, copy the entire URL from the address bar, even if the local page cannot load.')
      : tr('复制授权页给出的完整授权码，包括 # 后面的部分。', 'Copy the entire code shown by the provider, including the part after #.')),
    el('div', 'provider-response line', input, submit));
  }

  const cancel = button(tr('取消授权', 'Cancel sign-in'), () => void request('cancel'), null, 'quiet provider-cancel');
  content.after(cancel);
  cancel.hidden = true;

  function settle(text, failed = false) {
    operation = null;
    cancel.hidden = true;
    clear();
    status.textContent = failed ? '' : text;
    notice.textContent = failed ? text : '';
  }

  function accept(result, action) {
    const { phase, prompt } = result;
    if (phase === 'succeeded') return settle(tr('已在 ' + device.name + ' 完成登录', 'Signed in on ' + device.name) + ' · ' + operation.name);
    if (phase === 'cancelled') return settle(tr('已取消授权', 'Sign-in cancelled'));
    if (phase === 'unknown' && action === 'cancel')
      return settle(tr('已请求取消授权，请核对对端账号。', 'Cancellation requested. Check the accounts below.'));
    if (phase === 'expired' || (prompt && prompt.expiresAt <= Date.now()))
      return settle(message({ code: 'MANAGEMENT_EXPIRED' }), true);
    if (phase === 'unknown') return settle(tr('无法确认授权结果，请核对对端账号。', 'Sign-in status unknown. Check the accounts below.'), true);
    if (phase === 'failed') return settle(tr('授权失败，请检查对端的供应商配置。', 'Sign-in failed. Check the provider on the computer.'), true);
    status.textContent = operation.name + ' · ' + (operation.submitted
      ? tr('等待对端确认，请勿重复提交', 'Waiting for confirmation. Do not resubmit.')
      : tr('正在授权', 'Signing in'));
    if (phase === 'waiting' && prompt && !operation.submitted) {
      if (action === 'respond') notice.textContent = tr('登录请求已更新，请使用新的授权页。', 'Sign-in changed. Use the new link.');
      showPrompt(prompt);
    }
    else clear();
  }

  function schedule() {
    clearTimeout(timer);
    if (!operation || busy || !visible() || document.visibilityState === 'hidden') return;
    timer = setTimeout(() => void request('poll'), 2000);
  }

  async function request(action, data) {
    if (!visible() || busy || (!operation && action !== 'refresh')) return;
    clearTimeout(timer);
    const seq = ++generation;
    const valid = () => visible() && seq === generation;
    const client = providerClient(invoke, valid);
    const loadingList = !operation;
    busy = action !== 'poll';
    refresh.disabled = cancel.disabled = content.inert = busy;
    if (busy) notice.textContent = '';
    try {
      if (operation) {
        let result;
        if (action === 'start') result = await client.start(data, operation.operationId);
        else if (action === 'respond') result = await client.respond(operation, data.prompt, data.value, () => {
          operation.submitted = true;
          clear();
        });
        else if (action === 'cancel') result = await client.cancel(operation);
        else {
          if (action === 'refresh') await client.open(operation.scope);
          if (!valid()) return;
          result = await client.status(operation.operationId);
        }
        if (!valid()) return;
        accept(result, action);
        if (operation) return;
      } else status.textContent = tr('正在读取对端供应商…', 'Loading providers…');
      const items = await client.list();
      if (!valid()) return;
      if (loadingList) status.textContent = '';
      list(items);
    } catch (error) {
      if (!valid()) return;
      if (!loadingList && !operation) {
        if (!notice.textContent) notice.textContent = tr('无法刷新供应商列表，请点刷新核对。', 'Could not reload providers. Refresh to check the list.');
        return;
      }
      if (action === 'respond' && operation?.submitted && error?.code === 'MANAGEMENT_AUTH_CALLBACK_INVALID') {
        operation.submitted = false;
        if (data.prompt.expiresAt > Date.now()) showPrompt(data.prompt);
      }
      if (['PROVIDER_SCOPE_CHANGED', 'MANAGEMENT_OWNER_CHANGED', 'MANAGEMENT_EXPIRED', 'MANAGEMENT_NOT_FOUND',
        'MANAGEMENT_ACTION_EXPIRED', 'UNSUPPORTED_CAPABILITY', 'DEVICE_LINK_CHANNEL_NOT_ALLOWED', 'INVALID_MANAGEMENT_RESULT'].includes(error?.code)
        || error?.code === 'PERMISSION_DENIED' || (action === 'start' && error?.code === 'MANAGEMENT_BUSY')) {
        settle(message(error), true);
        if (action === 'start' && ['MANAGEMENT_BUSY', 'MANAGEMENT_ACTION_EXPIRED'].includes(error.code)) {
          try {
            const items = await client.list();
            if (valid()) list(items);
          } catch (failure) { if (valid()) notice.textContent = message(failure); }
        }
      } else {
        if (!operation) { clear(); status.textContent = ''; }
        notice.textContent = message(error);
      }
    } finally {
      if (valid()) {
        busy = refresh.disabled = cancel.disabled = content.inert = false;
        cancel.hidden = !operation;
        schedule();
      }
    }
  }

  function suspend() {
    generation++;
    clearTimeout(timer);
    busy = false;
    clear();
    status.textContent = notice.textContent = '';
    cancel.hidden = true;
  }
  function hide() {
    suspend();
    toggle(false);
  }
  function resume() {
    paused = false;
    if (!visible()) return;
    root.querySelector('.provider-destination strong').textContent = device.name;
    void request('refresh');
  }
  const visibility = () => {
    if (document.visibilityState === 'hidden') clearTimeout(timer);
    else if (visible() && operation && !busy) void request('refresh');
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', suspend);
  return {
    show() { toggle(true); resume(); },
    hide,
    pause() { paused = true; suspend(); },
    resume,
    dispose() {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', suspend);
      suspend();
      operation = null;
    },
  };
}
