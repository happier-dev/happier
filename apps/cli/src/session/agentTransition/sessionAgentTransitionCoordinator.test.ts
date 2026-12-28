import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildCausalSessionInputAdmissionV1 } from '@/session/services/sessionInputAdmissionIdentity';
import { resolveCurrentProviderSpawnDefinitiveRejection } from '@/providers/spawn/currentDefinitiveRejection';
import { readPersistedProviderResumeState } from '@/providers/lifecycle/readPersistedResumeSelection';
import { resolveSessionMessageModel } from '@/session/services/resolveSessionMessageModel';

const mocks = vi.hoisted(() => ({
  fetchAccountMachineReplacements: vi.fn(),
}));

vi.mock('@/api/machine/fetchAccountMachineReplacements', () => ({
  fetchAccountMachineReplacements: mocks.fetchAccountMachineReplacements,
}));

const {
  runSessionAgentTransition,
} = await import('./sessionAgentTransitionCoordinator');
type SessionAgentTransitionDeps =
  import('./sessionAgentTransitionCoordinator').SessionAgentTransitionDeps;
const {
  buildAgentCatalogContribution,
  buildRawSession,
  buildTransitionRequest,
  createTransitionDepsHarness,
  overrideOrdinaryTransitionTransport,
  TEST_CREDENTIALS,
  TEST_LOCAL_ID,
  TEST_SESSION_ID,
  TEST_SESSION_SEQ,
  CLAUDE_SOURCE_METADATA,
} = await import('./sessionAgentTransitionTestkit');
const { resolveCliFeatureDecision } = await import('@/features/featureDecisionService');

function resolveAgentSwitchingDecision(serverSnapshot?: Parameters<typeof resolveCliFeatureDecision>[0]['serverSnapshot']) {
  return resolveCliFeatureDecision({
    featureId: 'sessions.agentSwitching',
    env: {} as NodeJS.ProcessEnv,
    serverSnapshot,
  });
}

beforeEach(() => {
  mocks.fetchAccountMachineReplacements.mockReset();
  mocks.fetchAccountMachineReplacements.mockResolvedValue([{ id: 'machine-1' }, { id: 'machine-2' }]);
});

describe('runSessionAgentTransition — canonical Team model', () => {
  it('commits the canonical Team model intent with its provider binding witness', async () => {
    const ref = { source: 'team_resource' as const, agentTargetKey: 'agent:happier.agent.codex/codex',
      modelId: 'meta/muse-spark-1.3-contributor', teamId: 'team', resourceId: 'resource',
      expectedResourceRevision: 3, deliveryMode: 'brokered' as const };
    const harness = createTransitionDepsHarness();
    harness.deps.resolveCurrentProviderSpawnDefinitiveRejection = resolveCurrentProviderSpawnDefinitiveRejection;
    const result = await runSessionAgentTransition({ credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ selection: { v: 1, agentId: 'codex', modelSelection: ref } }),
      actionRequestId: 'team-switch', deps: harness.deps });
    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    const cutover = vi.mocked(harness.deps.applySessionAgentTransitionCutover).mock.calls[0]?.[0];
    const view = cutover?.currentView;
    if (view?.kind !== 'legacy_v0') throw new Error('Expected fixture metadata');
    expect(JSON.parse(view.metadataCiphertext)).toMatchObject({ modelSelectionIntentV2: { v: 2, ref } });
    expect(cutover?.teamCredentialBindings).toContainEqual(expect.objectContaining({
      slot: { kind: 'provider_model' }, teamId: ref.teamId, resourceId: ref.resourceId,
      expectedResourceRevision: ref.expectedResourceRevision, deliveryMode: ref.deliveryMode,
      providerModelSelection: { agentTargetKey: ref.agentTargetKey, modelId: ref.modelId },
    }));
  });

});

