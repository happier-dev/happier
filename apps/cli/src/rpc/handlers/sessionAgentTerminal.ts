import {
  SessionAgentTerminalDetachRequestSchema,
  SessionAgentTerminalInputRequestSchema,
  SessionAgentTerminalOpenRequestSchema,
  type SessionAgentTerminalOpenResponse,
  TerminalStreamReadRequestSchema,
  TerminalStreamReadResponseSchema,
} from '@happier-dev/protocol/terminal';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { getAgentTerminalSessionManager } from '@/terminal/pty/agentTerminals';
import { byteStreamHoldEndsAtMs, readByteStreamHeld } from '@/terminal/pty/byteStreamHold';
import type { TerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { SessionRuntimeControls } from './sessionControls';

type Refusal = Extract<SessionAgentTerminalOpenResponse, { ok: false }>;

const refusal = (code: string, message: string): Refusal => ({ ok: false, code, message });
const invalidRequest = () => refusal('terminal_invalid_request', 'Invalid Agent terminal request');
/** No Agent terminal is currently known in this process for the Session. */
const unavailable = () => refusal('agent_terminal_unavailable', 'This Session has no live Agent terminal to attach to');
const ended = () => refusal('agent_terminal_ended', 'This Session’s Agent terminal has ended');

/**
 * `happier attach` viewers of this Session's Agent terminal, served from the process's one PTY
 * owner. Each call is bound to the Session the registrar serves: a terminal of another Session in
 * the same process is never reachable through it.
 */
export function registerSessionAgentTerminalHandlers(rpc: RpcHandlerRegistrar, opts: Readonly<{
  sessionId: string;
  terminals?: () => TerminalPtySessionManager;
  sessionRuntimeControls?: Pick<SessionRuntimeControls, 'openAgentTerminalPresentation'> | null;
  waitForSessionRuntimeControls?: (signal?: AbortSignal) => Promise<boolean>;
}>): void {
  const terminals = opts.terminals ?? getAgentTerminalSessionManager;
  const owned = (terminalId: string) => terminals().get(terminalId)?.sessionId === opts.sessionId;
  const findTerminal = () => {
    const matches = terminals().list().filter(entry => entry.sessionId === opts.sessionId);
    return matches.find(entry => !entry.ended) ?? matches[0];
  };

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_OPEN, async (raw: unknown, context) => {
    if (!SessionAgentTerminalOpenRequestSchema.safeParse(raw).success) return invalidRequest();
    let openPresentation = opts.sessionRuntimeControls?.openAgentTerminalPresentation;
    let terminal = !openPresentation ? findTerminal() : undefined;
    // The daemon may acknowledge Session birth before the runner installs
    // its controls. Join that owner's readiness with the original viewer call.
    if (!openPresentation && !terminal && await opts.waitForSessionRuntimeControls?.(context?.signal)) {
      openPresentation = opts.sessionRuntimeControls?.openAgentTerminalPresentation;
      if (!openPresentation) terminal = findTerminal();
    }
    if (openPresentation) {
      const presentation = await openPresentation(context?.signal);
      if (!presentation) return findTerminal()?.ended ? ended() : unavailable();
      if ('ok' in presentation) return presentation;
      terminal = terminals().get(presentation.terminalId);
      if (!terminal || terminal.sessionId !== opts.sessionId) return unavailable();
      // The live end before starting a fresh presenter is zero.
      if (presentation.fresh && !terminal.ended) return { ok: true as const, terminalId: terminal.terminalId, byteOffset: 0 };
    }
    if (!terminal) return unavailable();
    if (terminal.ended) return ended();
    const end = terminals().readByteStream({ terminalId: terminal.terminalId, byteOffset: Number.MAX_SAFE_INTEGER, creditBytes: 0 });
    if (!end.ok) return unavailable();
    return { ok: true as const, terminalId: terminal.terminalId, byteOffset: end.nextByteOffset };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_READ, async (raw: unknown, context) => {
    const parsed = TerminalStreamReadRequestSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest();
    if (!owned(parsed.data.terminalId)) return unavailable();
    const { holdForOutput, ...request } = parsed.data;
    const response = holdForOutput === true && context
      ? await readByteStreamHeld(terminals(), request, { signal: context.signal,
        ...(context.deadlineAtMs === undefined ? {} : { endsAtMs: byteStreamHoldEndsAtMs(context.deadlineAtMs) }) })
      : terminals().readByteStream(request);
    if (response === 'aborted') return refusal('terminal_read_aborted', 'The read ended with its call');
    return TerminalStreamReadResponseSchema.parse(response);
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_INPUT, async (raw: unknown, context) => {
    const parsed = SessionAgentTerminalInputRequestSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest();
    if (!owned(parsed.data.terminalId)) return unavailable();
    return await terminals().inputEvent({ terminalId: parsed.data.terminalId, event: parsed.data.event },
      { ...(context ? { signal: context.signal } : {}), viewerId: parsed.data.viewerId });
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_DETACH, async (raw: unknown) => {
    const parsed = SessionAgentTerminalDetachRequestSchema.safeParse(raw);
    if (!parsed.success) return invalidRequest();
    if (!owned(parsed.data.terminalId)) return unavailable();
    terminals().forgetViewer({ terminalId: parsed.data.terminalId, viewerId: parsed.data.viewerId });
    return { ok: true as const };
  });
}
