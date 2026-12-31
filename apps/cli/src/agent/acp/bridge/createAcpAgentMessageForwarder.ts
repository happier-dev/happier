import { isAsyncSubAgentLaunchToolResult, isGenericSubAgentToolName, namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import type { ACPMessageData, ACPProvider } from '../../../api/session/sessionMessageTypes';
import {
  carriesLiveToolOutput,
  createLiveToolOutputJoiner,
  projectLiveToolSnapshot,
  type LiveToolOutputPolicy,
} from '@happier-dev/agent-session-host/liveToolOutput';
import { buildUnansweredToolResultOutput } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import type { AgentMessage } from '../../core';
import { buildTokenCountSessionMessageForForwarding } from '../runtime/tokenCountForwarding';
import {
  forwardAcpToolCall,
  forwardAcpToolResult,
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
  keepSessionScopedCallsOnTurnEnd?: boolean;
  /** Shows a running tool's output in its call's row without storing it. */
  live?: Readonly<{
    policy: LiveToolOutputPolicy;
    send: (body: ACPMessageData, row: Readonly<{ localId: string; meta: Record<string, unknown> }>) => void;
  }>;
}): {
  forward: (msg: AgentMessage) => void;
  flush: () => void;
  settleUnansweredTools: (reason: 'cancelled' | 'failed') => void;
  dispose: () => void;
} {
  const sidechainId = params.sidechainId;
  const thinkingDeltaCoalesceWindowMs =
    typeof params.thinkingDeltaCoalesceWindowMs === 'number' && Number.isFinite(params.thinkingDeltaCoalesceWindowMs)
      ? Math.max(0, Math.trunc(params.thinkingDeltaCoalesceWindowMs))
      : DEFAULT_THINKING_DELTA_COALESCE_WINDOW_MS;
  const ns = (toolCallId: string, scope = sidechainId): string =>
    scope ? namespaceSidechainCallId({ sidechainId: scope, toolCallId }) : toolCallId;

  // `terminal-output` ACP messages are normalized into tool-results in the UI. Emit a synthetic tool-call once so
  // the tool-results are always renderable (no orphan tool results).
  const terminalToolCallId = ns('happier:terminal-output');
  let terminalToolCallSent = false;
  const suppressedThinkToolCallIds = new Set<string>();
  const runningCalls = new Map<string, { rowId: string; sidechainId: string | undefined; toolName: string; sessionScoped?: true; launchAcknowledged?: true }>();
  const unansweredCalls = new Map<string, string>();
  const liveToolOutput = createLiveToolOutputJoiner();
  let pendingThinkingDelta = '';
  let lastThinkingDeltaEmittedAtMs = -Infinity;
  let thinkingDeltaFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const send = (body: ACPMessageData): void => {
    params.sendAcp(params.provider, body);
  };

  const withSidechain = <T extends Record<string, unknown>>(body: T, scope = sidechainId): T | (T & { sidechainId: string }) =>
    scope ? { ...body, sidechainId: scope } : body;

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
    for (const callId of runningCalls.keys()) liveToolOutput.settle(callId);
    runningCalls.clear();
  };

  // A real result that arrives after this fallback still owns the row.
  const settleUnansweredTools = (reason: 'cancelled' | 'failed', keepContinuingTools = false): void => {
    flushPendingThinkingDelta();
    for (const [callId, row] of runningCalls) {
      if (keepContinuingTools && (row.sessionScoped || row.launchAcknowledged)) continue;
      runningCalls.delete(callId);
      liveToolOutput.settle(callId);
      unansweredCalls.set(callId, row.toolName);
      forwardAcpToolResult({
        sendAcp: params.sendAcp,
        provider: params.provider,
        callId,
        output: buildUnansweredToolResultOutput(reason),
        id: params.makeId(),
        isError: true,
        ...(row.sidechainId ? { sidechainId: row.sidechainId } : {}),
        ...(row.sessionScoped || row.launchAcknowledged ? { meta: { source: 'runtime', runtimeEventKind: 'tool-result' } } : {}),
      });
    }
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
          settleUnansweredTools(msg.status === 'stopped' ? 'cancelled' : 'failed', params.keepSessionScopedCallsOnTurnEnd);
        }
        return;
      case 'permission-response':
      case 'model-output':
        return;

      case 'tool-call': {
        flushPendingThinkingDelta();
        const scope = msg.sidechainId ?? sidechainId;
        const callId = ns(msg.callId, scope);
        if (isThinkingToolName(msg.toolName)) {
          suppressedThinkToolCallIds.add(callId);
          const text = extractThinkingTextFromThinkToolInput(msg.args);
          if (text) {
            send(withSidechain({ type: 'thinking', text }, scope));
          }
          return;
        }
        const rowId = msg.localId ?? params.makeId();
        const isSnapshot = scope !== undefined && (msg.sessionScoped || runningCalls.has(callId));
        runningCalls.set(callId, { rowId, sidechainId: scope, toolName: msg.toolName, sessionScoped: msg.sessionScoped });
        forwardAcpToolCall({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId,
          toolName: msg.toolName,
          input: msg.args,
          id: rowId,
          ...(msg.localId ? { localId: msg.localId } : {}),
          ...(scope ? { sidechainId: scope } : {}),
          ...(isSnapshot ? { meta: {
            source: 'runtime', runtimeEventKind: 'tool-call', runtimeToolSnapshotV1: { v: 1, mode: 'full' },
          } } : {}),
        });
        return;
      }

      case 'tool-progress': {
        const { live } = params;
        const scope = msg.sidechainId ?? sidechainId;
        const callId = ns(msg.callId, scope);
        const localId = runningCalls.get(callId)?.rowId;
        if (!live || localId === undefined) return;
        const sendSnapshot = (): void => {
          const snapshot = projectLiveToolSnapshot(msg.progress, undefined, live.policy.redact);
          if (!snapshot) return;
          live.send(withSidechain({ type: 'tool-call', callId, name: snapshot.toolName, input: snapshot.input, id: localId }, scope),
            { localId, meta: snapshot.meta });
        };
        if (!carriesLiveToolOutput(msg.progress)
          || liveToolOutput.offer(callId, live.policy.intervalMs, sendSnapshot)) sendSnapshot();
        return;
      }

      case 'tool-result': {
        flushPendingThinkingDelta();
        const scope = msg.sidechainId ?? sidechainId;
        const callId = ns(msg.callId, scope);
        if (suppressedThinkToolCallIds.delete(callId)) return;
        const runningCall = runningCalls.get(callId);
        const unansweredToolName = unansweredCalls.get(callId);
        const toolName = runningCall?.toolName ?? unansweredToolName ?? msg.toolName;
        const sessionScoped = msg.sessionScoped || runningCall?.sessionScoped;
        const launchAcknowledged = !msg.isError && isAsyncSubAgentLaunchToolResult(msg.result)
          && (sessionScoped || (toolName !== undefined && isGenericSubAgentToolName(toolName)));
        if (launchAcknowledged && runningCall) runningCall.launchAcknowledged = true;
        if (!launchAcknowledged) {
          liveToolOutput.settle(callId);
          runningCalls.delete(callId);
        }
        const wasUnanswered = unansweredToolName !== undefined;
        if (wasUnanswered && launchAcknowledged) return;
        unansweredCalls.delete(callId);
        forwardAcpToolResult({
          sendAcp: params.sendAcp,
          provider: params.provider,
          callId,
          output: msg.result,
          id: params.makeId(),
          ...(msg.localId ? { localId: msg.localId } : {}),
          ...(msg.isError === undefined ? {} : { isError: msg.isError }),
          ...(scope ? { sidechainId: scope } : {}),
          ...(wasUnanswered || sessionScoped ? { meta: { source: 'runtime', runtimeEventKind: 'tool-result' } } : {}),
        });
        return;
      }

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

  return { forward, flush: flushPendingThinkingDelta, settleUnansweredTools, dispose };
}