describe('runSessionAgentTransition — settings-only cutover', () => {
  it('commits the target selection without admitting a message or starting an empty runtime', async () => {
    const harness = createTransitionDepsHarness();
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ input: undefined, selection: {
        v: 1, agentId: 'codex', modelId: 'target-model', acpSessionModeId: 'plan',
      } }),
      actionRequestId: 'settings-switch-1',
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: 'settings-switch-1' });
    expect(harness.calls).toContain('stop');
    const cutover = vi.mocked(harness.deps.applySessionAgentTransitionCutover).mock.calls[0]?.[0];
    expect(cutover).toBeDefined();
    const view = cutover?.currentView;
    if (view?.kind !== 'legacy_v0') throw new Error('Expected the fixture legacy current view');
    expect(JSON.parse(view.metadataCiphertext)).toMatchObject({
      flavor: 'codex', modelSelectionIntentV1: { selection: { modelId: 'target-model' } },
      sessionModeOverrideV1: { modeId: 'plan' },
    });
    expect(cutover!.divider.localId).toBe('agent-transition:settings-switch-1');
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
    expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
  });

  it('retains the submitted input identity and delivers the exact input when present', async () => {
    const harness = createTransitionDepsHarness();
    const request = buildTransitionRequest();
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS, request, actionRequestId: 'settings-switch-1', deps: harness.deps,
    });
    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      localId: TEST_LOCAL_ID, message: 'continue please',
    }));
    expect(harness.calls.indexOf('send')).toBeLessThan(harness.calls.indexOf('resume'));
  });
});

describe('runSessionAgentTransition — layout-one cutover', () => {
  it('clears the departing Agent state in the committed view when the target fails to start', async () => {
    const sourceState = {
      controlledByUser: true,
      requests: { pending: { tool: 'Bash', createdAt: 123 } },
      completedRequests: { done: { tool: 'Read', createdAt: 100, completedAt: 110, status: 'approved' } },
    };
    const shared = projectSessionSharedMetadataV1({ metadata: CLAUDE_SOURCE_METADATA, agentState: sourceState });
    expect(shared.publicAgentState?.completedRequests).toHaveProperty('done');
    const harness = createTransitionDepsHarness();
    overrideOrdinaryTransitionTransport(harness, async (resolve, request) => {
      const transport = await resolve(request);
      if (!transport.ok) return transport;
      return { ...transport, rawSession: { ...transport.rawSession,
        metadataLayoutVersion: 1,
        metadata: JSON.stringify(shared),
        ownerMetadata: { t: 'plain', v: { v: 1, workspace: { path: '/home/u/project', machineId: 'machine-1' } } },
        agentState: JSON.stringify(sourceState),
        agentStateVersion: 9,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
      } };
    });
    vi.mocked(harness.deps.requestInactiveSessionResume).mockRejectedValueOnce(new Error('Target failed to start'));

    const result = await runSessionAgentTransition({ credentials: TEST_CREDENTIALS, request: buildTransitionRequest(), deps: harness.deps });

    expect(result).toMatchObject({ type: 'partially_applied', applied: 'current_view_committed', code: 'target_start_failed' });
    expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledOnce();
    const currentView = vi.mocked(harness.deps.applySessionAgentTransitionCutover).mock.calls[0]?.[0].currentView;
    if (currentView?.kind !== 'envelope_tuple_v1') throw new Error('Expected the committed layout-one view');
    expect.soft(currentView.ownerPatch.agentState).toEqual({ expectedVersion: 9, ciphertext: null });
    expect.soft(currentView.ownerPatch.usageTimingV1?.agentState).toBeNull();
    expect(JSON.parse(currentView.ownerPatch.sharedMetadata.ciphertext)).not.toHaveProperty('publicAgentState');
  });
});

/**
 * The recorded machine is NOT a gate on the transition.
 *
 * A machine-id comparison is only a PROXY for "can this Session be continued
 * here", and the components that actually know already answer it: the stop owner
 * finds no local process for a Session that is not here and reports it, an
 * absent DEVICE-LOCAL native-return record already degrades to a full replay,
 * the cutover is server-side and machine-agnostic, and activating the target
 * succeeds or fails on this host loudly. The proxy was wrong in both directions,
 * so refusing on it removed real capability to prevent nothing.
 */
