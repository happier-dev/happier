import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import {
  SESSION_AGENT_TRANSITION_CURRENT_VIEW_COMMITTED_CODES_V1,
  SESSION_AGENT_TRANSITION_REJECTED_CODES_V1,
  SESSION_AGENT_TRANSITION_SOURCE_STOPPED_CODES_V1,
  SessionAgentTransitionResultV1Schema,
  type SessionAgentTransitionResultV1,
} from '@happier-dev/protocol';

import { runSessionAgentTransition, type SessionAgentTransitionDeps, type SessionAgentTransitionParams } from './sessionAgentTransitionCoordinator';
import { observeTransitionTargetSpawn, resolveFailedFirstLaunchAccountSwitch } from './failedFirstLaunch';
import * as pendingQueueTransport from '@/api/session/pendingQueueV2Transport';
import { buildProviderPromptWithReplaySeed, readReplaySeedV1FromMetadata } from '@/agent/runtime/replaySeed/replaySeedV1';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import { buildSpawnResumeUnreachableErrorResult } from '@/daemon/connectedServices/buildSpawnResumeUnreachableErrorResult';
import { ConnectedServiceSpawnResumeUnreachableError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture, createSessionTransportResolverFixture } from '@/testkit/backends/sessionFixtures';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { applyPermissionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { MultiProviderPoolPinV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { recoverMultiProviderPoolForSession } from '@/daemon/connectedServices/runtimeAuth/recoverMultiProviderPoolForSession';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveActionFailureMessage } from '@/cli/commands/session/shared/projectCliActionFailure';
import { applySessionAgentTransitionCutover } from '@/session/transport/http/sessionsHttp';
import {
  buildRawSession,
  buildTransitionRequest,
  CLAUDE_SOURCE_METADATA,
  createTransitionDepsHarness,
  TEST_CREDENTIALS,
  TEST_LOCAL_ID,
  TEST_SESSION_ID,
  type TransitionDepsHarness,
} from './sessionAgentTransitionTestkit';

/**
 * The section 7.5 facts -> meaning -> result projection, one discriminating
 * case per row, plus the invariant that makes the whole partition safe.
 */

const TARGET_CURRENT_METADATA = {
  flavor: 'codex',
  machineId: 'machine-1',
  codexSessionId: 'codex-1',
} as const;

const POOL_SERVICES = [
  { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
  { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
] as const;

const POOL_PIN = {
  v: 1,
  pool: { id: 'my-pool', label: 'My pool', legs: POOL_SERVICES.map(service => ({ group: { service, groupId: 'work' } })), models: [] },
  activeLegIndex: 0,
} as const satisfies MultiProviderPoolPinV1;

function foundDivider(
  payload: Readonly<{ fromAgentId: string; toAgentId: string; sourceCutoffSeqInclusive?: number }>,
  storedRecord: Readonly<{ role?: string; contentType?: string }> = {},
) {
  return {
    type: 'found' as const,
    message: {
      id: 'm1',
      seq: 77,
      localId: `agent-transition:${TEST_LOCAL_ID}`,
      sidechainId: null,
      createdAt: 1,
      updatedAt: 1,
      content: {
        t: 'plain',
        v: {
          role: storedRecord.role ?? 'agent',
          content: {
            type: storedRecord.contentType ?? 'event',
            id: `agent-transition:${TEST_LOCAL_ID}`,
            data: {
              type: 'message',
              message: 'Continued with another Agent.',
              sessionAgentTransitionV1: { v: 1, sourceCutoffSeqInclusive: 29_979, ...payload },
            },
          },
        },
      },
    },
  };
}

async function runTransition(harness: TransitionDepsHarness): Promise<SessionAgentTransitionResultV1> {
  const result = await runSessionAgentTransition({
    credentials: TEST_CREDENTIALS,
    request: buildTransitionRequest(),
    deps: harness.deps,
  });
  // Every produced result must satisfy the frozen partitioned union.
  return SessionAgentTransitionResultV1Schema.parse(result);
}

describe('section 7.5 recovery projection', () => {
  it.each([false, true])('settles the last pinned leg without opening another account after explicit Stop=%s', async stopped => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const resolveRequesterTransition = vi.fn(async () => null);
    const recovery = await recoverMultiProviderPoolForSession({
      sessionId: TEST_SESSION_ID, attemptId: TEST_LOCAL_ID,
      sourceMetadata: { ...TARGET_CURRENT_METADATA, multiProviderPoolPinV1: { ...POOL_PIN, activeLegIndex: 1 },
        ...(stopped ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop-1', requestedAtMs: 1 } } : {}) },
      exhaustion: {
        sourceAuthorization: { status: 'authorized', tracked: null, inactive: null },
        selection: { serviceId, groupId: 'work' },
        classification: { kind: 'usage_limit', serviceId, groupId: 'work', profileId: 'work-profile',
          resetsAtMs: 2000, rateLimits: null, planType: null, quotaScope: 'account', source: 'structured_provider_error' },
        result: { status: 'no_eligible_member', generation: 1, activeProfileId: 'work-profile', groupExhausted: true,
          retryAtMs: 1500, excluded: [{ profileId: 'work-profile', reason: 'quota_exhausted', retryAtMs: 1500 }] },
      },
      resolveRequesterTransition,
    });
    expect(recovery).toEqual({ ...(stopped ? { status: 'multi_provider_pool_blocked', errorCode: 'held_by_person' }
      : { status: 'multi_provider_pool_exhausted' }), multiProviderPoolRecoveryV1: {
      v: 1, poolId: 'my-pool', legs: [{ legIndex: 1, serviceId, quotaExhaustedCount: 1,
        exclusionReasons: ['quota_exhausted'], retryAtMs: 1500, resetAtMs: 2000 }],
    } });
    expect(resolveRequesterTransition).not.toHaveBeenCalled();
  });

  it('keeps the original runtime and transcript when the pinned target lacks a mapping', async () => {
    const harness = createTransitionDepsHarness();
    harness.setMetadata({ ...CLAUDE_SOURCE_METADATA, multiProviderPoolPinV1: POOL_PIN });
    await expect(runSessionAgentTransition({ credentials: TEST_CREDENTIALS, actionRequestId: TEST_LOCAL_ID,
      request: buildTransitionRequest({ input: undefined, selection: { v: 1, agentId: 'claude', multiProviderPoolLegIndex: 1 } }),
      deps: harness.deps,
    })).resolves.toMatchObject({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none',
      errorDetail: { code: 'multi_provider_pool_mapping_missing' } });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
  });

  it('refuses a leg that would change the current Session permission mode before touching its runtime', async () => {
    const harness = createTransitionDepsHarness();
    harness.setMetadata(applyPermissionModeIntentSessionMetadata({ ...CLAUDE_SOURCE_METADATA,
      multiProviderPoolPinV1: { ...POOL_PIN, pool: { ...POOL_PIN.pool, legs: POOL_PIN.pool.legs.map((leg, index) => index === 1
        ? { ...leg, fallback: { agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex }, modelId: 'gpt-test' } }
        : leg) } },
    }, { v: 1, permissionMode: 'plan', updatedAt: 1 }));
    await expect(runSessionAgentTransition({ credentials: TEST_CREDENTIALS, actionRequestId: TEST_LOCAL_ID,
      request: buildTransitionRequest({ input: undefined, selection: { v: 1, agentId: 'claude', multiProviderPoolLegIndex: 1 } }),
      deps: harness.deps,
    })).resolves.toMatchObject({ type: 'rejected', code: 'forbidden', sourceEffect: 'none' });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
  });

  it('resumes the committed pool recovery target without creating another user message', async () => {
    let metadata = CLAUDE_SOURCE_METADATA;
    const harness = createTransitionDepsHarness({
      decryptOwnerMetadataView: () => metadata,
      applySessionAgentTransitionCutover: vi.fn<SessionAgentTransitionDeps['applySessionAgentTransitionCutover']>(async ({ currentView }) => {
        if (currentView.kind !== 'legacy_v0') throw new Error('Expected layout-0 cutover');
        metadata = JSON.parse(currentView.metadataCiphertext);
        return { ok: true, dividerSeq: 77 };
      }),
    });
    const invocation: SessionAgentTransitionParams = {
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ input: undefined }),
      actionRequestId: TEST_LOCAL_ID,
      runtimeRecovery: { resumeAfterTransition: true },
      deps: harness.deps,
    };

    await expect(runSessionAgentTransition(invocation)).resolves.toMatchObject({ type: 'accepted' });
    expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      metadata: expect.objectContaining({ flavor: 'codex' }),
      sessionId: TEST_SESSION_ID,
    }));
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
  });

  it.each(['none', 'unknown'] as const)('only restores a pool recovery source after a definite failed cutover (%s)', async effect => {
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => effect === 'none'
        ? { ok: false as const, effect, error: 'internal' as const }
        : { ok: false as const, effect, error: 'transport' as const }),
    });
    const invocation: SessionAgentTransitionParams = {
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ input: undefined }),
      actionRequestId: TEST_LOCAL_ID,
      runtimeRecovery: { resumeAfterTransition: true },
      deps: harness.deps,
    };

    const result = await runSessionAgentTransition(invocation);
    expect(harness.deps.requestSessionStop).toHaveBeenCalledOnce();
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
    if (effect === 'none') {
      expect(result).toMatchObject({ type: 'partially_applied', applied: 'source_stopped', code: 'context_unavailable' });
      expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        credentials: TEST_CREDENTIALS, sessionId: TEST_SESSION_ID, metadata: CLAUDE_SOURCE_METADATA,
      }));
    } else {
      expect(result).toMatchObject({ type: 'outcome_unknown' });
      expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
    }
  });

  it('restores the source and explains why the shared model must be selected again', async () => {
    const harness = createTransitionDepsHarness({ applySessionAgentTransitionCutover });
    const home = vi.spyOn(axios, 'post').mockResolvedValue({
      status: 409,
      data: { code: 'session_team_credential_binding_rejected', reason: 'resource_changed' },
    });
    try {
      const failure = await runSessionAgentTransition({
        credentials: TEST_CREDENTIALS,
        request: buildTransitionRequest({ input: undefined }),
        actionRequestId: TEST_LOCAL_ID,
        runtimeRecovery: { resumeAfterTransition: true },
        deps: harness.deps,
      }).then(() => null, parseActionExecuteFailure);

      expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        credentials: TEST_CREDENTIALS, sessionId: TEST_SESSION_ID, metadata: CLAUDE_SOURCE_METADATA,
      }));
      expect(failure).toMatchObject({
        errorCode: 'session_team_credential_binding_rejected',
        details: { reason: 'resource_changed', partialResult: { type: 'partially_applied', applied: 'source_stopped' } },
      });
      expect(resolveActionFailureMessage(failure?.error, failure?.failureCause, failure?.errorCode, failure?.details))
        .toMatch(/shared model was updated.*Choose it again/);
    } finally {
      home.mockRestore();
    }
  });

  it('keeps the first preflight-refused launch recoverable with the committed handoff and input', async () => {
    const seed = {
      v: 1 as const,
      seedText: 'Prior work from Claude',
      sourceSessionId: TEST_SESSION_ID,
      sourceCutoffSeqInclusive: 22,
      createdAtMs: 1,
    };
    let metadata: Record<string, unknown> = CLAUDE_SOURCE_METADATA;
    let pending: { localId?: string; message: string } | undefined;
    const input = buildTransitionRequest().input!;
    const harness = createTransitionDepsHarness({
      buildActivationBrief: async () => ({ status: 'available', seed }),
      resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
        ok: true,
        sessionId: TEST_SESSION_ID,
        rawSession: createSessionRecordFixture({
          ...buildRawSession(),
          id: TEST_SESSION_ID,
          active: false,
          metadata: JSON.stringify(metadata),
          metadataVersion: 4,
          pendingVersion: 1,
        }),
        mode: 'plain',
        accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
        ctx: null,
      })),
      decryptOwnerMetadataView: () => metadata,
      applySessionAgentTransitionCutover: async ({ currentView }) => {
        if (currentView.kind !== 'legacy_v0') throw new Error('Expected layout-0 cutover');
        metadata = JSON.parse(currentView.metadataCiphertext);
        return { ok: true, dividerSeq: 77 };
      },
      sendSessionMessage: async ({ localId, message }) => {
        pending = { localId, message };
        return { ok: true, sessionId: TEST_SESSION_ID, localId: localId!, waited: false,
          admissionResult: { status: 'accepted', localId: localId! } };
      },
      requestInactiveSessionResume: async ({ sessionId, transitionLaunchNonce }) => {
        const launch = observeTransitionTargetSpawn(sessionId, transitionLaunchNonce);
        launch?.credentialRefused();
        launch?.finish();
        return { ok: false, code: 'resume_failed', message: 'Credential preflight refused' };
      },
    });
    const eligibility = vi.spyOn(pendingQueueTransport, 'readPendingQueueV2ActivationEligibilityFromServer')
      .mockImplementation(async ({ requestId }) => pending?.localId === requestId ? 'eligible' : 'missing');
    try {
      expect(await runTransition(harness)).toMatchObject({ code: 'target_start_failed', localId: input.localId });
      expect(await resolveFailedFirstLaunchAccountSwitch({
        token: TEST_CREDENTIALS.token,
        sessionId: TEST_SESSION_ID,
        agentId: 'codex',
        active: false,
        metadataVersion: 4,
        pendingVersion: 1,
      })).toBe('retry_original_transition');
      expect(pending).toEqual({ localId: input.localId, message: input.text });
      expect(readReplaySeedV1FromMetadata(metadata)).toMatchObject(seed);
      expect(buildProviderPromptWithReplaySeed({ metadata, userText: input.text, allowSeed: true }))
        .toMatchObject({ providerPrompt: `${seed.seedText}\n\n${input.text}`, shouldConsumeSeed: true });
    } finally {
      eligibility.mockRestore();
      observeTransitionTargetSpawn(TEST_SESSION_ID, undefined);
    }
  });

  it('reconciles an inputless cutover by its admitted Action identity without another switch or delivery', async () => {
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
        fromAgentId: 'claude', toAgentId: 'codex',
      })) as never,
    });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ input: undefined }),
      actionRequestId: TEST_LOCAL_ID,
      deps: harness.deps,
    });
    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
    expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
  });

  it('row 1 — source still current and still running, no divider: rejected with sourceEffect none', async () => {
    const harness = createTransitionDepsHarness({
      requestSessionStop: vi.fn(async () => ({
        ok: false as const,
        code: 'session_not_found' as const,
      })) as never,
    });

    expect(await runTransition(harness)).toEqual({
      type: 'rejected',
      code: 'source_stop_failed',
      sourceEffect: 'none',
    });
  });

  it('row 2 — stopped with nothing committed: partially_applied at source_stopped', async () => {
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => ({
        ok: false as const,
        effect: 'none' as const,
        error: 'session-active' as const,
      })),
    });

    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'source_stopped',
      code: 'cutover_conflict',
    });
  });

  it('row 3 — target current, divider absent: divider_unavailable', async () => {
    const harness = createTransitionDepsHarness();
    harness.setMetadata({ ...TARGET_CURRENT_METADATA });

    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'divider_unavailable',
    });
  });

  it('row 4 — target current with a matching divider, admission missing: input_admission_failed', async () => {
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
        fromAgentId: 'claude',
        toAgentId: 'codex',
      })) as never,
      sendSessionMessage: vi.fn(async () => ({
        ok: false as const,
        code: 'timeout' as const,
        admissionResult: {
          status: 'outcomeUnknown' as const,
          localId: TEST_LOCAL_ID,
          code: 'account_admission_acknowledgement_failed' as const,
        },
      })) as never,
    });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA });

    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'input_admission_failed',
    });
  });

  it('row 5 — target current, matching divider, input admitted: accepted', async () => {
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
        fromAgentId: 'claude',
        toAgentId: 'codex',
      })) as never,
    });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA });

    expect(await runTransition(harness)).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
  });

  it('refuses a reserved-localId row whose stored payload is not an agent event', async () => {
    // The server's cutover owner will not call a stored row this transition's
    // divider unless it is a `role:'agent'` / `content.type:'event'` record.
    // The daemon reader is the only other party that decides the same question
    // — over a row it decrypts itself — so it must apply the same two checks.
    // A planted user-role (or non-event) row carrying a matching sidecar must
    // never be read as this operation's own divider.
    for (const forged of [
      { role: 'user', contentType: 'event' },
      { role: 'agent', contentType: 'output' },
    ] as const) {
      const harness = createTransitionDepsHarness({
        findTranscriptMessageByLocalId: vi.fn(async () => foundDivider(
          { fromAgentId: 'claude', toAgentId: 'codex' },
          forged,
        )) as never,
      });
      harness.setMetadata({ ...TARGET_CURRENT_METADATA });

      expect(await runTransition(harness)).toEqual({
        type: 'partially_applied',
        localId: TEST_LOCAL_ID,
        applied: 'current_view_committed',
        code: 'divider_unavailable',
      });
    }
  });

  it('row 6 — target current, matching divider, target not running: retains native sign-in refusal', async () => {
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
        fromAgentId: 'claude',
        toAgentId: 'codex',
      })) as never,
      requestInactiveSessionResume: params => requestInactiveSessionResume({ ...params,
        machineRpcTransport: async () => ({ type: 'error', errorCode: 'agent_signed_out',
          agentId: 'codex', errorMessage: 'Sign in before starting a session.' }),
      }),
    }, { sourceActive: false });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA, path: '/repo' });

    expect(await runTransition(harness)).toMatchObject({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'target_start_failed',
      errorDetail: { kind: 'launch_error', code: 'agent_signed_out',
        failureCause: { requestId: TEST_LOCAL_ID, failureReason: 'authentication_required' } },
    });
  });

  it.each(['model_selection_required', 'provider_endpoint_rate_limited'] as const)(
    'retains the Provider %s refusal through target resume', async code => {
      const failure = buildProviderSpawnErrorResult(createProviderErrorV1(code,
        code === 'provider_endpoint_rate_limited' ? { retryAfterMs: 3000 } : undefined));
      const harness = createTransitionDepsHarness({
        findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
          fromAgentId: 'claude', toAgentId: 'codex',
        })) as never,
        requestInactiveSessionResume: params => requestInactiveSessionResume({ ...params,
          machineRpcTransport: async () => failure,
        }),
      }, { sourceActive: false });
      harness.setMetadata({ ...TARGET_CURRENT_METADATA, path: '/repo' });

      expect(await runTransition(harness)).toMatchObject({
        type: 'partially_applied', applied: 'current_view_committed', code: 'target_start_failed',
        errorDetail: { kind: 'launch_error', code },
      });
    });

  it('preserves resume-unreachable recovery through the transition result schema', async () => {
    const spawnFailure = buildSpawnResumeUnreachableErrorResult(new ConnectedServiceSpawnResumeUnreachableError({
      agentId: 'codex', vendorResumeId: 'missing-session', cwd: '/repo',
      targetMaterializedRoot: '/tmp/target-account', reason: 'no_resumable_session_file',
    }));
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
        fromAgentId: 'claude', toAgentId: 'codex',
      })) as never,
      requestInactiveSessionResume: params => requestInactiveSessionResume({ ...params,
        machineRpcTransport: async () => spawnFailure,
      }),
    }, { sourceActive: false });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA, path: '/repo' });

    expect(await runTransition(harness)).toMatchObject({
      type: 'partially_applied', applied: 'current_view_committed', code: 'target_start_failed',
      errorDetail: { kind: 'launch_error', code: 'provider_session_state_unavailable_for_resume',
        uxDiagnostic: { code: 'provider_session_state_unavailable_for_resume', retryable: false,
          diagnostics: { reason: 'no_resumable_session_file' } } },
    });
  });

  it('row 7 — a divider carrying a different transition payload is never overwritten', async () => {
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => foundDivider({
        fromAgentId: 'gemini',
        toAgentId: 'codex',
      })) as never,
    });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA });

    // Known, not indeterminate: the view is committed and the reserved localId
    // is occupied by a different transition. Preserve the draft, do not retry
    // the switch, and never overwrite the row.
    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'divider_unavailable',
    });
    expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
  });

  it('row 8 — an indeterminate transport outcome carries no code', async () => {
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => ({
        ok: false as const,
        effect: 'unknown' as const,
        error: 'transport' as const,
      })),
    });

    expect(await runTransition(harness)).toEqual({ type: 'outcome_unknown', localId: TEST_LOCAL_ID });
  });

  it('retries the current-view CAS exactly once before reporting cutover_conflict', async () => {
    const attempts: string[] = [];
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => {
        attempts.push('cutover');
        return { ok: false as const, effect: 'none' as const, error: 'version-mismatch' as const };
      }),
    });

    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'source_stopped',
      code: 'cutover_conflict',
    });
    expect(attempts).toHaveLength(2);
  });

  it('reports a committed view with a refused divider as divider_unavailable', async () => {
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => ({
        ok: false as const,
        effect: 'current_view_committed' as const,
        error: 'divider-conflict' as const,
      })),
    });

    // A row EXISTS at the reserved localId carrying a different payload. Naming
    // it as available would send the client into resume-and-send recovery,
    // let a retry re-derive the same conflict forever, and let the bounded
    // context pass trust a divider naming the wrong target.
    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'divider_unavailable',
    });
  });

  it('row 9 — target current, divider unreadable: still a committed-depth result', async () => {
    const harness = createTransitionDepsHarness({
      findTranscriptMessageByLocalId: vi.fn(async () => ({
        type: 'protocol_error' as const,
        error: null,
      })) as never,
    });
    harness.setMetadata({ ...TARGET_CURRENT_METADATA });

    // The Session ALREADY NAMES THE TARGET — this operation's own cutover seen
    // again — and only the divider row could not be read. `outcome_unknown`
    // claims the daemon cannot establish whether the cutover happened, which is
    // false here, and the UI answers it by KEEPING the armed switch in front of
    // a Session that has already switched. The depth is known; only the
    // boundary row is not.
    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'divider_unavailable',
    });
  });

  it('reports a genuinely failed divider write as divider_unavailable', async () => {
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => ({
        ok: false as const,
        effect: 'current_view_committed' as const,
        error: 'divider-rejected' as const,
      })),
    });

    expect(await runTransition(harness)).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'divider_unavailable',
    });
  });
});

