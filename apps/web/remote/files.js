import { button, el, empty, field, folderName, icon, problem, tr } from './ui.js';

export function mountFiles({ root, invoke, current, back, task, paths }) {
  let workdir = task?.remoteHostId ? '' : task?.workingDir;
  workdir ||= paths[0] ?? '';
  let folder = '';
  let serial = 0;
  let opened;
  let recheck;
  const path = field(tr('对端项目的绝对路径', 'Absolute project path on device'));
  const recent = el('datalist');
  recent.id = 'device-projects';
  for (const item of new Set([workdir, ...paths].filter(Boolean))) recent.append(new Option(item, item));
  path.setAttribute('list', recent.id);
  path.value = workdir;
  const bar = el('div', 'line path', icon('folder'), path, recent,
    button(tr('打开', 'Open'), go, 'right', 'quiet'));
  const warning = el('div', 'notice');
  warning.setAttribute('role', 'alert');
  const pane = el('div', 'file-pane');
  const heading = el('header', 'detail-top',
    button(tr('任务列表', 'Task list'), back, 'back', 'quiet mobile icon-only'), bar);
  root.replaceChildren(heading, warning, pane);
  const send = (op, fields) => invoke('file-browser:remote-op', [{ op, workdir, ...fields }]);
  function go() {
    if (!path.value.trim() || !current()) return;
    workdir = path.value.trim();
    void list('');
  }
  path.addEventListener('keydown', event => { if (event.key === 'Enter') go(); });

  function createForm(directory) {
    const input = field(directory ? tr('文件夹名称', 'Folder name') : tr('文件名', 'File name'));
    const submit = button(tr('创建', 'Create'), async () => {
      const name = input.value.trim();
      if (!name || name === '.' || name === '..' || /[\\/\x00]/.test(name)) {
        warning.textContent = tr('请输入有效名称', 'Enter a valid name');
        return;
      }
      submit.disabled = true;
      const seq = serial;
      const relPath = folder ? folder + '/' + name : name;
      try {
        const result = await send(directory ? 'createFolder' : 'createFile', { relPath });
        if (!current() || seq !== serial) return;
        if (result?.ok !== true) throw new Error('CREATE_FAILED');
        if (directory) await list(folder);
        else await read(relPath);
      } catch {
        if (current() && seq === serial) warning.textContent = tr('创建失败，请检查名称和权限。', 'Could not create. Check the name and access.');
      } finally { submit.disabled = false; }
    }, null, 'accent');
    const form = el('div', 'line create-file', input, submit,
      button(tr('取消', 'Cancel'), () => form.remove(), null, 'quiet'));
    pane.querySelector('.create-file')?.remove();
    pane.firstElementChild.after(form);
    input.focus();
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) submit.click();
      if (event.key === 'Escape') form.remove();
    });
  }

  async function list(relPath) {
    if (!current()) return;
    const seq = ++serial;
    folder = relPath;
    opened = null;
    recheck = null;
    warning.textContent = '';
    if (!workdir) {
      pane.replaceChildren(empty(tr('选择远端项目目录', 'Choose a remote project folder'), '', 'folder'));
      return;
    }
    const up = button(tr('上一级', 'Parent folder'), () => void list(folder.split('/').slice(0, -1).join('/')), 'back', 'quiet icon-only');
    up.disabled = !folder;
    const actions = el('div', 'file-top line', up, el('strong', 'ellipsis', folder || folderName(workdir)),
      button(tr('新建文件', 'New file'), () => createForm(false), 'file', 'quiet'),
      button(tr('新建文件夹', 'New folder'), () => createForm(true), 'folder', 'quiet'));
    pane.replaceChildren(actions, el('p', 'muted', tr('读取中…', 'Loading…')));
    try {
      const items = await send('listDir', { relPath, hideMetaFiles: true });
      if (!current() || seq !== serial) return;
      if (!Array.isArray(items)) throw new Error('INVALID_DIRECTORY');
      const rows = el('div', 'entries');
      items.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name));
      for (const item of items) {
        const dir = item.type === 'directory';
        const stat = dir ? '' : item.size >= 1024 * 1024 ? (item.size / (1024 * 1024)).toFixed(1) + ' MB'
          : item.size >= 1024 ? Math.ceil(item.size / 1024) + ' KB' : item.size + ' B';
        const row = el('button', 'entry', icon(dir ? 'folder' : 'file'), el('span', 'ellipsis', item.name),
          el('small', '', stat), dir && icon('right'));
        row.addEventListener('click', () => void (dir ? list(item.relPath) : read(item.relPath)));
        rows.append(row);
      }
      pane.replaceChildren(actions, items.length ? rows : empty(tr('空文件夹', 'Empty folder'), '', 'folder'));
    } catch {
      if (!current() || seq !== serial) return;
      pane.replaceChildren(empty(tr('无法读取目录', 'Could not read folder'),
        tr('请使用远端设备允许访问的项目路径。', 'Choose a project path allowed on the selected device.'), 'folder'));
    }
  }

  async function read(relPath) {
    const seq = ++serial;
    recheck = null;
    warning.textContent = '';
    const backButton = button(tr('返回目录', 'Back to folder'), () => void list(folder), 'back', 'quiet icon-only');
    const top = el('div', 'file-top line', backButton, el('strong', 'ellipsis', relPath));
    pane.replaceChildren(top, el('p', 'muted', tr('读取中…', 'Loading…')));
    try {
      const result = await send('readFile', { relPath });
      if (!current() || seq !== serial) return;
      if (!result?.ok || typeof result.data?.content !== 'string') {
        pane.replaceChildren(top, empty(tr('无法预览此文件', 'Cannot preview this file'),
          tr('当前支持对端可读取的文本文件。', 'Only readable text files are supported.'), 'file'));
        return;
      }
      opened = result.data;
      recheck = () => read(relPath);
      const editor = el('textarea', 'source');
      editor.spellcheck = false;
      editor.value = opened.content;
      editor.setAttribute('aria-label', relPath);
      editor.readOnly = !!(opened.truncated || opened.notUtf8 || opened.content.includes('\uFFFD'));
      if (editor.readOnly) warning.textContent = tr('内容不完整或编码不受支持，已设为只读。', 'Incomplete or unsupported encoding. Read only.');
      if (!editor.readOnly) {
        let saved = editor.value;
        let saving = false;
        const unchanged = data => data && !data.truncated && !data.notUtf8 && data.content === opened.content
          && data.mtimeMs === opened.mtimeMs && data.resolvedPath === opened.resolvedPath;
        const conflict = () => {
          warning.textContent = tr('对端文件已改变。请复制你的修改后重新打开。', 'The file changed on the device. Copy your edits before reopening.');
        };
        const update = () => { save.disabled = saving || editor.value === saved; };
        const verify = async draft => {
          const check = await send('readFile', { relPath });
          if (!current() || seq !== serial) return;
          const remote = check?.ok && check.data;
          if (remote && !remote.truncated && !remote.notUtf8 && remote.resolvedPath === opened.resolvedPath
            && remote.content?.replace(/\r\n/g, '\n') === draft) {
            opened = remote;
            saved = draft;
            warning.textContent = '';
            update();
          } else if (!unchanged(remote)) conflict();
          else if (saving) warning.textContent = tr('对端尚未确认保存，请核对文件。', 'Save not confirmed. Check the remote file.');
        };
        recheck = () => editor.value === saved ? read(relPath) : verify(editor.value).catch(e => {
          if (current() && seq === serial) warning.textContent = problem(e);
        });
        const save = button(tr('保存', 'Save'), async () => {
          if (saving) return;
          saving = true;
          update();
          const draft = editor.value;
          try {
            const check = await send('readFile', { relPath });
            if (!current() || seq !== serial) return;
            if (!check?.ok || !unchanged(check.data)) return conflict();
            const content = opened.content.includes('\r\n') ? draft.replace(/\r?\n/g, '\r\n') : draft;
            const result = await send('writeFile', { relPath, content, expectedResolvedPath: opened.resolvedPath });
            if (!current() || seq !== serial) return;
            if (result?.ok !== true) throw new Error('WRITE_FAILED');
            await verify(draft);
          } catch (e) {
            if (current() && seq === serial) warning.textContent = problem(e);
          } finally { saving = false; update(); }
        }, null, 'accent');
        save.disabled = true;
        editor.addEventListener('input', update);
        top.append(button(tr('下载文本', 'Download text'), () => {
          const link = el('a');
          link.href = URL.createObjectURL(new Blob([opened.content], { type: 'text/plain' }));
          link.download = folderName(relPath);
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }, 'download', 'quiet icon-only'), save);
      }
      pane.replaceChildren(top, editor);
    } catch (e) {
      if (current() && seq === serial) pane.replaceChildren(top, empty(problem(e), '', 'file'));
    }
  }
  void list(folder);
  return {
    refresh() { if (recheck) void recheck(); else void list(folder); },
    resume: () => recheck ? recheck() : list(folder),
    receive() {},
    dispose() { serial++; },
  };
}
