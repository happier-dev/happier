import type { ApprovalAutomaticChecksV1 } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';

type ApprovalAutomaticChecksDecision =
  | Readonly<{ kind: 'consent'; automationId: string; triggerId: ApprovalAutomaticChecksV1['consents'][number]['triggerId'] }>
  | Readonly<{ kind: 'checking' }>
  | Readonly<{ kind: 'override' }>
  | null;

/**
 * The one question a request asks right now. An answer given here holds for that question alone: Approve starts the
 * before checks, and a failed one asks again.
 */
export function readApprovalQuestionKey(artifactId: string, checks: Parameters<typeof readApprovalAutomaticChecksDecision>[0]): string {
  return `${artifactId}:${readApprovalAutomaticChecksDecision(checks)?.kind ?? 'action'}`;
}

/** The decision offered while the approval owner's recorded before checks hold an Action. */
export function readApprovalAutomaticChecksDecision(
  checks: (Pick<ApprovalAutomaticChecksV1, 'consents' | 'humanApprovalRequired'> & {
    phase: ApprovalAutomaticChecksV1['phase'] | null;
  }) | null | undefined,
): ApprovalAutomaticChecksDecision {
  if (checks?.phase === 'consent') {
    const pending = checks.consents.find(consent => consent.decision === 'pending');
    if (pending) return { kind: 'consent', automationId: pending.automationId, triggerId: pending.triggerId };
    return checks.humanApprovalRequired ? null : { kind: 'checking' };
  }
  if (checks?.phase === 'checking') return { kind: 'checking' };
  if (checks?.phase === 'override') return { kind: 'override' };
  return null;
}
