import { button, el, empty, icon, problem, tr, when } from './ui.js';
import { messageText, newTaskOptions, sendInput, taskTitle } from './data.js';

const pageSize = 50;
const liveLimit = 512 * 1024;

function message(row) {
  const text = messageText(row);
  if (!text) return null;
  const role = row.role;
  if (role !== 'user' && role !== 'assistant' && role !== 'error') {
    const type = { tool_use: tr('调用工具', 'Tool call'), tool_result: tr('工具结果', 'Tool result'),
      thinking: tr('思考', 'Reasoning'), ask_user: tr('提问', 'Question'), plan_review: tr('计划', 'Plan') }[role];
    return el('details', 'work', el('summary', '', type || role), el('pre', '', text));
  }
  const body = el('div', 'body');
  if (role === 'assistant') {
    text.split(/^\x60{3}[^\n]*\n?/gm).forEach((part, index) => {
      if (part) body.append(index % 2 ? el('pre', '', part) : part);
    });
  } else body.textContent = text;
  const copy = button(tr('复制', 'Copy'), () => {
    void navigator.clipboard.writeText(text).then(() => {
      copy.textContent = tr('已复制', 'Copied');
      setTimeout(() => copy.replaceChildren(icon('copy')), 1200);
    }).catch(() => { copy.textContent = tr('复制失败', 'Could not copy'); });
  }, 'copy', 'quiet icon-only copy');
  return el('article', 'message ' + role, el('div', 'meta',
    el('strong', '', role === 'user' ? tr('你', 'You') : role === 'assistant' ? 'Cindy' : tr('错误', 'Error')),
    el('time', '', when(row.createdAt)), copy), body);
}