describe('runSessionAgentTransition — the recorded machine is not a gate', () => {
  it('runs for a Session recorded against another machine, without reading the account chain', async () => {
    const harness = createTransitionDepsHarness();
    harness.deps.resolveSessionTransportContext = vi.fn(async () => ({
      ok: true as const,
      sessionId: TEST_SESSION_ID,
      rawSession: buildRawSession({ machineId: 'machine-2' }),
      accountEncryptionCurrentness: { mode: 'plain' },
      ctx: null,
      mode: 'plain' as const,
    })) as never;
    harness.setMetadata({ ...CLAUDE_SOURCE_METADATA, machineId: 'machine-2' });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(mocks.fetchAccountMachineReplacements).not.toHaveBeenCalled();
  });
});

describe('runSessionAgentTransition — admitted reopen authority', () => {
  it('reopens the target Session under the admitted invocation authority', async () => {
    const harness = createTransitionDepsHarness();
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
      executionAuthority: 'account_automation',
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.requestInactiveSessionResume).toHaveBeenCalledWith(
      expect.objectContaining({ executionAuthority: 'account_automation' }));
  });
});

describe('runSessionAgentTransition — pre-stop failures leave the source untouched (QA-T-03)', () => {
  it.each(['unrecognized-permission', '', 42])('rejects invalid authored permission %j before every source effect', async (permissionMode) => {
    const harness = createTransitionDepsHarness();
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({
        input: { text: 'continue please', localId: TEST_LOCAL_ID, meta: { permissionMode } },
      }),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'unsupported_operation', sourceEffect: 'none' });
    expect(harness.calls).toEqual([]);
  });

  it.each([
    [
      'the server explicitly disables it',
      {
        status: 'ready' as const,
        features: FeaturesResponseSchema.parse({
          features: { sessions: { enabled: true, agentSwitching: { enabled: false } } },
          capabilities: {},
        }),
      },
    ],
    [
      'the server omits its bit',
      {
        status: 'ready' as const,
        features: FeaturesResponseSchema.parse({
          features: { sessions: { enabled: true } },
          capabilities: {},
        }),
      },
    ],
    ['the server feature payload is malformed', { status: 'unsupported' as const, reason: 'invalid_payload' as const }],
    ['no server feature snapshot is available', undefined],
  ] as const)(
    'rejects before every source effect when %s',
    async (_label, serverSnapshot) => {
      const resolveCliFeatureDecisionForServer = vi.fn(async () => ({
        decision: resolveAgentSwitchingDecision(serverSnapshot),
      }));
      const harness = createTransitionDepsHarness({ resolveCliFeatureDecisionForServer });

      const result = await runSessionAgentTransition({
        credentials: TEST_CREDENTIALS,
        request: buildTransitionRequest(),
        deps: harness.deps,
      });

      expect(result).toEqual({ type: 'rejected', code: 'unsupported_operation', sourceEffect: 'none' });
      expect(resolveCliFeatureDecisionForServer).toHaveBeenCalledWith(expect.objectContaining({
        featureId: 'sessions.agentSwitching',
        serverUrl: 'http://server.test',
      }));
      expect(harness.calls).toEqual([]);
      expect(harness.deps.waitForSessionIdle).not.toHaveBeenCalled();
      expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
      expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
      expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
    },
  );

  it('rejects a stale current Agent without stopping, quiescing, or writing anything', async () => {
    const harness = createTransitionDepsHarness();
    harness.setMetadata({ ...CLAUDE_SOURCE_METADATA, flavor: 'codex', codexSessionId: 'codex-9' });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      // Expected `claude`, target `gemini`: the Session is already `codex`, so
      // this is neither a no-op nor a retry of a committed cutover.
      request: buildTransitionRequest({ selection: { v: 1, agentId: 'gemini' } }),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'stale_selection', sourceEffect: 'none' });
    expect(harness.calls).not.toContain('stop');
    expect(harness.calls).not.toContain('cutover');
    expect(harness.calls).not.toContain('send');
    expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
  });

  it('rejects an unresolvable target through the catalog before any effect', async () => {
    const harness = createTransitionDepsHarness();

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ selection: { v: 1, agentId: 'not-a-catalog-agent' } }),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none' });
    expect(harness.calls).toEqual(['resolveTransport']);
  });

  it('rejects a definitely missing Provider selection before idle, fencing, native records, or stop', async () => {
    const definitiveRejection = vi.fn(async () => ({ ok: false as const }));
    const harness = createTransitionDepsHarness({
      resolveCurrentProviderSpawnDefinitiveRejection: definitiveRejection as never,
    });
    const selection = {
      v: 1 as const,
      agentId: 'codex',
      modelId: 'model-a',
      providerConnectionId: 'pc_missing',
    };

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ selection }),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none' });
    expect(definitiveRejection).toHaveBeenCalledWith({
      agentTargetKey: 'agent:happier.agent.codex/codex',
      agentId: 'codex',
      selection,
    });
    expect(harness.calls).toEqual(['resolveTransport']);
    expect(harness.deps.waitForSessionIdle).not.toHaveBeenCalled();
    expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
    expect(harness.deps.localAgentNativeResumeRecordStore.writeAgentNativeResumeRecord).not.toHaveBeenCalled();
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
    expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
  });

  /**
   * A bundled Agent can be a current, identified, representable catalog
   * contribution and still have NO Sessions surface — `deepsec` and
   * `coderabbit` declare `primary: 'executionRuns'`. Catalog membership and
   * representability therefore do not answer "can this Agent host a Session",
   * and a direct RPC on the open wire can name one. The refusal has to land
   * here, in front of the stop, because a target discovered at activation time
   * is discovered after the source is already gone.
   */
  it('refuses a target Agent with no Sessions surface before the source is stopped', async () => {
    const harness = createTransitionDepsHarness({
      readAgentCatalogSnapshot: vi.fn(() => ({
        agentDefinitionsById: new Map([
          ['claude', buildAgentCatalogContribution({ id: 'claude' })],
          ['deepsec', buildAgentCatalogContribution({ id: 'deepsec', primary: 'executionRuns' })],
        ]),
        catalogEntriesById: {},
      })) as never,
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ selection: { v: 1, agentId: 'deepsec' } }),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'target_unavailable', sourceEffect: 'none' });
    // The whole point of the arm: nothing was quiesced, stopped, or written.
    expect(harness.calls).toEqual(['resolveTransport']);
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
  });

  it('rejects a non-idle source and reopens nothing, because no fence was installed', async () => {
    const harness = createTransitionDepsHarness({
      waitForSessionIdle: vi.fn(async () => ({ ok: false as const, code: 'timeout' as const })),
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'source_not_idle', sourceEffect: 'none' });
    expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
  });

  it.each(['session_not_found', 'server_unreachable'] as const)('preserves %s before fencing or stopping the source', async code => {
    const failureCause = { phase: 'session_transport.currentness', errorClass: 'Error', errorCode: 'ECONNREFUSED', httpStatus: null };
    const harness = createTransitionDepsHarness({
      waitForSessionIdle: vi.fn(async () => {
        if (code === 'session_not_found') return { ok: false as const, code };
        throw Object.assign(new Error('Session Home is unavailable'), {
          ok: false, code, errorCode: code, error: 'Session Home is unavailable', failureCause,
        });
      }),
    });

    await expect(runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    })).rejects.toMatchObject({
      ok: false, errorCode: code, ...(code === 'session_not_found' ? { effectAttempted: false } : { failureCause }),
    });
    expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
  });

  it('reopens the exact epoch fence when currentness is lost after quiesce but before stop', async () => {
    const harness = createTransitionDepsHarness();
    let transportCall = 0;
    harness.deps.resolveSessionTransportContext = vi.fn(async () => {
      transportCall += 1;
      harness.calls.push('resolveTransport');
      return {
        ok: true as const,
        sessionId: 'session-1',
        rawSession: { id: 'session-1', machineId: 'machine-1', seq: 42, active: true, archivedAt: null },
        accountEncryptionCurrentness: { mode: 'plain' },
        ctx: null,
        mode: 'plain' as const,
      };
    }) as never;
    harness.deps.decryptOwnerMetadataView = vi.fn(() => (
      // Preflight sees `claude`; the pre-stop recheck sees a concurrent switch.
      transportCall <= 1
        ? { ...CLAUDE_SOURCE_METADATA }
        : { ...CLAUDE_SOURCE_METADATA, flavor: 'gemini', claudeSessionId: undefined }
    )) as never;

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'stale_selection', sourceEffect: 'none' });
    expect(harness.calls).toEqual([
      'resolveTransport',
      'waitForIdle',
      'admission:enforce',
      'resolveTransport',
      'admission:clear',
    ]);
    expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
  });

  it.each(['claude', 'happier.agent.claude/claude'])('rejects the same Agent %s as a no-op only when the caller also expected it', async (agentId) => {
    const harness = createTransitionDepsHarness();

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({
        expectedCurrentAgentId: 'claude',
        selection: { v: 1, agentId },
      }),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'rejected', code: 'same_target', sourceEffect: 'none' });
    expect(harness.calls).toEqual(['resolveTransport']);
  });
});

