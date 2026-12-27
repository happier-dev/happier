import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type {
  ActionExecuteResult,
  ActionExecutorContext,
  BackendTargetRefV1,
  ExecutionRunIntent,
  ExecutionRunTaskIntentInputV1,
  TeamCredentialProviderModelSelectionV1,
} from '@happier-dev/protocol';

import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { ExecutionRunErrorSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connectedServiceBindings';
import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterSettingsUnavailableError, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

type ExecutionRunStartAction = (
  input: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext,
) => Promise<ActionExecuteResult>;

export type EphemeralExecutionRunTextPromptStartAction = ExecutionRunStartAction;
export type EphemeralExecutionRunTextPromptRequester = Readonly<{
  machineId?: string;
  home?: Readonly<{ serverId: string; serverApiUrl: string }>;
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  actionRequestAttributionV1?: ActionExecutorContext['actionRequestAttributionV1'];
}>;

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stableFailure(code: string): Error & Readonly<{ code: string }> {
  return Object.assign(new Error(code), { code });
}

function normalizeNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function normalizeWaitTimeoutSeconds(timeoutMs: unknown): number | undefined {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 1) {
    return undefined;
  }
  const seconds = Math.ceil(timeoutMs / 1_000);
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : undefined;
}

function projectUnsupportedRunFailure(message?: string) {
  const reason = message === 'unsupported' ? '' : redactBugReportSensitiveText(message ?? '').trim();
  return createActionExecuteFailureError({
    ok: false,
    errorCode: 'unsupported',
    error: reason || 'The selected runner does not support the requested configuration.',
  });
}

function readCanonicalTextResult(result: ActionExecuteResult): string {
  if (!result.ok) {
    if (result.errorCode === 'unsupported') throw projectUnsupportedRunFailure(result.error);
    throw createActionExecuteFailureError(result);
  }

  const started = readRecord(result.result);
  const wait = readRecord(started.wait);
  if (wait.ok !== true) {
    const code = normalizeNonEmptyString(wait.code) ?? 'execution_run_wait_unavailable';
    throw stableFailure(code);
  }
  const observation = readRecord(wait.result);
  if (wait.status !== 'succeeded') {
    const failure = ExecutionRunErrorSchema.safeParse(readRecord(observation.run).error);
    if (!failure.success) throw stableFailure('execution_run_failed');
    const { code, message, inputDispatch, details, runtimeIssueV1, uxDiagnostic } = failure.data;
    if (code === 'unsupported') throw projectUnsupportedRunFailure(message);
    throw Object.assign(new Error(message ?? code), { code, inputDispatch, details, runtimeIssueV1, uxDiagnostic });
  }

  const output = observation.latestToolResult;
  if (typeof output !== 'string') {
    throw stableFailure('execution_run_output_invalid');
  }
  return output.trim();
}

async function createCanonicalStartAction(params: Readonly<{
  credentials?: StoredCredentials | null;
  requester?: EphemeralExecutionRunTextPromptRequester;
  signal?: AbortSignal;
}>): Promise<ExecutionRunStartAction> {
  const credentials = params.credentials ?? await readStoredCredentials();
  if (!credentials) throw stableFailure('not_authenticated');

  // Profile/catalog loading must not construct the enclosing Action runtime.
  const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
  const operation = params.requester?.savedSecretOperationContext;
  if (operation && !operation.readSnapshot()) await operation.prepareSettings?.(params.signal);
  const actionsSettingsProvider = operation && createSnapshotActionSettingsProvider(() => {
    const snapshot = operation.readSnapshot();
    if (!snapshot) throw createRequesterSettingsUnavailableError('requester_actions_policy');
    return snapshot;
  }, operation);
  const options = {
    credentials,
    machineId: params.requester?.machineId,
    savedSecretOperationContext: operation,
    actionsSettingsProvider,
  };
  const executor = createCliActionExecutorFromCredentials(params.requester?.home
    ? { ...options, ...params.requester.home } : options);
  const bound = params.signal
    ? executor.bindInvocation(params.signal)
    : executor;
  return async (input, context) => await bound.execute(
    'execution.run.start',
    input,
    context,
  );
}

/**
 * Thin compatibility adapter for the former text-prompt helper. Run identity,
 * runtime selection, output collection, cancellation, and waiting now belong
 * to the incumbent execution.run.start Action and its existing waiter.
 */
export async function runEphemeralExecutionRunTextPrompt(params: Readonly<{
  /** The hosting Session, or `null` for the daemon-owned detached scope (never resumes a Session). */
  sessionId: string | null;
  backendTarget?: BackendTargetRefV1 | PersistedBackendTargetRefV2;
  modelId?: string;
  modelSelection?: PersonalSessionModelRef;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
  /** Absent: the Account's default route for the Agent. Null: the machine's own sign-in. */
  connectedServices?: ConnectedServiceBindingsV2 | null;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  permissionMode: string;
  intent: ExecutionRunIntent;
  intentInput?: ExecutionRunTaskIntentInputV1;
  prompt: string;
  credentials?: StoredCredentials | null;
  requester?: EphemeralExecutionRunTextPromptRequester;
  signal?: AbortSignal;
  timeoutMs?: number | null;
  executeStart?: EphemeralExecutionRunTextPromptStartAction;
}>): Promise<string> {
  params.signal?.throwIfAborted();
  const executeStart = params.executeStart ?? await createCanonicalStartAction({
    ...(params.credentials !== undefined ? { credentials: params.credentials } : {}),
    requester: params.requester,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  const modelId = normalizeNonEmptyString(params.modelId);
  const waitTimeoutSeconds = normalizeWaitTimeoutSeconds(params.timeoutMs);
  const result = await executeStart({
    // Requester-bound Actions may cross transport, which carries the explicit target.
    ...(params.sessionId === null || params.requester ? { sessionId: params.sessionId } : {}),
    intent: params.intent,
    ...(params.intentInput ? { intentInput: params.intentInput } : {}),
    ...(params.backendTarget ? { backendTarget: params.backendTarget } : {}),
    ...(params.modelSelection ? { modelSelection: params.modelSelection } : modelId ? { modelId } : {}),
    ...(params.teamCredentialModel ? { teamCredentialModel: params.teamCredentialModel } : {}),
    ...(params.connectedServices !== undefined ? { connectedServices: params.connectedServices } : {}),
    ...(params.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: params.sessionConfigOptionOverrides } : {}),
    permissionMode: params.permissionMode,
    retentionPolicy: 'ephemeral',
    runClass: 'bounded',
    ioMode: 'request_response',
    instructions: params.prompt,
    waitForCompletion: true,
    ...(waitTimeoutSeconds !== undefined
      ? { waitTimeoutSeconds }
      : {}),
  }, {
    surface: 'cli',
    authority: 'account_automation',
    ...(params.requester?.home ? { serverId: params.requester.home.serverId } : {}),
    ...(params.requester?.actionRequestAttributionV1 ? { actionRequestAttributionV1: params.requester.actionRequestAttributionV1 } : {}),
    ...(params.sessionId !== null ? { defaultSessionId: params.sessionId } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  return readCanonicalTextResult(result);
}