export function mountChat(scope) {
  const { root, invoke, current, back, subscribe, unsubscribe } = scope;
  const id = scope.task?.id;
  const topic = id && 'session:' + id;
  let task;
  let timer;
  let timerPoll;
  let loading = false;
  let again = false;
  let sending = false;
  let running = false;
  let pendingId;
  let liveId;
  let liveLength = 0;
  let more = false;
  let inHistory = false;
  let subscribed = false;
  let revision = 0;
  let paused = false;
  let writing = false;
  const title = el('strong', 'ellipsis', id ? taskTitle(scope.task) : tr('新建任务', 'New task'));
  const caption = el('small', 'ellipsis');
  const log = el('div', 'log');
  const streaming = el('article', 'message assistant live');
  const scroll = el('div', 'thread', log, streaming);
  const label = el('span', 'send-state');
  label.setAttribute('role', 'status');
  const error = el('div', 'notice');
  error.setAttribute('role', 'alert');
  const input = el('textarea');
  input.placeholder = tr('给 Cindy 发消息', 'Message Cindy');
  input.setAttribute('aria-label', input.placeholder);
  input.rows = 2;
  const stop = button(tr('停止', 'Stop'), () => {
    stop.disabled = true;
    void invoke('maker:input:stop', [id, { stopRequestId: window.crypto.randomUUID() }])
      .then(() => { if (current()) { label.textContent = tr('已请求停止', 'Stop requested'); schedule(); } })
      .catch(e => { if (current()) error.textContent = problem(e); })
      .finally(() => { stop.disabled = false; });
  }, 'stop', 'quiet');
  const submit = button(tr('发送', 'Send'), send, 'send', 'send icon-only');
  const compose = el('div', 'compose', input, el('div', 'line', label, stop, submit));
  const options = el('div', 'options');
  const heading = el('header', 'detail-top', button(tr('任务列表', 'Task list'), back, 'back', 'quiet mobile icon-only'),
    el('div', 'device-meta', title, caption));
  const editor = el('div', 'editor', error, compose);
  if (scope.task?.status === 'archived') compose.hidden = true;
  root.replaceChildren(heading, options, scroll, editor);

  function update() {
    stop.hidden = !running || !id;
    input.disabled = !task || Boolean(id && task.status !== 'active');
    submit.disabled = sending || input.disabled || !input.value.trim();
    if (task && id) {
      title.textContent = taskTitle(task);
      caption.textContent = [task.model, task.workingDir].filter(Boolean).join(' · ');
      caption.title = caption.textContent;
    }
    if (!sending) label.textContent = pendingId ? tr('设备已接收', 'Received by device')
      : running ? tr('正在处理…', 'Working…') : '';
  }

  function nearBottom() { return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 96; }
  function clearStream() {
    streaming.textContent = '';
    liveLength = 0;
    liveId = undefined;
  }
  function draw(rows = [], cursor) {
    const follow = nearBottom();
    log.replaceChildren();
    if (more && rows.length) log.append(button(tr('加载更早的消息', 'Load earlier messages'),
      () => void refresh({ before: rows[0].id }), null, 'quiet earlier'));
    for (const row of rows) {
      const item = message(row);
      if (item) log.append(item);
    }
    if (inHistory && rows.length) log.append(el('div', 'line',
      button(tr('查看较新的消息', 'Load newer messages'), () => void refresh({ after: rows.at(-1).id }), null, 'quiet newer'),
      button(tr('回到最新', 'Jump to latest'), () => void refresh(), null, 'quiet latest')));
    if (!log.childElementCount && !pendingId && !streaming.textContent)
      log.append(empty(tr('开始对话', 'Start a conversation'), scope.device.name));
    if (cursor?.after) scroll.scrollTop = 0;
    else if (cursor?.before || follow || cursor?.latest) scroll.scrollTop = scroll.scrollHeight;
  }

  function schedule() {
    if (!timer && current() && !paused && !inHistory) timer = setTimeout(() => { timer = null; if (!inHistory) void refresh(); }, 320);
  }

  async function refresh(cursor) {
    if (!current() || !id || paused) return;
    const seq = revision;
    if (loading) { again = true; return; }
    loading = true;
    try {
      const [page, projection] = await Promise.all([
        invoke('local-db:messages:list', [id, { limit: pageSize, ...cursor }]),
        cursor ? null : invoke('maker:input:get-projection', [id]).catch(() => null),
      ]);
      if (!current() || seq !== revision) return;
      if (!Array.isArray(page) || page.some(item => !item?.id || item.sessionId !== id)) throw new Error('INVALID_HISTORY');
      if (cursor?.before && !page.length) { log.querySelector('.earlier')?.remove(); return; }
      if (cursor?.after && !page.length) { inHistory = false; again = true; return; }
      const rows = page.slice(0, pageSize).reverse();
      const latest = !cursor && inHistory;
      inHistory = Boolean(cursor);
      more = Boolean(cursor?.after) || rows.length >= pageSize || rows.some(row => row.remoteTrimmed);
      if (inHistory) clearStream();
      for (const row of rows) {
        if (row.clientId === pendingId) pendingId = undefined;
        if (liveId && (row.clientId === liveId || row.id === liveId)) clearStream();
      }
      if (projection?.sessionId === id) {
        running = Boolean(projection.turnInProgress || projection.dispatchClientId || projection.pendingQueue?.length);
        if (!running) { clearStream(); pendingId = undefined; }
        if (projection.error) error.textContent = projection.error;
      }
      draw(rows, latest ? { latest } : cursor);
      update();
    } catch (e) {
      if (current() && seq === revision) error.textContent = problem(e);
    } finally {
      if (seq === revision) {
        loading = false;
        if (again) { again = false; schedule(); }
      }
    }
  }

  async function send() {
    if (paused || sending || !task || input.disabled || !input.value.trim()) return;
    const seq = revision;
    sending = true;
    const text = input.value;
    label.textContent = tr('正在发送…', 'Sending…');
    error.textContent = '';
    update();
    try {
      if (id) {
        const latest = await invoke('local-db:sessions:get', [id]);
        if (!current() || seq !== revision) return;
        if (latest?.id !== id || latest.status !== 'active') {
          task = undefined;
          error.textContent = tr('此任务已不可写，草稿未发送。', 'This task is no longer writable. Your draft was not sent.');
          return;
        }
        task = latest;
        scope.taskChanged(task);
      }
      writing = true;
      const receipt = await sendInput(invoke, task, text, !id);
      writing = false;
      if (!current() || seq !== revision) return;
      if (input.value === text) input.value = '';
      if (!id) { await scope.created(receipt.id); return; }
      pendingId = receipt.clientId;
      running = true;
      inHistory = false;
      scroll.scrollTop = scroll.scrollHeight;
      await refresh();
    } catch (e) {
      if (current() && seq === revision) { error.textContent = problem(e); schedule(); }
    } finally {
      writing = false;
      sending = false;
      update();
    }
  }

  async function init() {
    const seq = revision;
    const fresh = () => current() && revision === seq;
    if (id) {
      const row = await invoke('local-db:sessions:get', [id]);
      if (!fresh()) return;
      if (row?.id !== id || !['active', 'archived'].includes(row.status)) {
        log.replaceChildren(empty(tr('设备上已找不到此任务', 'Task unavailable on this device')));
        compose.hidden = true;
        return;
      }
      task = row;
      scope.taskChanged(row);
      compose.hidden = row.status === 'archived';
      update();
      try {
        const ok = await subscribe(topic);
        if (fresh()) subscribed = !!ok;
      } catch {
        if (fresh()) error.textContent = tr('实时更新不可用，已切换为定时刷新。', 'Live updates are unavailable. Refreshing periodically.');
      }
      if (!fresh()) return;
      await refresh();
      if (!fresh()) return;
      scroll.scrollTop = scroll.scrollHeight;
      timerPoll = setInterval(() => {
        if (!document.hidden && !inHistory && (running || pendingId || !subscribed)) void refresh();
      }, 5000);
    } else {
      const choices = await newTaskOptions(invoke, scope.tasks);
      if (!fresh()) return;
      options.replaceChildren();
      if (!choices.length) {
        error.textContent = tr('设备上没有可用的默认模型，请在对端配置模型。', 'Choose a default model on the device first.');
        return;
      }
      const models = el('select');
      const paths = el('select');
      models.setAttribute('aria-label', tr('模型', 'Model'));
      paths.setAttribute('aria-label', tr('项目', 'Project'));
      choices.forEach((choice, index) => models.add(new Option([choice.agentKind, choice.model, choice.providerId].filter(Boolean).join(' · '), String(index))));
      paths.add(new Option(tr('不关联项目', 'No project'), ''));
      for (const path of scope.paths) paths.add(new Option(path, path));
      const previous = choices.findIndex(choice => choice.agentKind === task?.agentKind
        && choice.model === task?.model && choice.providerId === task?.providerId);
      if (previous >= 0) models.value = String(previous);
      if (scope.paths.includes(task?.workingDir)) paths.value = task.workingDir;
      const apply = () => { task = { ...choices[Number(models.value)], workingDir: paths.value }; update(); };
      for (const node of [models, paths]) node.addEventListener('change', apply);
      options.append(models, paths);
      apply();
      draw();
      input.focus();
    }
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void send();
    }
  });
  update();
  void init().catch(e => { if (current()) error.textContent = problem(e); });
  return {
    refresh,
    pause() {
      paused = true;
      revision++;
      clearTimeout(timer);
      clearInterval(timerPoll);
      timer = null;
      subscribed = loading = again = false;
      if (writing && input.value) error.textContent = tr('发送结果未知。请核对远端记录后再决定是否重发。',
        'Delivery is uncertain. Check the remote history before sending again.');
    },
    async resume() {
      paused = false;
      inHistory = running = false;
      clearStream();
      if (id) {
        task = undefined;
        log.replaceChildren();
        update();
      }
      try { await init(); }
      catch (e) { if (current() && !paused) error.textContent = problem(e); }
    },
    receive(channel, payload) {
      if (!id || payload?.sessionId !== id || inHistory) return;
      const event = payload.event;
      if (channel === 'maker:event' && event?.type === 'text' && typeof event.data?.text === 'string') {
        const { text, isFinal, isFullText } = event.data;
        const follow = nearBottom();
        if (payload.persistId && liveId !== payload.persistId) {
          clearStream();
          liveId = payload.persistId;
        }
        running = true;
        if (text && (isFullText || isFinal)) {
          streaming.textContent = text.slice(-liveLimit);
          liveLength = streaming.textContent.length;
        } else if (text) {
          liveLength += text.length;
          if (liveLength <= liveLimit) streaming.append(text);
          else { streaming.textContent = (streaming.textContent + text).slice(-liveLimit); liveLength = liveLimit; }
        }
        if (follow) scroll.scrollTop = scroll.scrollHeight;
        if (!isFinal) return;
      }
      schedule();
    },
    dispose() {
      revision++;
      clearTimeout(timer);
      clearInterval(timerPoll);
      clearStream();
      log.replaceChildren();
      input.value = '';
      if (topic) void unsubscribe(topic).catch(() => {});
    },
  };
}
