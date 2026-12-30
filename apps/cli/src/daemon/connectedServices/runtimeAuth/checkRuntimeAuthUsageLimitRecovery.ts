import type { RuntimeAuthRecoverySchedulerLike } from './RuntimeAuthRecoveryScheduler';

export async function checkRuntimeAuthUsageLimitRecovery(input: Readonly<{
  scheduler: Pick<RuntimeAuthRecoverySchedulerLike, 'readForSession' | 'wake'> | null;
  sessionId: string;
  attemptId: string;
  resumePromptMode?: 'standard' | 'off' | 'custom';
  waitAgain?: boolean;
  /** A runner holding this input can release it when its continuation reaches Pending. */
  reportResumeWhenInputAdmitted?: true;
}>): Promise<unknown> {
  const scheduler = input.scheduler;
  const current = scheduler?.readForSession(input.sessionId).find(intent => intent.attemptId === input.attemptId);
  if (!scheduler || !current) return { ok: false, errorCode: 'session_usage_limit_recovery_control_inactive' };
  const result = await scheduler.wake({
    sessionId: input.sessionId, attemptId: input.attemptId, reason: 'resume',
    ...(input.resumePromptMode !== undefined ? { resumePromptMode: input.resumePromptMode } : {}),
    ...(input.waitAgain ? { waitAgain: true } : {}),
  });
  if ('multiProviderPoolRecoveryV1' in result) return result;
  const settled = scheduler.readForSession(input.sessionId).find(intent => intent.attemptId === input.attemptId);
  if (settled?.status === 'recovered' || (input.reportResumeWhenInputAdmitted && settled?.status === 'resumed_awaiting_proof'
    && settled.inputContinuations?.at(-1)?.localId)) {
    return { ok: true, status: 'resumed' };
  }
  if ('errorCode' in result) {
    return { ok: false, errorCode: result.errorCode, ...('uxDiagnostic' in result ? { uxDiagnostic: result.uxDiagnostic } : {}) };
  }
  if (result.status === 'waiting' && settled
    && (settled.status === 'waiting' || settled.status === 'checking' || settled.status === 'resumed_awaiting_proof')) {
    return { ok: true, status: 'waiting' };
  }
  return { ok: false, errorCode: 'session_usage_limit_recovery_control_inactive' };
}