describe('runSessionAgentTransition — exact input admission by localId (QA-T-08)', () => {
  it('rejects an authored permission above private admission authority before touching the source', async () => {
    const harness = createTransitionDepsHarness();
    const inputAdmission = buildCausalSessionInputAdmissionV1({
      sourceSessionId: TEST_SESSION_ID, sourceTurnId: 'source-turn', callerDepth: 0, via: 'action',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
    });
    const result = await runSessionAgentTransition({ credentials: TEST_CREDENTIALS, deps: harness.deps, inputAdmission,
      request: buildTransitionRequest({ input: { text: 'continue', localId: TEST_LOCAL_ID, meta: { permissionMode: 'yolo' } } }) });
    expect(result).toEqual({ type: 'rejected', code: 'forbidden', sourceEffect: 'none' });
    expect(harness.calls).toEqual([]);
  });
  it('retains the admitted Agent ceiling when an inherited permissive Session switches without an authored permission', async () => {
    const harness = createTransitionDepsHarness();
    harness.setMetadata({ ...CLAUDE_SOURCE_METADATA, permissionMode: 'yolo' });
    const inputAdmission = buildCausalSessionInputAdmissionV1({
      sourceSessionId: TEST_SESSION_ID, sourceTurnId: 'source-turn', callerDepth: 0, via: 'action',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
    });
    const invocation = {
      credentials: TEST_CREDENTIALS, request: buildTransitionRequest(), deps: harness.deps, inputAdmission,
    };
    const result = await runSessionAgentTransition(invocation);
    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      inputAdmission: {
        provenance: inputAdmission.provenance,
        request: expect.objectContaining({ producer: 'sessionAction', permission: { requestedPermissionCeiling: 'read-only' } }),
      },
    }));
  });

  it('keeps ordinary UI continuation rich input and its trusted host admission intact', async () => {
    const harness = createTransitionDepsHarness();
    const input = {
      text: 'Expanded skill and attachment prompt', localId: TEST_LOCAL_ID,
      meta: { displayText: 'Review this attachment', permissionMode: 'default', reasoningEffort: 'high', customField: { preserved: true } },
    };
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS, request: buildTransitionRequest({ input }), deps: harness.deps,
    });
    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.sendSessionMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: input.text, localId: input.localId, messageMeta: input.meta,
      inputAdmission: buildTrustedHostSessionInputAdmissionV1('ui'),
    }));
  });

  it('accepts only after canonical admission acknowledges that exact localId', async () => {
    const harness = createTransitionDepsHarness();

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.sendSessionMessage).toHaveBeenCalledTimes(1);
    expect(harness.deps.sendSessionMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        localId: TEST_LOCAL_ID,
        message: 'continue please',
        requestedAction: { v: 1, kind: 'send_now' },
      }),
    );
  });

  it('does not reactivate an inactive target when canonical admission says the localId is terminal', async () => {
    const harness = createTransitionDepsHarness({
      sendSessionMessage: vi.fn(async () => ({
        ok: true as const,
        sessionId: TEST_SESSION_ID,
        localId: TEST_LOCAL_ID,
        waited: false,
        terminal: true as const,
      })) as never,
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(harness.deps.requestInactiveSessionResume).not.toHaveBeenCalled();
  });

  it('never reports accepted when the canonical owner acknowledges a different localId', async () => {
    const harness = createTransitionDepsHarness({
      sendSessionMessage: vi.fn(async () => ({
        ok: true as const,
        sessionId: 'session-1',
        localId: 'some-other-local-id',
        waited: false,
      })) as never,
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'input_admission_failed',
    });
  });

  it('reports a definite canonical rejection as input_rejected, never as rejected', async () => {
    const harness = createTransitionDepsHarness({
      sendSessionMessage: vi.fn(async () => ({
        ok: false as const,
        code: 'admission_rejected' as const,
        admissionResult: { status: 'rejected' as const, code: 'session_input_invalid' as const },
      })) as never,
    });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'input_rejected',
    });
  });

  it.each(['codex', 'happier.agent.codex/codex'])('retrying %s after outcome_unknown admits the same localId exactly once with an unloaded target', async (agentId) => {
    // First pass: the cutover transport is ambiguous, so the daemon cannot name
    // an effect and never reaches admission.
    const first = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: vi.fn(async () => ({
        ok: false as const,
        effect: 'unknown' as const,
        error: 'transport' as const,
      })),
    });
    const firstResult = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: first.deps,
    });
    expect(firstResult).toEqual({ type: 'outcome_unknown', localId: TEST_LOCAL_ID });
    expect(first.deps.sendSessionMessage).not.toHaveBeenCalled();

    // Retry: the cutover HAD landed. The Session already names the target, so
    // the retry reconciles instead of switching again, and admits the SAME
    // localId once.
    const retry = createTransitionDepsHarness({
      readAgentCatalogSnapshot: (() => ({ agentDefinitionsById: new Map(), catalogEntriesById: {}, executionRunProfiles: [], pluginEnablementById: {} })) as never,
      findTranscriptMessageByLocalId: vi.fn(async () => ({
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
              role: 'agent',
              content: {
                type: 'event',
                id: `agent-transition:${TEST_LOCAL_ID}`,
                data: {
                  type: 'message',
                  message: 'Continued with another Agent.',
                  sessionAgentTransitionV1: {
                    v: 1,
                    fromAgentId: 'claude',
                    toAgentId: 'codex',
                    sourceCutoffSeqInclusive: 29_979,
                  },
                },
              },
            },
          },
        },
      })) as never,
    });
    retry.setMetadata({ flavor: 'codex', machineId: 'machine-1', codexSessionId: 'codex-1' });

    const retryResult = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ selection: { v: 1, agentId } }),
      deps: retry.deps,
    });

    expect(retryResult).toEqual({ type: 'accepted', localId: TEST_LOCAL_ID });
    expect(retry.deps.sendSessionMessage).toHaveBeenCalledTimes(1);
    // A retry must never repeat the switch.
    expect(retry.deps.requestSessionStop).not.toHaveBeenCalled();
    expect(retry.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
  });

  it('reports a committed cutover with no usable divider row as divider_unavailable on retry', async () => {
    const harness = createTransitionDepsHarness();
    harness.setMetadata({ flavor: 'codex', machineId: 'machine-1', codexSessionId: 'codex-1' });

    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest(),
      deps: harness.deps,
    });

    expect(result).toEqual({
      type: 'partially_applied',
      localId: TEST_LOCAL_ID,
      applied: 'current_view_committed',
      code: 'divider_unavailable',
    });
    expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
  });
});

