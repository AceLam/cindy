import { toRemoteInputCreateOpts } from '../../desktop/src/shared/remoteInputWire.ts';

export const engine = name => name === 'cc' ? 'claude-code' : name;
export const taskTitle = task => task.title?.trim() || task.workingDir?.split(/[\\/]/).at(-1) || task.id;
export function taskInput(task, text) {
  const clientId = window.crypto.randomUUID();
  const { model, effort, permissionMode, providerId, fastMode, remoteHostId, agentDeviceId } = task;
  const workingDir = task.workingDir || '';
  return {
    clientId, text, model, effort, permissionMode, workingDir,
    persistedContent: JSON.stringify({ text, images: [], files: [] }),
    chatMessage: { clientId, role: 'user', content: text, isStreaming: false, createdAt: new Date().toISOString() },
    createOpts: toRemoteInputCreateOpts({
      agentKind: engine(task.agentKind), model, effort, providerId, workingDir, permissionMode,
      fastMode, planMode: task.planModeEnabled, displayReasoning: 'summarized',
      ...(remoteHostId && { remoteHostId }), ...(agentDeviceId && { agentDeviceId }),
      ...(task.sdkSessionId && { resumeSessionId: task.sdkSessionId }),
    }),
  };
}

export function messageText(row) {
  let content = row.content;
  if (typeof content === 'string' && row.role === 'user' && /^[{[]/.test(content.trim())) {
    try {
      const parsed = JSON.parse(content);
      if (typeof parsed?.text === 'string' || Array.isArray(parsed)) content = parsed;
    } catch {}
  }
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(item => typeof item === 'string' ? item
    : item?.type === 'text' ? item.text : item?.originalName || item?.name || '').filter(Boolean).join('\n');
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') {
      const names = [content.images, content.files].filter(Array.isArray).flat()
        .map(file => file?.name || file?.originalName).filter(Boolean);
      return [content.text, ...names].filter(Boolean).join('\n');
    }
    if (typeof content.message === 'string') return content.message;
    return JSON.stringify(content, null, 2);
  }
  return '';
}

export async function newTaskOptions(invoke, tasks) {
  const available = await invoke('maker:list-available-agents').catch(() => []);
  const engines = new Set(available.map(engine));
  for (const task of tasks) if (task.agentKind) engines.add(engine(task.agentKind));
  const choices = new Map();
  function add(agentKind, options) {
    if (!options?.model || !agentKind || !['claude-code', 'codex', 'acp', 'pi'].includes(agentKind)) return;
    const { model, providerId, effort } = options;
    const key = JSON.stringify([agentKind, providerId ?? null, model]);
    if (!choices.has(key)) choices.set(key, { agentKind, model, providerId, effort, permissionMode: 'auto' });
  }
  const defaults = await Promise.all([...engines].map(async name =>
    [name, await invoke('maker:get-new-maker-defaults', [name]).catch(() => null)]));
  for (const [name, options] of defaults) add(name, options);
  for (const task of tasks) if (!task.agentDeviceId) add(engine(task.agentKind), task);
  return [...choices.values()];
}

export async function sendInput(invoke, task, text, create) {
  const input = taskInput(task, text);
  if (create) {
    const { agentKind, model, providerId, effort, permissionMode, workingDir } = task;
    const request = {
      id: window.crypto.randomUUID(), title: text.slice(0, 80), agentKind, model, providerId, effort, permissionMode,
      workspaceKind: workingDir ? 'project' : 'dialogue', ...(workingDir && { workingDir }), firstMessage: input,
    };
    const result = await invoke('maker:session:create-and-enqueue', [request]);
    if (result?.status !== 'accepted' || result.sessionId !== request.id) throw new Error('TASK_NOT_ACCEPTED');
    return { id: result.sessionId, clientId: input.clientId, projection: result.projection };
  }
  const projection = await invoke('maker:input:enqueue', [task.id, input]);
  if (!projection || projection.sessionId !== task.id) throw new Error('MESSAGE_NOT_ACCEPTED');
  return { id: task.id, clientId: input.clientId, projection };
}
