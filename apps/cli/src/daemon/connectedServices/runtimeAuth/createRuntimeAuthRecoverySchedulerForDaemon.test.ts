import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';

import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import { createRuntimeAuthRecoverySchedulerForDaemon } from './createRuntimeAuthRecoverySchedulerForDaemon';
import { buildRuntimeAuthRecoveryKey } from './runtimeAuthRecoveryKey';
import type { ConnectedServiceRuntimeFailureClassification } from './types';

const classification: ConnectedServiceRuntimeFailureClassification = {
  kind: 'usage_limit',
  serviceId: 'happier.agent.codex/openai-codex',
  profileId: 'primary',
  groupId: 'team',
  resetsAtMs: null,
  planType: null,
  rateLimits: null,
  source: 'structured_provider_error',
};

const predecessorRecoveryKey =
  'runtime-auth:v1:WyJzZXNzaW9uLXByZWRlY2Vzc29yIiwib3BlbmFpLWNvZGV4IixudWxsLCJ0ZWFtIl0';
const currentRecoveryKey = buildRuntimeAuthRecoveryKey({
  sessionId: 'session-predecessor',
  serviceId: classification.serviceId,
  profileId: 'primary',
  groupId: 'team',
  failingAccessTokenFingerprint: 'sha256:abcdef12',
});
const predecessorCredentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
const predecessorAttemptId = 'runtime-auth-attempt:predecessor';

function buildPredecessorRecoveryKey(input: Readonly<{
  sessionId: string;
  serviceId: string;
  profileId: string | null;
  groupId: string | null;
}>): string {
  return `runtime-auth:v1:${Buffer.from(JSON.stringify([
    input.sessionId,
    input.serviceId,
    input.groupId ? null : input.profileId,
    input.groupId,
  ]), 'utf8').toString('base64url')}`;
}

// Exact V2 intent shape and four-part key introduced at
// 6e6ecb42e7f9ab8607b5710547563bbc9c232728 and revalidated against the moving
// predecessor 0f39da362c026525cbce7e3ff82e5aa5a1d8c47e's current on-disk
// RuntimeAuthRecoveryScheduler and recoveryKey/runtimeAuthRecoveryKey producers.
function predecessorV2Intent(overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
  return {
    v: 2,
    attemptId: predecessorAttemptId,
    lastSettledTransition: 'scheduled',
    pendingVisibleEvents: [{
      attemptId: predecessorAttemptId,
      transition: 'scheduled',
      transcriptEvent: {
        type: 'connected-service-runtime-auth-recovery',
        status: 'retry_scheduled',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'team',
        nextRetryAtMs: 2_000,
        terminal: false,
        diagnostic: {
          code: 'recovery_retry_scheduled',
          failurePhase: 'runtime_auth_recovery',
          source: 'runtime_auth_recovery',
          serviceId: 'openai-codex',
          profileId: 'primary',
          groupId: 'team',
          retryable: true,
          suggestedActions: ['retry', 'open_connected_accounts'],
          diagnostics: {
            runtimeFailureKind: 'usage_limit',
            classificationSource: 'structured_provider_error',
            reason: 'handler_transient_failure',
            nextRetryAtMs: 2_000,
          },
        },
      },
    }],
    sessionId: 'session-predecessor',
    serviceId: 'openai-codex',
    profileId: 'primary',
    groupId: 'team',
    resumePromptMode: 'standard',
    status: 'waiting',
    armedAtMs: 1_000,
    nextRetryAtMs: 2_000,
    attemptCount: 0,
    maxAttempts: 5,
    switchesThisTurn: 0,
    classification: {
      ...classification,
      serviceId: 'openai-codex',
      credentialRevision: predecessorCredentialRevision,
      groupGeneration: 7,
      failingAccessTokenFingerprint: 'sha256:abcdef12',
    },
    failurePhase: 'handler',
    failureReason: 'handler_transient_failure',
    lastError: 'network',
    lastErrorClassification: { kind: 'network', retryable: true },
    pendingTargetProfileId: null,
    pendingTargetGeneration: null,
    terminalAtMs: null,
    terminalReason: null,
    ...overrides,
  };
}

async function seedRuntimeAuthRecoveryFile(
  activeServerDir: string,
  intentsBySessionId: Readonly<Record<string, unknown>>,
  effectClaimsByRecoveryKey?: Readonly<Record<string, string>>,
): Promise<string> {
  const filePath = join(activeServerDir, 'connected-services', 'runtime-auth-recovery.json');
  await mkdir(join(activeServerDir, 'connected-services'), { recursive: true });
  await writeFile(filePath, `${JSON.stringify({
    v: 1,
    intentsBySessionId,
    ...(effectClaimsByRecoveryKey ? { effectClaimsByRecoveryKey } : {}),
  })}\n`, 'utf8');
  return filePath;
}

