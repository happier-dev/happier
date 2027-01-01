import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { createProductionWorkflowSessionContextReader } from './workflowSessionContext';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions/actionSpecs';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { addUsageMeasuredTokens, createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { evaluateWorkflowCondition, resolveWorkflowValueReference } from './input';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { readWorkflowStepSessionCreationKey, type WorkflowValueReference } from '@happier-dev/protocol/workflows';
import type { WorkflowCondition, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const sessionId = 'c123456789012345678901234';
const credentials = { token: 'token', encryption: null } as const;
const tokens = { input: 1, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 3 };
const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
let goal: Record<string, unknown>;
const runId = 'this-run';
const birthRecordId = 'builder-invocation';
const serverId = 'home';
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;

function bindSession(bornIn: string) {
  const birth = buildSessionCreationCorrespondence({
    identity: { sessionCreationTag: deriveWorkflowSessionCreationTag(serverId, bornIn,
      readWorkflowStepSessionCreationKey(bornIn, birthRecordId)) },
    recipe: { agentTarget, organization: { folderId: null, tagIds: [] }, execution: { machineId: 'machine', directory: { kind: 'path', path: '/repo' } } },
  });
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const response = await get(url, config);
    const session = response.data.session;
    if (session) session.metadata = JSON.stringify({ ...JSON.parse(session.metadata), sessionCreationCorrespondenceV1: birth });
    return response;
  });
  // Even a completed step that joined the foreign Session does not prove that the Run started it.
  return createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId,
    runSessions: { runId, serverId, readSteps: async () => [{
      runId, recordId: birthRecordId, blockKind: 'step', lifecycle: 'completed',
      execution: { kind: 'session_ready', sessionId },
    }] },
  });
}

