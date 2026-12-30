import { button, el, empty, field, folderName, icon, problem, tr, when } from './ui.js';
import { taskTitle } from './data.js';
import { mountChat } from './chat.js';
import { mountFiles } from './files.js';
import { mountProviders } from './providers.js';

export function mountWorkspace(scope) {
  const { root, api, device, invoke, current, leave } = scope;
  let revision = 0;
  let serial = 0;
  let tasks = [];
  let paths = [];
  let selected;
  let view;
  let listening;
  let mode = 'tasks';
  let filter = 'active';
  let refreshTimer;
  let disposed = false;
  let paused = false;
  const list = el('nav', 'tasks');
  const detail = el('section', 'detail');
  const identity = el('div', 'identity', el('i', 'dot'), el('strong', 'ellipsis', device.name));
  const error = el('div', 'notice');
  error.setAttribute('role', 'status');
  const search = field(tr('搜索任务', 'Search tasks'), 'search');
  search.addEventListener('input', draw);
  const refresh = button(tr('刷新', 'Refresh'), () => {
    void load();
    view?.refresh();
  }, 'refresh', 'quiet icon-only');
  const active = button(tr('进行中', 'Active'), () => changeFilter('active'));
  const archived = button(tr('已归档', 'Archived'), () => changeFilter('archived'));
  const filters = el('div', 'filters', active, archived);
  const newTask = button(tr('新建任务', 'New task'), () => show('tasks', null), 'plus', 'new-task');
  const files = button(tr('文件', 'Files'), () => navigate('files'), 'folder', 'nav-action');
  const chats = button(tr('任务', 'Tasks'), () => navigate('tasks'), 'tasks', 'nav-action');
  const open = handler => void handler({ deviceId: device.deviceId, name: device.name }).catch(() => {
    error.textContent = tr('无法打开新标签页，请检查浏览器的弹窗设置。', 'Allow this site to open a new tab.');
  });
  const terminal = button(tr('终端', 'Terminal'), () => open(api.openDeviceTerminal), 'terminal', 'nav-action');
  const screen = button(tr('远程桌面', 'Remote desktop'), () => open(api.openRemoteDesktop), 'screen', 'nav-action');
  const providerPanel = el('section', 'provider-panel');
  providerPanel.hidden = true;
  const accounts = button(tr('模型供应商', 'Providers'), () => {
    if (paused) return;
    if (providerPanel.hidden) providers.show();
    else providers.hide();
  }, 'providers', 'nav-action provider-button');
  const top = el('header', 'toolbar', identity, el('nav', 'tools', chats, files, terminal,
    device.remoteDesktopEnabled !== false && screen, accounts),
    button(tr('切换设备', 'Switch device'), leave, 'switch', 'quiet switch'));
  const side = el('aside', 'sidebar', el('div', 'line', newTask, refresh),
    el('label', 'search', icon('search'), search), filters, list);
  const connection = el('div', 'recovery line');
  connection.setAttribute('role', 'status');
  connection.hidden = true;
  const columns = el('div', 'columns', side, detail);
  const tools = top.querySelector('.tools');
  const shell = el('section', 'workspace', top, connection, error, columns, providerPanel);
  root.replaceChildren(shell);
  const alive = () => !disposed && current();
  const providers = mountProviders({
    root: providerPanel, device, invoke, current: alive,
    toggle(open) {
      providerPanel.hidden = !open;
      columns.hidden = open;
      draw();
    },
  });

  function navigate(next) {
    if (!providerPanel.hidden) {
      providers.hide();
      if (mode === next) return;
    }
    show(next, selected);
  }

  function draw() {
    active.setAttribute('aria-pressed', String(filter === 'active'));
    archived.setAttribute('aria-pressed', String(filter === 'archived'));
    chats.setAttribute('aria-pressed', String(providerPanel.hidden && mode === 'tasks'));
    files.setAttribute('aria-pressed', String(providerPanel.hidden && mode === 'files'));
    accounts.setAttribute('aria-pressed', String(!providerPanel.hidden));
    const text = search.value.trim().toLowerCase();
    const matched = tasks.filter(task => [taskTitle(task), task.workingDir, task.model].some(value => value?.toLowerCase().includes(text)));
    list.replaceChildren();
    for (const task of matched) {
      const row = el('button', 'task', el('strong', 'ellipsis', taskTitle(task)),
        el('span', 'spread', el('small', 'ellipsis', folderName(task.workingDir) || task.model),
          el('time', '', when(task.lastActivityAt ?? task.updatedAt))));
      row.setAttribute('aria-current', String(selected?.id === task.id));
      row.addEventListener('click', () => show('tasks', task));
      list.append(row);
    }
    if (!matched.length) list.append(el('p', 'muted center', text ? tr('没有匹配的任务', 'No matching tasks')
      : tr('没有任务', 'No tasks')));
  }

  function show(next, task) {
    if (!alive() || paused) return;
    view?.dispose();
    const seq = ++revision;
    mode = next;
    selected = task;
    shell.classList.add('viewing');
    detail.replaceChildren();
    draw();
    const props = {
      ...scope, root: detail, task, get tasks() { return tasks; }, get paths() { return paths; },
      current: () => alive() && seq === revision,
      taskChanged(row) {
        if (!alive() || seq !== revision) return;
        selected = row;
        tasks = tasks.map(item => item.id === row.id ? row : item).filter(item => item.status === filter);
        draw();
      },
      subscribe(topic) {
        const pending = scope.subscribe(topic);
        listening = { seq, topic, pending };
        return pending;
      },
      async unsubscribe(topic) {
        if (listening?.seq !== seq) return;
        const previous = listening;
        listening = null;
        await previous.pending;
        if (alive() && !paused && listening?.topic !== topic) await scope.unsubscribe(topic);
      },
      back: () => shell.classList.remove('viewing'),
      created: async id => {
        if (!alive() || seq !== revision) return;
        filter = 'active';
        search.value = '';
        await load();
        if (alive() && seq === revision) show('tasks', tasks.find(t => t.id === id) ?? { id });
      },
    };
    view = mode === 'files' ? mountFiles(props) : mountChat(props);
  }

  function changeFilter(value) {
    if (filter === value) return;
    filter = value;
    tasks = [];
    search.value = '';
    draw();
    void load();
  }

  async function load() {
    if (paused) return;
    const token = ++serial;
    refresh.disabled = true;
    error.textContent = '';
    try {
      const [rows, recent] = await Promise.all([
        invoke('local-db:sessions:list', [filter === 'active' ? 200 : 1000, filter, { includePinned: true, fresh: true }]),
        invoke('local-db:recent-workdirs:list').catch(() => []),
      ]);
      if (!alive() || token !== serial) return;
      if (!Array.isArray(rows)) throw new Error('INVALID_SESSION_LIST');
      tasks = rows.filter(row => row?.id && row.status === filter && !row.hiddenAt);
      paths = [...new Set([...(Array.isArray(recent) ? recent : []).filter(r => r?.exists !== false && !r.hidden).map(r => r.path),
        ...tasks.filter(t => !t.remoteHostId).map(t => t.workingDir)].filter(path => typeof path === 'string' && path))];
      draw();
      if (!view) {
        show('tasks', tasks[0] ?? null);
        shell.classList.remove('viewing');
      }
    } catch (e) {
      if (alive() && token === serial) error.textContent = problem(e);
    } finally { if (token === serial) refresh.disabled = false; }
  }

  detail.append(empty(tr('正在读取任务…', 'Loading tasks…'), device.name));
  void load();
  return {
    pause(message, retry) {
      if (!paused) {
        paused = true;
        serial++;
        clearTimeout(refreshTimer);
        refreshTimer = null;
        view?.pause?.();
        providers.pause();
      }
      providerPanel.inert = columns.inert = tools.inert = true;
      shell.classList.add('interrupted');
      connection.hidden = false;
      connection.replaceChildren(el('span', '', message));
      if (retry) connection.append(button(tr('立即重试', 'Retry now'), retry, 'refresh', 'quiet'));
    },
    async resume() {
      if (!alive()) return;
      paused = false;
      const previous = view;
      const seq = revision;
      await load();
      if (!alive() || paused) return;
      if (previous && seq === revision) await previous.resume?.();
      if (!alive() || paused) return;
      identity.lastChild.textContent = device.name;
      shell.classList.remove('interrupted');
      providerPanel.inert = columns.inert = tools.inert = false;
      connection.hidden = true;
      providers.resume();
    },
    receive({ channel, payload }) {
      if (channel.startsWith('local-db:sessions:') || channel === 'local-db:recent-workdirs:changed') {
        if (!refreshTimer) refreshTimer = setTimeout(() => { refreshTimer = null; void load(); }, 500);
      }
      view?.receive(channel, payload);
    },
    dispose() {
      disposed = true;
      clearTimeout(refreshTimer);
      providers.dispose();
      view?.dispose();
    },
  };
}
