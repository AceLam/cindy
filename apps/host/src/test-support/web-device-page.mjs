import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInContext } from 'node:vm';
import { buildWebShim } from '../web-client-build.mjs';

const { JSDOM } = createRequire(new URL('../../../desktop/package.json', import.meta.url))('jsdom');
const source = await buildWebShim(fileURLToPath(new URL('../../../web/shim.js', import.meta.url)));
const stamp = { dataOwnerId: 'account', ownerGeneration: 7 };
const device = { deviceId: 'device-a', name: 'Remote A', platform: 'linux', app: 'cindy', appVersion: '0.1.216', isSelf: false, online: true, controlEnabled: true, remoteControlEnabled: true };
const task = {
  id: 'task-a', title: 'Project A', status: 'active', model: 'remote-model', workingDir: '/remote/project',
  permissionMode: 'auto', agentKind: 'cc', sdkSessionId: 'remote-session',
};
const file = { name: 'notes.txt', relPath: 'notes.txt', type: 'file', size: 7 };
const taskRow = { id: 'message', clientId: 'client', sessionId: task.id, role: 'assistant', content: 'From A' };

function page(t, options = {}) {
  const view = options.view;
  const tabId = 'test-tab-00000000000';
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true, url: 'http://127.0.0.1:8088/' + (view ? '?' + view + '=1&deviceTab=' + tabId : ''), runScripts: 'outside-only',
  });
  const { window } = dom;
  const { document } = window;
  const persistent = { local: window.localStorage, session: window.sessionStorage };
  if (options.timers) {
    let nextTimer = 0;
    const cancel = window.clearTimeout.bind(window);
    window.clearTimeout = id => {
      const index = options.timers.findIndex(timer => timer.id === id);
      if (index >= 0) options.timers.splice(index, 1);
      else cancel(id);
    };
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (callback, ms, ...args) => {
      if (ms >= 1000 && ms <= 30_000) {
        const id = --nextTimer;
        options.timers.push({ id, ms, run: () => callback(...args) });
        return id;
      }
      return schedule(callback, ms, ...args);
    };
  }
  if (view) window.sessionStorage.setItem('cindy-device-tab-' + tabId,
    JSON.stringify({ ...device, owner: options.owner ?? stamp, view }));
  const calls = [];
  const urls = [];
  const tabs = [];
  let feed;
  let streamId;
  const emit = event => feed.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
  const update = (channel, payload, ownerStamp = stamp) => emit({ type: 'host_device_link', channel, payload, streamId, ownerStamp });
  const defaults = body => {
    if (body.method === 'device-link:get-state') return { linkStatus: 'online' };
    if (body.method === 'device-link:list-devices') return { devices: [device, { ...device, isSelf: true, name: 'Local Host' },
      { ...device, deviceId: 'device-b', name: 'Remote B' }, { ...device, deviceId: 'device-c', name: 'Offline', online: false }] };
    if (body.method === 'device-link:open-link') return { appVersion: '1', allowlistHash: 'test' };
    if (body.method === 'device-link:close-link') return { ok: true, closeEpoch: 1 };
    if (body.method !== 'device-link:invoke') return { ok: true };
    switch (body.channel) {
      case 'local-db:sessions:list': return body.args[1] === 'active' ? [{ ...task, title: body.deviceId }] : [];
      case 'local-db:sessions:get': return task;
      case 'local-db:recent-workdirs:list': return [{ path: task.workingDir }];
      case 'local-db:messages:list': return [taskRow];
      case 'maker:input:get-projection': return { sessionId: task.id, pendingQueue: [], steeringQueueClientIds: [], turnInProgress: false };
      case 'maker:goal:get-status': return null;
      case 'maker:input:enqueue': return { sessionId: task.id, turnInProgress: true };
      case 'maker:list-available-agents': return ['codex'];
      case 'maker:get-new-maker-defaults': return { model: 'from-desktop', effort: 'medium' };
      case 'maker:session:create-and-enqueue': return { status: 'accepted', sessionId: body.args[0].id };
      case 'file-browser:remote-op':
        if (body.args[0].op === 'listDir') return [file];
        if (body.args[0].op === 'readFile') return { ok: true, data: { ...file, content: 'sample', mtimeMs: 10, resolvedPath: '/remote/project/notes.txt' } };
        return { ok: true, mtimeMs: 11 };
      default: return {};
    }
  };
  const user = options.user ?? { id: stamp.dataOwnerId };
  Object.assign(window, {
    TextDecoder, TextEncoder, Response, AbortController, structuredClone, setImmediate, clearImmediate,
    __cindyBoot: { webDeviceLink: true, auth: { ownerId: stamp.dataOwnerId, user } },
    open(url) {
      const index = tabs.push(url) - 1;
      return { closed: false, location: { replace(value) { tabs[index] = value; } } };
    },
    async fetch(url, init) {
      urls.push(url);
      if (url.startsWith('/events')) {
        streamId = new URL(url, window.location.href).searchParams.get('webDeviceLink');
        return new Response(new ReadableStream({ start(controller) {
          feed = controller;
          for (const phase of ['start', 'ready']) emit({ type: 'host_stream', phase, runtime: 'sample', seq: 0, reason: 'initial' });
        } }), { headers: { 'x-cindy-event-protocol': '2' } });
      }
      if (url === '/api/auth/state') return Response.json({ authenticated: true, isAuthenticated: true, canEnterApp: true, mode: 'cloud', deviceId: 'host', ...stamp, user });
      if (url === '/api/auth/web-device-accounts' || url === '/api/auth/logout') {
        const body = JSON.parse(init.body);
        calls.push({ url, ...body });
        if (options.authRespond) {
          const reply = await options.authRespond(url, body);
          return reply instanceof Response ? reply : Response.json(reply);
        }
        if (url === '/api/auth/logout') return Response.json({ authenticated: false });
        return Response.json({ accounts: [], mutationAllowed: true });
      }
      if (url !== '/api/web-device-link') throw new Error('Unexpected local endpoint');
      const body = JSON.parse(init.body);
      calls.push(body);
      const response = options.respond?.(body, init.signal);
      const reply = await (response === undefined ? defaults(body) : response);
      return reply instanceof Response ? reply : Response.json(reply);
    },
  });
  t.after(() => {
    window.ui?.dispose();
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
  });
  runInContext(source, dom.getInternalVMContext());
  const get = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
  };
  const click = async selector => { assert.ok(get(selector), selector); get(selector).click(); await flush(); };
  const type = (selector, text) => {
    get(selector).value = text;
    get(selector).dispatchEvent(new window.Event('input'));
  };
  const drop = () => feed.close();
  return { window, dom, persistent, calls, urls, tabs, get, all, flush, click, type, update, drop, emit };
}

export { page, stamp, device, task, taskRow, file };