describe('no code reachable after a confirmed stop rides `rejected`', () => {
  it('partitions the frozen code lists so the two sets never overlap', () => {
    const postStopCodes = new Set<string>([
      ...SESSION_AGENT_TRANSITION_SOURCE_STOPPED_CODES_V1,
      ...SESSION_AGENT_TRANSITION_CURRENT_VIEW_COMMITTED_CODES_V1,
    ]);
    const overlapping = SESSION_AGENT_TRANSITION_REJECTED_CODES_V1.filter(
      (code) => postStopCodes.has(code),
    );

    expect(overlapping).toEqual([]);
  });

  it('never produces a `rejected` result once requestSessionStop has confirmed the stop', async () => {
    // Every failure that can occur AFTER a confirmed stop, exercised through the
    // real mapper. None may claim an untouched source.
    const postStopFailures: readonly Partial<Parameters<typeof createTransitionDepsHarness>[0]>[] = [
      { buildActivationBrief: vi.fn(() => ({ status: 'unavailable' as const })) },
      {
        applySessionAgentTransitionCutover: vi.fn(async () => ({
          ok: false as const, effect: 'none' as const, error: 'archived' as const,
        })),
      },
      {
        applySessionAgentTransitionCutover: vi.fn(async () => ({
          ok: false as const, effect: 'none' as const, error: 'forbidden' as const,
        })),
      },
      {
        applySessionAgentTransitionCutover: vi.fn(async () => ({
          ok: false as const, effect: 'current_view_committed' as const, error: 'divider-rejected' as const,
        })),
      },
      {
        applySessionAgentTransitionCutover: vi.fn(async () => ({
          ok: false as const, effect: 'unknown' as const, error: 'transport' as const,
        })),
      },
      {
        requestInactiveSessionResume: vi.fn(async () => ({
          ok: false as const, code: 'timeout' as const, message: 'no start',
        })),
      },
      { sendSessionMessage: vi.fn(async () => ({ ok: false as const, code: 'timeout' as const })) as never },
      {
        sendSessionMessage: vi.fn(async () => ({
          ok: false as const,
          code: 'admission_rejected' as const,
          admissionResult: { status: 'rejected' as const, code: 'session_input_invalid' as const },
        })) as never,
      },
    ];

    for (const overrides of postStopFailures) {
      const harness = createTransitionDepsHarness(overrides as never);
      const result = await runTransition(harness);

      expect(harness.deps.requestSessionStop).toHaveBeenCalledTimes(1);
      expect(result.type).not.toBe('rejected');
    }
  });
});
