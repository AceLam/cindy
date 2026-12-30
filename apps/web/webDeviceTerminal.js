import {
  DL_REMOTE_TERMINAL_CHANNEL, REMOTE_TERMINAL_PING_INTERVAL_MS, parseRemoteTerminalOpenReply,
  parseRemoteTerminalReadReply, remoteTerminalPushDataChunks,
} from '../../packages/device-link/src/remoteTerminal.ts';

export function createWebDeviceTerminal({ target, ready, request, emit, listen }) {
  const generation = 1;
  let session;
  let starting = false;
  let closing;
  const send = message => request(target.deviceId, DL_REMOTE_TERMINAL_CHANNEL, [message]);
  function finish(current, exit, close = true) {
    if (!current || current !== session) return;
    clearInterval(current.timer);
    session = null;
    if (close) closing = send({ op: 'close', sessionId: current.sessionId }).catch(() => {});
    emit('deviceTerminal.onExit', { generation, exit: exit ?? { code: null, signal: null } });
  }
  function output(current, chunks) {
    for (const chunk of chunks) {
      if (chunk.seq <= current.cursor) continue;
      if (chunk.seq !== current.cursor + 1) return false;
      current.cursor = chunk.seq;
      emit('deviceTerminal.onData', { generation, chunk: chunk.data });
    }
    return true;
  }
  async function read(current) {
    if (current.reading) { current.again = true; return; }
    current.reading = true;
    try {
      do {
        current.again = false;
        const { sessionId, generation, cursor } = current;
        const page = parseRemoteTerminalReadReply(await send({ op: 'read', sessionId, generation, cursor }));
        if (session !== current) return;
        if (!page || page.generation !== generation || page.sessionId !== sessionId) throw new Error('SSH_NOT_READY');
        if (page.resetRequired) current.cursor = page.chunks.length ? page.chunks[0].seq - 1 : page.cursor;
        if (!output(current, page.chunks)) throw new Error('SSH_NOT_READY');
        if (page.hasMore) current.again = true;
        else if (page.exit) { finish(current, page.exit); return; }
      } while (current.again);
    } catch { finish(current); }
    finally { current.reading = false; }
  }
  function write(id, message) {
    const current = session;
    if (id !== generation || !current) return;
    current.pending = current.pending.then(() => {
      if (session === current) return send({ ...message, sessionId: current.sessionId });
    }).catch(() => finish(current));
  }
  const api = {
    state: async () => {
      await ready();
      return { generation, target: { ...target, alias: target.name } };
    },
    async rendererReady() {},
    async presentationReady() {},
    async start(id, cols, rows) {
      if (id !== generation || starting || session) throw new Error('SSH_NOT_READY');
      starting = true;
      try {
        await closing;
        await ready();
        const opened = parseRemoteTerminalOpenReply(await send({ op: 'open', cols, rows }));
        if (!opened) throw new Error('SPAWN_FAILED');
        const current = { ...opened, cursor: 0, pending: Promise.resolve() };
        session = current;
        current.timer = setInterval(() => {
          void send({ op: 'ping', sessionId: current.sessionId }).then(() => {
            if (current === session) return read(current);
          }).catch(() => finish(current));
        }, REMOTE_TERMINAL_PING_INTERVAL_MS);
        await read(current);
      } finally { starting = false; }
    },
    write: (id, data) => {
      for (let i = 0; i < data.length;) {
        let end = Math.min(i + 4096, data.length);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
        write(id, { op: 'write', data: data.slice(i, end) });
        i = end;
      }
    },
    resize: (id, cols, rows) => write(id, { op: 'resize', cols, rows }),
    onActive: cb => listen('deviceTerminal.onActive', cb),
    onLocale: cb => listen('deviceTerminal.onLocale', cb),
    onData: cb => listen('deviceTerminal.onData', cb),
    onExit: cb => listen('deviceTerminal.onExit', cb),
  };
  return {
    api,
    event(message) {
      const current = session;
      if (!current || message.deviceId !== target.deviceId || current.sessionId !== message.sessionId
        || message.generation !== current.generation) return;
      const event = message.event;
      if (event.type === 'closed') return finish(current, undefined, false);
      if (event.type === 'data' && !current.reading && output(current, remoteTerminalPushDataChunks(event))) return;
      void read(current);
    },
    disconnect: () => finish(session, undefined, false),
  };
}
