import { randomUUID } from 'node:crypto';
import { createRetainedExecutionRunTranscriptAppender } from '@/daemon/executionRunRegistry';
import { hasInstalledRuntimeAccountCustody } from '@/daemon/lifecycle/requesterWorkAttribution';
import { logger } from '@/ui/logger';
import { createCoalescedAsyncPass } from '@/utils/async/createCoalescedAsyncPass';
import { readExecutionRunErrorCode } from './errors';
import { isInstalledAccountExecutionRun } from './requesterScope';
import { projectExecutionRunPublicLaunchOrigin } from './publicState';
import { prepareAcpTranscriptDispatch, type TranscriptDispatchToolMaps } from '@/api/session/outbound/prepareAcpTranscriptDispatch';
import { resolveAcpSessionMessageRole } from '@/api/session/messageRole';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { CommittedTranscriptAdmission, CommittedTranscriptMessageOptions, TranscriptSessionPort } from '@/api/session/transcriptPort';
import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol/tools/v2/meta';
import type { ExecutionRunProjectLaunchContext } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ExecutionRunIntentProfile } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import type { ExecutionRunStartResult, ExecutionRunState } from './executionRunTypes';
import type { ActionActorV1 } from '@happier-dev/protocol/actions/actionActorV1';
import type { SessionStoredTranscriptRowV1 } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { ExecutionRunLaunchOrigin } from '@happier-dev/protocol';
import { SIDE_QUESTION_TRANSCRIPT_META_KEY, type SideQuestionTranscriptRefV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { EXECUTION_RUN_KIND_BY_INTENT } from '@happier-dev/protocol/execution/runs/startRequest';

/** Explicit Session starts retain one way back to their Run even when its profile keeps the sidechain private. */
export function shouldPublishExecutionRunTranscriptMarker(
  profile: Pick<ExecutionRunIntentProfile, 'transcriptMaterialization'>,
  input: Readonly<{ sessionId: string | null; launchOrigin?: ExecutionRunLaunchOrigin; intent?: ExecutionRunIntentProfile['intent']; promoted?: boolean }>,
): boolean {
  return input.sessionId !== null
    && (input.intent === 'side_question'
      ? input.promoted === true
      : profile.transcriptMaterialization === 'full' || input.launchOrigin?.kind === 'session');
}

export type ExecutionRunTranscriptPublisher = (
  provider: ACPProvider,
  body: ACPMessageData,
  opts?: Partial<Pick<CommittedTranscriptMessageOptions, 'localId' | 'meta' | 'toolNormalizationSource' | 'retainOnPersistenceFailure'>>,
) => Promise<void>;

export type PublishDetachedExecutionRunInput = (input: Readonly<{
  localId: string;
  text: string;
  actor?: ActionActorV1;
}>) => Promise<void>;

export type DetachedExecutionRunTranscriptPublisher = ExecutionRunTranscriptPublisher & {
  publishInput: PublishDetachedExecutionRunInput;
};

export type DetachedExecutionRunTranscriptChanged = (runId: string, executionAuthorizationToken?: string) => void | Promise<void>;

export type ReadDetachedExecutionRunTranscriptPublisher = (
  run: ExecutionRunState,
  profile: ExecutionRunIntentProfile,
  launch?: ExecutionRunProjectLaunchContext,
) => DetachedExecutionRunTranscriptPublisher | undefined;

/** A replay of a submitted input keeps its answer's place in the retained conversation. */
export function detachedExecutionRunAnswerId(inputId: string | undefined, occurrenceId: string, turnId: string): string {
  return inputId ? `answer:input:${inputId}` : `answer:turn:${occurrenceId}:${turnId}`;
}

/** Uses the Session row codec at the same committed publication boundary. */
export function createDetachedExecutionRunTranscriptPublisher(
  runId: string,
  rootSidechainId: string,
  admission?: Readonly<{
    run: NonNullable<Parameters<typeof isInstalledAccountExecutionRun>[0]['run']>
      & Pick<ExecutionRunState, 'retainedExecutionAuthorizationToken'>;
    launch?: Parameters<typeof isInstalledAccountExecutionRun>[0]['launch'];
    installedAccountId: string | undefined;
    onTranscriptChanged?: DetachedExecutionRunTranscriptChanged;
  }>,
): DetachedExecutionRunTranscriptPublisher {
  const append = createRetainedExecutionRunTranscriptAppender(runId);
  let notify: (() => void | Promise<void>) | undefined;
  const onTranscriptChanged = admission?.onTranscriptChanged;
  if (admission && onTranscriptChanged) {
    const { run, launch } = admission;
    if (!run.retainedExecutionAuthorizationToken && isInstalledAccountExecutionRun(admission)
      && hasInstalledRuntimeAccountCustody(launch?.ingress?.machineAdmission,
        launch?.ingress?.callerInputAuthorization, run.executionAuthorization)) {
      notify = () => onTranscriptChanged(runId);
    } else {
      const token = run.retainedExecutionAuthorizationToken ?? run.executionAuthorization?.token;
      if (token) {
        notify = createCoalescedAsyncPass(async () => { await onTranscriptChanged(runId, token); }).trigger;
      }
    }
  }
  const reportHintFailure = () => logger.debug('[ExecutionRun] Detached transcript remains in retained Run custody');
  const toolMaps: TranscriptDispatchToolMaps = {
    toolCallCanonicalNameByProviderAndId: new Map(),
    permissionToolCallRawInputByProviderAndId: new Map(),
    toolCallInputByProviderAndId: new Map(),
  };
  const publishRow = async (row: Omit<SessionStoredTranscriptRowV1, 'seq'>): Promise<void> => {
    let committed: boolean;
    try {
      committed = await append(row);
    } catch (error) {
      logger.warn('[ExecutionRun] Could not append detached transcript', { code: readExecutionRunErrorCode(error) ?? 'unknown' });
      return;
    }
    if (committed && notify) {
      try {
        const publication = notify();
        if (publication) void publication.catch(reportHintFailure);
      }
      catch { reportHintFailure(); }
    }
  };

  const publishObservation: ExecutionRunTranscriptPublisher = async (provider, body, opts) => {
    const localId = opts?.localId ?? ('id' in body && typeof body.id === 'string' ? body.id : undefined);
    // The Run is the root here. Preserve the sidechain of any helper inside it.
    const transcriptBody = body.sidechainId === rootSidechainId ? { ...body, sidechainId: undefined } : body;
    const prepared = prepareAcpTranscriptDispatch({
      ...toolMaps, provider, body: transcriptBody, localId, source: opts?.toolNormalizationSource, meta: opts?.meta,
    });
    const now = Date.now();
    const row = {
      id: prepared.localId,
      localId: prepared.localId,
      sidechainId: prepared.sidechainId,
      messageRole: resolveAcpSessionMessageRole(prepared.normalizedBody),
      content: { t: 'plain' as const, v: redactTranscriptSecrets(prepared.content) },
      createdAt: now,
      updatedAt: now,
    };
    await publishRow(row);
  };
  const publishInput: PublishDetachedExecutionRunInput = async ({ localId, text, actor }) => {
    const now = Date.now();
    await publishRow({
      id: `input:${localId}`,
      localId,
      messageRole: 'user',
      sidechainId: null,
      content: { t: 'plain', v: {
        role: 'user',
        content: { type: 'text', text: redactTranscriptSecrets(text) },
        meta: { executionRunInputActor: actor ?? null },
      } },
      createdAt: now,
      updatedAt: now,
    });
  };
  return Object.assign(publishObservation, { publishInput });
}

/** Commits Run observations through their parent Session's existing custody boundary. */
export function createCommittedExecutionRunTranscriptPublisher(params: Readonly<{
  enqueueAgentMessageCommitted: NonNullable<TranscriptSessionPort['enqueueAgentMessageCommitted']>;
  readParentToolNormalizationSource: () => ToolNormalizationSourceV3 | null;
}>): ExecutionRunTranscriptPublisher {
  return async (provider, body, opts) => {
    const localId = opts?.localId ?? ('id' in body && typeof body.id === 'string' ? body.id : randomUUID());
    const toolNormalizationSource = opts?.toolNormalizationSource ?? params.readParentToolNormalizationSource();
    let meta = opts?.meta;
    const envelope = meta?.happier;
    if (body.type === 'tool-result' && envelope && typeof envelope === 'object' && !Array.isArray(envelope)) {
      const happier = envelope as Record<string, unknown>;
      if (happier.kind === EXECUTION_RUN_KIND_BY_INTENT.scm_diff_summary
        && happier.payload !== undefined
        && (happier.payload === body.output || JSON.stringify(happier.payload) === JSON.stringify(body.output))) {
        // The result body owns the captured comparison; retain its structured renderer marker.
        const marker = { ...happier };
        delete marker.payload;
        meta = { ...meta, happier: marker };
      }
    }
    const admission = await params.enqueueAgentMessageCommitted(provider, body, {
      localId,
      ...(toolNormalizationSource ? { toolNormalizationSource } : {}),
      ...(meta ? { meta } : {}),
      ...(opts?.retainOnPersistenceFailure === undefined ? {} : { retainOnPersistenceFailure: opts.retainOnPersistenceFailure }),
      provenance: { kind: 'non_dependent', source: 'sidechain' },
    });
    if (!admission.persisted) throw createExecutionRunTranscriptCustodyError();
  };
}

/** A finished answer waits for Home, until the Run is ended: then being stored on this computer is enough. */
export function readExecutionRunAnswerAdmission(controller: ExecutionRunBackendController): CommittedTranscriptAdmission {
  controller.homeDeliveryWait ??= new AbortController();
  return { signal: controller.backend.getRuntimeLifetimeSignal(), requireDelivery: true,
    localCustodySuffices: controller.homeDeliveryWait.signal };
}

/** Waits for a call to Home until the Run is ended. The call itself goes on, so Home can still finish it. */
export async function awaitHomeUntilExecutionRunEnds<T>(controller: ExecutionRunBackendController, call: Promise<T>): Promise<T | 'run_ended'> {
  const { signal } = controller.homeDeliveryWait ??= new AbortController();
  return await new Promise((resolve, reject) => {
    const onEnd = () => resolve('run_ended');
    if (signal.aborted) onEnd();
    else signal.addEventListener('abort', onEnd, { once: true });
    void call.then(resolve, reject).finally(() => signal.removeEventListener('abort', onEnd));
  });
}

export function endExecutionRunHomeDeliveryWait(controller: ExecutionRunBackendController): void {
  (controller.homeDeliveryWait ??= new AbortController()).abort();
}

export function createExecutionRunTranscriptCustodyError(): Error & { code: string } {
  return Object.assign(
    new Error('Stable execution-run transcript fact was not admitted to durable custody'),
    { code: 'execution_run_transcript_custody_unavailable' },
  );
}

export function isExecutionRunTranscriptCustodyError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'code' in error
    && error.code === 'execution_run_transcript_custody_unavailable',
  );
}

