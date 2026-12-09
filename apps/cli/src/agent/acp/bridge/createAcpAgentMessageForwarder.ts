import type { ACPMessageData, ACPProvider } from '../../../api/session/sessionMessageTypes';
import type { AgentMessage } from '../../core';
import { buildTokenCountSessionMessageForForwarding } from '../runtime/tokenCountForwarding';
import {
  forwardAcpToolCall,
  forwardAcpToolResult,
  namespaceSidechainCallId,
  type AcpSendFn,
} from './acpSessionForwarding';
import { normalizePermissionRequestOptionsForAcp } from './acpCommonHandlers';
import { extractThinkingTextFromThinkToolInput, isThinkingToolName } from './thinkingToolCall';

type SendAcpLike = AcpSendFn;

const DEFAULT_THINKING_DELTA_COALESCE_WINDOW_MS = 40;

export function createAcpAgentMessageForwarder(params: {
  sendAcp: SendAcpLike;
  provider: ACPProvider;
  sidechainId?: string;
  makeId: () => string;
  thinkingDeltaCoalesceWindowMs?: number;
}): {
  forward: (msg: AgentMessage) => void;
  flush: () => void;
  dispose: () => void;
} {
  const sidechainId = params.sidechainId;
  const thinkingDeltaCoalesceWindowMs =
    typeof params.thinkingDeltaCoalesceWindowMs === 'number' && Number.isFinite(params.thinkingDeltaCoalesceWindowMs)
      ? Math.max(0, Math.trunc(params.thinkingDeltaCoalesceWindowMs))
      : DEFAULT_THINKING_DELTA_COALESCE_WINDOW_MS;
  const ns = (toolCallId: string): string =>
    sidechainId ? namespaceSidechainCallId({ sidechainId, toolCallId }) : toolCallId;

  // `terminal-output` ACP messages are normalized into tool-results in the UI. Emit a synthetic tool-call once so
  // the tool-results are always renderable (no orphan tool results).
  const terminalToolCallId = ns('happier:terminal-output');
  let terminalToolCallSent = false;
  const suppressedThinkToolCallIds = new Set<string>();
  let pendingThinkingDelta = '';
  let lastThinkingDeltaEmittedAtMs = -Infinity;
  let thinkingDeltaFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const send = (body: ACPMessageData): void => {
    params.sendAcp(params.provider, body);
  };

  const withSidechain = <T extends Record<string, unknown>>(body: T): T | (T & { sidechainId: string }) => {
    return sidechainId ? ({ ...body, sidechainId } as any) : body;
  };

  const clearThinkingDeltaTimer = (): void => {
    if (!thinkingDeltaFlushTimer) return;
    clearTimeout(thinkingDeltaFlushTimer);
    thinkingDeltaFlushTimer = null;
  };

  const flushPendingThinkingDelta = (): void => {
    clearThinkingDeltaTimer();
    if (!pendingThinkingDelta) return;
    const text = pendingThinkingDelta;
    pendingThinkingDelta = '';
    lastThinkingDeltaEmittedAtMs = Date.now();
    send(withSidechain({ type: 'thinking', text }));
  };

  const enqueueThinkingDelta = (text: string): void => {
    if (!text) return;
    if (thinkingDeltaCoalesceWindowMs <= 0) {
      lastThinkingDeltaEmittedAtMs = Date.now();
      send(withSidechain({ type: 'thinking', text }));
      return;
    }
    const nowMs = Date.now();
    const elapsedMs = nowMs - lastThinkingDeltaEmittedAtMs;
    if (!pendingThinkingDelta && elapsedMs >= thinkingDeltaCoalesceWindowMs) {
      lastThinkingDeltaEmittedAtMs = nowMs;
      send(withSidechain({ type: 'thinking', text }));
      return;
    }
    pendingThinkingDelta += text;
    if (thinkingDeltaFlushTimer) return;
    const delayMs = Math.max(0, thinkingDeltaCoalesceWindowMs - elapsedMs);
    const timer = setTimeout(() => {
      thinkingDeltaFlushTimer = null;
      flushPendingThinkingDelta();
    }, delayMs);
    timer.unref?.();
    thinkingDeltaFlushTimer = timer;
  };

  const dispose = (): void => {
    clearThinkingDeltaTimer();
    pendingThinkingDelta = '';
  };

  const ensureTerminalToolCall = (): void => {
    if (terminalToolCallSent) return;
    terminalToolCallSent = true;
    forwardAcpToolCall({
      sendAcp: params.sendAcp,
      provider: params.provider,
      callId: terminalToolCallId,
      toolName: 'terminal-output',
      input: {},
      id: params.makeId(),
      ...(sidechainId ? { sidechainId } : {}),
    });
  };

  const forward = (msg: AgentMessage): void => {
    switch (msg.type) {
      case 'event': {
        if (msg.name !== 'thinking' || !msg.payload || typeof msg.payload !== 'object') return;
        const payload = msg.payload;
        if ('textDelta' in payload && typeof payload.textDelta === 'string') {
          enqueueThinkingDelta(payload.textDelta);
          return;
        }
        const text = 'text' in payload && typeof payload.text === 'string' ? payload.text : '';
        if (text) {
          flushPendingThinkingDelta();
          send(withSidechain({ type: 'thinking', text }));
        }
        return;
      }
      case 'status':
        if (msg.status === 'stopped' || msg.status === 'error') {
          flushPendingThinkingDelta();
        }
        return;
      case 'permission-response':
      case 'model-output':
        return;

      case 'tool-call':
        flushPendingThinkingDelta();
        if (isThinkingToolName(msg.toolName)) {
          const callId = ns(msg.callId);
          suppressedThinkToolCallIds.add(callId);
          const text = extractThinkingTextFromThinkToolInput(msg.args);
          if (text) {
            send(withSidechain({ type: 'thinking', text }));
          }
          return;
        }
        forwardAcpToolCall({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId: ns(msg.callId),
          toolName: msg.toolName,
          input: msg.args,
          id: params.makeId(),
          ...(msg.localId ? { localId: msg.localId } : {}),
          ...(sidechainId ? { sidechainId } : {}),
        });
        return;

      case 'tool-result':
        flushPendingThinkingDelta();
        if (suppressedThinkToolCallIds.has(ns(msg.callId))) {
          suppressedThinkToolCallIds.delete(ns(msg.callId));
          return;
        }
        forwardAcpToolResult({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId: ns(msg.callId),
          output: msg.result,
          id: params.makeId(),
          ...(msg.localId ? { localId: msg.localId } : {}),
          ...(typeof (msg as any).isError === 'boolean' ? { isError: (msg as any).isError } : {}),
          ...(sidechainId ? { sidechainId } : {}),
        });
        return;

      case 'permission-request': {
        flushPendingThinkingDelta();
        const payload = ((msg as any).payload ?? {}) as any;
        send(
          withSidechain({
            type: 'permission-request',
            permissionId: ns(String((msg as any).id ?? params.makeId())),
            toolName: payload?.toolName || (msg as any).reason || 'unknown',
            description: (msg as any).reason || payload?.toolName || '',
            options: normalizePermissionRequestOptionsForAcp(payload),
          }),
        );
        return;
      }

      case 'terminal-output': {
        const data = typeof (msg as any).data === 'string' ? String((msg as any).data) : '';
        if (!data) return;
        flushPendingThinkingDelta();
        ensureTerminalToolCall();
        send(
          withSidechain({
            type: 'terminal-output',
            data,
            callId: terminalToolCallId,
          }),
        );
        return;
      }

      case 'fs-edit': {
        flushPendingThinkingDelta();
        const description = typeof (msg as any).description === 'string' ? String((msg as any).description) : '';
        const filePath =
          typeof (msg as any).path === 'string' && String((msg as any).path).trim()
            ? String((msg as any).path).trim()
            : 'unknown';
        const diff = typeof (msg as any).diff === 'string' ? String((msg as any).diff) : undefined;
        send(
          withSidechain({
            type: 'file-edit',
            description,
            filePath,
            ...(diff ? { diff } : {}),
            id: params.makeId(),
          }),
        );
        return;
      }

      case 'token-count': {
        const tokenCount = buildTokenCountSessionMessageForForwarding(msg as any);
        if (!tokenCount) return;
        flushPendingThinkingDelta();
        send(withSidechain({ ...tokenCount, id: params.makeId() } as any));
        return;
      }

      case 'exec-approval-request': {
        flushPendingThinkingDelta();
        const execApprovalMsg = msg as any;
        const callId = ns(String(execApprovalMsg.call_id ?? execApprovalMsg.callId ?? params.makeId()));
        const { call_id, type, ...inputs } = execApprovalMsg;
        forwardAcpToolCall({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId,
          toolName: 'exec',
          input: inputs,
          id: params.makeId(),
          ...(sidechainId ? { sidechainId } : {}),
        });
        return;
      }

      case 'patch-apply-begin': {
        flushPendingThinkingDelta();
        const patchBeginMsg = msg as any;
        const callId = ns(String(patchBeginMsg.call_id ?? patchBeginMsg.callId ?? params.makeId()));
        forwardAcpToolCall({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId,
          toolName: 'patch',
          input: {
            autoApproved: patchBeginMsg.auto_approved,
            changes: patchBeginMsg.changes,
          },
          id: params.makeId(),
          ...(sidechainId ? { sidechainId } : {}),
        });
        return;
      }

      case 'patch-apply-end': {
        flushPendingThinkingDelta();
        const patchEndMsg = msg as any;
        const callId = ns(String(patchEndMsg.call_id ?? patchEndMsg.callId ?? params.makeId()));
        forwardAcpToolResult({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId,
          output: {
            success: Boolean(patchEndMsg.success),
            stdout: patchEndMsg.stdout,
            stderr: patchEndMsg.stderr,
          },
          isError: patchEndMsg.success === false ? true : undefined,
          id: params.makeId(),
          ...(sidechainId ? { sidechainId } : {}),
        });
        return;
      }

      default:
        return;
    }
  };

  return { forward, flush: flushPendingThinkingDelta, dispose };
}