describe('production workflow session context', () => {
  it('compares a missing Goal revision unequal to a string revision', async () => {
    goal.kind = 'task';
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    const runtime = { inputs: {}, resolveResult: async () => null,
      resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }), ...reader };
    const left = { kind: 'session_context_field', field: 'goal.currentRevision' } as const;
    const right = { kind: 'literal', value: 'revision-at-admission' } as const;
    await expect(reader.resolveSessionContextField(left.field)).resolves.toBeNull();
    await expect(evaluateWorkflowCondition({ kind: 'compare', operator: 'eq', left, right }, runtime)).resolves.toBe(false);
    await expect(evaluateWorkflowCondition({ kind: 'compare', operator: 'neq', left, right }, runtime)).resolves.toBe(true);
  });

  it('reads each demanded source once per condition and observes new facts next evaluation', async () => {
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    const runtime = { inputs: {}, resolveResult: async () => null,
      resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }), ...reader };
    const usage = { kind: 'session_context_field', field: 'usage.tokensUsed' } as const;
    const budget = { kind: 'session_context_field', field: 'goal.tokenBudget' } as const;
    const condition: WorkflowCondition = { kind: 'all', conditions: [
      { kind: 'exists', value: usage }, { kind: 'exists', value: budget },
      { kind: 'compare', operator: 'gte', left: usage, right: budget },
    ] };
    expect(await evaluateWorkflowCondition(condition, runtime)).toBe(false);
    const sessionReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
      !String(url).endsWith('/currentness'));
    expect(sessionReads()).toHaveLength(1);
    expect(axios.post).toHaveBeenCalledTimes(1);
    goal.tokenBudget = 2;
    expect(await evaluateWorkflowCondition(condition, runtime)).toBe(true);
    expect(sessionReads()).toHaveLength(2);
    expect(axios.post).toHaveBeenCalledTimes(2);
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { v: 1,
      totals: { eventCount: 1, tokens: { ...tokens, total: 1 }, cost } } });
    expect(await evaluateWorkflowCondition(condition, runtime)).toBe(false);
    expect(sessionReads()).toHaveLength(3);
    expect(axios.post).toHaveBeenCalledTimes(3);
    vi.mocked(axios.post).mockClear();
    expect(await evaluateWorkflowCondition({ kind: 'exists', value: budget }, runtime)).toBe(true);
    expect(axios.post).not.toHaveBeenCalled();
    vi.mocked(axios.get).mockClear();
    expect(await evaluateWorkflowCondition({ kind: 'any', conditions: [
      { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
      condition,
    ] }, runtime)).toBe(true);
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  });
  it('shares demanded Session sources across stop arms through the coordinator', async () => {
    goal.tokenBudget = 2;
    const budget = { kind: 'session_context_field', field: 'goal.tokenBudget' } as const;
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [{ kind: 'loop', id: 'rounds', body: [{ kind: 'step', id: 'work',
        document: { text: 'work', references: [], attachments: [] }, input: [], result: { kind: 'text' },
        execution: { conversation: { kind: 'fresh' } } }], repetition: { kind: 'until', maxIterations: 2,
        stopWhen: { kind: 'any', conditions: [
          { kind: 'compare', operator: 'eq', left: budget, right: { kind: 'literal', value: 0 } },
          { kind: 'compare', operator: 'gte', left: { kind: 'session_context_field', field: 'usage.tokensUsed' }, right: budget },
        ] } } }],
    };
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({ store,
      sessionContext: createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId }),
      executeStep: async params => { await params.beforeInputAdmission(); return { kind: 'completed', result: 'worked' }; },
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } }),
    });
    await expect(coordinator.run({ runId: 'session-sources', definition, inputs: {}, originSessionId: sessionId,
      executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    })).resolves.toEqual({ state: 'succeeded' });
    expect([...store.records.values()].find(row => row.blockId === 'rounds' && !row.frame)?.container?.closing)
      .toMatchObject({ outcome: { kind: 'stop_condition', arm: 1 } });
    expect(vi.mocked(axios.get).mock.calls.filter(([url]) => !String(url).endsWith('/currentness'))).toHaveLength(1);
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
  afterEach(() => { vi.restoreAllMocks(); });
  beforeEach(() => {
    vi.spyOn(axios, 'get');
    vi.spyOn(axios, 'post');
    goal = { id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Ship', updatedAt: 10,
      tokenBudget: 50, tokensUsed: 9999, startedAt: 5, createdAt: 1 };
    vi.mocked(axios.get).mockImplementation(async (url) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (String(url).includes('/messages')) return { status: 200, data: { messages: [
        { id: 'new', seq: 3, createdAt: 3, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'new' } } } },
        { id: 'old', seq: 1, createdAt: 1, messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'old' } } } },
      ], hasMore: false } };
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 4, turns: [
        { turnId: 'turn-1', initiator: 'workflow', status: 'completed', startedAt: 1, updatedAt: 4,
          transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 3, startUserMessageSeq: 1 } },
      ] } };
      return { status: 200, data: { session: { id: sessionId, seq: 0, createdAt: 0, updatedAt: 0, active: true,
        activeAt: 0, metadataVersion: 0, agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
        encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine', sessionWorkStateV1: {
          v: 1, backendId: 'test', updatedAt: 10, primaryItemId: 'goal', items: [goal],
        } }) } } };
    });
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { v: 1, totals: { eventCount: 1, tokens, cost } } });
  });

  it('keeps the Session context when Home goes away before the turns read', async () => {
    type State = ReturnType<import('@/api/client/retryHomeOperation').HomeReadConnection['read']>;
    let state: State = { phase: 'online', lastConnectedAt: 1 };
    const listeners = new Set<(next: State) => void>();
    const homeReadConnection = {
      read: () => state,
      subscribe(listener: (next: State) => void) {
        listeners.add(listener);
        listener(state);
        return () => { listeners.delete(listener); };
      },
    };
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (new URL(String(url)).pathname.endsWith('/turns') && state.phase === 'online' && state.lastConnectedAt === 1) {
        state = { phase: 'offline' };
        setImmediate(() => {
          state = { phase: 'online', lastConnectedAt: 2 };
          listeners.forEach(listener => listener(state));
        });
        throw Object.assign(new Error('Home stopped'), { code: 'ECONNRESET' });
      }
      return await get(url, config);
    });
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId,
      homeReadConnection, signal: new AbortController().signal });
    await expect(reader.resolveSessionContext(1)).resolves.toMatchObject({
      turns: [{ initiator: 'workflow', text: 'old\n\nnew' }],
    });
    expect(state).toMatchObject({ phase: 'online', lastConnectedAt: 2 });
  });

  it('reads real owner metadata and transcript with persisted initiators and scoped accounted usage', async () => {
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    const value = await reader.resolveSessionContext(1);
    expect(value).toMatchObject({ goal: { title: 'Ship', tokenBudget: 50 }, usage: { kind: 'accounted', tokensUsed: 3 },
      turns: [{ initiator: 'workflow', text: 'old\n\nnew' }], truncated: false });
    expect(value.goal).not.toHaveProperty('tokensUsed');
    expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toMatchObject({ filters: { sessionIds: [sessionId] }, dateRange: { startMs: 5 } });
    await expect(reader.resolveSessionContextField('goal.tokenBudget')).resolves.toBe(50);
    vi.mocked(axios.post).mockRejectedValueOnce(new Error('usage unavailable'));
    await expect(reader.resolveSessionContextField('goal.tokenBudget')).resolves.toBe(50);
  });

  it('keeps the first round empty when its optional Session result is absent, even with an origin', async () => {
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    const ref = { kind: 'session_context', recentTurns: 1, session: {
      kind: 'result', producer: { blockId: 'choose', scope: { kind: 'current' } }, path: ['builderSessionId'], optional: true,
    } } satisfies WorkflowValueReference;
    await expect(resolveWorkflowValueReference(ref, {
      inputs: {}, resolveResult: async () => ({}), resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }), ...reader,
    })).resolves.toEqual({ turns: [], usage: { kind: 'unavailable' }, truncated: false });
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('reads the Session started in this Run through a Session reference and leaves out its opening prompt', async () => {
    const reader = bindSession(runId);
    await expect(resolveWorkflowValueReference({
      kind: 'session_context', recentTurns: 1, session: {
        kind: 'session', producer: { blockId: 'build', scope: { kind: 'current' } }, field: 'sessionId',
      },
    }, {
      inputs: {}, resolveResult: async () => null, resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }),
      resolveProducerSession: async () => sessionId, ...reader,
    })).resolves.toMatchObject({ turns: [{ initiator: 'workflow', text: 'new' }], truncated: false });
  });

  it('refuses a Session born in another Run even if this Run subsequently used it', async () => {
    const reader = bindSession('other-run');
    await expect(reader.resolveSessionContext(1, sessionId))
      .rejects.toMatchObject({ code: 'workflow_session_context_session_not_started_by_run' });
    expect(vi.mocked(axios.get).mock.calls.every(([url]) => !/\/(turns|messages)$/.test(new URL(url).pathname))).toBe(true);
  });

  it('reports an unreadable explicit Session as unavailable', async () => {
    const reader = bindSession(runId);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => new URL(url).pathname.endsWith('/sessions/missing')
      ? { status: 404, data: {} } : get(url, config));
    await expect(reader.resolveSessionContext(1, 'missing')).rejects.toMatchObject({ code: 'workflow_session_context_unavailable' });
  });

  it('leaves out what was said about an earlier version of the Goal', async () => {
    const words = { id: 'offer', name: 'Offer and dates', kind: 'qualitative', words: 'The same everywhere' };
    const answer = (revision: string) => ({ conditionId: 'offer', revision, verdict: 'met', condition: { kind: words.kind, name: words.name, words: words.words },
      invocation: { runId: 'run', invocationRecordId: revision, invocationAttempt: '1' } });
    const context = async (revision: string) => {
      Object.assign(goal, { revision: 'now', conditions: [{ ...words, mustStay: false, proof: 'self' }], conditionAnswers: [answer(revision)] });
      const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
      return (await reader.resolveSessionContext(1)).goal;
    };
    expect(await context('now')).toMatchObject({ conditions: [{ id: 'offer' }], conditionAnswers: [{ verdict: 'met' }] });
    expect((await context('before'))?.conditionAnswers).toEqual([]);
  });

  it('keeps scoped usage and the goal when a Judge drops the over-budget transcript and records its decision', async () => {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (String(url).includes('/messages')) return { status: 200, data: { messages: [{
        id: 'old', seq: 1, createdAt: 1, messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text',
          text: 'x'.repeat(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES + 1) } } },
      }], hasMore: false } };
      return get(url, config);
    });
    const body: Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'step' }> = {
      kind: 'step', id: 'work', document: { text: 'work', references: [], attachments: [] },
      input: [], result: { kind: 'text' }, execution: { conversation: { kind: 'fresh' } },
    };
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [{ kind: 'loop', id: 'rounds', body: [body], repetition: {
        kind: 'evaluate', maxIterations: 2, history: 'none', evaluator: { ...body, id: 'judge',
          input: [{ kind: 'session_context', recentTurns: 1 }], result: { kind: 'decision', decisions: ['continue', 'done', 'stuck'] } },
      } }],
    };
    const store = createInMemoryWorkflowCoordinatorStore();
    const expectedContext = expect.objectContaining({
      goal: expect.objectContaining({ title: 'Ship', tokenBudget: 50 }),
      usage: { kind: 'accounted', tokensUsed: 3 }, turns: [], truncated: true,
    });
    const coordinator = createTestWorkflowCoordinator({ store,
      sessionContext: createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId }),
      // Simulate the external Judge only after the real context reader and materializer prepare its input.
      executeStep: async params => {
        await params.beforeInputAdmission();
        if (params.step.id !== 'judge') return { kind: 'completed', result: 'worked' };
        expect(params.input.values).toContainEqual(expectedContext);
        return { kind: 'completed', resultEncoding: 'typed', result: { decision: 'done', reason: 'target met' },
          usage: { inputTokens: 8, outputTokens: 3 } };
      },
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } }),
    });
    await expect(coordinator.run({ runId: 'judge-context', definition, inputs: {}, originSessionId: sessionId,
      executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    })).resolves.toEqual({ state: 'succeeded' });
    expect(store.list().find(row => row.blockId === 'judge')).toMatchObject({ lifecycle: 'completed',
      input: { input: expect.arrayContaining([expectedContext]) }, usage: { inputTokens: 8, outputTokens: 3 } });
    expect([...store.records.values()].find(row => row.blockId === 'rounds' && !row.frame)?.container?.closing)
      .toMatchObject({ outcome: { kind: 'decision', value: 'done', reason: 'target met' } });
  });

  it.each([
    { name: 'parts-only', usageTokens: { ...createEmptyUsageTokens(), input: 4, output: 2 }, expected: 6 },
    { name: 'mixed reported and parts-only', usageTokens: addUsageMeasuredTokens(tokens,
      { ...createEmptyUsageTokens(), input: 4, output: 2 }), expected: 9 },
    { name: 'measured zero', usageTokens: { ...createEmptyUsageTokens(), input: 0 }, expected: 0 },
  ])('accounts for $name usage in context and demanded fields', async ({ usageTokens, expected }) => {
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { v: 1,
      totals: { eventCount: 1, tokens: usageTokens, cost } } });
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    await expect(reader.resolveSessionContext(0)).resolves.toMatchObject({
      usage: { kind: 'accounted', tokensUsed: expected },
    });
    await expect(reader.resolveSessionContextField('usage.tokensUsed')).resolves.toBe(expected);
  });

  it('retains a committed tool-only turn without inventing transcript text', async () => {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (String(url).includes('/messages')) return { status: 200, data: { messages: [], hasMore: false } };
      return get(url, config);
    });
    await expect(createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId })
      .resolveSessionContext(1)).resolves.toMatchObject({ turns: [{ initiator: 'workflow', text: '' }], truncated: false });
  });

  it('admits transport once for a context read spanning multiple transcript pages', async () => {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    let pages = 0;
    const totalMessages = SESSION_TRANSCRIPT_GET_MAX_LIMIT + 1;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (new URL(url).pathname.endsWith('/turns')) {
        return { status: 200, data: { v: 1, sessionId, updatedAt: totalMessages + 1, turns: [
          { turnId: 'turn-1', initiator: 'workflow', status: 'completed', startedAt: 1, updatedAt: totalMessages + 1,
            transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: totalMessages } },
        ] } };
      }
      if (String(url).includes('/messages')) {
        pages++;
        const query = new URL(String(url)).searchParams;
        const before = Number(query.get('beforeSeq') ?? totalMessages + 1);
        const limit = Number(query.get('limit') ?? SESSION_TRANSCRIPT_GET_MAX_LIMIT);
        const seqs = Array.from({ length: Math.min(limit, before - 1) }, (_, i) => before - i - 1);
        const hasMore = seqs[seqs.length - 1] > 1;
        return { status: 200, data: { messages: seqs.map(seq => ({ id: `row-${seq}`, seq, createdAt: seq,
          messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: `text-${seq}` } } } })),
          hasMore, nextBeforeSeq: hasMore ? seqs[seqs.length - 1] : null } };
      }
      return get(url, config);
    });
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    const context = await reader.resolveSessionContext(1);
    expect(pages).toBe(Math.ceil(totalMessages / 100));
    expect(context.turns[0]?.text.startsWith('text-1\n\ntext-2\n\ntext-3')).toBe(true);
    expect(vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness'))).toHaveLength(1);
    expect(vi.mocked(axios.get).mock.calls.filter(([url]) => !String(url).includes('/messages')
      && !new URL(url).pathname.endsWith('/turns') && !String(url).endsWith('/currentness'))).toHaveLength(1);
  });

  it('joins the owner-selected recent committed turns in their published order', async () => {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 6, turns: [
        { turnId: 'old', initiator: 'user', status: 'completed', startedAt: 1, updatedAt: 2,
          transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 1 } },
        { turnId: 'new', initiator: 'workflow', status: 'completed', startedAt: 3, updatedAt: 4,
          transcriptAnchors: { startSeqInclusive: 3, endSeqInclusive: 3 } },
      ].slice(-Number(new URL(url).searchParams.get('recentCommittedTurns'))) } };
      return get(url, config);
    });
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    await expect(reader.resolveSessionContext(1)).resolves.toMatchObject({ turns: [{ initiator: 'workflow', text: 'new' }] });
    await expect(reader.resolveSessionContext(2)).resolves.toMatchObject({ turns: [
      { initiator: 'user', text: 'old' }, { initiator: 'workflow', text: 'new' },
    ] });
  });

  it.each([3, 300])('downloads only demanded recent committed turns from a %i-turn history', async historySize => {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    let deliveredTurns = 0;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (new URL(url).pathname.endsWith('/turns')) {
        const all = Array.from({ length: historySize }, (_, i) => ({ turnId: `turn-${i}`, initiator: 'workflow',
          status: 'completed', startedAt: i, updatedAt: i,
          transcriptAnchors: { startSeqInclusive: i + 1, endSeqInclusive: i + 1 } }));
        const demanded = new URL(url).searchParams.get('recentCommittedTurns');
        const turns = demanded === null ? all : all.slice(-Number(demanded));
        deliveredTurns += turns.length;
        return { status: 200, data: { v: 1, sessionId, updatedAt: historySize, turns } };
      }
      if (String(url).includes('/messages')) return { status: 200, data: { messages: [historySize, historySize - 1].map(seq => ({
        id: `row-${seq}`, seq, createdAt: seq, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: `text-${seq}` } } },
      })), hasMore: false } };
      return get(url, config);
    });
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    const value = await reader.resolveSessionContext(2);
    expect(value.turns).toEqual([historySize - 1, historySize].map(seq => ({ initiator: 'workflow', text: `text-${seq}` })));
    expect(deliveredTurns).toBe(2);
    expect(vi.mocked(axios.get).mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/turns'))).toHaveLength(1);
  });

  it('fails preparation for unknown committed turn facts or an origin on a different Machine', async () => {
    const otherMachine = createProductionWorkflowSessionContextReader({ credentials, machineId: 'other', originSessionId: sessionId });
    await expect(otherMachine.resolveSessionContext(0)).rejects.toMatchObject({ code: 'workflow_session_context_unavailable' });
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const response = await get(url, config);
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 4, turns: [
        { turnId: 'legacy', status: 'completed', startedAt: 1, updatedAt: 4,
          transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 3 } },
      ] } };
      return response;
    });
    await expect(createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId })
      .resolveSessionContext(2)).rejects.toMatchObject({ code: 'workflow_session_context_unavailable' });
  });

  it('cannot supply transcript text for a cancelled turn without anchors', async () => {
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 0, turns: [
        { turnId: 'stopped', initiator: 'user', status: 'cancelled', startedAt: 1, terminalAt: 4, updatedAt: 4 },
      ] } };
      return get(url, config);
    });
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    await expect(reader.resolveSessionContext(1)).rejects.toMatchObject({ code: 'workflow_session_context_unavailable' });
  });

  it('keeps usage failures strict for demanded fields and reports unavailable usage in step context', async () => {
    const reader = createProductionWorkflowSessionContextReader({ credentials, machineId: 'machine', originSessionId: sessionId });
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { v: 1, totals: { eventCount: 0, tokens: { ...tokens, total: 0 }, cost } } });
    await expect(reader.resolveSessionContext(0)).resolves.toMatchObject({ usage: { kind: 'unavailable' }, turns: [] });
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { v: 1, totals: { eventCount: 1, tokens: createEmptyUsageTokens(), cost } } });
    await expect(reader.resolveSessionContext(0)).resolves.toMatchObject({ usage: { kind: 'unavailable' }, turns: [] });
    delete goal.startedAt;
    delete goal.createdAt;
    await expect(reader.resolveSessionContextField('usage.tokensUsed')).rejects.toMatchObject({ code: 'missing_reference' });
    goal.createdAt = 1;
    vi.mocked(axios.post).mockRejectedValue(new Error('transport offline'));
    await expect(reader.resolveSessionContextField('usage.tokensUsed')).rejects.toMatchObject({ code: 'workflow_session_context_unavailable' });
    await expect(reader.resolveSessionContext(0)).resolves.toMatchObject({
      goal: { title: 'Ship' }, usage: { kind: 'unavailable' }, turns: [],
    });
  });
});
