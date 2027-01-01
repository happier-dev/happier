import { describe, expect, it, onTestFinished, vi, beforeEach } from 'vitest';
import * as z from 'zod/mini';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import type { Credentials, StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { buildTestCodexRuntimeDescriptorV1 as buildCodexAgentRuntimeDescriptor } from '@/testkit/runtimeDescriptorFixtures';
import { SessionWorkStateGetResponseV1Schema, type SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { rebaseSessionWorkStateGoalConditionsV1, settleSessionGoalEditV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { SessionWorkStateItemV1Schema, SessionWorkStateV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';

const mocks = vi.hoisted(() => ({
  fetchAccountMachineReplacements: vi.fn(),
  callMachineRpc: vi.fn(),
  updateSessionMetadataWithRetry: vi.fn(async (params: {
    updater: (metadata: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;
  }) => ({
    version: 2,
    metadata: await params.updater({ concurrent: 'preserved' }),
  })),
}));

vi.mock('@/session/transport/rpc/machineRpc', () => ({ callMachineRpc: mocks.callMachineRpc }));

vi.mock('@/api/machine/fetchAccountMachineReplacements', () => ({
  fetchAccountMachineReplacements: mocks.fetchAccountMachineReplacements,
}));

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: mocks.updateSessionMetadataWithRetry,
}));

import { routeSessionGoalControl } from './sessionGoalControlRouter';

function createCredentials(): Credentials {
  return {
    token: 'token',
    encryption: {
      type: 'legacy',
      secret: new Uint8Array(32).fill(9),
    },
  };
}

function createTokenOnlyCredentials(): StoredCredentials {
  return {
    token: 'token',
    encryption: null,
  };
}

function createRawSession(overrides: Partial<RawSessionRecord> = {}): RawSessionRecord {
  return {
    id: 'sess_1',
    active: false,
    path: '/repo',
    machineId: 'machine-local',
    metadata: '{}',
    metadataVersion: 1,
    encryptionMode: 'plain',
    ...overrides,
  } as RawSessionRecord;
}

function createMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    machineId: 'machine-local',
    agentRuntimeDescriptorV1: buildCodexAgentRuntimeDescriptor({
      backendMode: 'appServer',
      providerSessionId: 'thread-1',
    }),
    ...overrides,
  };
}

