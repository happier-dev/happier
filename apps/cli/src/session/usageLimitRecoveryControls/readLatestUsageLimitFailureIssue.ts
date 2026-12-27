import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import {
  buildUsageLimitIssueFingerprint,
  isSessionUsageLimitRecoveryForIssue,
  readSessionUsageLimitRecoveryFromMetadata,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { resolveUsageLimitRecoverySelectedAuthFromIssue } from './usageLimitRecoverySelectedAuth';

export function readLatestUsageLimitFailureIssue(rawSession: Readonly<{
  latestTurnStatus?: unknown;
  lastRuntimeIssue?: unknown;
}>): SessionRuntimeIssueV1 | null {
  if (rawSession.latestTurnStatus != null && rawSession.latestTurnStatus !== 'failed') return null;
  const parsed = SessionRuntimeIssueV1Schema.safeParse(rawSession.lastRuntimeIssue);
  return parsed.success && parsed.data.source === 'usage_limit' && parsed.data.usageLimit
    ? parsed.data : null;
}

export function readUsageLimitWaitIssueMismatch(issue: SessionRuntimeIssueV1 | null, fingerprint?: string) {
  const issueFingerprint = fingerprint?.trim();
  return issueFingerprint && (!issue || !isSessionUsageLimitRecoveryForIssue(issue, { issueFingerprint }))
    ? { ok: false, errorCode: 'session_usage_limit_recovery_control_issue_mismatch' } as const
    : null;
}

export function admitNativeUsageLimitResetCreditIssue(input: Readonly<{
  issue: SessionRuntimeIssueV1 | null;
  issueFingerprint?: string;
  metadata: Readonly<{ connectedServices?: unknown }> | null;
}>): Readonly<{ ok: true; issueFingerprint: string }> | Readonly<{
  ok: false;
  errorCode: 'usage_limit_issue_fingerprint_required' | 'session_usage_limit_recovery_control_issue_mismatch';
}> {
  if (!input.issueFingerprint) return { ok: false, errorCode: 'usage_limit_issue_fingerprint_required' };
  const { issue } = input;
  if (!issue || buildUsageLimitIssueFingerprint(issue) !== input.issueFingerprint) {
    return { ok: false, errorCode: 'session_usage_limit_recovery_control_issue_mismatch' };
  }
  const recovery = readSessionUsageLimitRecoveryFromMetadata(input.metadata);
  const selectedAuth = resolveUsageLimitRecoverySelectedAuthFromIssue({
    issue, connectedServices: input.metadata?.connectedServices ?? null,
  });
  if ((selectedAuth && selectedAuth.kind !== 'native')
    || (recovery && isSessionUsageLimitRecoveryForIssue(issue, recovery) && recovery.selectedAuth.kind !== 'native')) {
    return { ok: false, errorCode: 'session_usage_limit_recovery_control_issue_mismatch' };
  }
  return { ok: true, issueFingerprint: input.issueFingerprint };
}