describe('createRuntimeAuthRecoverySchedulerForDaemon', () => {
  it.each([-500, 50])('re-arms a persisted deadline offset %s asynchronously after passive construction', async (offset) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-rearm-'));
    const deadline = Date.now() + offset;
    const recovered: string[] = [];
    let resolveRecovery!: () => void;
    const recovery = new Promise<void>(resolve => { resolveRecovery = resolve; });
    await seedRuntimeAuthRecoveryFile(activeServerDir, {
      [predecessorRecoveryKey]: predecessorV2Intent({ nextRetryAtMs: deadline }),
    });
    const scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
      activeServerDir, nowMs: () => Date.now(), jitterMs: () => 0,
      recover: async ({ sessionId }) => { recovered.push(sessionId); resolveRecovery(); return { status: 'session_not_found' }; },
    });
    try {
      expect(recovered).toEqual([]);
      scheduler.hydrate();
      expect(recovered).toEqual([]);
      await recovery;
      await scheduler.wake({ sessionId: 'session-predecessor', reason: 'timer' });
      expect(recovered).toEqual(['session-predecessor']);
    } finally {
      scheduler.dispose();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });
  it('retains predecessor pending event custody with retired fields and normalizes its service identity', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-retired-event-'));
    const identity = { sessionId: 'session-retained-event', serviceId: 'openai-codex', profileId: 'primary', groupId: 'team' };
    const { serviceId } = identity;
    const key = buildPredecessorRecoveryKey(identity);
    const invalidIdentity = { ...identity, sessionId: 'session-mismatched-event' };
    const invalidKey = buildPredecessorRecoveryKey(invalidIdentity);
    const stored = predecessorV2Intent({ ...identity, classification: { ...classification, serviceId },
      pendingVisibleEvents: [{ attemptId: predecessorAttemptId, transition: 'scheduled', transcriptEvent: {
        type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled',
        serviceId, profileId: 'primary', groupId: 'team',
        nextRetryAtMs: 2_000, terminal: false, retiredEventField: true,
        diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery',
          source: 'runtime_auth_recovery', serviceId, profileId: 'primary', groupId: 'team', retryable: true,
          suggestedActions: ['retry'], retiredDiagnosticField: true },
      } }],
    });
    let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | undefined;
    try {
      await seedRuntimeAuthRecoveryFile(activeServerDir, { [key]: stored,
        [invalidKey]: predecessorV2Intent({ ...invalidIdentity, classification: { ...classification, serviceId },
          pendingVisibleEvents: [{ attemptId: predecessorAttemptId, transition: 'scheduled', transcriptEvent: {
            type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled',
            serviceId, profileId: 'another-account', groupId: 'team', nextRetryAtMs: 2_000,
            terminal: false, retiredEventField: true,
          } }],
        }),
      });
      scheduler = createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir, nowMs: () => -60_000,
        recover: async () => { throw new Error('Retained event delivery must not attempt recovery'); } });
      expect(scheduler.readForSession(identity.sessionId)).toHaveLength(1);
      expect(scheduler.readForSession(invalidIdentity.sessionId)).toEqual([]);
      const delivered: unknown[] = [];
      await expect(scheduler.drainPendingVisibleEvents(async delivery => { delivered.push(delivery.transcriptEvent); }))
        .resolves.toBe(1);
      expect(delivered[0]).toMatchObject({ type: 'connected-service-runtime-auth-recovery', serviceId: classification.serviceId });
      expect(delivered[0]).not.toHaveProperty('retiredEventField');
      expect(delivered[0]).not.toHaveProperty('diagnostic.retiredDiagnosticField');
    } finally {
      scheduler?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('passively upgrades the exact predecessor V2/key vector and preserves pending event custody', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-predecessor-'));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    try {
      const filePath = await seedRuntimeAuthRecoveryFile(activeServerDir, {
        [predecessorRecoveryKey]: predecessorV2Intent(),
        'runtime-auth:v1:WyJzZXNzLXJ1bnRpbWUtcHJlZGVjZXNzb3IiLCJvcGVuYWktY29kZXgiLG51bGwsImNvZGV4LW1haW4iXQ':
          predecessorV2Intent({
            sessionId: 'sess-runtime-predecessor',
            groupId: 'codex-main',
            classification: {
              ...classification,
              serviceId: 'openai-codex',
              groupId: 'codex-main',
              credentialRevision: predecessorCredentialRevision,
            },
            pendingVisibleEvents: [{
              attemptId: predecessorAttemptId,
              transition: 'scheduled',
              transcriptEvent: {
                type: 'connected-service-runtime-auth-recovery',
                status: 'retry_scheduled',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'codex-main',
                nextRetryAtMs: 2_000,
                terminal: false,
                diagnostic: {
                  code: 'recovery_retry_scheduled',
                  failurePhase: 'runtime_auth_recovery',
                  source: 'runtime_auth_recovery',
                  serviceId: 'openai-codex',
                  profileId: 'primary',
                  groupId: 'codex-main',
                  retryable: true,
                  suggestedActions: ['retry', 'open_connected_accounts'],
                },
              },
            }],
          }),
      });

      const scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => -60_000,
        recover,
      });

      expect(scheduler.readForSession('session-predecessor')).toEqual([
        expect.objectContaining({
          v: 1,
          serviceId: classification.serviceId,
          attemptId: predecessorAttemptId,
          status: 'waiting',
          nextRetryAtMs: 2_000,
          classification: expect.objectContaining({
            serviceId: classification.serviceId,
            expectedCredentialRevision: predecessorCredentialRevision,
            groupGeneration: 7,
            failingAccessTokenFingerprint: 'sha256:abcdef12',
          }),
        }),
      ]);
      expect(scheduler.readForSession('sess-runtime-predecessor')).toHaveLength(1);
      expect(recover).not.toHaveBeenCalled();

      const delivered: string[] = [];
      await expect(scheduler.drainPendingVisibleEvents(async (delivery) => {
        delivered.push(`${delivery.sessionId}:${delivery.attemptId}:${delivery.transition}`);
      })).resolves.toBe(2);
      await expect(scheduler.drainPendingVisibleEvents(async () => {
        throw new Error('ACK did not clear predecessor custody');
      })).resolves.toBe(0);
      expect(delivered).toEqual([
        `session-predecessor:${predecessorAttemptId}:scheduled`,
        `sess-runtime-predecessor:${predecessorAttemptId}:scheduled`,
      ]);
      expect(recover).not.toHaveBeenCalled();

      const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
        intentsBySessionId: Record<string, { pendingVisibleEvents?: unknown }>;
      };
      expect(persisted.intentsBySessionId[currentRecoveryKey]).not.toHaveProperty('pendingVisibleEvents');
      expect(persisted.intentsBySessionId).not.toHaveProperty(predecessorRecoveryKey);
      scheduler.dispose();

      const replacement = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => -59_900,
        recover,
      });
      expect(replacement.readForSession('session-predecessor')).toHaveLength(1);
      expect(replacement.readForSession('sess-runtime-predecessor')).toHaveLength(1);
      await expect(replacement.drainPendingVisibleEvents(async () => {
        throw new Error('ACKed predecessor event was redelivered after replacement');
      })).resolves.toBe(0);
      expect(recover).not.toHaveBeenCalled();
      replacement.dispose();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('adopts predecessor Antigravity custody through the storage mapping without a legacy peer operation', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-predecessor-antigravity-'));
    const identity = {
      sessionId: 'session-predecessor-antigravity',
      serviceId: 'happier.agent.antigravity/antigravity-account',
      profileId: 'primary',
      groupId: 'team',
      failingAccessTokenFingerprint: 'sha256:abcdef12',
    } as const;
    // The moving predecessor's backends/agy/connectedServices/classifyAgyRuntimeQuotaFailure
    // emits this storage-only scalar; it has no member in the legacy peer-operation enum.
    const oldKey = buildPredecessorRecoveryKey({ ...identity, serviceId: 'antigravity' });
    const currentKey = buildRuntimeAuthRecoveryKey(identity);
    let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | undefined;
    try {
      const filePath = await seedRuntimeAuthRecoveryFile(activeServerDir, {
        [oldKey]: predecessorV2Intent({
          sessionId: identity.sessionId,
          serviceId: 'antigravity',
          classification: {
            ...classification,
            serviceId: 'antigravity',
            credentialRevision: predecessorCredentialRevision,
            failingAccessTokenFingerprint: identity.failingAccessTokenFingerprint,
            source: 'stable_provider_message',
          },
          pendingVisibleEvents: [],
        }),
      });
      scheduler = createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir, nowMs: () => 1_500,
        recover: async () => { throw new Error('Cancelling retained recovery must not attempt recovery'); } });
      expect(scheduler.readForSession(identity.sessionId)).toEqual([
        expect.objectContaining({ serviceId: identity.serviceId }),
      ]);

      await expect(scheduler.cancelByKey(identity)).resolves.toMatchObject({ status: 'cancelled' });

      const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
        intentsBySessionId: Record<string, unknown>;
      };
      expect(persisted.intentsBySessionId).not.toHaveProperty(oldKey);
      expect(persisted.intentsBySessionId[currentKey]).toMatchObject({
        v: 1,
        serviceId: identity.serviceId,
        status: 'cancelled',
        classification: { serviceId: identity.serviceId },
      });
    } finally {
      scheduler?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('keeps V1 accepted and fails closed for malformed or future predecessor state', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-compat-filter-'));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    try {
      await seedRuntimeAuthRecoveryFile(activeServerDir, {
        [buildPredecessorRecoveryKey({ ...classification, serviceId: 'openai-codex', sessionId: 'session-future' })]:
          predecessorV2Intent({ v: 3, sessionId: 'session-future' }),
        [buildPredecessorRecoveryKey({ ...classification, serviceId: 'openai-codex', sessionId: 'session-checking' })]:
          predecessorV2Intent({ status: 'checking', sessionId: 'session-checking' }),
        [buildPredecessorRecoveryKey({ ...classification, serviceId: 'openai-codex', sessionId: 'session-malformed-next-retry' })]: predecessorV2Intent({
          sessionId: 'session-malformed-next-retry',
          nextRetryAtMs: '2_000',
        }),
        [buildPredecessorRecoveryKey({ ...classification, serviceId: 'openai-codex', sessionId: 'session-mismatch' })]: predecessorV2Intent({
          sessionId: 'session-mismatch',
          classification: {
            ...classification,
            serviceId: 'anthropic',
            credentialRevision: predecessorCredentialRevision,
          },
        }),
        [buildRuntimeAuthRecoveryKey({ sessionId: 'session-v1', ...classification })]: {
          ...predecessorV2Intent({
            v: 1,
            sessionId: 'session-v1',
            serviceId: classification.serviceId,
            classification: {
              ...classification,
              expectedCredentialRevision: predecessorCredentialRevision,
            },
          }),
          pendingVisibleEvents: [],
        },
      });

      const scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });

      expect(scheduler.readForSession('session-v1')).toHaveLength(1);
      expect(scheduler.readForSession('session-future')).toEqual([]);
      expect(scheduler.readForSession('session-checking')).toEqual([]);
      expect(scheduler.readForSession('session-malformed-next-retry')).toEqual([]);
      expect(scheduler.readForSession('session-mismatch')).toEqual([]);
      expect(recover).not.toHaveBeenCalled();
      scheduler.dispose();
    } finally {
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it.each([
    ['future', 'current'],
    ['future', 'predecessor'],
    ['malformed-v1', 'current'],
    ['mismatched-v1', 'predecessor'],
    ['malformed-v2', 'predecessor'],
  ] as const)(
    'preserves opaque %s custody at the exact %s owner key while unrelated identities remain writable',
    async (recordKind, ownerKeyKind) => {
      const activeServerDir = await mkdtemp(join(
        tmpdir(),
        `happier-runtime-auth-occupied-${recordKind}-${ownerKeyKind}-`,
      ));
      const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
      const futureClassification: ConnectedServiceRuntimeFailureClassification = {
        ...classification,
        failingAccessTokenFingerprint: 'sha256:future-owner',
      };
      const ownerKeyParts = {
        sessionId: 'session-future-owner',
        serviceId: classification.serviceId,
        profileId: 'primary',
        groupId: 'team',
        failingAccessTokenFingerprint: 'sha256:future-owner',
      } as const;
      const currentOwnerKey = buildRuntimeAuthRecoveryKey(ownerKeyParts);
      const predecessorOwnerKey = buildPredecessorRecoveryKey({ ...ownerKeyParts, serviceId: 'openai-codex' });
      const occupiedOwnerKey = ownerKeyKind === 'current' ? currentOwnerKey : predecessorOwnerKey;
      const baseOwnedIntent = predecessorV2Intent({
        v: 1,
        sessionId: ownerKeyParts.sessionId,
        serviceId: classification.serviceId,
        classification: {
          ...futureClassification,
          expectedCredentialRevision: predecessorCredentialRevision,
        },
        pendingVisibleEvents: [],
      });
      const occupiedIntent: Readonly<Record<string, unknown>> = recordKind === 'future'
        ? {
            v: 3,
            opaqueFutureCustody: 'do-not-replace',
            sessionId: ownerKeyParts.sessionId,
          }
        : recordKind === 'malformed-v1'
          ? {
              ...baseOwnedIntent,
              maxAttempts: 'three',
            }
          : recordKind === 'mismatched-v1'
            ? {
                ...baseOwnedIntent,
                sessionId: 'session-different-owner',
              }
            : predecessorV2Intent({
                sessionId: ownerKeyParts.sessionId,
                classification: {
                  ...futureClassification,
                  credentialRevision: predecessorCredentialRevision,
                },
                nextRetryAtMs: '2_000',
              });
      const unrelatedFutureIntent = {
        v: 3,
        opaqueFutureCustody: 'unrelated',
      } as const;
      let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | null = null;

      try {
        const filePath = await seedRuntimeAuthRecoveryFile(
          activeServerDir,
          {
            [occupiedOwnerKey]: occupiedIntent,
            'opaque-unrelated-key': unrelatedFutureIntent,
          },
          { [occupiedOwnerKey]: 'future-effect-owner' },
        );
        scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
          activeServerDir,
          nowMs: () => 1_500,
          recover,
        });

        expect(scheduler.readForSession(ownerKeyParts.sessionId)).toEqual([]);
        await expect(scheduler.beginClassifiedFailure({
          reportId: `runtime-auth-report:future-${ownerKeyKind}`,
          sessionId: ownerKeyParts.sessionId,
          switchesThisTurn: 0,
          classification: futureClassification,
        })).rejects.toMatchObject({
          code: 'runtime_auth_recovery_owner_occupied_by_unsupported_version',
        });

        const unrelatedClassification: ConnectedServiceRuntimeFailureClassification = {
          ...classification,
          groupId: 'other-team',
        };
        await expect(scheduler.beginClassifiedFailure({
          reportId: `runtime-auth-report:unrelated-${ownerKeyKind}`,
          sessionId: 'session-unrelated-owner',
          switchesThisTurn: 0,
          classification: unrelatedClassification,
        })).resolves.toMatchObject({ status: 'scheduled' });

        const unrelatedOwnerParts = {
          sessionId: 'session-unrelated-owner',
          serviceId: classification.serviceId,
          profileId: 'primary',
          groupId: 'other-team',
        } as const;
        const unrelatedCurrentKey = buildRuntimeAuthRecoveryKey(unrelatedOwnerParts);
        const unrelatedPredecessorKey = buildPredecessorRecoveryKey({ ...unrelatedOwnerParts, serviceId: 'openai-codex' });
        const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
          intentsBySessionId: Record<string, unknown>;
          effectClaimsByRecoveryKey?: Record<string, string>;
        };
        expect(persisted.intentsBySessionId[occupiedOwnerKey]).toEqual(occupiedIntent);
        expect(persisted.effectClaimsByRecoveryKey?.[occupiedOwnerKey]).toBe('future-effect-owner');
        expect(persisted.intentsBySessionId['opaque-unrelated-key']).toEqual(unrelatedFutureIntent);
        expect(persisted.intentsBySessionId[unrelatedCurrentKey]).toMatchObject({ v: 1 });
        expect(persisted.intentsBySessionId).not.toHaveProperty(unrelatedPredecessorKey);
        expect(recover).not.toHaveBeenCalled();
      } finally {
        scheduler?.dispose();
        await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
      }
    },
  );

  it('rechecks both physical owners after predecessor hydration before mutating an aliased intent', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-alias-conflict-'));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const ownerClassification: ConnectedServiceRuntimeFailureClassification = {
      ...classification,
      failingAccessTokenFingerprint: 'sha256:abcdef12',
    };
    const currentOwnerKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-predecessor',
      serviceId: classification.serviceId,
      profileId: 'primary',
      groupId: 'team',
      failingAccessTokenFingerprint: 'sha256:abcdef12',
    });
    const opaqueCurrentIntent = {
      v: 3,
      opaqueFutureCustody: 'current-owner',
    } as const;
    let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | null = null;

    try {
      const filePath = await seedRuntimeAuthRecoveryFile(
        activeServerDir,
        {
          [predecessorRecoveryKey]: predecessorV2Intent(),
          [currentOwnerKey]: opaqueCurrentIntent,
        },
        {
          [predecessorRecoveryKey]: 'predecessor-effect-owner',
          [currentOwnerKey]: 'current-effect-owner',
        },
      );
      scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });

      expect(scheduler.readForSession('session-predecessor')).toEqual([]);
      await expect(scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:aliased-owner-conflict',
        sessionId: 'session-predecessor',
        switchesThisTurn: 0,
        classification: ownerClassification,
      })).rejects.toMatchObject({
        code: 'runtime_auth_recovery_owner_occupied_by_unsupported_version',
      });

      const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
        intentsBySessionId: Record<string, unknown>;
        effectClaimsByRecoveryKey?: Record<string, string>;
      };
      expect(persisted.intentsBySessionId[predecessorRecoveryKey]).toEqual(predecessorV2Intent());
      expect(persisted.intentsBySessionId[currentOwnerKey]).toEqual(opaqueCurrentIntent);
      expect(persisted.effectClaimsByRecoveryKey?.[predecessorRecoveryKey]).toBe(
        'predecessor-effect-owner',
      );
      expect(persisted.effectClaimsByRecoveryKey?.[currentOwnerKey]).toBe('current-effect-owner');
      expect(recover).not.toHaveBeenCalled();
    } finally {
      scheduler?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('atomically adopts predecessor state under the canonical current key before mutation', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-owner-interleaving-'));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const currentOwnerKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-predecessor',
      serviceId: classification.serviceId,
      profileId: 'primary',
      groupId: 'team',
      failingAccessTokenFingerprint: 'sha256:abcdef12',
    });
    let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | null = null;
    const currentMutation: {
      value: ReturnType<
        ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon>['beginClassifiedFailure']
      > | null;
    } = { value: null };

    try {
      const filePath = join(
        activeServerDir,
        'connected-services',
        'runtime-auth-recovery.json',
      );
      scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });

      await withJsonOwnerFileLock({
        lockPath: `${filePath}.lock`,
        timeoutMs: 10_000,
        staleAfterMs: 30_000,
        errorCode: 'runtime_auth_recovery_interleaving_lock_timeout',
      }, async () => {
        currentMutation.value = scheduler?.beginClassifiedFailure({
          reportId: 'runtime-auth-report:owner-interleaving',
          sessionId: 'session-predecessor',
          switchesThisTurn: 0,
          classification: {
            ...classification,
            failingAccessTokenFingerprint: 'sha256:abcdef12',
          },
        }) ?? null;

        await seedRuntimeAuthRecoveryFile(
          activeServerDir,
          { [predecessorRecoveryKey]: predecessorV2Intent() },
          { [predecessorRecoveryKey]: 'predecessor-effect-owner' },
        );
      });

      await expect(currentMutation.value).resolves.toMatchObject({ status: 'scheduled' });
      const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
        intentsBySessionId: Record<string, unknown>;
        effectClaimsByRecoveryKey?: Record<string, string>;
      };
      expect(persisted.intentsBySessionId[currentOwnerKey]).toMatchObject({
        v: 1,
        sessionId: 'session-predecessor',
      });
      expect(persisted.intentsBySessionId).not.toHaveProperty(predecessorRecoveryKey);
      expect(persisted.effectClaimsByRecoveryKey).toEqual({
        [currentOwnerKey]: 'predecessor-effect-owner',
      });
      expect(recover).not.toHaveBeenCalled();
    } finally {
      await currentMutation.value?.catch(() => {});
      scheduler?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('keeps current writes on the canonical key even if an unsupported predecessor later writes', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-owner-inverse-'));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const currentOwnerKey = buildRuntimeAuthRecoveryKey({
      sessionId: 'session-predecessor',
      serviceId: classification.serviceId,
      profileId: 'primary',
      groupId: 'team',
      failingAccessTokenFingerprint: 'sha256:abcdef12',
    });
    let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | null = null;

    try {
      const filePath = join(
        activeServerDir,
        'connected-services',
        'runtime-auth-recovery.json',
      );
      scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });

      await expect(scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:owner-inverse',
        sessionId: 'session-predecessor',
        switchesThisTurn: 0,
        classification: {
          ...classification,
          failingAccessTokenFingerprint: 'sha256:abcdef12',
        },
      })).resolves.toMatchObject({ status: 'scheduled' });

      const predecessorWriter = createRecoveryIntentFileStore<unknown>(filePath);
      await predecessorWriter.write(predecessorRecoveryKey, predecessorV2Intent());

      const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
        intentsBySessionId: Record<string, unknown>;
      };
      expect(persisted.intentsBySessionId[currentOwnerKey]).toMatchObject({
        v: 1,
        sessionId: 'session-predecessor',
      });
      expect(persisted.intentsBySessionId).toEqual({
        [currentOwnerKey]: expect.objectContaining({
          v: 1,
          sessionId: 'session-predecessor',
        }),
        [predecessorRecoveryKey]: predecessorV2Intent(),
      });
      expect(recover).not.toHaveBeenCalled();
    } finally {
      scheduler?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('preserves a predecessor record when a competing current recovery exists', async () => {
    const activeServerDir = await mkdtemp(join(
      tmpdir(),
      'happier-runtime-auth-current-fingerprint-owner-',
    ));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const identity = {
      sessionId: 'session-current-fingerprint-owner',
      serviceId: classification.serviceId,
      profileId: 'primary',
      groupId: 'team',
    } as const;
    const fingerprintA = 'sha256:current-fingerprint-a';
    const fingerprintB = 'sha256:current-fingerprint-b';
    const currentOwnerKeyA = buildRuntimeAuthRecoveryKey({
      ...identity,
      failingAccessTokenFingerprint: fingerprintA,
    });
    const currentOwnerKeyB = buildRuntimeAuthRecoveryKey({
      ...identity,
      failingAccessTokenFingerprint: fingerprintB,
    });
    const predecessorOwnerKey = buildPredecessorRecoveryKey({ ...identity, serviceId: 'openai-codex' });
    const currentOwnerIntent = predecessorV2Intent({
      v: 1,
      sessionId: identity.sessionId,
      serviceId: classification.serviceId,
      classification: {
        ...classification,
        expectedCredentialRevision: predecessorCredentialRevision,
        failingAccessTokenFingerprint: fingerprintA,
      },
      pendingVisibleEvents: [],
    });
    const unrelatedOpaqueIntent = {
      v: 3,
      opaqueFutureCustody: 'unrelated-owner',
    } as const;
    let scheduler: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | null = null;

    try {
      const filePath = await seedRuntimeAuthRecoveryFile(
        activeServerDir,
        {
          [currentOwnerKeyA]: currentOwnerIntent,
          [predecessorOwnerKey]: predecessorV2Intent({ sessionId: identity.sessionId }),
          'opaque-unrelated-key': unrelatedOpaqueIntent,
        },
        { [currentOwnerKeyA]: 'current-effect-owner-a' },
      );
      const beforeBytes = await readFile(filePath, 'utf8');
      scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });

      await expect(scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:current-fingerprint-b',
        sessionId: identity.sessionId,
        switchesThisTurn: 0,
        classification: {
          ...classification,
          failingAccessTokenFingerprint: fingerprintB,
        },
      })).rejects.toMatchObject({
        code: 'runtime_auth_recovery_owner_occupied_by_unsupported_version',
      });

      const afterBytes = await readFile(filePath, 'utf8');
      const persisted = JSON.parse(afterBytes) as {
        intentsBySessionId: Record<string, unknown>;
        effectClaimsByRecoveryKey?: Record<string, string>;
      };
      expect(afterBytes).toBe(beforeBytes);
      expect(persisted.intentsBySessionId[currentOwnerKeyA]).toEqual(currentOwnerIntent);
      expect(persisted.effectClaimsByRecoveryKey?.[currentOwnerKeyA]).toBe(
        'current-effect-owner-a',
      );
      expect(persisted.intentsBySessionId['opaque-unrelated-key']).toEqual(unrelatedOpaqueIntent);
      expect(persisted.intentsBySessionId).not.toHaveProperty(currentOwnerKeyB);
      expect(persisted.intentsBySessionId[predecessorOwnerKey]).toEqual(
        predecessorV2Intent({ sessionId: identity.sessionId }),
      );
      expect(recover).not.toHaveBeenCalled();
    } finally {
      scheduler?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it.each(['pending', 'settled'] as const)('handles a later pool recovery while the earlier attempt is %s', async (earlierState) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-pool-recovery-'));
    const sessionId = 'session-pool-recovery';
    const first = { ...classification, failingAccessTokenFingerprint: 'sha256:abcdef12' };
    const second = { ...classification, profileId: 'backup', failingAccessTokenFingerprint: 'sha256:abcdef34' };
    const recover = vi.fn(async () => ({
      status: 'switch_attempted' as const,
      result: { status: 'switched', fromProfileId: 'backup', activeProfileId: 'reserve', generation: 3 },
    }));
    const scheduler = createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir, nowMs: () => 1_500, recover });

    try {
      const earlier = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:pool-credential-a', sessionId, classification: first,
      });
      expect(earlier).toMatchObject({ status: 'scheduled', attemptId: 'runtime-auth-attempt:pool-credential-a' });
      const earlierKey = { ...first, sessionId, expectedAttemptId: earlier.attemptId };
      await expect(scheduler.markAwaitingProviderOutcomeProofByKey({
        ...earlierKey,
        result: { status: 'switched', fromProfileId: 'primary', activeProfileId: 'backup', generation: 2 },
      })).resolves.toMatchObject({
        attemptId: earlier.attemptId, status: 'resumed_awaiting_proof', pendingTargetProfileId: 'backup',
      });
      if (earlierState === 'settled') {
        await expect(scheduler.markSucceededByKey(earlierKey)).resolves.toMatchObject({
          attemptId: earlier.attemptId, status: 'recovered',
        });
      }

      const later = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:pool-credential-b', sessionId, classification: second,
      });
      expect(later).toMatchObject({ status: 'scheduled', attemptId: 'runtime-auth-attempt:pool-credential-b' });
      await expect(scheduler.wake({ sessionId, reason: 'manual', attemptId: later.attemptId }))
        .resolves.toEqual({ status: 'waiting' });
      expect(recover).toHaveBeenCalledOnce();

      const reopened = createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir, nowMs: () => 1_500, recover });
      try {
        const attempts = reopened.readForSession(sessionId);
        expect(attempts.find(attempt => attempt.attemptId === later.attemptId)).toMatchObject({
          status: 'resumed_awaiting_proof', pendingTargetProfileId: 'reserve',
          classification: { failingAccessTokenFingerprint: second.failingAccessTokenFingerprint },
        });
        const retainedEarlier = attempts.find(attempt => attempt.attemptId === earlier.attemptId);
        if (earlierState === 'settled') {
          expect(retainedEarlier).toMatchObject({
            status: 'recovered', classification: { failingAccessTokenFingerprint: first.failingAccessTokenFingerprint },
          });
        } else {
          expect(retainedEarlier).toBeUndefined();
        }
      } finally {
        reopened.dispose();
      }
    } finally {
      scheduler.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('keeps one durable effect owner across replacement schedulers and removes the predecessor key on settlement', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-effect-owner-'));
    let releaseRecovery!: () => void;
    const recoveryBlocked = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    let notifyRecoveryStarted!: () => void;
    const recoveryStarted = new Promise<void>((resolve) => {
      notifyRecoveryStarted = resolve;
    });
    const recover = vi.fn(async () => {
      notifyRecoveryStarted();
      await recoveryBlocked;
      return {
        status: 'recovery_superseded' as const,
        reason: 'failing_profile_inactive' as const,
      };
    });
    let ownerWake: Promise<Readonly<{ status: string }>> | null = null;
    try {
      const filePath = await seedRuntimeAuthRecoveryFile(activeServerDir, {
        [predecessorRecoveryKey]: predecessorV2Intent(),
      });
      const owner = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });
      const replacement = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir,
        nowMs: () => 1_500,
        recover,
      });

      ownerWake = owner.wake({ sessionId: 'session-predecessor', reason: 'manual' });
      await recoveryStarted;
      await expect(replacement.wake({
        sessionId: 'session-predecessor',
        reason: 'manual',
      })).resolves.toEqual({ status: 'checking' });
      expect(recover).toHaveBeenCalledTimes(1);

      releaseRecovery();
      await expect(ownerWake).resolves.toEqual({ status: 'superseded' });
      ownerWake = null;
      expect(recover).toHaveBeenCalledTimes(1);

      const persisted = JSON.parse(await readFile(filePath, 'utf8')) as {
        intentsBySessionId: Record<string, unknown>;
        effectClaimsByRecoveryKey?: Record<string, string>;
      };
      expect(persisted.intentsBySessionId).not.toHaveProperty(predecessorRecoveryKey);
      expect(persisted.effectClaimsByRecoveryKey ?? {}).not.toHaveProperty(predecessorRecoveryKey);
      owner.dispose();
      replacement.dispose();
    } finally {
      releaseRecovery?.();
      await ownerWake?.catch(() => {});
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it.each([
    { latestCompletedAt: 1_500, shouldRecover: false },
    { latestCompletedAt: 500, shouldRecover: true },
    { latestCompletedAt: new Error('Home unavailable'), shouldRecover: true },
  ])('replays a saved refusal only without later completion evidence ($latestCompletedAt)', async ({
    latestCompletedAt, shouldRecover,
  }) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-completed-turn-'));
    const sessionId = 'session-restarted';
    let nowMs = 1_000;
    const recover = vi.fn(async () => ({ status: 'recovery_superseded', reason: 'replacement_proved' }));
    const first = createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir, nowMs: () => nowMs, recover });
    let second: ReturnType<typeof createRuntimeAuthRecoverySchedulerForDaemon> | undefined;
    try {
      const report = { reportId: 'runtime-auth-report:before-restart', sessionId, switchesThisTurn: 0, classification };
      const intake = await first.beginClassifiedFailure(report);
      if (!('attemptId' in intake)) throw new Error('expected an admitted refusal');
      await first.enqueueHandlerFailure({
        ...report, expectedAttemptId: intake.attemptId,
        error: Object.assign(new Error('Home unavailable'), { code: 'ECONNRESET' }),
      });
      const scheduledAt = first.read(sessionId)?.nextRetryAtMs;
      expect(scheduledAt).toBeGreaterThan(nowMs);
      first.dispose();
      nowMs = scheduledAt!;
      second = createRuntimeAuthRecoverySchedulerForDaemon({
        activeServerDir, nowMs: () => nowMs, recover,
        readLatestCompletedTurnAtMs: async () => {
          if (latestCompletedAt instanceof Error) throw latestCompletedAt;
          return latestCompletedAt;
        },
      });
      await second.wake({ sessionId, reason: 'manual' });
      expect(recover).toHaveBeenCalledTimes(shouldRecover ? 1 : 0);
      expect(second.read(sessionId)).toBeNull();
      await second.wake({ sessionId, reason: 'manual' });
      expect(recover).toHaveBeenCalledTimes(shouldRecover ? 1 : 0);
    } finally {
      first.dispose();
      second?.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });

  it('retries pending presentation delivery until ACK and disposal prevents re-arming', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-runtime-auth-delivery-retry-'));
    const recover = vi.fn(async () => ({ status: 'credential_refreshed' as const }));
    const scheduler = createRuntimeAuthRecoverySchedulerForDaemon({
      activeServerDir,
      nowMs: () => 1_000,
      recover,
    });
    try {
      const intake = await scheduler.beginClassifiedFailure({
        reportId: 'runtime-auth-report:retry', sessionId: 'session-retry', switchesThisTurn: 0, classification,
      });
      if (!('attemptId' in intake)) throw new Error('expected in-process attempt identity');
      await scheduler.enqueueHandlerFailure({
        reportId: 'runtime-auth-report:retry',
        expectedAttemptId: intake.attemptId,
        sessionId: 'session-retry',
        switchesThisTurn: 0,
        classification,
        error: Object.assign(new Error('network'), { code: 'ECONNRESET' }),
      });
      let attempts = 0;
      let acknowledge!: () => void;
      const acknowledged = new Promise<void>((resolve) => { acknowledge = resolve; });
      scheduler.schedulePendingVisibleEventDrain({
        delayMs: 0,
        retryDelayMs: 5,
        deliver: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('lost ACK');
          acknowledge();
        },
      });
      await acknowledged;
      expect(attempts).toBe(2);
      scheduler.dispose();
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(attempts).toBe(2);
      expect(recover).not.toHaveBeenCalled();
    } finally {
      scheduler.dispose();
      await rm(activeServerDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 });
    }
  });
});
