import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { buildSessionAwarenessListResultV1, markSessionListQueryResultV1 } from '../sessions/awareness/action.js';
import { SESSION_LIST_PAGE_MAX_LIMIT, type SessionListQueryV1 } from '../sessions/listing/query.js';
import { getActionSpec } from './actionSpecs.js';
import type { SessionAwarenessProjectionV1 } from '../sessions/awareness/projectionV1.js';
import { decodeV2SessionListCursorV1, encodeV2SessionListCursorV1 } from '../sessions/listing/cursor.js';
import { projectSessionAwarenessV1 } from '../sessions/awareness/projectV1.js';
import type { WidgetCatalogSourceEntryV1 } from '../widgets/actionsV1.js';

function createExecutor(overrides: Partial<ActionExecutorDeps> = {}) {
  return createActionExecutor(createExecutorDeps(overrides));
}

function createExecutorDeps(overrides: Partial<ActionExecutorDeps> = {}): ActionExecutorDeps {
  return ({
    executionRunStart: async () => ({}),
    executionRunList: async () => ({}),
    executionRunGet: async () => ({}),
    detachedExecutionRunSend: async () => ({}),
    executionRunStop: async () => ({}),
    executionRunAction: async () => ({}),
    executionRunWait: async () => ({}),
    sessionOpen: async () => ({}),
    sessionFork: async () => ({}),
    sessionRollback: async () => ({}),
    sessionSpawnNew: async () => ({}),
    pathsListRecent: async () => ({ items: [] }),
    machinesList: async () => ({ items: [] }),
    serversList: async () => ({ items: [] }),
    reviewEnginesList: async () => ({ items: [] }),
    agentsBackendsList: async () => ({ items: [] }),
    agentsModelsList: async () => ({ items: [] }),
    sessionSendMessage: async () => ({}),
    sessionPermissionRespond: async () => ({}),
    sessionUserActionAnswer: async () => ({}),
    sessionModeSet: async () => ({}),
    sessionModesList: async () => ({ items: [] }),
    sessionTargetPrimarySet: async () => ({}),
    sessionTargetTrackedSet: async () => ({}),
    sessionList: async () => ({ sessions: [] }),
    sessionActivityGet: async () => ({}),
    daemonMemorySearch: async () => ({ v: 1, ok: true as const, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: async () => ({}),
    resetGlobalVoiceAgent: async () => {},
    ...overrides,
  });
}

const canonicalQuery: SessionListQueryV1 = {
  v: 1,
  storage: 'active',
  includeInactive: false,
  scope: 'all_accessible',
  attention: 'any',
  audiences: { include: [], exclude: [] },
  tagIds: { include: [], exclude: [] },
};

// Exercise the credential-backed direct API path here. Autonomous Agent listing has a separate
// execution-principal admission contract; this suite isolates result validation after admission.
const agentContext = {
  surface: 'api',
  authority: 'account_automation',
  bypassApprovals: true,
} as const;

describe('session.activity.get Recap projection', () => {
  it.each([
    { status: 'ready', recap: { source: 'synopsis', text: 'Memory summary', atMs: 20 } },
    { status: 'ready', recap: { source: 'worker_update', text: 'Worker finished', body: 'Delivered result', atMs: 10, workerSessionId: 'worker' } },
    { status: 'empty', recap: null },
    { status: 'loading', recap: null },
    { status: 'unavailable', recap: null },
  ])('returns the admitted $status Recap through the existing read Action', async (state) => {
    const result = { view: 'recap', sessionId: 'lead', ...state };
    const executor = createExecutor({ sessionActivityGet: async (request) => {
      expect(request).toMatchObject({ sessionId: 'lead', view: 'recap', serverId: 'home' });
      return result;
    } });
    await expect(executor.execute('session.activity.get', { sessionId: 'lead', view: 'recap' },
      { ...agentContext, serverId: 'home' })).resolves.toEqual({ ok: true, result });
    expect(getActionSpec('session.activity.get').outputSchema.safeParse(result).success).toBe(true);
  });

  it('refuses an older host that ignored the view and a result from another Session', async () => {
    for (const response of [{ sessionId: 'lead', working: false },
      { view: 'recap', sessionId: 'other', status: 'empty', recap: null },
      { view: 'recap', sessionId: 'lead', status: 'unavailable', recap: { source: 'synopsis', text: 'secret', atMs: 1 } }]) {
      await expect(createExecutor({ sessionActivityGet: async () => response }).execute('session.activity.get',
        { sessionId: 'lead', view: 'recap' }, agentContext)).resolves.toMatchObject({ ok: false, errorCode: 'recap_view_unsupported' });
    }
  });

  it('does not discard the Recap selector when preparing a Session confirmation', () => {
    expect(getActionSpec('session.activity.get').projectSessionConfirmation?.(
      { sessionId: 'lead', view: 'recap' }, { sessionId: 'lead' },
    )).toEqual({ sessionId: 'lead', view: 'recap' });
  });
});

describe('session.list execution', () => {
  const sessionCaller = (sessionId: string): ActionExecutorContext => ({
    ...agentContext, surface: 'agent', serverId: 'home', runtimeAccountId: 'owner',
    defaultSessionId: sessionId, actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
  });

  function nearbyRow(sessionId: string, managerId: string | null, writable = true,
    lifecycle: SessionAwarenessProjectionV1['lifecycle'] = 'active') {
    return {
      awareness: {
        v: 1, sessionId, title: sessionId, lifecycle, runtime: 'working', freshness: 'live',
        operational: lifecycle === 'ready' ? { primary: 'ready', reasons: ['ready'] }
          : { primary: 'working', reasons: ['working'] },
        encryption: 'plain', availability: 'complete', nowLine: 'Reviewing the changes',
      } satisfies SessionAwarenessProjectionV1,
      manager: managerId ? { sessionId: managerId } : null,
      writable,
      sameFolder: writable,
    };
  }

  it.each([2, 20])('finds %s direct helpers with one lead read, one Session list and one Run read', async count => {
    const readSessionManager = vi.fn<NonNullable<ActionExecutorDeps['readSessionManager']>>()
      .mockResolvedValue({ kind: 'manager', address: null });
    const sessionList = vi.fn<NonNullable<ActionExecutorDeps['sessionList']>>().mockResolvedValue({
      aroundRows: [nearbyRow('lead', null), ...Array.from({ length: count }, (_, n) => nearbyRow(`helper-${n}`, 'lead')),
        nearbyRow('deeper', 'helper-0'), nearbyRow('archived', 'lead', false, 'archived'),
        nearbyRow('completed', 'lead', true, 'ready')],
    });
    const executionRunList = vi.fn<NonNullable<ActionExecutorDeps['executionRunList']>>()
      .mockResolvedValue({ runs: [], around: { working: 3 } });
    const executor = createExecutor({ readSessionManager, sessionList, executionRunList });
    const reply = await executor.execute('session.list', { around: {} }, sessionCaller('lead'));
    expect(reply).toMatchObject({ ok: true, result: { view: 'around', backgroundRuns: { working: 3 } } });
    if (!reply.ok) throw new Error(reply.error);
    expect(reply.result).toMatchObject({ sessions: [
      ...Array.from({ length: count }, (_, n) => ({
        name: `helper-${n}`, relation: 'helper', state: 'working', currentWork: 'Reviewing the changes',
        folderHint: 'works in the same folder as you', address: { serverId: 'home', sessionId: `helper-${n}` },
      })),
      { name: 'completed', relation: 'helper', state: 'ready', address: { serverId: 'home', sessionId: 'completed' } },
    ] });
    expect(getActionSpec('session.list').outputSchema.safeParse(reply.result).success).toBe(true);
    expect(readSessionManager).toHaveBeenCalledTimes(1);
    expect(sessionList).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: expect.objectContaining({ underSessionId: 'lead' }) }));
    expect(executionRunList).toHaveBeenCalledTimes(1);
  });

  it.each(['ready', 'archived'] as const)('shows a %s lead and a resting peer to their helper by default', async lifecycle => {
    const executor = createExecutor({
      readSessionManager: async () => ({ kind: 'manager', address: { serverId: 'home', sessionId: 'lead' } }),
      sessionList: async () => ({ aroundRows: [
        nearbyRow('lead', null, lifecycle === 'ready', lifecycle), nearbyRow('caller', 'lead'),
        nearbyRow('peer', 'lead', true, 'ready'), nearbyRow('ended-peer', 'lead', false, 'archived'),
      ] }),
      executionRunList: async () => ({ runs: [], around: { working: 0 } }),
    });
    const leadDestination = lifecycle === 'ready'
      ? { address: { serverId: 'home', sessionId: 'lead' } }
      : { unavailable: 'This Session cannot be written to.' };
    expect(await executor.execute('session.list', { around: {} }, sessionCaller('caller'))).toMatchObject({
      ok: true, result: { sessions: [
        { name: 'lead', relation: 'lead', state: lifecycle, ...leadDestination },
        { name: 'peer', relation: 'peer', state: 'ready', address: { serverId: 'home', sessionId: 'peer' } },
      ] },
    });
  });

  it('gives a helper its lead, peers and requested descendants and finished rows', async () => {
    const executor = createExecutor({
      readSessionManager: async () => ({ kind: 'manager', address: { serverId: 'home', sessionId: 'lead' } }),
      sessionList: async () => ({ aroundRows: [
        nearbyRow('lead', null), nearbyRow('caller', 'lead'), nearbyRow('peer', 'lead', false),
        nearbyRow('finished', 'caller', false, 'archived'), nearbyRow('child', 'caller'), nearbyRow('grandchild', 'child'),
        nearbyRow('peer-child', 'peer'), nearbyRow('completed', 'caller', true, 'ready'),
      ] }),
      executionRunList: async () => ({ runs: [], around: { working: 0, entries: [] } }),
    });
    expect(await executor.execute('session.list', { around: { includeFinished: true, includeDeeper: true, includeRuns: true } },
      sessionCaller('caller'))).toMatchObject({ ok: true, result: { sessions: [
      { name: 'lead', relation: 'lead' }, { name: 'peer', relation: 'peer', unavailable: 'This Session cannot be written to.' },
      { name: 'finished', relation: 'helper', state: 'archived' }, { name: 'child', relation: 'helper' },
      { name: 'completed', relation: 'helper', state: 'ready' }, { name: 'grandchild', relation: 'descendant' },
    ], backgroundRuns: { working: 0, entries: [] } } });
  });

  it.each([
    { kind: 'restricted Session', access: 'current_session' as const, code: 'unsupported_action' },
    { kind: "another person's work", access: undefined, code: 'permission_denied' },
  ])('keeps the existing narrow corpus and typed refusal for $kind', async ({ access, code }) => {
    const readSessionManager = vi.fn<NonNullable<ActionExecutorDeps['readSessionManager']>>();
    const sessionList = vi.fn<NonNullable<ActionExecutorDeps['sessionList']>>().mockResolvedValue({
      aroundRows: [nearbyRow('caller', 'hidden-lead'), nearbyRow('child', 'caller', false)],
    });
    const executor = createExecutor({ readSessionManager, sessionList,
      executionRunList: async () => ({ ok: false, errorCode: 'execution_run_not_found', error: 'execution_run_not_found' }) });
    const result = await executor.execute('session.list', { around: {} }, {
      ...sessionCaller('caller'), sessionListAccess: access,
      ...(!access ? { actionRequestAttributionV1: {
        requestRef: 'request', fromAnotherPerson: true as const, requester: { serverId: 'home', accountId: 'guest' },
        persona: { serverId: 'home', sessionId: 'caller' }, origin: null,
      } } : {}),
    });
    expect(result).toMatchObject({ ok: true, result: { sessions: [{ name: 'child', relation: 'helper' }],
      refusal: { ok: false, errorCode: code } } });
    expect(readSessionManager).not.toHaveBeenCalled();
    expect(sessionList).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      query: expect.objectContaining({ underSessionId: 'caller' }),
    }));
  });

  it('forwards a refusal before reading Runs', async () => {
    const refusal = { ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false };
    const executionRunList = vi.fn<NonNullable<ActionExecutorDeps['executionRunList']>>();
    const executor = createExecutor({ sessionList: async () => refusal, executionRunList });
    await expect(executor.execute('session.list', { around: {} },
      { ...sessionCaller('caller'), sessionListAccess: 'current_session' })).resolves.toMatchObject(refusal);
    expect(executionRunList).not.toHaveBeenCalled();
  });

  it('lists a Run’s peers and keeps the originating requester', async () => {
    const sessionList = vi.fn<NonNullable<ActionExecutorDeps['sessionList']>>();
    const requester = { accountId: 'guest', serverId: 'home', machineId: 'machine', installationId: 'installed' };
    const executionRunList = vi.fn<NonNullable<ActionExecutorDeps['executionRunList']>>().mockResolvedValue({
      runs: [], around: { working: 0, entries: [
        { name: 'Peer Run', relation: 'peer', state: 'running', currentWork: null, unavailable: 'Input unavailable' },
      ] },
    });
    const executor = createExecutor({ sessionList, executionRunList });
    const context: ActionExecutorContext = {
      ...agentContext, surface: 'agent', serverId: 'home', runtimeRunId: 'caller-run',
      requesterWorkAttributionV1: requester,
    };
    const result = await executor.execute('session.list', { around: {} }, context);
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({
      ok: true, result: { sessions: [], backgroundRuns: { working: 0, entries: [{ name: 'Peer Run', relation: 'peer' }] } },
    });
    expect(sessionList).not.toHaveBeenCalled();
    expect(executionRunList).toHaveBeenCalledExactlyOnceWith(null, {}, expect.objectContaining({
      requesterWorkAttributionV1: requester, runtimeAccountContext: expect.objectContaining({ runtimeRunId: 'caller-run' }),
    }));
  });

  it('admits Under-self on current-Session credentials while refusing a foreign subtree', async () => {
    const executor = createExecutor({ sessionList: async ({ query }) => markSessionListQueryResultV1({
      sessions: query?.underSessionId === 'coordinator' ? [{ id: 'worker', createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryptionMode: 'plain', encryption: null }] : [],
      nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }) });
    const caller = { kind: 'session', sessionId: 'coordinator', starterDepth: 0, turnDepth: 0 } as const;
    const context = { surface: 'agent', authority: 'account_automation', bypassApprovals: true,
      defaultSessionId: 'coordinator', sessionListAccess: 'current_session', actionCaller: caller,
      agentStartContext: { caller, baseline: { machineId: 'machine', directory: '/repo' }, roles: {},
        ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'default' } } as const;
    await expect(executor.execute('session.list', { underSessionId: 'coordinator' }, context))
      .resolves.toMatchObject({ ok: true, result: { sessions: [{ id: 'worker' }] } });
    await expect(executor.execute('session.list', { underSessionId: 'another-coordinator' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(executor.execute('session.list', { query: { ...canonicalQuery, underSessionId: 'another-coordinator' } }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(executor.execute('session.list', { underSessionId: 'coordinator' }, {
      ...context, actionCaller: undefined, agentStartContext: undefined,
    })).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    await expect(executor.execute('session.list', { underSessionId: 'another-coordinator' }, {
      ...context, defaultSessionId: 'another-coordinator',
    })).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });
  it.each(['srv_widget_home', 'local-profile'])('keeps %s Session pins comparable to options across proven Home aliases', async selectedHome => {
    const surface = { serverId: 'srv_widget_home', accountId: 'viewer', owner: { kind: 'home' as const } };
    const sessionList = async () => buildSessionAwarenessListResultV1({ sessions: [{
      v: 1, sessionId: 'B', title: 'Bound B', lifecycle: 'active', runtime: 'idle', freshness: 'live',
      operational: { primary: 'none', reasons: [] }, encryption: 'plain', availability: 'complete',
    }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
    const executor = createExecutor({ sessionList, widgetAccountScope: () => ({ serverId: surface.serverId, accountId: surface.accountId,
      isSameServerId: id => [surface.serverId, 'local-profile'].includes(id) }) });
    const consumer = { kind: 'widget' as const, surface, definition: { kind: 'builtin' as const, id: 'session_summary' },
      selectedSession: { serverId: selectedHome, sessionId: 'B' } };
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'local-profile' };
    expect(await executor.execute('action.options.resolve', { consumer, fieldPath: 'session' }, context))
      .toMatchObject({ ok: true, result: { options: [{ value: consumer.selectedSession }] } });
    expect(await executor.execute('action.options.resolve', { consumer: { ...consumer,
      selectedSession: { ...consumer.selectedSession, serverId: 'foreign-home' } }, fieldPath: 'session' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
  });
  it.each(['session_summary', 'changes', 'local_services', 'machine_top_consumers'] as const)('offers %s Session options from the same awareness owner without requiring a plugin catalog', async (id) => {
    const sessionList = vi.fn(async () => buildSessionAwarenessListResultV1({ sessions: [{
      v: 1, sessionId: 'B', title: 'Bound B', lifecycle: 'active', runtime: 'idle', freshness: 'live',
      operational: { primary: 'none', reasons: [] }, encryption: 'plain', availability: 'complete',
    }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
    const executor = createExecutor({ sessionList, widgetAccountScope: () => ({ serverId: 'home-current', accountId: 'viewer' }) });
    const result = await executor.execute('action.options.resolve', {
      consumer: { kind: 'widget', surface: { serverId: 'home-current', accountId: 'viewer', owner: { kind: 'home' } },
        definition: { kind: 'builtin', id } }, fieldPath: 'session', draftInput: { scope: 'session' },
    }, { surface: 'ui', authority: 'present_user', serverId: 'home-current' });
    expect(result).toEqual({ ok: true, result: expect.objectContaining({ options: [expect.objectContaining({ value: { serverId: 'home-current', sessionId: 'B' }, label: 'Bound B' })] }) });
  });
  it('does not let native descriptor discovery bypass the current Account scope or Session-list grant', async () => {
    const sessionList = vi.fn(async () => buildSessionAwarenessListResultV1({ sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false }));
    const request = { consumer: { kind: 'widget', surface: { serverId: 'home-current', accountId: 'viewer', owner: { kind: 'home' } },
      definition: { kind: 'builtin', id: 'changes' } }, fieldPath: 'session' };
    for (const [scope, errorCode] of [[null, 'widget_scope_unavailable'], [{ serverId: 'home-current', accountId: 'other' }, 'account_target_mismatch']] as const) {
      await expect(createExecutor({ sessionList, widgetAccountScope: () => scope }).execute('action.options.resolve', request,
        { surface: 'ui', authority: 'present_user', serverId: 'home-current' })).resolves.toMatchObject({ ok: false, errorCode });
    }
    await expect(createExecutor({ sessionList, widgetAccountScope: () => ({ serverId: 'home-current', accountId: 'viewer' }) }).execute('action.options.resolve', request, {
      surface: 'api', authority: 'account_automation', serverId: 'home-current',
      externalActionCredential: { accountId: 'viewer', principalId: 'token', credentialId: 'token', grant: {
        v: 1, actions: { families: [], ids: ['widgets.catalog.list'] }, targets: null, approve: false,
        origins: [], models: null, permissionModes: null, create: null,
      } },
    })).resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(sessionList).not.toHaveBeenCalled();
  });
  it('ranks Needs you first then preserves recent Session order across other statuses and pages', async () => {
    const awareness = (sessionId: string, runtime: SessionAwarenessProjectionV1['runtime'], primary: SessionAwarenessProjectionV1['operational']['primary']): SessionAwarenessProjectionV1 => ({
      v: 1, sessionId, title: `Title ${sessionId}`, lifecycle: 'active', runtime, freshness: 'live',
      operational: { primary, reasons: [] }, encryption: 'plain', availability: 'complete',
    });
    const requests: Parameters<NonNullable<ActionExecutorDeps['sessionList']>>[0][] = [];
    const cursor = encodeV2SessionListCursorV1('recent');
    const executor = createExecutor({ machinesList: async () => { throw new Error('Session choices must not query machines'); },
      sessionList: async (request) => {
        requests.push(request);
        return buildSessionAwarenessListResultV1({
          sessions: request.query?.cursor
            ? [awareness('working', 'working', 'working'), awareness('needs', 'waiting', 'permission_required'),
              // An older list pin is promoted on page one and also appears in its ordinary page.
              awareness('recent', 'waiting', 'pending_input')]
            : [awareness('recent', 'waiting', 'pending_input'), { ...awareness('locked', 'idle', 'none'), title: undefined, encryption: 'locked', availability: 'locked' }],
          nextCursor: request.query?.cursor ? null : cursor,
          hasNext: !request.query?.cursor, attentionNextCursor: null, attentionHasNext: false,
        });
      } });
    await expect(executor.execute('action.options.resolve', { optionsSourceId: 'sessions', actionId: 'session.spawn_new',
      draftInput: { executionTarget: { serverId: 'other-home' }, machineId: 'unrelated-machine' } }, {
      surface: 'ui', authority: 'present_user', serverId: 'home-current',
    })).resolves.toMatchObject({ ok: true, result: { options: [
      { value: { serverId: 'home-current', sessionId: 'needs' }, label: 'Title needs', description: 'Needs you' },
      { value: { serverId: 'home-current', sessionId: 'recent' }, label: 'Title recent', description: 'Recent' },
      { value: { serverId: 'home-current', sessionId: 'locked' }, label: 'locked', description: 'Recent', disabled: true },
      { value: { serverId: 'home-current', sessionId: 'working' }, label: 'Title working', description: 'Working' },
    ] } });
    expect(requests).toHaveLength(2);
    expect(requests.map(request => ({ serverId: request.serverId, view: request.view, query: request.query }))).toEqual([
      // Pages are as large as the Home's list contract allows: the picker reads the whole inventory, and each page is a round trip.
      { serverId: 'home-current', view: 'awareness', query: { ...canonicalQuery, includeInactive: true, includeAttention: false, limit: SESSION_LIST_PAGE_MAX_LIMIT } },
      { serverId: 'home-current', view: 'awareness', query: { ...canonicalQuery, includeInactive: true, includeAttention: false, limit: SESSION_LIST_PAGE_MAX_LIMIT, cursor } },
    ]);
  });

  it('names a Session without a title by its folder, never by its id', async () => {
    const untitled = (sessionId: string, path: string | null) => projectSessionAwarenessV1({
      nowMs: 1, sessionId, title: null, lifecycle: {}, runtime: { presence: 'online', active: false }, workspace: path ? { path } : null,
      pending: {}, content: { mode: 'plain' }, currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
    });
    const sessions = [untitled('in-folder', '/work/repo/'), untitled('no-folder', null)];
    const executor = createExecutor({
      sessionList: async () => buildSessionAwarenessListResultV1({ sessions, nextCursor: null, hasNext: false,
        attentionNextCursor: null, attentionHasNext: false }),
    });
    await expect(executor.execute('action.options.resolve', { optionsSourceId: 'sessions' }, {
      surface: 'ui', authority: 'present_user', serverId: 'home-current',
    })).resolves.toMatchObject({ ok: true, result: { options: [
      { value: { serverId: 'home-current', sessionId: 'in-folder' }, label: 'repo' },
      { value: { serverId: 'home-current', sessionId: 'no-folder' }, label: 'Untitled session' },
    ] } });
  });

  it('offers the Usage Session filter the same Home sessions by name, valued as the session id it stores', async () => {
    // The type's own source (`inputTypeOptionsSourceId`), which a Usage Session field reads by default.
    const { resolveInputOptions } = await import('../inputs/inputOptions.js');
    const deps = createExecutorDeps({ sessionList: async () => buildSessionAwarenessListResultV1({
      sessions: [{ v: 1, sessionId: 'orchard', title: 'Orchard and meadow', lifecycle: 'active', runtime: 'idle', freshness: 'live',
        operational: { primary: 'none', reasons: [] }, encryption: 'plain', availability: 'complete' }],
      nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }) });
    await expect(resolveInputOptions({ deps, ctx: { surface: 'ui', authority: 'present_user', serverId: 'home-current' },
      actionId: null, optionsSourceId: 'host-input:usageQuery:session', input: {},
      readFailure: () => null, resolveSessionId: () => null, reviewScope: () => undefined,
    })).resolves.toMatchObject({ ok: true, result: [
      { value: 'orchard', label: 'Orchard and meadow', description: 'Recent' },
    ] });
  });

  it('resolves Action target suggestions as ids through the same ranked Session inventory once', async () => {
    const sessionList = vi.fn(async () => buildSessionAwarenessListResultV1({
      sessions: [
        { v: 1, sessionId: 'recent', title: 'Recent Session', lifecycle: 'active', runtime: 'idle', freshness: 'live',
          operational: { primary: 'none', reasons: [] }, encryption: 'plain', availability: 'complete' },
        { v: 1, sessionId: 'needs', title: 'Needs attention', lifecycle: 'active', runtime: 'waiting', freshness: 'live',
          operational: { primary: 'permission_required', reasons: [] }, encryption: 'plain', availability: 'complete' },
      ], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }));
    const result = await createExecutor({ sessionList }).execute('action.options.resolve', {
      actionId: 'session.open', fieldPath: 'sessionId', optionsSourceId: 'sessions.ids', draftInput: {},
    }, { surface: 'ui', authority: 'present_user', serverId: 'home-current' });
    expect(result).toMatchObject({ ok: true, result: { options: [
      { value: 'needs', label: 'Needs attention', description: 'Needs you' },
      { value: 'recent', label: 'Recent Session', description: 'Recent' },
    ] } });
    // One options request reads each inventory page once; value projection never re-reads it.
    expect(sessionList).toHaveBeenCalledTimes(1);
  });

  describe('one picked Session (point check)', () => {
    const home = 'home-current';
    const context = { surface: 'ui', authority: 'present_user', serverId: home } as const;
    const address = (sessionId: string) => ({ serverId: home, sessionId });
    const awareness = (overrides: Partial<SessionAwarenessProjectionV1> = {}): SessionAwarenessProjectionV1 => ({
      v: 1, sessionId: 'B', title: 'Bound B', lifecycle: 'active', runtime: 'idle', freshness: 'live',
      operational: { primary: 'none', reasons: [] }, encryption: 'plain', availability: 'complete', ...overrides,
    });
    const summary = (id: string) => ({ id, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryptionMode: 'plain' as const, encryption: null });
    const setup = (status: ActionExecutorDeps['sessionStatusGet']) => {
      // Transport boundary only: how many Session pages and single reads the Home is asked for.
      const pages: unknown[] = [];
      const reads: string[] = [];
      const executor = createExecutor({
        sessionList: async request => { pages.push(request); return buildSessionAwarenessListResultV1({
          sessions: [awareness({ sessionId: 'A', title: 'Listed A' }), awareness()],
          nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }); },
        sessionStatusGet: async request => { reads.push(request.sessionId); return await status!(request); },
        widgetAccountScope: () => ({ serverId: home, accountId: 'viewer' }),
      });
      const consumer = (sessionId: string) => ({ kind: 'widget' as const,
        surface: { serverId: home, accountId: 'viewer', owner: { kind: 'home' as const } },
        definition: { kind: 'builtin' as const, id: 'session_summary' }, selectedSession: address(sessionId) });
      const resolve = (sessionId: string) => executor.execute('action.options.resolve', {
        consumer: consumer(sessionId), fieldPath: 'session', values: [address(sessionId)] }, context);
      return { pages, reads, resolve };
    };

    it('checks the picked Session with one direct read and never pages the Session list', async () => {
      const { pages, reads, resolve } = setup(async () => ({ ok: true, session: summary('B'), awareness: awareness() }));
      await expect(resolve('B')).resolves.toMatchObject({ ok: true, result: { options: [
        { value: address('B'), label: 'Bound B', description: 'Recent' },
      ] } });
      expect(reads).toEqual(['B']);
      expect(pages).toHaveLength(0);
    });

    it('reads a saved Usage Session with no Home list requests', async () => {
      const inventory = Array.from({ length: 1_000 }, (_, i) =>
        awareness({ sessionId: `session-${i}`, title: `Work ${i}` }));
      const chosen = inventory[0]!;
      const starts: number[] = [];
      const reads: string[] = [];
      const executor = createExecutor({
        sessionList: async ({ query }) => {
          const start = query?.cursor ? Number(decodeV2SessionListCursorV1(query.cursor)) : 0;
          starts.push(start);
          const end = start + query!.limit!;
          return buildSessionAwarenessListResultV1({
            sessions: inventory.slice(start, end), hasNext: end < inventory.length,
            nextCursor: end < inventory.length ? encodeV2SessionListCursorV1(String(end)) : null,
            attentionNextCursor: null, attentionHasNext: false,
          });
        },
        sessionStatusGet: async ({ sessionId }) => {
          reads.push(sessionId);
          return { ok: true, session: summary(sessionId), awareness: chosen };
        },
        widgetAccountScope: () => ({ serverId: home, accountId: 'viewer' }),
      });
      const consumer = { kind: 'widget', surface: { serverId: home, accountId: 'viewer', owner: { kind: 'home' } },
        definition: { kind: 'builtin', id: 'usage_flow' } };
      const request = { consumer, fieldPath: 'session' };
      await expect(executor.execute('action.options.resolve', request, context))
        .resolves.toMatchObject({ ok: true, result: { options: expect.arrayContaining([{ value: chosen.sessionId,
          label: chosen.title, description: 'Recent' }]) } });
      expect(starts).toEqual([0, 200, 400, 600, 800]);
      starts.length = 0;

      await expect(executor.execute('action.options.resolve', { ...request, values: [chosen.sessionId] }, context))
        .resolves.toMatchObject({ ok: true, result: { options: [
          { value: chosen.sessionId, label: chosen.title, description: 'Recent' },
        ] } });
      expect(starts).toEqual([]);
      expect(reads).toEqual([chosen.sessionId]);
    });

    it.each(['agent', 'token', 'shared Session'] as const)('keeps %s choices in the admitted list', async (kind) => {
      const sessionList = vi.fn(async (_: Parameters<NonNullable<ActionExecutorDeps['sessionList']>>[0]) => buildSessionAwarenessListResultV1({
        sessions: [awareness()], nextCursor: null, hasNext: false,
        attentionNextCursor: null, attentionHasNext: false,
      }));
      const sessionStatusGet = vi.fn(async ({ sessionId }: { sessionId: string }) =>
        ({ session: summary(sessionId), awareness: awareness({ sessionId }) }));
      const executor = createExecutor({ sessionList, sessionStatusGet,
        widgetAccountScope: () => ({ serverId: home, accountId: 'viewer' }) });
      const grant = { v: 1 as const, actions: { families: [], ids: ['widgets.catalog.list', 'session.list'] as const },
        targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null };
      const caller: ActionExecutorContext = kind === 'agent'
        ? { ...context, actionCaller: { kind: 'session', sessionId: 'B', starterDepth: 0, turnDepth: 0 },
          sessionListAccess: 'led_subtree', defaultSessionId: 'B' }
        : kind === 'token'
          ? { ...context, surface: 'api', authority: 'account_automation',
            externalActionCredential: { accountId: 'viewer', principalId: 'token', credentialId: 'token',
              grant: { ...grant, actions: { ...grant.actions, ids: [...grant.actions.ids] } } } }
          : { ...context, rpcSessionAuthorization: { kind: 'session.write', sessionId: 'B' } };
      const request = kind === 'agent' ? { optionsSourceId: 'sessions.ids' }
        : { consumer: { kind: 'widget', surface: { serverId: home, accountId: 'viewer', owner: { kind: 'home' } },
          definition: { kind: 'builtin', id: 'usage_flow' } }, fieldPath: 'session' };
      const listed = await executor.execute('action.options.resolve', request, caller);
      expect(listed).toMatchObject({ ok: true, result: { options: [{ value: 'B', label: 'Bound B' }] } });
      await expect(executor.execute('action.options.resolve', { ...request, values: ['B'] }, caller)).resolves.toEqual(listed);
      await expect(executor.execute('action.options.resolve', { ...request, values: ['outside'] }, caller))
        .resolves.toMatchObject({ ok: true, result: { options: [] } });
      if (kind === 'agent') {
        expect(sessionList.mock.calls).toEqual(Array.from({ length: 3 }, () =>
          [expect.objectContaining({ query: expect.objectContaining({ underSessionId: 'B' }) })]));
      }
      expect(sessionStatusGet).not.toHaveBeenCalled();
    });

    it('still marks a locked Session unavailable, as the inventory does', async () => {
      const { pages, resolve } = setup(async () => ({ ok: true, session: summary('B'),
        awareness: awareness({ title: undefined, encryption: 'locked', availability: 'locked' }) }));
      await expect(resolve('B')).resolves.toMatchObject({ ok: true, result: { options: [
        { value: address('B'), label: 'B', disabled: true },
      ] } });
      expect(pages).toHaveLength(0);
    });

    it('offers nothing for a Session the Home reports gone', async () => {
      const { pages, resolve } = setup(async () => ({ ok: false, code: 'session_not_found' }));
      await expect(resolve('B')).resolves.toMatchObject({ ok: true, result: { options: [] } });
      expect(pages).toHaveLength(0);
    });

    it('reports the direct read failure as it is, without paying the inventory scan', async () => {
      const { pages, resolve } = setup(async () => ({ ok: false, code: 'server_unreachable' }));
      await expect(resolve('B')).resolves.toMatchObject({ ok: false, errorCode: 'server_unreachable' });
      expect(pages).toHaveLength(0);
    });

    it('treats a Session that the host resolved only by prefix as gone', async () => {
      const { resolve } = setup(async () => ({ ok: true, session: summary('Bravo'), awareness: awareness({ sessionId: 'Bravo' }) }));
      await expect(resolve('B')).resolves.toMatchObject({ ok: true, result: { options: [] } });
    });

    it('refuses an archived Session exactly as the inventory scan does', async () => {
      const archived = awareness({ lifecycle: 'archived' });
      const { pages, resolve } = setup(async () => ({ ok: true, session: summary('B'), awareness: archived }));
      await expect(resolve('B')).resolves.toMatchObject({ ok: true, result: { options: [] } });
      expect(pages).toHaveLength(0);
      // The scan applies the same rule even when a Home returns an archived row in the active listing.
      const executor = createExecutor({ widgetAccountScope: () => ({ serverId: home, accountId: 'viewer' }),
        sessionList: async () => buildSessionAwarenessListResultV1({ sessions: [archived, awareness({ sessionId: 'C', title: 'Listed C' })],
          nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }) });
      await expect(executor.execute('action.options.resolve', { optionsSourceId: 'sessions' }, context))
        .resolves.toMatchObject({ ok: true, result: { options: [{ value: address('C') }] } });
    });
  });

  it('narrows any other options source to the requested values through the same inventory read', async () => {
    const machinesList = vi.fn(async () => ({ items: [{ id: 'm1', label: 'One' }, { id: 'm2', label: 'Two' }] }));
    const executor = createExecutor({ machinesList });
    await expect(executor.execute('action.options.resolve', { optionsSourceId: 'sessions.spawn.machines.available',
      values: ['m2'] }, { surface: 'ui', authority: 'present_user', serverId: 'home-current' }))
      .resolves.toMatchObject({ ok: true, result: { options: [{ value: 'm2' }] } });
    expect(machinesList).toHaveBeenCalledTimes(1);
  });

  it('offers each Machine by its id when the inventory rows carry machineId (the UI machines list shape)', async () => {
    const machinesList = vi.fn(async () => ({ items: [{ machineId: 'm1', label: 'Studio' }, { machineId: 'm2', label: 'Laptop' }] }));
    const executor = createExecutor({ machinesList });
    await expect(executor.execute('action.options.resolve', { optionsSourceId: 'sessions.spawn.machines.available' },
      { surface: 'ui', authority: 'present_user', serverId: 'home-current' }))
      .resolves.toMatchObject({ ok: true, result: { options: [{ value: 'm1', label: 'Studio' }, { value: 'm2', label: 'Laptop' }] } });
  });

  it('does not return partial Session options when current read authority is refused on continuation', async () => {
    const executor = createExecutor({ sessionList: async ({ query }) => query?.cursor
      ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }
      : buildSessionAwarenessListResultV1({ sessions: [projectSessionAwarenessV1({
          nowMs: 1, sessionId: 'first', title: 'First', lifecycle: {}, runtime: { presence: 'online', active: false },
          pending: {}, content: { mode: 'plain' }, currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
        })], nextCursor: encodeV2SessionListCursorV1('next'), hasNext: true,
        attentionNextCursor: null, attentionHasNext: false }) });
    await expect(executor.execute('action.options.resolve', { optionsSourceId: 'sessions' }, {
      surface: 'ui', authority: 'present_user', serverId: 'home-current',
    })).resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
  });

  it('prioritizes Project membership across pages without dropping other Home options or readable-state admission', async () => {
    const awareness = (sessionId: string, primary: SessionAwarenessProjectionV1['operational']['primary']): SessionAwarenessProjectionV1 => ({
      v: 1, sessionId, title: `Title ${sessionId}`, lifecycle: 'active', runtime: primary === 'working' ? 'working' : 'idle', freshness: 'live',
      operational: { primary, reasons: [] }, encryption: 'plain', availability: 'complete',
    });
    const cursor = encodeV2SessionListCursorV1('next');
    const executor = createExecutor({ widgetAccountScope: () => ({ serverId: 'home-current', accountId: 'viewer' }),
      // The layout port is the Artifact boundary; membership and options logic stay real.
      widgetSurfaceActions: { project: {
        read: async surface => ({ surface, instances: [], canEdit: true }),
        apply: async () => { throw new Error('Option discovery must not write'); },
      } }, sessionList: async ({ project, query }) => buildSessionAwarenessListResultV1({
        ...(project ? { project } : {}),
        sessions: project
          ? query?.cursor ? [awareness('project-needs', 'permission_required')] : [awareness('project-recent', 'none')]
          : query?.cursor ? [awareness('project-needs', 'permission_required'), { ...awareness('locked', 'none'), title: undefined, encryption: 'locked', availability: 'locked' }]
            : [awareness('other-needs', 'permission_required'), awareness('other-working', 'working'), awareness('project-recent', 'none')],
        nextCursor: query?.cursor ? null : cursor, hasNext: !query?.cursor,
        attentionNextCursor: null, attentionHasNext: false,
      }) });
    const result = await executor.execute('action.options.resolve', {
      consumer: { kind: 'widget', surface: { serverId: 'home-current', accountId: 'viewer', owner: { kind: 'project', projectId: 'anchor' } },
        definition: { kind: 'builtin', id: 'local_services' } }, fieldPath: 'session',
    }, { surface: 'ui', authority: 'present_user', serverId: 'home-current' });
    expect(result).toMatchObject({ ok: true, result: { options: [
      { value: { serverId: 'home-current', sessionId: 'project-needs' }, description: 'Needs you' },
      { value: { serverId: 'home-current', sessionId: 'project-recent' }, description: 'Recent' },
      { value: { serverId: 'home-current', sessionId: 'other-needs' }, description: 'Needs you' },
      { value: { serverId: 'home-current', sessionId: 'other-working' }, description: 'Working' },
      { value: { serverId: 'home-current', sessionId: 'locked' }, label: 'locked', disabled: true },
    ] } });
  });

  it('refuses Session discovery before reading when the autonomous caller has no admitted Session corpus', async () => {
    const sessionList = vi.fn(async () => buildSessionAwarenessListResultV1({ sessions: [], nextCursor: null, hasNext: false }));
    await expect(createExecutor({ sessionList }).execute('action.options.resolve', { optionsSourceId: 'sessions' }, {
      surface: 'agent', authority: 'account_automation', serverId: 'home-current', sessionListAccess: 'unavailable',
    })).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(sessionList).not.toHaveBeenCalled();
  });

  it('requires the actual Session-list grant even when the consuming widget descriptor is granted', async () => {
    const sessionList = vi.fn(async () => buildSessionAwarenessListResultV1({ sessions: [], nextCursor: null, hasNext: false }));
    const surface = { serverId: 'home-current', accountId: 'viewer', owner: { kind: 'home' as const } };
    const definition = { kind: 'builtin' as const, id: 'checks' };
    let descriptorRead = false;
    const executor = createExecutor({ sessionList,
      widgetAccountScope: () => ({ serverId: 'home-current', accountId: 'viewer' }),
      widgetCatalog: { list: async () => {
        descriptorRead = true;
        return [{ definition, title: 'Checks', availability: 'available', instanceCount: 0,
          sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
          fields: [{ path: 'session', title: 'Session', widget: 'select', optionsSourceId: 'sessions' }] } satisfies WidgetCatalogSourceEntryV1];
      } },
    });
    await expect(executor.execute('action.options.resolve', {
      consumer: { kind: 'widget', surface, definition }, fieldPath: 'session',
    }, {
      surface: 'api', authority: 'account_automation', serverId: 'home-current',
      externalActionCredential: { accountId: 'viewer', principalId: 'token', credentialId: 'token', grant: {
        v: 1, actions: { families: [], ids: ['widgets.catalog.list'] }, targets: null,
        approve: false, origins: [], models: null, permissionModes: null, create: null,
      } },
    })).resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(descriptorRead).toBe(true);
    expect(sessionList).not.toHaveBeenCalled();
  });
  it('does not invent a Home identity for Session choices when the host has no selected Home', async () => {
    const sessionList = vi.fn(async () => buildSessionAwarenessListResultV1({ sessions: [], nextCursor: null, hasNext: false }));
    await expect(createExecutor({ sessionList }).execute('action.options.resolve', { optionsSourceId: 'sessions' }, {
      surface: 'ui', authority: 'present_user',
    })).resolves.toMatchObject({ ok: false, errorCode: 'server_not_selected' });
    expect(sessionList).not.toHaveBeenCalled();
  });
  it('requires a marked server query for a subtree read instead of accepting an ignored selector', async () => {
    const executor = createExecutor({ sessionList: async () => ({ sessions: [], nextCursor: null, hasNext: false }) });
    await expect(executor.execute('session.list', { underSessionId: 'lead' }, agentContext))
      .resolves.toMatchObject({ ok: false, errorCode: 'session_list_query_update_required' });
  });
  it('validates list output as a summary or closed marked awareness result', () => {
    const schema = getActionSpec('session.list').outputSchema;
    expect(schema.safeParse({ unrelated: 'not a list' }).success).toBe(false);
    expect(schema.safeParse({
      view: 'awareness', projectionVersion: 2, sessions: [], nextCursor: null, hasNext: false,
    }).success).toBe(false);
    expect(schema.safeParse({
      sessions: [{ id: 'legacy-ui', active: false, presence: 'offline', updatedAt: 10 }], nextCursor: null,
    }).success).toBe(true);
    expect(schema.safeParse({
      sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false,
    }).success).toBe(true);
    expect(schema.safeParse({
      sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null,
    }).success).toBe(false);
    expect(schema.safeParse({
      sessions: [], nextCursor: null, hasNext: false, queryVersion: 1,
    }).success).toBe(false);
    expect(schema.safeParse({
      view: 'awareness', projectionVersion: 1, sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false,
    }).success).toBe(true);
    expect(schema.safeParse({
      view: 'awareness', projectionVersion: 1, sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: null,
    }).success).toBe(false);
  });
  it('retains exact Home and cancellation when the compatibility activity Action acquires awareness', async () => {
    let request: unknown;
    const executor = createExecutor({ sessionActivityGet: async (args) => {
      request = args;
      return { ok: true, sessionId: args.sessionId };
    } });
    const signal = new AbortController().signal;
    await executor.execute('session.activity.get', { sessionId: 'same-id' }, {
      ...agentContext, serverId: 'home-two', signal,
    });
    expect(request).toEqual({ context: expect.objectContaining({ ...agentContext, serverId: 'home-two', signal }), sessionId: 'same-id', serverId: 'home-two', signal });
  });
  it('forwards the canonical Lane 07 query and the admitted context to the listing owner', async () => {
    const sessionList = vi.fn(async () => markSessionListQueryResultV1({
      sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false,
    }));
    const executor = createExecutor({ sessionList });
    const signal = new AbortController().signal;

    const result = await executor.execute('session.list', { query: canonicalQuery }, {
      ...agentContext,
      serverId: 'home-1',
      signal,
    });

    expect(sessionList).toHaveBeenCalledWith({ context: expect.objectContaining({ ...agentContext, serverId: 'home-1', signal }), query: canonicalQuery, serverId: 'home-1', signal });
    expect(result).toMatchObject({ ok: true, result: { queryVersion: 1 } });
  });

  it('rejects a marker-only strict-query summary from the listing dependency', async () => {
    const executor = createExecutor({
      sessionList: async () => ({
        sessions: [], nextCursor: null, hasNext: false, queryVersion: 1,
      }),
    });

    const result = await executor.execute('session.list', { query: canonicalQuery }, agentContext);

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'session_list_query_update_required',
    });
  });

  it('rejects an unmarked summary answer when awareness was explicitly requested', async () => {
    // A host that predates awareness silently ignores `view` and answers with a summary list.
    const sessionList = vi.fn(async () => ({
      sessions: [{ id: 'session-1', createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null }],
      nextCursor: null,
      hasNext: false,
    }));
    const executor = createExecutor({ sessionList });

    const result = await executor.execute('session.list', { view: 'awareness' }, agentContext);

    expect(result).toMatchObject({ ok: false, errorCode: 'awareness_view_unsupported' });
  });

  it('returns the marked awareness result with its marker intact', async () => {
    const payload = buildSessionAwarenessListResultV1({
      sessions: [{
        v: 1,
        sessionId: 'session-1',
        lifecycle: 'active',
        runtime: 'working',
        freshness: 'live',
        operational: { primary: 'working', reasons: ['working'] },
        encryption: 'plain',
        availability: 'complete',
      }],
      nextCursor: 'cursor-2',
      hasNext: true,
    });
    const executor = createExecutor({ sessionList: async () => payload });

    const result = await executor.execute('session.list', { view: 'awareness' }, agentContext);

    expect(result).toEqual({ ok: true, result: payload });
  });

  it('returns strict-query awareness with both continuation families and no query marker', async () => {
    const payload = buildSessionAwarenessListResultV1({
      sessions: [], nextCursor: null, hasNext: false,
      attentionNextCursor: 'attention-next', attentionHasNext: true,
    });
    const executor = createExecutor({ sessionList: async () => payload });

    const result = await executor.execute('session.list', {
      query: canonicalQuery,
      view: 'awareness',
    }, agentContext);

    expect(result).toEqual({ ok: true, result: payload });
    expect(result.result).not.toHaveProperty('queryVersion');
    expect(result.result).toMatchObject({ attentionNextCursor: 'attention-next', attentionHasNext: true });
  });

  it('rejects a predecessor success that silently ignored a strict query', async () => {
    const sessionList = vi.fn(async () => ({
      sessions: [{ id: 'legacy-unfiltered', createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null }],
      nextCursor: null,
      hasNext: false,
    }));
    const executor = createExecutor({ sessionList });
    const query = {
      v: 1, storage: 'active', includeInactive: false, scope: 'my_work', attention: 'any',
      audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
    } as const;

    const result = await executor.execute('session.list', { query }, agentContext);

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'session_list_query_update_required',
    });
  });

  it('passes a listing failure through instead of reporting an unsupported view', async () => {
    const executor = createExecutor({
      sessionList: async () => ({ ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' }),
    });

    const result = await executor.execute('session.list', { view: 'awareness' }, agentContext);

    expect(result).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
  });

  it('normalizes the strict query unavailable response without exposing unrelated error fields', async () => {
    const executor = createExecutor({
      sessionList: async () => {
        throw Object.assign(new Error('private-error-sentinel'), {
          code: 'filtered_session_listing_unavailable',
          details: {
            error: 'not_found',
            code: 'filtered_session_listing_unavailable',
            reason: 'scope',
          },
          responseBody: { privateDiagnostic: 'secret-sentinel' },
        });
      },
    });

    const result = await executor.execute('session.list', { query: canonicalQuery }, agentContext);

    expect(result).toEqual({
      ok: false,
      errorCode: 'filtered_session_listing_unavailable',
      error: 'filtered_session_listing_unavailable',
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'filtered_session_listing_unavailable', httpStatus: null },
      details: {
        error: 'not_found',
        code: 'filtered_session_listing_unavailable',
        reason: 'scope',
      },
    });
    expect(JSON.stringify(result)).not.toContain('sentinel');
  });

  it('does not reinterpret a generic 404 as strict query unavailability', async () => {
    const executor = createExecutor({
      sessionList: async () => {
        throw Object.assign(new Error('Unexpected status from /v2/sessions/query: 404'), {
          response: { status: 404 },
          responseBody: { privateDiagnostic: 'secret-sentinel' },
        });
      },
    });

    const result = await executor.execute('session.list', { query: canonicalQuery }, agentContext);

    expect(result).toEqual({
      ok: false,
      errorCode: 'action_failed',
      error: 'Unexpected status from /v2/sessions/query: 404',
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: 404 },
    });
    expect(JSON.stringify(result)).not.toContain('secret-sentinel');
  });

  it('rejects awareness combined with a message preview at the input boundary', async () => {
    const sessionList = vi.fn(async () => ({ sessions: [] }));
    const executor = createExecutor({ sessionList });

    const result = await executor.execute('session.list', {
      view: 'awareness',
      includeLastMessagePreview: true,
    }, agentContext);

    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionList).not.toHaveBeenCalled();
  });
});

describe('session.activity.get awareness view selector', () => {
  const projection = {
    v: 1,
    sessionId: 'session-1',
    lifecycle: 'active',
    runtime: 'working',
    freshness: 'live',
    operational: { primary: 'working', reasons: ['working'] },
    encryption: 'plain',
    availability: 'complete',
  } as const;
  const compatibilityDigest = {
    ok: true,
    sessionId: 'session-1',
    active: true,
    updatedAt: 2,
    pendingCount: 0,
    pendingPermissionRequestCount: 0,
    pendingUserActionRequestCount: 0,
  } as const;

  function viewFieldOf(actionId: 'session.list' | 'session.activity.get') {
    return getActionSpec(actionId).inputHints?.fields.find((field) => field.path === 'view');
  }

  it('offers Recap only on the single-Session Action view selector', () => {
    const field = viewFieldOf('session.activity.get');
    expect(field?.widget).toBe('select');
    expect(field?.options?.map((option) => option.value)).toEqual(['summary', 'awareness', 'recap']);
    expect(viewFieldOf('session.list')?.options?.map((option) => option.value)).toEqual(['summary', 'awareness']);
  });

  it('accepts the supported view values, keeps omission valid, and rejects anything else', () => {
    const schema = getActionSpec('session.activity.get').inputSchema;
    expect(schema.safeParse({ sessionId: 'session-1' }).success).toBe(true);
    expect(schema.safeParse({ sessionId: 'session-1', view: 'summary' }).success).toBe(true);
    expect(schema.safeParse({ sessionId: 'session-1', view: 'awareness' }).success).toBe(true);
    expect(schema.safeParse({ sessionId: 'session-1', view: 'recap' }).success).toBe(true);
    expect(schema.safeParse({ sessionId: 'session-1', view: 'operational' }).success).toBe(false);
    expect(schema.safeParse({ sessionId: 'session-1', views: 'awareness' }).success).toBe(false);
  });

  it('rejects awareness combined with the retained-window count input', async () => {
    const sessionActivityGet = vi.fn(async () => projection);
    const executor = createExecutor({ sessionActivityGet });

    const result = await executor.execute('session.activity.get', {
      sessionId: 'session-1',
      view: 'awareness',
      windowSeconds: 60,
    }, agentContext);

    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionActivityGet).not.toHaveBeenCalled();
  });

  it('forwards the requested view and returns the canonical awareness projection', async () => {
    const sessionActivityGet = vi.fn(async () => projection);
    const executor = createExecutor({ sessionActivityGet });

    const result = await executor.execute('session.activity.get', {
      sessionId: 'session-1',
      view: 'awareness',
    }, agentContext);

    expect(sessionActivityGet).toHaveBeenCalledWith({
      context: expect.objectContaining(agentContext),
      sessionId: 'session-1',
      view: 'awareness',
    });
    expect(result).toEqual({ ok: true, result: projection });
  });

  it('keeps the released compatibility digest when no view is requested', async () => {
    const sessionActivityGet = vi.fn(async () => compatibilityDigest);
    const executor = createExecutor({ sessionActivityGet });

    const result = await executor.execute('session.activity.get', { sessionId: 'session-1' }, agentContext);

    expect(sessionActivityGet).toHaveBeenCalledWith({ context: expect.objectContaining(agentContext), sessionId: 'session-1' });
    expect(result).toEqual({ ok: true, result: compatibilityDigest });
  });

  it('rejects a compatibility digest when awareness was explicitly requested', async () => {
    // A host that predates the selector ignores `view` and answers with its activity digest.
    const executor = createExecutor({ sessionActivityGet: async () => compatibilityDigest });

    const result = await executor.execute('session.activity.get', {
      sessionId: 'session-1',
      view: 'awareness',
    }, agentContext);

    expect(result).toMatchObject({ ok: false, errorCode: 'awareness_view_unsupported' });
  });

  it('passes an activity failure through instead of reporting an unsupported view', async () => {
    const executor = createExecutor({
      sessionActivityGet: async () => ({ ok: false, errorCode: 'session_not_found', error: 'session_not_found' }),
    });

    const result = await executor.execute('session.activity.get', {
      sessionId: 'session-1',
      view: 'awareness',
    }, agentContext);

    expect(result).toMatchObject({ ok: false, errorCode: 'session_not_found' });
  });
});