describe('runSessionAgentTransition — target model intent', () => {
  function readSealedMetadata(currentView: unknown): Record<string, unknown> {
    const view = currentView as { metadataCiphertext?: unknown };
    return JSON.parse(String(view.metadataCiphertext)) as Record<string, unknown>;
  }

  /**
   * The transport is a boundary double, but the payload it receives is the code
   * under test: this captures the sealed current view so the projection can be
   * read back for real.
   */
  function createCutoverCapture() {
    const captured: { currentView: unknown } = { currentView: null };
    const applySessionAgentTransitionCutover = vi.fn(async (input: { currentView: unknown }) => {
      captured.currentView = input.currentView;
      return { ok: true as const, dividerSeq: 77 };
    }) as unknown as SessionAgentTransitionDeps['applySessionAgentTransitionCutover'];
    return { applySessionAgentTransitionCutover, captured };
  }

  it('commits an explicit CLEAR when the armed switch chose no model', async () => {
    const cutover = createCutoverCapture();
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: cutover.applySessionAgentTransitionCutover,
    });
    harness.setMetadata({
      ...CLAUDE_SOURCE_METADATA,
      modelSelectionIntentV1: {
        v: 1,
        updatedAt: 1,
        selection: {
          agentTargetKey: 'builtInAgent:claude',
          providerConnectionId: null,
          modelId: 'claude-haiku-4-5',
        },
      },
    });

    await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      // No `modelId`: the reader picked the Agent row and no model.
      request: buildTransitionRequest({ selection: { v: 1, agentId: 'codex' } }),
      deps: harness.deps,
    });

    expect(cutover.applySessionAgentTransitionCutover).toHaveBeenCalled();
    const sealed = readSealedMetadata(cutover.captured.currentView);
    // Deleting the key is indistinguishable from "never set", so the source
    // Agent's model id stayed the newest surviving opinion in every
    // timestamp-arbitrated reader (the composer chip and the target's spawn).
    // A cleared intent carries the cutover timestamp and can be observed.
    expect(sealed.modelSelectionIntentV1).toEqual({
      v: 1,
      updatedAt: expect.any(Number),
      selection: null,
    });
    // Strictly newer than the source Agent's selection, so a timestamp arbiter
    // holding that selection locally must adopt the clear.
    expect((sealed.modelSelectionIntentV1 as { updatedAt: number }).updatedAt).toBeGreaterThan(1);
    // The legacy carrier gets the same fact through its own reset sentinel, so a
    // reader still on `modelOverrideV1` sees the clear rather than an absent key.
    expect((sealed.modelOverrideV1 as { modelId: string }).modelId).toBe('default');
  });

  it.each([1_000, 1_001])('uses the target default for resume and inactive send after a Team selection stamped %i', async (updatedAt) => {
    const cutover = createCutoverCapture();
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: cutover.applySessionAgentTransitionCutover,
    });
    const sourceMetadata = {
      ...CLAUDE_SOURCE_METADATA,
      modelSelectionIntentV2: { v: 2, updatedAt, ref: {
        source: 'team_resource', agentTargetKey: 'agent:happier.agent.claude/claude',
        modelId: 'claude-haiku-4-5', teamId: 'team', resourceId: 'resource',
        expectedResourceRevision: 3, deliveryMode: 'brokered',
      } },
    };
    harness.setMetadata(sourceMetadata);
    overrideOrdinaryTransitionTransport(harness, async (resolve, request) => {
      const source = await resolve(request);
      if (!source.ok) return source;
      return { ...source, rawSession: { ...source.rawSession, metadata: JSON.stringify(sourceMetadata) } };
    });
    expect(readPersistedProviderResumeState(sourceMetadata).selection).toEqual(sourceMetadata.modelSelectionIntentV2);
    const result = await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({ input: undefined, selection: { v: 1, agentId: 'codex' } }),
      actionRequestId: 'settings-switch-default-model',
      deps: harness.deps,
    });
    expect(result).toEqual({ type: 'accepted', localId: 'settings-switch-default-model' });
    const sealed = readSealedMetadata(cutover.captured.currentView);
    expect.soft(sealed.modelSelectionIntentV1).toEqual({ v: 1, updatedAt: updatedAt + 1, selection: null });
    expect.soft(readPersistedProviderResumeState(sealed).selection).toBeNull();
    await expect.soft(Promise.resolve().then(() => resolveSessionMessageModel({ metadata: sealed, sessionActive: false })))
      .resolves.toEqual({ modelId: '', selection: null });
  });

  it('commits the chosen target model when the armed switch named one', async () => {
    const cutover = createCutoverCapture();
    const harness = createTransitionDepsHarness({
      applySessionAgentTransitionCutover: cutover.applySessionAgentTransitionCutover,
    });

    await runSessionAgentTransition({
      credentials: TEST_CREDENTIALS,
      request: buildTransitionRequest({
        selection: { v: 1, agentId: 'codex', modelId: 'gpt-5.6-luna' },
      }),
      deps: harness.deps,
    });

    const sealed = readSealedMetadata(cutover.captured.currentView);
    expect((sealed.modelSelectionIntentV1 as { selection: { modelId: string } }).selection.modelId)
      .toBe('gpt-5.6-luna');
  });
});