describe('routeSessionGoalControl', () => {
  it('FIX75 stores and completes a configured ACP objective through the real daemon Goal owner', async () => {
    let metadata: Record<string, unknown> = {
      machineId: 'machine-local', path: '/repo',
      runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId: 'configured-test' } },
      acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'configured-test', title: 'Configured Agent' },
    };
    let resolveAdapter: Parameters<typeof routeSessionGoalControl>[0]['resolveAdapter'];
    let active = true;
    const route = (operation: 'get' | 'set' | 'clear',
      request?: SessionGoalSetRequestV1, executionAuthority?: 'present_user') => routeSessionGoalControl({
      token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1',
      rawSession: createRawSession({ active }), metadata, currentMachineId: 'machine-local',
      operation, ...(request ? { request } : {}), ...(executionAuthority ? { executionAuthority } : {}),
      ...(resolveAdapter ? { resolveAdapter } : {}),
      callLiveSessionRpc: async () => ({ ok: false, errorCode: 'unsupported_session_runtime_method' }),
      stageWorkStateMutation: async ({ op }) => {
        if (op.kind === 'set' && op.goalEdit) {
          const candidate = SessionWorkStateV1Schema.parse(op.value);
          const settled = settleSessionGoalEditV1(metadata, op.goalEdit,
            (current, edit) => rebaseSessionWorkStateGoalConditionsV1(candidate, current, { edit }));
          metadata = settled.metadata;
          return settled.result;
        }
        metadata = { ...metadata, sessionWorkStateV1: op.kind === 'set' ? op.value : null };
        return undefined;
      },
    });
    await expect(route('set', { objective: 'Finish the work' })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ kind: 'goal', origin: 'happier', title: 'Finish the work', status: 'active' })] },
    });
    await expect(route('get')).resolves.toMatchObject({ nativeGoalOwner: false,
      workState: { items: [expect.objectContaining({ title: 'Finish the work' })] } });
    // This is the exact consumer used by UI Goal operations, not a copied response DTO.
    const saved = SessionWorkStateGetResponseV1Schema.parse(await route('get')).workState!;
    const { revision } = saved.items[0]!;
    expect(revision).toEqual(expect.any(String));
    // Older readers used the same loose item shape, without a revision declaration.
    const olderItem = z.omit(SessionWorkStateItemV1Schema, { revision: true });
    metadata = { ...metadata, sessionWorkStateV1: { ...saved, items: saved.items.map(item => olderItem.parse(item)) } };
    await expect(route('set', { tokenBudget: 500 })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ revision, tokenBudget: 500 })] },
    });
    await expect(route('set', { status: 'complete' })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ revision, status: 'complete', completedAt: expect.any(Number) })] },
    });
    await expect(route('clear')).resolves.toMatchObject({ workState: { items: [] } });
    active = false;
    const revised = SessionWorkStateGetResponseV1Schema.parse(await route('set', {
      objective: 'Finish the work',
      conditions: [{ kind: 'qualitative', id: 'review', name: 'Checkout review', words: 'Checkout was reviewed.',
        mustStay: false, proof: 'self' }],
    })).workState?.items[0];
    if (!revised?.revision) throw new Error('Goal revision unavailable');
    await expect(route('set', { status: 'complete' })).resolves.toMatchObject({
      ok: false, errorCode: 'goal_conditions_open',
    });
    await expect(route('set', { status: 'complete', expectedRevision: revision })).resolves.toMatchObject({
      ok: false, errorCode: 'goal_revision_conflict',
    });
    await expect(route('set', { status: 'complete', expectedRevision: revised.revision })).resolves.toMatchObject({
      ok: false, errorCode: 'goal_conditions_open',
    });
    // A valid person answer still cannot include a caller-invented check receipt.
    const suppliedReceipt = { conditionAnswer: {
      answer: 'yes' as const,
      conditionId: 'review', revision: revised.revision, verdict: 'met',
      invocation: { runId: 'caller-supplied', invocationRecordId: 'invented', invocationAttempt: '0' },
      reason: 'Caller-supplied proof.',
    } };
    await expect(route('set', suppliedReceipt)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    await expect(route('set', { conditionAnswer: {
      conditionId: 'review', revision: revised.revision, answer: 'yes',
    } })).resolves.toMatchObject({ ok: false, errorCode: 'goal_person_answer_requires_present_person' });
    await expect(route('set', { status: 'complete', expectedRevision: revised.revision })).resolves.toMatchObject({
      ok: false, errorCode: 'goal_conditions_open',
    });
    await expect(route('get')).resolves.toMatchObject({
      workState: { items: [{ title: 'Finish the work', status: 'active' }] },
    });
    mocks.updateSessionMetadataWithRetry.mockImplementationOnce(async ({ updater }) => ({
      version: 2, metadata: metadata = await updater(metadata),
    }));
    await expect(route('set', { conditions: revised.conditions, expectedRevision: revised.revision,
      completeByPerson: true })).resolves.toMatchObject({
      workState: { items: [{ status: 'active', revision: revised.revision }] },
    });
    mocks.updateSessionMetadataWithRetry.mockImplementationOnce(async ({ updater }) => ({
      version: 3, metadata: metadata = await updater(metadata),
    }));
    await expect(route('set', { status: 'complete' }, 'present_user')).resolves.toMatchObject({
      workState: { items: [{ status: 'complete', revision: revised.revision, conditions: revised.conditions }] },
    });
    await expect(route('get')).resolves.toMatchObject({
      workState: { items: [expect.not.objectContaining({ conditionAnswers: expect.anything() })] },
    });
    // An Agent that can't finish its own Goal never stands in the way of the person who does.
    resolveAdapter = async () => ({
      setGoal: async () => ({ ok: false, status: 'unsupported', errorCode: 'inactive_agent_goal_field_unsupported' }),
    });
    metadata = { ...metadata, sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 1, primaryItemId: 'goal:claude', items: [{
      id: 'goal:claude', kind: 'goal', origin: 'vendor', title: 'Finish the work', status: 'active', updatedAt: 1, revision: 'plain',
    }] } };
    mocks.updateSessionMetadataWithRetry.mockImplementationOnce(async ({ updater }) => ({
      version: 4, metadata: metadata = await updater(metadata),
    }));
    await expect(route('set', { status: 'complete' }, 'present_user')).resolves.toMatchObject({
      workState: { items: [{ title: 'Finish the work', status: 'complete', completedAt: expect.any(Number) }] },
    });
  });

  it('leaves a newer Goal open when the guarded inactive completion races an edit', async () => {
    const condition = { kind: 'qualitative', id: 'review', name: 'Checkout review',
      words: 'Checkout was reviewed.', mustStay: false, proof: 'self' } as const;
    const goal = { id: 'goal', kind: 'goal', origin: 'happier', title: 'Finish the work', status: 'active',
      updatedAt: 1, revision: 'checked', conditions: [condition], conditionAnswers: [
        { conditionId: condition.id, revision: 'checked', verdict: 'met', condition,
          invocation: { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' }, reason: 'Reviewed' },
      ] };
    const metadata = { machineId: 'machine-local', path: '/repo',
      sessionWorkStateV1: { v: 1, backendId: 'happier', updatedAt: 1, primaryItemId: goal.id, items: [goal] } };
    let current = { ...metadata, sessionWorkStateV1: { ...metadata.sessionWorkStateV1,
      items: [{ ...goal, revision: 'revised', conditions: [{ ...condition, words: 'Everything was reviewed.' }], conditionAnswers: [] }],
    } };
    mocks.updateSessionMetadataWithRetry.mockImplementationOnce(async ({ updater }) => ({
      version: 2, metadata: current = await updater(current) as typeof current,
    }));
    const detachedWrite = vi.fn();
    await expect(routeSessionGoalControl({
      token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1',
      rawSession: createRawSession(), metadata, currentMachineId: 'machine-local',
      operation: 'set', request: { status: 'complete', expectedRevision: 'checked' },
      callLiveSessionRpc: vi.fn(), stageWorkStateMutation: detachedWrite,
    })).resolves.toMatchObject({ ok: false, errorCode: 'goal_revision_conflict' });
    expect(current.sessionWorkStateV1.items[0]).toMatchObject({ revision: 'revised', status: 'active' });
    expect(detachedWrite).not.toHaveBeenCalled();
  });

  it('dates a Goal by its sentence, not by a budget change or pause', async () => {
    let metadata: Record<string, unknown> = { machineId: 'machine-local', path: '/repo',
      runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId: 'configured-test' } } };
    const clock = vi.spyOn(Date, 'now');
    const setAt = async (now: number, request: { objective?: string; status?: 'paused'; tokenBudget?: number }) => {
      clock.mockReturnValue(now);
      const saved = SessionWorkStateGetResponseV1Schema.parse(await routeSessionGoalControl({
        token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1',
        rawSession: createRawSession({ active: true }), metadata, currentMachineId: 'machine-local', operation: 'set', request,
        callLiveSessionRpc: async () => ({ ok: false, errorCode: 'unsupported_session_runtime_method' }),
        stageWorkStateMutation: async mutation => {
          metadata = { ...metadata, sessionWorkStateV1: mutation.op.kind === 'set' ? mutation.op.value : null };
        },
      }));
      return saved.workState!.items[0]!.createdAt;
    };
    try {
      expect(await setAt(100, { objective: 'Finish the work' })).toBe(100);
      expect(await setAt(200, { objective: 'Finish the work', tokenBudget: 500 })).toBe(100);
      expect(await setAt(300, { status: 'paused' })).toBe(100);
      expect(await setAt(400, { objective: 'Finish the other work' })).toBe(400);
    } finally { clock.mockRestore(); }
  });

  it('saves a new Goal with its conditions while an Agent without its own Goal is running', async () => {
    let metadata: Record<string, unknown> = { machineId: 'machine-local', path: '/repo',
      runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { definitionId: 'configured-test' } } };
    const conditions = [{ kind: 'qualitative', id: 'offer', name: 'Offer and dates', words: 'The same everywhere',
      mustStay: false, proof: 'self' }] as const;
    const answers = { live: 'unsupported_session_runtime_method' as string };
    const set = (objective: string) => routeSessionGoalControl({
      token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1',
      rawSession: createRawSession({ active: true }), metadata, currentMachineId: 'machine-local',
      operation: 'set', request: { objective, conditions: [...conditions] }, executionAuthority: 'present_user',
      callLiveSessionRpc: async () => ({ ok: false, errorCode: answers.live }),
      stageWorkStateMutation: async ({ op }) => {
        if (op.kind !== 'set' || !op.goalEdit) throw new Error('A Goal with conditions is written as one edit');
        const candidate = SessionWorkStateV1Schema.parse(op.value);
        const settled = settleSessionGoalEditV1(metadata, op.goalEdit,
          (current, edit) => rebaseSessionWorkStateGoalConditionsV1(candidate, current, { edit }));
        metadata = settled.metadata;
        return settled.result;
      },
    });
    await expect(set('Sell the last forty planters')).resolves.toMatchObject({
      workState: { items: [{ kind: 'goal', title: 'Sell the last forty planters', status: 'active', conditions }] },
    });
    // An older Session doesn't know conditions: nothing may be written around it.
    answers.live = RPC_ERROR_CODES.METHOD_NOT_FOUND;
    await expect(set('Sell every planter')).resolves.toEqual({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
    expect(metadata).toMatchObject({ sessionWorkStateV1: { items: [{ title: 'Sell the last forty planters' }] } });
  });

  it('uses the live writer for a condition edit and preserves an older Computer’s typed refusal', async () => {
    const request = { conditions: [], expectedRevision: 'goal-2' };
    const stage = vi.fn();
    const callLiveSessionRpc = vi.fn<() => Promise<unknown>>(async () => ({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }));
    const route = () => routeSessionGoalControl({
      token: 'token', sessionId: 'sess_1', rawSession: createRawSession({ active: true }),
      metadata: createMetadata(), currentMachineId: 'machine-local', operation: 'set', request,
      callLiveSessionRpc, stageWorkStateMutation: stage,
    });
    await expect(route()).resolves.toEqual({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
    callLiveSessionRpc.mockResolvedValueOnce({ workState: null });
    await expect(route()).resolves.toEqual({ workState: null });
    expect(stage).not.toHaveBeenCalled();
  });

  it('FIX75 refuses a host Goal write without durable work-state wiring', async () => {
    await expect(routeSessionGoalControl({
      token: 'token', sessionId: 'sess_1', rawSession: createRawSession({ active: true }),
      metadata: { machineId: 'machine-local', path: '/repo' }, currentMachineId: 'machine-local',
      operation: 'set', request: { objective: 'Finish' },
      callLiveSessionRpc: async () => ({ ok: false, errorCode: 'unsupported_session_runtime_method' }),
    })).resolves.toMatchObject({ ok: false, errorCode: 'session_goal_control_work_state_custody_unavailable' });
  });

  beforeEach(() => {
    mocks.updateSessionMetadataWithRetry.mockClear();
    mocks.fetchAccountMachineReplacements.mockReset();
    mocks.callMachineRpc.mockReset();
    // The Account genuinely knows both machines and neither replaced the other,
    // so a refusal below is the guard deciding, not an empty chain.
    mocks.fetchAccountMachineReplacements.mockResolvedValue([
      { id: 'machine-local' },
      { id: 'machine-remote' },
    ]);
  });

  it('routes an inactive remote goal to its target daemon without opening local native state', async () => {
    const callMachineGoalRpc = vi.fn(async () => ({ workState: null }));
    const result = await routeSessionGoalControl({
      token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1',
      rawSession: createRawSession({ machineId: 'machine-remote' }),
      metadata: createMetadata({ machineId: 'machine-remote' }), currentMachineId: 'machine-local',
      operation: 'set', request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(), callMachineGoalRpc,
    });
    expect(result).toEqual({ workState: null });
    expect(callMachineGoalRpc).toHaveBeenCalledWith({ machineId: 'machine-remote', operation: 'set',
      request: { status: 'paused' }, resumeInactiveWithInitialGoal: false });
  });

  it('refuses conflicting target identities and cancellation before any goal or wake effect', async () => {
    const callMachineGoalRpc = vi.fn();
    const base = { token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1',
      rawSession: createRawSession(), metadata: createMetadata({ machineId: 'machine-remote' }),
      currentMachineId: 'machine-local', operation: 'set' as const,
      request: { objective: 'Finish' }, resumeInactiveWithInitialGoal: true, callLiveSessionRpc: vi.fn(), callMachineGoalRpc };
    await expect(routeSessionGoalControl(base)).resolves.toMatchObject({ ok: false,
      errorCode: 'session_goal_control_target_machine_mismatch' });
    const controller = new AbortController();
    controller.abort();
    await expect(routeSessionGoalControl({ ...base, metadata: createMetadata(), signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.callMachineRpc).not.toHaveBeenCalled();
    expect(callMachineGoalRpc).not.toHaveBeenCalled();
  });

  it('delegates inactive local set mutations and durably stages the work-state field', async () => {
    const rawSession = createRawSession({ path: '/home/coder/project' });
    const nextMetadata = {
      machineId: 'machine-local',
      sessionWorkStateV1: { v: 1, backendId: 'codex', items: [], primaryItemId: null, updatedAt: 1 },
    };
    const setGoal = vi.fn(async () => ({
      metadata: nextMetadata,
      workState: nextMetadata.sessionWorkStateV1,
    }));
    const resolveAdapter = vi.fn(async () => ({ setGoal }));
    const stageWorkStateMutation = vi.fn(async () => {});

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createTokenOnlyCredentials(),
      sessionId: 'sess_1',
      rawSession,
      metadata: createMetadata({
        path: '/home/coder/project',
        sessionWorkspaceLocationV1: {
          v: 1,
          machineId: 'machine-local',
          agentPath: '/home/coder/project',
          machinePath: '/Users/alice/project',
        },
      }),
      currentMachineId: 'machine-local',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter,
      stageWorkStateMutation,
    })).resolves.toMatchObject({
      metadata: expect.objectContaining({
        sessionWorkStateV1: nextMetadata.sessionWorkStateV1,
      }),
      workState: nextMetadata.sessionWorkStateV1,
    });

    expect(resolveAdapter).toHaveBeenCalledWith('codex');
    expect(setGoal).toHaveBeenCalledWith(expect.objectContaining({
      credentials: createTokenOnlyCredentials(),
      sessionId: 'sess_1',
      request: { status: 'paused' },
      cwd: '/Users/alice/project',
    }));
    expect(stageWorkStateMutation).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess_1',
      fieldId: 'runtime.workState',
      source: 'daemon',
      op: { kind: 'set', value: nextMetadata.sessionWorkStateV1 },
    }), { signal: undefined });
    expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('refuses an invalid inactive work-state projection before reporting goal success', async () => {
    const stageWorkStateMutation = vi.fn(async () => {});
    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createTokenOnlyCredentials(),
      sessionId: 'sess_1',
      rawSession: createRawSession(),
      metadata: createMetadata(),
      currentMachineId: 'machine-local',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter: vi.fn(async () => ({ setGoal: vi.fn(async () => ({
        metadata: { sessionWorkStateV1: { v: 1, items: [], updatedAt: 1 } },
      })) })),
      stageWorkStateMutation,
    })).rejects.toThrow('invalid_daemon_work_state_mutation');
    expect(stageWorkStateMutation).not.toHaveBeenCalled();
  });

  // G-4: a transient live-RPC TRANSPORT failure on an ACTIVE session must NOT fall back to the
  // metadata adapter. Falling back would seed a decorative `status:'active'` goal the running
  // session never started pursuing (`/goal` never reached the provider) — a metadata↔runtime
  // split-brain. The typed transport error must surface to the caller instead.
  it('surfaces a transport-failure error on an active session WITHOUT seeding a metadata goal', async () => {
    const transportError = { ok: false, errorCode: 'session_rpc_failed', error: 'session_rpc_failed' };
    const callLiveSessionRpc = vi.fn(async () => transportError);
    const resolveAdapter = vi.fn(async () => ({ setGoal: vi.fn() }));

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_1',
      rawSession: createRawSession({ active: true }),
      metadata: createMetadata(),
      currentMachineId: 'machine-local',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc,
      resolveAdapter,
    })).resolves.toEqual(transportError);

    expect(callLiveSessionRpc).toHaveBeenCalledTimes(1);
    expect(resolveAdapter).not.toHaveBeenCalled();
    expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('finishes a stopped Goal without conditions for an Agent whose own control cannot', async () => {
    // An earlier case can leave a one-time save behind.
    mocks.updateSessionMetadataWithRetry.mockReset();
    onTestFinished(() => { mocks.updateSessionMetadataWithRetry.mockReset(); });
    const unsupported = { ok: false, status: 'unsupported', errorCode: 'inactive_agent_control_unsupported' };
    const condition = { kind: 'qualitative', id: 'check', name: 'Checkout', words: 'Checkout works.', mustStay: false, proof: 'self' };
    const finish = async (request: SessionGoalSetRequestV1, fields: object = {}, executionAuthority?: 'present_user') => {
      let metadata: Record<string, unknown> = { ...createMetadata(), sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 1,
        items: [{ id: 'goal', kind: 'goal', origin: 'vendor', title: 'Tidy up', status: 'active', updatedAt: 1, revision: 'first', ...fields }] } };
      mocks.updateSessionMetadataWithRetry.mockImplementation(async ({ updater }) => ({ version: 2, metadata: metadata = await updater(metadata) }));
      const answer = await routeSessionGoalControl({
        token: 'token', credentials: createTokenOnlyCredentials(), sessionId: 'sess_1', rawSession: createRawSession(), metadata,
        currentMachineId: 'machine-local', operation: 'set', request, ...(executionAuthority ? { executionAuthority } : {}),
        callLiveSessionRpc: vi.fn(), resolveAdapter: async () => ({ setGoal: async () => unsupported }),
        stageWorkStateMutation: vi.fn(async () => {}),
      });
      return { answer, saved: SessionWorkStateV1Schema.parse(metadata.sessionWorkStateV1).items[0]?.status };
    };
    await expect(finish({ status: 'complete' })).resolves.toMatchObject({ saved: 'complete', answer: { workState: { items: [{ status: 'complete' }] } } });
    await expect(finish({ status: 'complete' }, { conditions: [condition] })).resolves
      .toMatchObject({ saved: 'active', answer: { ok: false, errorCode: 'goal_conditions_open' } });
    for (const request of [{ status: 'paused' as const }, { status: 'complete' as const, objective: 'Something else' }, { status: 'complete' as const, tokenBudget: 5 }]) {
      await expect(finish(request), JSON.stringify(request)).resolves.toMatchObject({ saved: 'active', answer: unsupported });
    }
    await expect(finish({ status: 'complete' }, {}, 'present_user')).resolves.toMatchObject({ saved: 'complete' });
  });

  // A DEFINITIVE capability signal (the runtime genuinely cannot serve the method) still falls back
  // to the inactive metadata adapter — only transport failures are excluded (G-4).
  it('returns the native answer for a stopped Session whose Agent is unknown', async () => {
    const unsupported = { ok: false, status: 'unsupported', errorCode: 'inactive_agent_control_unsupported' };

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_1',
      rawSession: createRawSession(),
      metadata: { machineId: 'machine-local' },
      currentMachineId: 'machine-local',
      operation: 'set',
      request: { objective: 'Ship the release', status: 'active' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter: vi.fn(async () => ({ setGoal: vi.fn(async () => unsupported) })),
      stageWorkStateMutation: vi.fn(async () => {}),
    })).resolves.toEqual(unsupported);
  });

  it('still falls back to the adapter on an active session when the runtime cannot serve the method', async () => {
    const nextMetadata = {
      machineId: 'machine-local',
      sessionWorkStateV1: { v: 1, backendId: 'codex', items: [], primaryItemId: null, updatedAt: 1 },
    };
    const setGoal = vi.fn(async () => ({
      metadata: nextMetadata,
      workState: nextMetadata.sessionWorkStateV1,
    }));
    const resolveAdapter = vi.fn(async () => ({ setGoal }));

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_1',
      rawSession: createRawSession({ active: true }),
      metadata: createMetadata(),
      currentMachineId: 'machine-local',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(async () => ({
        ok: false,
        errorCode: 'unsupported_session_runtime_method',
        error: 'unsupported_session_runtime_method',
      })),
      resolveAdapter,
      stageWorkStateMutation: vi.fn(async () => {}),
    })).resolves.toMatchObject({
      metadata: expect.objectContaining({
        sessionWorkStateV1: nextMetadata.sessionWorkStateV1,
      }),
    });

    expect(resolveAdapter).toHaveBeenCalledWith('codex');
    expect(setGoal).toHaveBeenCalled();
    // Cost discipline: the common path never reads the Account machine chain.
    expect(mocks.fetchAccountMachineReplacements).not.toHaveBeenCalled();
  });

  it('does not delegate or persist remote inactive goal controls', async () => {
    const resolveAdapter = vi.fn(async () => ({ setGoal: vi.fn() }));

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_1',
      rawSession: createRawSession({ machineId: 'machine-remote' }),
      metadata: createMetadata({ machineId: 'machine-remote' }),
      currentMachineId: 'machine-local',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_goal_control_remote_unavailable',
      error: 'session_goal_control_remote_unavailable',
    });

    expect(resolveAdapter).not.toHaveBeenCalled();
    expect(mocks.updateSessionMetadataWithRetry).not.toHaveBeenCalled();
  });

  it('delegates inactive goal controls from a stale machine id when the current daemon proves same host and home', async () => {
    const nextWorkState = { v: 1, backendId: 'codex', items: [], primaryItemId: null, updatedAt: 11 };
    const setGoal = vi.fn(async () => ({
      metadata: createMetadata({
        machineId: 'machine-before-restart',
        sessionWorkStateV1: nextWorkState,
      }),
      workState: nextWorkState,
    }));
    const resolveAdapter = vi.fn(async () => ({ setGoal }));

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_stale_goal',
      rawSession: createRawSession({
        id: 'sess_stale_goal',
        machineId: 'machine-before-restart',
      }),
      metadata: createMetadata({
        machineId: 'machine-before-restart',
        host: 'LEEROY-MBP.local',
        homeDir: 'C:\\Users\\Leeroy\\',
      }),
      currentMachineId: 'machine-after-restart',
      currentMachineHost: 'leeroy-mbp',
      currentMachineHomeDir: 'c:/users/leeroy',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter,
      stageWorkStateMutation: vi.fn(async () => {}),
    })).resolves.toMatchObject({
      metadata: expect.objectContaining({
        sessionWorkStateV1: nextWorkState,
      }),
      workState: nextWorkState,
    });

    expect(resolveAdapter).toHaveBeenCalledWith('codex');
    expect(setGoal).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess_stale_goal',
      currentMachineId: 'machine-after-restart',
      sessionMachineId: 'machine-before-restart',
    }));
  });
  /**
   * The user's ruling: replacing a machine must not strand the Sessions the
   * previous one hosted. Nothing re-homes a Session row, so its recorded host
   * stays the PREDECESSOR forever, and the client already picks this daemon as
   * the RPC target by walking the same replacement chain. A replacement is a
   * genuinely new host, so it cannot earn the same-host-home proof.
   */
  it('delegates inactive goal controls for a session whose recorded machine this one replaced', async () => {
    mocks.fetchAccountMachineReplacements.mockResolvedValue([
      { id: 'machine-old', replacedByMachineId: 'machine-new' },
      { id: 'machine-new' },
    ]);
    const nextWorkState = { v: 1, backendId: 'codex', items: [], primaryItemId: null, updatedAt: 12 };
    const setGoal = vi.fn(async () => ({
      metadata: createMetadata({ machineId: 'machine-old', sessionWorkStateV1: nextWorkState }),
      workState: nextWorkState,
    }));
    const resolveAdapter = vi.fn(async () => ({ setGoal }));

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_replaced_goal',
      rawSession: createRawSession({ id: 'sess_replaced_goal', machineId: 'machine-old' }),
      metadata: createMetadata({ machineId: 'machine-old', host: 'old-laptop', homeDir: '/Users/leeroy' }),
      currentMachineId: 'machine-new',
      currentMachineHost: 'new-laptop',
      currentMachineHomeDir: '/Users/leeroy',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter,
      stageWorkStateMutation: vi.fn(async () => {}),
    })).resolves.toMatchObject({ workState: nextWorkState });

    expect(setGoal).toHaveBeenCalledWith(expect.objectContaining({
      currentMachineId: 'machine-new',
      sessionMachineId: 'machine-old',
    }));
  });

  it('still refuses inactive goal controls when the replacement chain is unreadable', async () => {
    mocks.fetchAccountMachineReplacements.mockResolvedValue(null);
    const resolveAdapter = vi.fn(async () => ({ setGoal: vi.fn() }));

    await expect(routeSessionGoalControl({
      token: 'token',
      credentials: createCredentials(),
      sessionId: 'sess_1',
      rawSession: createRawSession({ machineId: 'machine-old' }),
      metadata: createMetadata({ machineId: 'machine-old' }),
      currentMachineId: 'machine-new',
      operation: 'set',
      request: { status: 'paused' },
      callLiveSessionRpc: vi.fn(),
      resolveAdapter,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'session_goal_control_remote_unavailable',
      error: 'session_goal_control_remote_unavailable',
    });

    expect(resolveAdapter).not.toHaveBeenCalled();
  });
});
