import type {
  TerminalInjectionDuplicateRisk,
  TerminalInjectionFailurePhase,
  TerminalPromptInput,
} from '@happier-dev/agents';
import type { AgentTerminalPromptSubmitVerificationPolicyV1 } from '@happier-dev/plugin-sdk/agents/runtime';

const DEFAULT_POST_SUBMIT_SETTLE_MS = 50;
const DEFAULT_PRE_SUBMIT_POLL_MS = 250;

export type TerminalPromptSubmitVerificationPolicy = AgentTerminalPromptSubmitVerificationPolicyV1;

export type TerminalPromptSubmitCommandResult = 'success' | 'timeout' | 'failed';

type TerminalPromptStagingOperationInput = Readonly<{ remainingTimeoutMs?: number | undefined }>;
type TerminalPromptStageWriter = (input: TerminalPromptStagingOperationInput) => Promise<TerminalPromptSubmitCommandResult | void>;

export type TerminalPromptSubmissionResult =
  | Readonly<{ success: true }>
  | Readonly<{
    success: false;
    reason: 'verification_failed' | 'submit_failed' | 'timeout';
    phase: 'after_write_before_enter' | 'after_enter_unknown';
    duplicateRisk: 'possible' | 'likely';
    submitMayHaveReachedPane: boolean;
  }>;

export type TerminalPromptSubmissionFailureReason = Extract<TerminalPromptSubmissionResult, { success: false }>['reason'];

/**
 * The one rule every terminal host uses for a failed prompt submission. Nothing here is ever
 * resent: every runner failure carries `duplicateRisk` other than 'none', and after Enter the
 * Session waits for the provider's own evidence. `recoverable` only says whether the Session keeps
 * the prompt in custody (an Enter that may have reached the Agent, or a prompt still staged) or
 * ends it (`submit_failed`: the host refused Enter or exited, so no acceptance can follow).
 * `write_failed` (a host's own staging write failed before Enter) keeps custody like any pre-Enter failure.
 */
export function resolveTerminalPromptSubmissionFailure<
  Failure extends Readonly<{
    reason: TerminalPromptSubmissionFailureReason | 'write_failed';
    phase: TerminalInjectionFailurePhase;
    duplicateRisk: TerminalInjectionDuplicateRisk;
  }>,
>(failure: Failure): Readonly<{
  reason: Failure['reason'];
  phase: Failure['phase'];
  duplicateRisk: Failure['duplicateRisk'];
  recoverable: boolean;
}> {
  return {
    reason: failure.reason,
    phase: failure.phase,
    duplicateRisk: failure.duplicateRisk,
    recoverable: failure.reason !== 'submit_failed',
  };
}

function defaultWait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function normalizeSubmitResult(result: TerminalPromptSubmitCommandResult | void): TerminalPromptSubmitCommandResult {
  return result ?? 'success';
}

