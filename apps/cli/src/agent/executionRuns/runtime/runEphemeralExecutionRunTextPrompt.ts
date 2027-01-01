import { randomUUID } from 'node:crypto';

import type { AgentBackend, AgentMessageHandler } from '@/agent/core/AgentBackend';
import {
  isModelOutputSegmentBoundary,
  reconcileModelOutput,
  resetModelOutputSegment,
  type ModelOutputReconciliationState,
} from '@/agent/core/reconcileModelOutput';
import { assertExecutionRunTurnSucceeded } from '@/agent/executionRuns/runtime/assertExecutionRunTurnSucceeded';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { configuration } from '@/configuration';
import type { BackendTargetRefV1 } from '@happier-dev/protocol';

export type EphemeralExecutionRunTextPromptBackendFactory = (opts: Readonly<{
  cwd: string;
  runId: string;
  backendId: string;
  backendTarget?: BackendTargetRefV1;
  modelId?: string;
  permissionMode: string;
  start: Readonly<{ sessionId: string; intent: string; retentionPolicy: 'ephemeral' }>;
}>) => AgentBackend;

function createDefaultBackendFactory(): EphemeralExecutionRunTextPromptBackendFactory {
  return (opts) =>
    createExecutionRunBackend({
      cwd: opts.cwd,
      runId: opts.runId,
      backendId: opts.backendId,
      ...(opts.backendTarget ? { backendTarget: opts.backendTarget } : {}),
      modelId: opts.modelId,
      permissionMode: opts.permissionMode,
      start: opts.start,
    });
}

export async function runEphemeralExecutionRunTextPrompt(params: Readonly<{
  cwd: string;
  sessionId: string;
  backendId: string;
  backendTarget?: BackendTargetRefV1;
  modelId?: string;
  permissionMode: string;
  intent: string;
  prompt: string;
  createBackend?: EphemeralExecutionRunTextPromptBackendFactory;
  configureSession?: (sessionId: string) => Promise<void>;
  timeoutMs?: number | null;
}>): Promise<string> {
  const intent = String(params.intent ?? '').trim() || 'execution_run';
  const runId = `${intent}_${randomUUID()}`;
  const createBackend = params.createBackend ?? createDefaultBackendFactory();

  const backend = createBackend({
    cwd: params.cwd,
    runId,
    backendId: params.backendId,
    ...(params.backendTarget ? { backendTarget: params.backendTarget } : {}),
    modelId: params.modelId,
    permissionMode: params.permissionMode,
    start: {
      sessionId: params.sessionId,
      intent,
      retentionPolicy: 'ephemeral',
    },
  });

  const timeoutMs =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs >= 1
      ? Math.floor(params.timeoutMs)
      : typeof configuration.executionRunsBoundedTimeoutMs === 'number'
        && Number.isFinite(configuration.executionRunsBoundedTimeoutMs)
        && configuration.executionRunsBoundedTimeoutMs >= 1
        ? Math.floor(configuration.executionRunsBoundedTimeoutMs)
        : null;

  return await runOneShotAgentTextPrompt({
    backend,
    prompt: params.prompt,
    configureSession: params.configureSession,
    timeoutMs,
  });
}

/**
 * The one owner of a one-shot helper session: open it, send one prompt, collect the reply and
 * dispose the backend. Isolation (refusal, discarding the native session) belongs to the backend's
 * ephemeral isolation bundle, applied when it was created. Throws the backend's failure.
 */
export async function runOneShotAgentTextPrompt(params: Readonly<{
  backend: AgentBackend;
  prompt: string;
  configureSession?: (sessionId: string) => Promise<void>;
  /** Stall budget for the reply; null or absent waits without one. */
  timeoutMs?: number | null;
}>): Promise<string> {
  const { backend } = params;
  const modelOutputState: ModelOutputReconciliationState = { turnText: '', segmentText: '' };
  let lastModelOutputText = '';
  const handler: AgentMessageHandler = (msg) => {
    if (isModelOutputSegmentBoundary(msg, modelOutputState)) {
      resetModelOutputSegment(modelOutputState);
      lastModelOutputText = '';
    }
    if (msg.type !== 'model-output') return;
    lastModelOutputText = msg.textDelta ?? msg.fullText ?? '';
    reconcileModelOutput(modelOutputState, msg);
  };

  backend.onMessage(handler);

  try {
    const started = await backend.startSession();
    if (params.configureSession) {
      await params.configureSession(started.sessionId);
    }
    await backend.sendPrompt(started.sessionId, params.prompt);

    const outcome = backend.waitForResponseComplete
      ? typeof params.timeoutMs === 'number'
        ? await backend.waitForResponseComplete(params.timeoutMs)
        : await backend.waitForResponseComplete()
      : undefined;

    await assertExecutionRunTurnSucceeded({
      backend,
      outcome,
      text: modelOutputState.segmentText,
      lastMessageText: lastModelOutputText,
      turnText: modelOutputState.turnText,
      providerSessionId: started.sessionId,
    });

    return modelOutputState.turnText.trim();
  } finally {
    try {
      await backend.dispose();
    } catch {
      // best-effort
    }
  }
}
