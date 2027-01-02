import { readLeadingPiExtensionCommandName } from '../rpc/lifecycle.js';
import { PI_TERMINAL_RECORD_WRITER, PI_USER_INPUT_NOTIFICATION_TYPE } from '../../tools/extensionSource.js';

export const PI_TERMINAL_COMPACTION_STATE = 'happier_pi_terminal_compaction_state';

/** Frame the same JSON stream in the host and the generated Pi extension. */
export function createPiTerminalFrameReader(
  onRecord: (record: Readonly<Record<string, unknown>>) => boolean,
  onInvalid: () => void,
): (chunk: string) => void {
  let pending = '';
  return chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    if (pending.length > 16 * 1024 * 1024) return onInvalid();
    for (const line of lines) {
      let value: unknown;
      try { value = JSON.parse(line); }
      catch { return onInvalid(); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return onInvalid();
      if (!onRecord(value as Readonly<Record<string, unknown>>)) return;
    }
  };
}

/** The interactive half of Pi's 0.2 bridge. The socket never owns the terminal. */
export function buildPiTerminalBridgeSource(endpoint: Readonly<{ port: number; token: string; expandPromptTemplates: boolean }>): string {
  return `
import { AsyncLocalStorage } from 'node:async_hooks';
import { connect } from 'node:net';
const createPiTerminalFrameReader = ${createPiTerminalFrameReader.toString()};
const readLeadingPiExtensionCommandName = ${readLeadingPiExtensionCommandName.toString()};

export default function(pi) {
  let socket;
  let markerCount = 0;
  let originalSessionId;
  let compactionSignal;
  const dispatch = new AsyncLocalStorage();
  const appMessages = new WeakSet();
  const steering = [];
  let interactivePrompt;
  let startsFromTerminal = false;
  let cancelled = false;
  const recordWriter = Symbol.for(${JSON.stringify(PI_TERMINAL_RECORD_WRITER)});
  globalThis[recordWriter] = () => {};
  const endpoint = ${JSON.stringify(endpoint)};
  const userInputType = ${JSON.stringify(PI_USER_INPUT_NOTIFICATION_TYPE)};
  const compactionStateType = ${JSON.stringify(PI_TERMINAL_COMPACTION_STATE)};

  function write(record) {
    if (!socket || socket.destroyed) return;
    try { socket.write(JSON.stringify(record) + '\\n'); }
    catch { socket.destroy(); }
  }

  async function handleCommand(command, ctx) {
    const { id, type } = command;
    const respond = (success, data, error) => write({ type: 'response', id, command: type, success, data, error });
    try {
      if (ctx.sessionManager.getSessionId() !== originalSessionId) return socket.destroy();
      switch (type) {
        case 'prompt': {
          const steer = command.streamingBehavior === 'steer';
          if ((steer ? ctx.isIdle() || cancelled : !ctx.isIdle() || ctx.hasPendingMessages())
            || (compactionSignal && !compactionSignal.aborted)) {
            respond(false, { disposition: steer ? 'requiresOwnTurn' : 'busy' }, 'Pi cannot take this input during the current turn');
            return;
          }
          const content = command.images?.length
            ? [{ type: 'text', text: command.message }, ...command.images]
            : command.message;
          const options = steer
            ? { deliverAs: 'steer', expandPromptTemplates: false }
            : { expandPromptTemplates: endpoint.expandPromptTemplates };
          const commandName = options.expandPromptTemplates && readLeadingPiExtensionCommandName(command.message);
          if (commandName && pi.getCommands().some(command => command.source === 'extension' && command.name === commandName)) {
            pi.sendUserMessage(content, options);
            respond(true, { disposition: 'handled' });
            return;
          }
          // The extension API returns void. Confirm the exact prompt at message_start.
          const submission = { respond, startsUserTurn: false, steer, text: command.message };
          dispatch.run(submission, () => pi.sendUserMessage(content, options));
          return;
        }
        case 'get_state':
          respond(true, {
            model: ctx.model,
            thinkingLevel: pi.getThinkingLevel(),
            isStreaming: !ctx.isIdle(),
            isCompacting: Boolean(compactionSignal && !compactionSignal.aborted),
            sessionId: originalSessionId,
            sessionFile: ctx.sessionManager.getSessionFile() ?? null,
          });
          return;
        case 'get_session_stats':
          respond(true, { sessionId: originalSessionId, contextUsage: ctx.getContextUsage() });
          return;
        case 'get_commands':
          respond(true, { commands: pi.getCommands() });
          return;
        case 'set_model': {
          const model = ctx.modelRegistry.find(command.provider, command.modelId);
          if (!model || !await pi.setModel(model)) {
            respond(false, undefined, 'Pi could not select the model');
            return;
          }
          respond(true, model);
          return;
        }
        case 'set_thinking_level':
          pi.setThinkingLevel(command.level);
          respond(true);
          return;
        case 'abort':
          cancelled = true;
          ctx.abort();
          respond(true);
          return;
        default:
          respond(false, undefined, 'This command is unavailable while Pi is open in the terminal');
      }
    } catch (error) {
      respond(false, undefined, error instanceof Error ? error.message : String(error));
    }
  }

  pi.on('session_start', (_, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (socket) return;
    originalSessionId = sessionId;
    socket = connect(endpoint.port, '127.0.0.1');
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    socket.on('data', createPiTerminalFrameReader(command => {
      if (typeof command.id !== 'string' || typeof command.type !== 'string') {
        socket.destroy();
        return false;
      }
      void handleCommand(command, ctx);
      return true;
    }, () => socket.destroy()));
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
  // Older Pi's isIdle omits manual compaction. Its abort signal also lets
  // a cancelled compaction release the bridge without another native turn.
  function finishCompaction() {
    if (!compactionSignal) return;
    compactionSignal.removeEventListener('abort', finishCompaction);
    compactionSignal = undefined;
    write({ type: compactionStateType, active: false });
  }
  pi.on('session_before_compact', ({ signal }) => {
    if (signal.aborted) return;
    compactionSignal?.removeEventListener('abort', finishCompaction);
    compactionSignal = signal;
    signal.addEventListener('abort', finishCompaction, { once: true });
    write({ type: compactionStateType, active: true });
  });
  pi.on('session_compact', finishCompaction);
  pi.on('session_compact_failed', finishCompaction);
  forward('agent_start', () => {
    finishCompaction();
    cancelled = false;
    const typedInTerminal = startsFromTerminal;
    startsFromTerminal = false;
    return { type: 'agent_start', typedInTerminal };
  });
  pi.on('input', (event, ctx) => {
    // Only an interactive submission while idle can start a terminal-owned turn.
    interactivePrompt = event.source === 'interactive' && ctx.isIdle() ? event.text : undefined;
    const submission = dispatch.getStore();
    if (!submission?.steer || event.source !== 'extension') return;
    if (event.streamingBehavior !== 'steer' || cancelled || (compactionSignal && !compactionSignal.aborted) || ctx.isIdle()) {
      // Pi has not queued the input yet. Let the host run its Pending entry.
      submission.respond(false, { disposition: 'requiresOwnTurn' }, 'Pi cannot take this steering input now');
      submission.respond = null;
      return { action: 'handled' };
    }
    if (event.text !== submission.text || event.images?.length) {
      submission.respond(false, { disposition: 'requiresOwnTurn' }, 'Pi changed this steering input during preflight');
      submission.respond = null;
      return { action: 'handled' };
    }
    steering.push(submission);
  });
  pi.on('before_agent_start', event => {
    const submission = dispatch.getStore();
    const startsUserTurn = event.messageType === undefined || event.messageType === 'user';
    if (submission) submission.startsUserTurn = startsUserTurn;
    startsFromTerminal = !submission && startsUserTurn && interactivePrompt !== undefined && event.prompt === interactivePrompt;
    interactivePrompt = undefined;
  });
  function matchesSteeringInput(submission, { content }) {
    return typeof content === 'string' ? content === submission.text
      : Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && content[0].text === submission.text;
  }
  forward('message_start', event => {
    if (event.message?.role !== 'user') return event;
    const direct = dispatch.getStore();
    const startsTurn = direct?.startsUserTurn && direct.respond;
    const submission = startsTurn ? direct : steering.find(candidate => matchesSteeringInput(candidate, event.message));
    if (submission?.respond) {
      const index = steering.indexOf(submission);
      if (index >= 0) steering.splice(index, 1);
      appMessages.add(event.message);
      // A steer whose preflight outlives the original turn can start a native turn.
      // The host currently files its custody receipt under the requested turn.
      submission.respond(true, { disposition: 'started' });
      submission.respond = null;
    }
    return event;
  });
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
    if (message?.role === 'user' && !appMessages.has(message)) {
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
  for (const type of ['tool_execution_start', 'tool_execution_update', 'tool_execution_end']) forward(type);
  forward('turn_end', event => {
    if (event.message?.stopReason === 'aborted') cancelled = true;
    return event;
  });
  forward('agent_settled', event => {
    const aborted = cancelled || event.aborted === true;
    for (const submission of steering.splice(0)) {
      if (!aborted) continue; // An in-flight preflight can still become a new native turn via dispatch.
      submission.respond?.(true, { disposition: 'stoppedUnconfirmed' });
      submission.respond = null;
    }
    return { type: 'agent_end', willRetry: false, aborted };
  });
  pi.on('session_shutdown', () => socket?.end());
}
`;
}
