import { expect, it, vi } from 'vitest';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { SessionUsageLimitRecoveryV1Schema } from '../state/valueSchemas/usageLimitRecovery.js';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from './sessionMetadataSchemasV1.js';

const recovery = {
  v: 1, status: 'waiting', resumePromptMode: 'custom', issueFingerprint: 'usage-limit:claude:turn-1:1000:9000',
  armedAtMs: 1_000, resetAtMs: 9_000, nextCheckAtMs: 9_500, attemptCount: 2, maxAttempts: 5,
  runtimeAuthRecoveryAttemptId: 'runtime-auth-report:attempt-1', lastProbeError: 'private@example.test is limited',
  selectedAuth: { kind: 'group', serviceId: 'claude-subscription', groupId: 'private-group', profileId: 'private-profile' },
} as const;
const shared = {
  status: 'waiting', issueFingerprint: recovery.issueFingerprint, armedAtMs: 1_000,
  runtimeAuthRecoveryAttemptId: recovery.runtimeAuthRecoveryAttemptId, resetAtMs: 9_000, nextCheckAtMs: 9_500,
  attemptCount: 2,
};

it('tells every reader of the Session that it waits and until when, and nothing about the account', () => {
  const metadata = { sessionUsageLimitRecoveryV1: recovery };
  // Exact: neither the account, its pool, the check's error nor the resume choice crosses.
  expect(projectSessionSharedMetadataV1({ metadata })).toEqual({ v: 1, usageLimitWaitV1: shared });
  expect(createSessionOwnerMetadataV1({ metadata })).toMatchObject({ ok: true });
});

it.each(['exhausted', 'cancelled'] as const)('stops saying that it waits once the wait is %s', status => {
  expect(projectSessionSharedMetadataV1({
    metadata: { sessionUsageLimitRecoveryV1: { ...recovery, status }, usageLimitWaitV1: shared },
  })).toEqual({ v: 1 });
});

it('keeps the wait when a writer without the owner part changes something else', () => {
  expect(projectSessionSharedMetadataV1({ metadata: { v: 1, usageLimitWaitV1: shared } })).toEqual({ v: 1, usageLimitWaitV1: shared });
});

it('does not share a retry whose id, written before an update, still names the account or its pool', () => {
  const issueFingerprint = 'temporary-throttle:claude-subscription:private-group:private-profile:origin:turn-1';
  const admission = vi.spyOn(createStoredReadSchema(SessionUsageLimitRecoveryV1Schema)._zod, 'run');
  try {
    expect(projectSessionSharedMetadataV1({ metadata: { sessionUsageLimitRecoveryV1: { ...recovery, issueFingerprint } } })).toEqual({ v: 1 });
    expect(admission).toHaveBeenCalledTimes(1);
  } finally {
    admission.mockRestore();
  }
});