export function projectExecutionRunTranscriptIntentInput(intentInput: unknown): unknown {
  if (intentInput && typeof intentInput === 'object' && !Array.isArray(intentInput)) {
    const { comparison: _comparison, reviewDocumentEdition: _reviewDocumentEdition, ...selector } = intentInput as Record<string, unknown>;
    return selector;
  }
  return intentInput;
}

export function buildExecutionRunTranscriptCall(
  run: ExecutionRunState & Pick<ExecutionRunStartResult, 'requestedConfiguration' | 'resolvedSelection'>,
): ACPMessageData {
  const intentInput = projectExecutionRunTranscriptIntentInput(run.intentInput);
  const launchOrigin = projectExecutionRunPublicLaunchOrigin(run);
  return {
    type: 'tool-call',
    callId: run.callId,
    name: 'SubAgentRun',
    input: {
      runId: run.runId,
      intent: run.intent,
      backendTarget: run.backendTarget,
      instructions: run.instructions,
      ...(intentInput !== undefined ? { intentInput } : {}),
      ...(run.display ? { display: run.display } : {}),
      ...(launchOrigin ? { launchOrigin } : {}),
      ...(run.requestedConfiguration ? { requestedConfiguration: run.requestedConfiguration } : {}),
      ...(run.resolvedSelection ? { resolvedSelection: run.resolvedSelection } : {}),
      permissionMode: run.permissionMode,
      retentionPolicy: run.retentionPolicy,
      runClass: run.runClass,
      ioMode: run.ioMode,
      ...(run.promoted ? { promoted: true } : {}),
    },
    id: run.intent === 'side_question' ? run.callId : randomUUID(),
  };
}

/** The hidden sidechain retains the recall reference on its existing answer rows. */
export function projectSideQuestionTranscriptMeta(run: ExecutionRunState | undefined) {
  if (run?.intent !== 'side_question' || !run.requesterWorkAttributionV1) return undefined;
  return {
    [SIDE_QUESTION_TRANSCRIPT_META_KEY]: {
      runId: run.runId,
      askerAccountId: run.requesterWorkAttributionV1.accountId,
      startedAtMs: run.startedAtMs,
      question: redactTranscriptSecrets(run.instructions),
    } satisfies SideQuestionTranscriptRefV1,
  };
}

/** The result of a Run read from its retained state. The durable row id deduplicates a single observation. */
export function buildRetainedExecutionRunTranscriptResult(run: ExecutionRunState): ACPMessageData {
  return {
    type: 'tool-result',
    callId: run.callId,
    id: run.callId,
    output: run.latestToolResult ?? run.summary ?? '',
    ...(run.status === 'failed' ? { isError: true } : {}),
  };
}