export async function runTerminalPromptSubmission(params: Readonly<{
  promptText: string;
  imageStaging?: Readonly<{
    pasteImages: TerminalPromptStageWriter;
    verifyImages: (input: TerminalPromptStagingOperationInput) => Promise<boolean>;
    pasteText?: TerminalPromptStageWriter;
  }>;
  verifyStagedBeforeSubmit?: ((params: Readonly<{ promptText: string; remainingTimeoutMs?: number | undefined }>) => Promise<boolean>) | undefined;
  submitEnter: (params: Readonly<{ remainingTimeoutMs?: number | undefined }>) => Promise<TerminalPromptSubmitCommandResult | void>;
  verifyAfterSubmit?: ((params: Readonly<{ promptText: string; remainingTimeoutMs?: number | undefined }>) => Promise<boolean>) | undefined;
  remainingTimeoutMs?: (() => number | undefined) | undefined;
  signal?: AbortSignal | undefined;
  resolveDeliveryState?: TerminalPromptInput['resolveDeliveryState'];
  wait?: ((delayMs: number) => Promise<void>) | undefined;
  stagingPollIntervalMs?: number | undefined;
  postSubmitSettleMs?: number | undefined;
}>): Promise<TerminalPromptSubmissionResult> {
  let stagingWasProvenAtDeadline = false;
  const remainingOperationTimeoutMs = (): number | undefined => (
    params.signal || stagingWasProvenAtDeadline ? undefined : params.remainingTimeoutMs?.()
  );
  let submitMayHaveReachedPane = false;
  const settledResult = (waitingForStagedPaste = false): TerminalPromptSubmissionResult | null => {
    const deliveryState = params.resolveDeliveryState?.();
    if (deliveryState === 'accepted') return { success: true };
    // Archive forbids a new Enter, while a submitted prompt can still have acceptance evidence.
    // Neither archive nor retirement takes unread bytes out of the terminal.
    const retired = deliveryState === 'retired' || (deliveryState === 'archived' && !submitMayHaveReachedPane);
    if (!params.signal?.aborted && (!retired || (waitingForStagedPaste && params.signal))) return null;
    return {
      success: false,
      reason: 'verification_failed',
      phase: submitMayHaveReachedPane ? 'after_enter_unknown' : 'after_write_before_enter',
      duplicateRisk: 'possible',
      submitMayHaveReachedPane,
    };
  };
  // The session owns provider readiness. A successful write can sit in the provider's input
  // queue while its event loop is busy; the write-command budget cannot decide its outcome.
  // Callers without a session lifetime retain their explicitly bounded operation contract.
  const submitOnce = async (): Promise<TerminalPromptSubmitCommandResult> => normalizeSubmitResult(await params.submitEnter({
    remainingTimeoutMs: remainingOperationTimeoutMs(),
  }));
  const postSubmitSettleMs = Math.max(
    0,
    Math.trunc(params.postSubmitSettleMs ?? DEFAULT_POST_SUBMIT_SETTLE_MS),
  );
  const waitForPostSubmitSettle = async (): Promise<void> => {
    if (postSubmitSettleMs <= 0) return;
    await (params.wait ?? defaultWait)(postSubmitSettleMs);
  };

  const waitForStaging = async (
    verify: NonNullable<typeof params.verifyStagedBeforeSubmit>,
  ): Promise<TerminalPromptSubmissionResult | null> => {
    const stagingPollIntervalMs = Math.max(
      1,
      Math.trunc(params.stagingPollIntervalMs ?? DEFAULT_PRE_SUBMIT_POLL_MS),
    );
    while (true) {
      const settled = settledResult(true);
      if (settled) return settled;
      const remainingTimeoutMs = remainingOperationTimeoutMs();
      try {
        if (await verify({
          promptText: params.promptText,
          remainingTimeoutMs: remainingTimeoutMs === 0 ? undefined : remainingTimeoutMs,
        })) {
          // Staging and Enter are separate terminal operations. If the exact prompt became
          // observable at the boundary, let the adapter apply its normal bounded Enter/capture
          // timeout instead of passing an already exhausted staging budget.
          stagingWasProvenAtDeadline = remainingTimeoutMs === 0;
          return null;
        }
      } catch {
        const settled = settledResult();
        if (settled) return settled;
        return {
          success: false,
          reason: 'verification_failed',
          phase: 'after_write_before_enter',
          duplicateRisk: 'possible',
          submitMayHaveReachedPane: false,
        };
      }
      const settledAfterCapture = settledResult(true);
      if (settledAfterCapture) return settledAfterCapture;
      if (remainingTimeoutMs === 0) {
        return {
          success: false,
          reason: 'timeout',
          phase: 'after_write_before_enter',
          duplicateRisk: 'possible',
          submitMayHaveReachedPane: false,
        };
      }
      if (remainingTimeoutMs === undefined && !params.signal) {
        return {
          success: false,
          reason: 'verification_failed',
          phase: 'after_write_before_enter',
          duplicateRisk: 'possible',
          submitMayHaveReachedPane: false,
        };
      }
      await (params.wait ?? defaultWait)(Math.min(stagingPollIntervalMs, remainingTimeoutMs ?? stagingPollIntervalMs));
    }
  };

  const writeStage = async (write: TerminalPromptStageWriter): Promise<TerminalPromptSubmissionResult | null> => {
    const settled = settledResult();
    if (settled) return settled;
    let status: TerminalPromptSubmitCommandResult;
    const remainingTimeoutMs = remainingOperationTimeoutMs();
    try {
      status = remainingTimeoutMs === 0 ? 'timeout' : normalizeSubmitResult(await write({ remainingTimeoutMs }));
    } catch {
      status = 'failed';
    }
    if (status === 'success') return null;
    return settledResult() ?? {
      success: false,
      reason: status === 'timeout' ? 'timeout' : 'verification_failed',
      phase: 'after_write_before_enter',
      duplicateRisk: 'possible',
      submitMayHaveReachedPane: false,
    };
  };

  if (params.imageStaging) {
    const imageWrite = await writeStage(params.imageStaging.pasteImages);
    if (imageWrite) return imageWrite;
    const imageReceipt = await waitForStaging(params.imageStaging.verifyImages);
    if (imageReceipt) return imageReceipt;
    if (params.imageStaging.pasteText) {
      const textWrite = await writeStage(params.imageStaging.pasteText);
      if (textWrite) return textWrite;
    }
  }
  if (params.verifyStagedBeforeSubmit) {
    const staged = await waitForStaging(params.verifyStagedBeforeSubmit);
    if (staged) return staged;
  }

  const verifyStillPending = async (): Promise<boolean | null> => {
    try {
      return await params.verifyAfterSubmit?.({
        promptText: params.promptText,
        remainingTimeoutMs: remainingOperationTimeoutMs(),
      }) ?? false;
    } catch {
      return null;
    }
  };

  const verifyStableAbsence = async (): Promise<'cleared' | 'pending' | 'failed'> => {
    const first = await verifyStillPending();
    if (first === null) return 'failed';
    if (first) return 'pending';
    await waitForPostSubmitSettle();
    const confirmation = await verifyStillPending();
    if (confirmation === null) return 'failed';
    return confirmation ? 'pending' : 'cleared';
  };

  const settledBeforeEnter = settledResult();
  if (settledBeforeEnter) return settledBeforeEnter;
  const submitted = await submitOnce();
  submitMayHaveReachedPane = submitted !== 'failed';
  if (submitted === 'timeout') {
    return {
      success: false,
      reason: 'timeout',
      phase: 'after_enter_unknown',
      duplicateRisk: 'likely',
      submitMayHaveReachedPane: true,
    };
  }
  if (submitted === 'failed') {
    return {
      success: false,
      reason: 'submit_failed',
      phase: 'after_enter_unknown',
      duplicateRisk: 'possible',
      submitMayHaveReachedPane: false,
    };
  }

  if (!params.verifyAfterSubmit) {
    return { success: true };
  }

  await waitForPostSubmitSettle();
  while (true) {
    const settled = settledResult();
    if (settled) return settled;
    const verification = await verifyStableAbsence();
    const settledAfterCapture = settledResult();
    if (settledAfterCapture) return settledAfterCapture;
    if (verification === 'failed') {
      return {
        success: false,
        reason: 'verification_failed',
        phase: 'after_enter_unknown',
        duplicateRisk: 'likely',
        submitMayHaveReachedPane: true,
      };
    }
    if (verification === 'cleared') return { success: true };

    // The screen can lag behind provider acceptance. Re-observe under the caller's
    // session lifetime (or its explicit operation budget); another Enter based on a stale draft is not
    // evidence-backed and can act on a different composer by the time it arrives.
    const remainingTimeoutMs = remainingOperationTimeoutMs();
    if ((remainingTimeoutMs === undefined && !params.signal) || remainingTimeoutMs === 0) {
      return {
        success: false,
        reason: 'verification_failed',
        phase: 'after_enter_unknown',
        duplicateRisk: 'possible',
        submitMayHaveReachedPane: true,
      };
    }
    await (params.wait ?? defaultWait)(Math.min(
      DEFAULT_PRE_SUBMIT_POLL_MS,
      remainingTimeoutMs ?? DEFAULT_PRE_SUBMIT_POLL_MS,
    ));
  }
}
