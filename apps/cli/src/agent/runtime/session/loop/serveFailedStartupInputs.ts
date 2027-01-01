import type { PermissionModeQueuedPrompt, PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { normalizePermissionModeQueuedPromptLocalIds } from '@/agent/runtime/permissions/queuedPrompt';
import type { SessionProviderInputConsumer } from '@/agent/runtime/session/input/_types';
import type { HostProviderInputOutcomeEvidence } from '@happier-dev/agent-session-host/providerInputOutcome';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** `held`: messages wait, but the Home hands none out until the person acts on the first. */
export type FailedStartupInputs = 'refused' | 'none' | 'held';
export type FailedStartupInputDiagnostic = Readonly<{
    code: string;
    severity: 'error';
    details?: Pick<SessionRuntimeIssueV1, 'source' | 'failureCause'>;
}>;

/** Keep the host's existing custody available when native startup preceded input. */
export async function serveFailedStartupInputs(params: Readonly<{
    consumer: SessionProviderInputConsumer<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
    signal: AbortSignal;
    diagnostic: FailedStartupInputDiagnostic;
    observe: (outcome: HostProviderInputOutcomeEvidence) => void;
    retireAfterInput: boolean;
    retryable: boolean;
    reportBeforeWaiting?: () => Promise<void>;
    beforeRefuseInput?: (inputIds: readonly string[]) => Promise<void>;
    /** Whether messages stand behind one that only the person can send again. */
    readHasHeldMessages: () => Promise<boolean>;
}>): Promise<FailedStartupInputs> {
    while (!params.signal.aborted) {
        // A launch refusal can be returned before the caller admits its original.
        // Do not keep a publisher alive waiting for input that will never arrive.
        // Unknown Pending retains custody; the input owner decides emptiness.
        if (params.retireAfterInput) {
            const { input } = await params.consumer.readLiveWork();
            if (input !== 'active') await params.reportBeforeWaiting?.();
            // Held messages keep nothing busy. End here, so that Send now starts the Agent anew.
            if (input === 'settled') return await params.readHasHeldMessages() ? 'held' : 'none';
            if (input === 'active' && (await params.consumer.drainPending({
                reason: 'failed-startup', abortSignal: params.signal,
            })).stoppedReason === 'no_pending') return 'held';
        }
        const batch = await params.consumer.waitForNextInput({ abortSignal: params.signal,
            beforeWaitingForInput: params.reportBeforeWaiting,
        });
        if (!batch) return 'none';
        if (batch.message.hostContextOnly) {
            params.consumer.deferContextOnlyInput(batch);
            params.consumer.releaseInputBatch();
            continue;
        }
        const inputIds = normalizePermissionModeQueuedPromptLocalIds(batch.message);
        await params.beforeRefuseInput?.(inputIds);
        for (const localInputId of inputIds) {
            params.observe({ type: 'input-rejected', localInputId,
                userMessageSeq: batch.message.userMessageSeq ?? null,
                ...(batch.message.userMessageSeqs ? { userMessageSeqs: batch.message.userMessageSeqs } : {}),
                diagnostic: params.diagnostic, retryable: params.retryable });
        }
        params.consumer.releaseInputBatch();
        // The host lifecycle owns retirement independently of refusal retryability.
        if (params.retireAfterInput) return 'refused';
    }
    return 'none';
}