/**
 * The transition's storage gate.
 *
 * A Session whose transcript lives with an external Agent cannot be continued
 * in place, and the coordinator refuses it. The refusal read the metadata
 * through a nullable helper that returned `null` for THREE different facts —
 * "no link", "malformed link", "two rows disagree" — so a Session with an
 * unusable link passed the gate as if it had no link at all and the coordinator
 * went on to quiesce and STOP the source runtime. The gate must require
 * `persisted` positively; both unresolved shapes produce zero source effect.
 */
describe('runSessionAgentTransition — an unresolved external link is not "hosted here"', () => {
  const UNRESOLVED_LINKS = [
    [
      'a malformed canonical link',
      {
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'remote-1',
          source: { kind: 'codexHome', home: 'user' },
          followStatusV1: { v: 1, status: 'not-a-status', updatedAtMs: 10 },
        },
      },
    ],
    [
      'dual rows requiring reconciliation',
      {
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'remote-1',
          source: { kind: 'codexHome', home: 'user' },
        },
        directSessionV1: {
          v: 1,
          agentId: 'claude',
          machineId: 'machine-legacy',
          remoteSessionId: 'remote-legacy',
          source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
        },
      },
    ],
  ] as const;

  it.each(UNRESOLVED_LINKS)(
    'rejects with zero source effect when the source carries %s',
    async (_label, link) => {
      const harness = createTransitionDepsHarness();
      harness.setMetadata({ ...CLAUDE_SOURCE_METADATA, ...link });

      const result = await runSessionAgentTransition({
        credentials: TEST_CREDENTIALS,
        request: buildTransitionRequest(),
        deps: harness.deps,
      });

      expect(result).toEqual({ type: 'rejected', code: 'unsupported_operation', sourceEffect: 'none' });
      expect(harness.calls).toEqual(['resolveTransport']);
      expect(harness.deps.waitForSessionIdle).not.toHaveBeenCalled();
      expect(harness.deps.callSessionProviderInputAdmission).not.toHaveBeenCalled();
      expect(harness.deps.requestSessionStop).not.toHaveBeenCalled();
      expect(harness.deps.applySessionAgentTransitionCutover).not.toHaveBeenCalled();
      expect(harness.deps.sendSessionMessage).not.toHaveBeenCalled();
    },
  );
});
