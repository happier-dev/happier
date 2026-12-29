import { PI_TERMINAL_RECORD_WRITER, PI_USER_INPUT_NOTIFICATION_TYPE } from '../../tools/extensionSource.js';

/** The interactive half of Pi's 0.2 bridge. The socket never owns the terminal. */
export function buildPiTerminalBridgeSource(endpoint: Readonly<{ port: number; token: string }>): string {
  return `
import { connect } from 'node:net';

export default function(pi) {
  let socket;
  let markerCount = 0;
  let originalSessionId;
  const recordWriter = Symbol.for(${JSON.stringify(PI_TERMINAL_RECORD_WRITER)});
  globalThis[recordWriter] = () => {};
  const endpoint = ${JSON.stringify(endpoint)};
  const userInputType = ${JSON.stringify(PI_USER_INPUT_NOTIFICATION_TYPE)};

  function write(record) {
    if (!socket || socket.destroyed) return;
    try { socket.write(JSON.stringify(record) + '\\n'); }
    catch { socket.destroy(); }
  }

  pi.on('session_start', (_, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (socket) return;
    originalSessionId = sessionId;
    socket = connect(endpoint.port, '127.0.0.1');
    socket.on('error', () => socket.destroy());
    globalThis[recordWriter] = record => {
      if (ctx.sessionManager.getSessionId() === originalSessionId) write(record);
    };
    write({
      type: 'hello',
      token: endpoint.token,
      pid: process.pid,
      sessionId,
      sessionFile: ctx.sessionManager.getSessionFile() ?? null,
    });
  });
  const forward = (type, project = event => event) => {
    pi.on(type, (event, ctx) => {
      if (ctx.sessionManager.getSessionId() === originalSessionId) write(project(event));
    });
  };
  forward('agent_start', () => ({ type: 'agent_start' }));
  forward('message_start');
  forward('message_update', event => {
    const update = event.assistantMessageEvent;
    if (!update || typeof update !== 'object') return { type: 'message_update' };
    const { partial, ...delta } = update;
    if (update.type === 'toolcall_start') {
      const toolCall = partial?.content?.[update.contentIndex];
      delta.id = toolCall?.id;
      delta.toolName = toolCall?.name;
    }
    return { type: 'message_update', usage: event.message?.usage, assistantMessageEvent: delta };
  });
  forward('message_end', event => {
    const message = event.message;
    if (message?.role === 'user') {
      const text = typeof message.content === 'string' ? message.content : Array.isArray(message.content)
        ? message.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\\n')
        : '';
      if (text) write({
        type: 'extension_ui_request',
        id: 'pi-terminal-input-' + ++markerCount,
        method: 'notify',
        message: JSON.stringify({ type: userInputType, text }),
      });
    }
    return event;
  });
  for (const type of ['tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'turn_end']) forward(type);
  forward('agent_settled', event => ({ type: 'agent_end', willRetry: false, aborted: event.aborted === true }));
  pi.on('session_shutdown', () => socket?.end());
}
`;
}
