import { describe, expect, it } from 'vitest';

import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '../actionExecutor.js';
import { ACTION_IDS, type ActionId } from '../actionIds.js';
import { ActionRequestAttributionV1Schema } from '../actionRequestAttributionV1.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { TEAM_COMPUTE_ACTION_IDS_V1 } from '../../teams/actionIdsV1.js';
import { getActionSpec } from '../actionSpecs.js';
import { ApprovalRequestV2Schema } from '../../approvals/approvalRequestV1.js';
import { createSessionMembershipReadFixture } from '../../sessions/read/sessionReadBatchV1.testkit.js';
import { resolveInputOptions } from '../../inputs/inputOptions.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { readActionAccountChangeRefusalV1, readActionAccountReadRefusalV1 } from './accountChangeRefusal.js';
import { readActionNamedMachinesV1 } from '../agentStartActions.js';
import { ReviewCommentV1Schema } from '../../reviews/comments/v1.js';

/** An Agent's turn in the owner's Session, caused by `requester`. Its host holds this Session's own Project and computer. */
function turnOf(requester: 'owner' | 'guest' | null, overrides: Partial<ActionExecutorContext> = {}): ActionExecutorContext {
  return {
    surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'owner', actionRequestId: 'request',
    defaultSessionId: 'session', defaultSessionMachineId: 'machine', defaultSessionProjectIds: ['project', 'checkout'], callerPermissionMode: 'safe-yolo',
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    ...(requester ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn',
      requester: { serverId: 'home', accountId: requester }, persona: { serverId: 'home', sessionId: 'session' }, origin: null }) } : {}),
    ...overrides,
  };
}

const absentPorts = new Set(['interceptActionExecution', 'observeActionExecution', 'getCurrentWorkspaceWrites',
  'readActionApprovalProfileId', 'readSessionApprovalConsents', 'runActionOperation']);

/** Every port is a boundary; the names say which one a read reached. `child` was started from this Session. */
function home(ports?: Partial<ActionExecutorDeps>) {
  const reached: string[] = [];
  const deps = new Proxy({}, { get: (_target, port) => typeof port !== 'string' || absentPorts.has(port) ? undefined
    : ports && port in ports ? ports[port as keyof ActionExecutorDeps]
    : port === 'actionAutomations' ? createEmptyActionAutomationPortV1()
    : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 })
    : port === 'sessionRead' ? async ({ sessionIds, underSessionId }: Parameters<NonNullable<ActionExecutorDeps['sessionRead']>>[0]) =>
      createSessionMembershipReadFixture(sessionIds, underSessionId === 'session' ? ['session', 'child'] : [])
    : ports ? undefined : async () => { reached.push(port); return { ok: false, errorCode: 'reached', error: 'reached' }; } }) as ActionExecutorDeps;
  return { deps, executor: createActionExecutor(deps), reached };
}

const refusal = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request') };
const reviewComment = (sessionId: string, reviewId?: string) => ReviewCommentV1Schema.parse({
  v: 1, id: sessionId, threadId: sessionId, accountId: 'owner', projectId: 'project', sessionId,
  ...(reviewId ? { reviewId } : {}), anchor: { kind: 'file', filePath: 'work.ts' },
  snapshot: { kind: 'none', capturedAt: 1 }, body: 'Example', bodyVersion: 1,
  author: { kind: 'user', userId: 'owner' }, state: 'open', flags: {}, dispositions: {}, edits: [],
  transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
});

const isRefusal = (result: unknown) => JSON.stringify(result).includes('Ask the Session owner to send this request');

const page = (owner: object) => ({ surface: { serverId: 'home', accountId: 'owner', owner } });
const memoryQuery = (scope: object) => ({ query: { v: 1, query: 'pay', scope } });
/** Each read with inputs that reach the Account's private content, then inputs of this Session that stay open. */
const reads: readonly (readonly [ActionId, readonly object[], readonly object[]])[] = [
  // The Account's own content has no form that is about this Session.
  ...(['artifact.list', 'artifact.get', 'workflow.definition.list', 'workflow.definition.get', 'prompt_doc.get', 'settings.get', 'secrets.list',
    'machines.list', 'teams.list', 'connectedServices.accounts.list', 'tasks.internal.list', 'projects.list',
    // An Environment, a deployment and a saved Project are known only to the Home.
    'deployments.receipts.list', 'deployments.logs.read', 'deployments.environments.list', 'projects.sources.list', 'review.history.list',
    // A computer answers these with the Account's sign-ins, other work or other Sessions.
    'sessions.external.candidates.list', 'sessions.external.transcript.page', 'sessions.external.transcript.readAfter', 'machines.runs.list', 'machines.agents.list', 'machines.terminal.list', 'machines.terminal.read',
    'plugins.settings.list', 'policy.templates', 'secrets.sources.verify', 'paths.list_recent', 'providers.models.projection',
  ] as const).map(id => [id, [{}], []] as const),
  ['projects.sessionDefaults.get', [{}, { projectRef: { serverId: 'home', projectKey: 'other' } }], [{ projectRef: { serverId: 'home', projectKey: 'project' } }]],
  // Saving a document as a file shows it, so it follows `artifact.get`.
  ['artifact.export', [{ artifactId: 'doc', path: 'copy.png' }], [{ portable: { kind: 'role', document: {} } }]],
  ['approval.request.create', [{ actionId: 'artifact.export', actionArgs: { artifactId: 'doc', path: 'copy.png' }, summary: 'Save a copy', createdBy: { surface: 'agent' } }], []],
  ['projects.inspect', [{ workspace: { workspaceId: 'other' } }], [{ workspace: { workspaceId: 'checkout', machineId: 'machine' } }]],
  ['usage.query', [{ queries: [{ query: {} }] }], []],
  ['reviews.list', [{}], [{ sourceSessionId: 'session' }]],
  ['workflow.run.list', [{}, { workSessionId: 'session' }], [{ originSessionId: 'session' }, { underSessionId: 'session' }]],
  ['action.operations.list', [{}], [{ sessionId: 'session' }]],
  ['memory.search', [memoryQuery({ type: 'global' }), memoryQuery({ type: 'session', sessionId: 'private' })], [memoryQuery({ type: 'session', sessionId: 'session' })]],
  ['memory.get_window', [{}, { sessionId: 'private' }], [{ sessionId: 'session' }]],
  ['execution.run.get', [{ sessionId: null, runId: 'run' }, { sessionId: 'private', runId: 'run' }], [{ sessionId: 'session', runId: 'run' }, { runId: 'run' }]],
  ['execution.run.stop', [{ sessionId: null, runId: 'run' }], [{ runId: 'run' }]],
  ['execution.run.wait', [{ target: { kind: 'detached' }, runId: 'run' }], [{ runId: 'run' }]],
  ['widgets.item.list', [page({ kind: 'home' }), page({ kind: 'project', projectId: 'project' })], [page({ kind: 'sessionBoard', sessionId: 'session' })]],
  ['scm.status.snapshot', [], [{ cwd: '/work' }]],
  // What Happier and its Agents can do, and what the Agent works with.
  ['action.spec.search', [], [{ query: 'run' }]], ['skills.list', [], [{}]], ['session.transcript.get', [], [{ sessionId: 'session' }]],
  ['providers.models.list', [], [{}]], ['agents.backends.list', [], [{}]],
];

/** Where an input's schema has a computer, or a place whose computer only the Home knows. */
function computerFields(schema: unknown): ReadonlySet<string> {
  const found = new Set<string>();
  const visit = (value: unknown, path: readonly string[], seen: readonly unknown[]) => {
    const def = (value as { _zod?: { def?: Record<string, unknown> } } | undefined)?._zod?.def;
    if (!def || seen.includes(value)) return;
    const next = (child: unknown, key?: string) => visit(child, key === undefined ? path : [...path, key], [...seen, value]);
    if (def.type === 'object') for (const [key, child] of Object.entries(def.shape as object)) {
      // Models have no place of work, and `after` repeats what a wait already returned.
      if (key === 'nativeDelivery' || key === 'after') continue;
      if (/^(?:machine|pool|managed|environment)Ids?$|MachineIds?$/.test(key)) found.add([...path, key].join('.'));
      next(child, key);
    }
    else if (def.type === 'array') next(def.element, '0');
    else if (def.type === 'union') (def.options as unknown[]).forEach(option => next(option));
    else if (def.type === 'intersection') { next(def.left); next(def.right); }
    else if (def.type === 'pipe') { next(def.in); next(def.out); }
    else if (def.type === 'lazy') next((def.getter as () => unknown)());
    else if (def.type === 'record') next(def.valueType, 'entry');
    else next(def.innerType);
  };
  visit(schema, [], []);
  return found;
}

function inputNaming(path: string): Record<string, unknown> {
  return path.split('.').reduceRight<unknown>((value, key) => key === '0' ? [value] : { [key]: value }, 'laptop') as Record<string, unknown>;
}

const ids = { account: '11111111-1111-4111-8111-111111111111', project: '22222222-2222-4222-8222-222222222222' };

describe('What a guest\'s work may read', () => {
  it('keeps the owner\'s Agent list out of work without a Session', () => {
    expect(readActionAccountReadRefusalV1('agents.backends.list', {}, turnOf('guest', { defaultSessionId: undefined }))).toMatchObject(refusal);
    expect(readActionAccountReadRefusalV1('agents.backends.list', {}, turnOf('owner', { defaultSessionId: undefined }))).toBeNull();
  });
  it.each(reads)('%s', async (actionId, refused, open) => {
    for (const input of refused) {
      const { executor, reached } = home();
      expect(await executor.execute(actionId, input, turnOf('guest')), JSON.stringify(input)).toMatchObject(refusal);
      expect(reached, 'nothing is read first').toEqual([]);
      for (const context of [turnOf('owner'), turnOf(null), turnOf('guest', { runtimeAccountId: 'guest' })]) {
        expect(isRefusal(await home().executor.execute(actionId, input, context)), JSON.stringify(input)).toBe(false);
      }
    }
    for (const input of open) expect(isRefusal(await home().executor.execute(actionId, input, turnOf('guest'))), JSON.stringify(input)).toBe(false);
  });

  it('refuses every read placed on the Account unless its answer is declared, and never the owner\'s own', () => {
    const placed = ACTION_IDS.map(id => getActionSpec(id)).filter(spec => spec.executionPlacement === 'account' && spec.sideEffectClass === 'read');
    const refused = placed.filter(spec => readActionAccountReadRefusalV1(spec.id, {}, turnOf('guest')) !== null);
    expect(refused.length).toBeGreaterThan(placed.length / 2);
    for (const id of ACTION_IDS) for (const own of [turnOf('owner'), turnOf(null)]) expect(readActionAccountReadRefusalV1(id, {}, own), id).toBeNull();
  });

  it('knows this Session\'s Project only from its host', () => {
    const input = { projectRef: { serverId: 'home', projectKey: 'project' } };
    expect(readActionAccountReadRefusalV1('projects.sessionDefaults.get', input, turnOf('guest'))).toBeNull();
    for (const defaultSessionProjectIds of [undefined, [], ['other']]) {
      expect(readActionAccountReadRefusalV1('projects.sessionDefaults.get', input, turnOf('guest', { defaultSessionProjectIds }))).toMatchObject(refusal);
    }
  });

  it('lets no Action that can name another computer, or a place on one, pass without a decision', () => {
    const undecided = new Set<string>();
    let named = 0;
    for (const id of ACTION_IDS) {
      const spec = getActionSpec(id);
      // The App decides for its own Actions.
      if (spec.executionPlacement === 'client') continue;
      for (const path of computerFields(spec.inputSchema)) {
        // What a Board item shows is content; its files come from the calling Session's folder.
        if (id === 'session.board.item.upsert' && path.startsWith('item.')) continue;
        const input = inputNaming(path);
        named += 1;
        if (!readActionAccountReadRefusalV1(id, input, turnOf('guest')) && !readActionAccountChangeRefusalV1(id, input, turnOf('guest'))
          && readActionNamedMachinesV1(id, input, turnOf('guest')).length === 0) undecided.add(id);
      }
    }
    expect(named).toBeGreaterThan(800);
    expect([...undecided]).toEqual([]);
  });

  it('refuses Team provider changes requested by someone else in a shared Session', () => {
    const { set, connect, replaceKey, remove } = TEAM_COMPUTE_ACTION_IDS_V1;
    for (const actionId of [set, connect, replaceKey, remove]) {
      expect(readActionAccountChangeRefusalV1(actionId, { teamId: 'team' }, turnOf('guest')), actionId)
        .toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect(readActionAccountChangeRefusalV1(actionId, { teamId: 'team' }, turnOf('owner')), actionId).toBeNull();
    }
  });

  it('reads the Discussion a request came from and no other', () => {
    const from = turnOf('guest');
    const asked = { ...from, actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ ...from.actionRequestAttributionV1,
      origin: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'asking' }, messageId: 'message' } }) };
    expect(readActionAccountReadRefusalV1('discussion.read', { discussionId: 'asking' }, asked)).toBeNull();
    expect(readActionAccountReadRefusalV1('discussion.read', { discussionId: 'private' }, asked)).toMatchObject(refusal);
    expect(readActionAccountReadRefusalV1('discussion.read', { discussionId: 'asking' }, from)).toMatchObject(refusal);
  });

  it('shows the Asks of this Session\'s work and no others', async () => {
    const ask = (sessionId: string) => ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', actionId: 'session.archive', summary: 'Archive', actionArgs: { sessionId },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        serverId: 'home', serverIdentityId: 'home', sessionId, actionId: 'session.archive', requestId: 'request' } });
    const listed: unknown[] = [];
    const { executor } = home({ approvalsGet: async ({ artifactId }) => ask(artifactId), approvalsList: async request => { listed.push(request.sessionId); return { items: [] }; } });
    const get = (artifactId: string, requester: 'owner' | 'guest') => executor.execute('approval.request.get', { artifactId }, turnOf(requester));
    expect(await get('session', 'guest')).toMatchObject({ ok: true });
    expect(await get('private', 'guest')).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
    expect(await get('private', 'owner')).toMatchObject({ ok: true });
    await executor.execute('approval.request.list', {}, turnOf('guest'));
    await executor.execute('approval.request.list', {}, turnOf('owner'));
    expect(listed).toEqual(['session', undefined]);
    expect(await executor.execute('approval.request.list', {}, turnOf('guest', { defaultSessionId: undefined,
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'safe-yolo' } } }))).toMatchObject(refusal);
  });

  it('limits a plural Review list requested by a guest to this Session and those it leads', async () => {
    const page = { items: [], cursor: null };
    const reads: unknown[] = [];
    const { executor } = home({ homeDomainAction: async ({ input }) => { reads.push(input); return page; } });
    const context = turnOf('guest');
    const admitted = { sourceSessionIds: ['session', 'child'] };
    expect(readActionAccountReadRefusalV1('reviews.list', admitted, context)).toBeNull();
    expect(await executor.execute('reviews.list', admitted, context)).toEqual({ ok: true, result: page });
    expect(await executor.execute('reviews.list', { sourceSessionIds: ['session', 'private'] }, context)).toMatchObject(refusal);
    expect(await executor.execute('reviews.list', { ...admitted, spaceId: 'space', spaceMembershipMode: 'filter_or_manual' }, context)).toMatchObject(refusal);
    expect(await executor.execute('reviews.list', { sourceSessionId: 'session', spaceId: 'space' }, context)).toMatchObject(refusal);
    expect(reads).toEqual([expect.objectContaining(admitted)]);
  });

  it('opens a Review of this Session or one it leads', async () => {
    const review = (sourceSessionId: string | null) => ({ review: { reviewId: 'review', projectSourceId: null, workflowId: null, subjectKind: 'comparison',
      sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, sourceSessionId,
      createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
      human: { reviewId: 'review', roundOrdinal: 1, requests: [], verdicts: [], needsYou: null } });
    const read = async (sourceSessionId: string | null, requester: 'owner' | 'guest') => isRefusal(await home({
      homeDomainAction: async () => review(sourceSessionId) }).executor.execute('review.get', { reviewId: 'review' }, turnOf(requester)));
    expect([await read('session', 'guest'), await read('child', 'guest'), await read('private', 'guest'), await read(null, 'guest')]).toEqual([false, false, true, true]);
    expect(await read('private', 'owner')).toBe(false);
  });

  it("answers a turn another person asked for only from this Session's Reviews", async () => {
    const anchor = { kind: 'file', filePath: 'work.ts' };
    const snapshot = { kind: 'none', capturedAt: 1 };
    const openedReviews: string[] = [];
    const applyAllowed = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'review.apply': ['agent'] } });
    const writes: string[] = [];
    const { executor } = home({
      readActionsSettings: () => applyAllowed,
      homeDomainAction: async ({ input }) => {
        const { reviewId } = input as { reviewId: string };
        openedReviews.push(reviewId);
        return { review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison',
          sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
          sourceSessionId: reviewId, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
          human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: null } };
      },
      reviewCommentAction: async ({ actionId, input }) => {
        const { reviewId, commentId, sessionId } = input as Record<string, string | undefined>;
        if (actionId === 'reviews.comments.get') {
          return { comment: reviewComment(commentId ?? 'session', reviewId ?? (commentId === 'private' ? 'private' : undefined)) };
        }
        if (actionId === 'reviews.comments.list') {
          const listed = (input as { commentIds?: string[] }).commentIds?.[0] ?? reviewId ?? sessionId ?? 'session';
          return { items: [reviewComment(listed, reviewId ?? (listed === 'private' ? 'private' : undefined))], cursor: null };
        }
        writes.push(actionId);
        const row = reviewComment(reviewId ?? 'private', reviewId);
        if (actionId === 'reviews.comments.reply') return { parent: row, comment: row };
        if (actionId === 'reviews.comments.create') return { comment: row, replayed: false };
        return { comment: row };
      },
    });
    const principal: ActionExecutorContext['reviewCommentPrincipal'] = {
      actor: { kind: 'agent', agentId: 'happier.agent.claude/claude', sessionId: 'session' },
    };
    const asked = turnOf('guest', { reviewCommentPrincipal: principal });
    const unknown = turnOf(null, { reviewCommentPrincipal: principal,
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ ...asked.actionRequestAttributionV1, requester: null, fromAnotherPerson: true }) });
    expect(await executor.execute('review.get', { reviewId: 'private' }, asked)).toMatchObject(refusal);
    for (const context of [asked, unknown]) {
      expect.soft(await executor.execute('reviews.comments.list', { reviewId: 'private' }, context)).toMatchObject(refusal);
      expect.soft(await executor.execute('reviews.comments.get', { reviewId: 'private', commentId: 'private' }, context)).toMatchObject(refusal);
      expect.soft(await executor.execute('reviews.comments.get', { commentId: 'private' }, context)).toMatchObject(refusal);
      expect.soft(await executor.execute('reviews.comments.list', { sessionId: 'private' }, context)).toMatchObject(refusal);
      expect.soft(await executor.execute('reviews.comments.list', { commentIds: ['private'], allPages: true }, context)).toMatchObject(refusal);
    }
    for (const reviewId of ['session', 'child']) {
      expect(await executor.execute('reviews.comments.list', { reviewId }, asked)).toMatchObject({ ok: true });
    }
    expect(await executor.execute('reviews.comments.get', { commentId: 'session' }, asked)).toMatchObject({ ok: true });
    expect(await executor.execute('reviews.comments.list', { sessionId: 'session' }, asked)).toMatchObject({ ok: true });
    // Home answers these two from their own Session and Workflow.
    expect.soft(await executor.execute('reviews.comments.list', {}, asked)).toMatchObject({ ok: true });
    expect.soft(await executor.execute('reviews.comments.list', {}, { ...asked, reviewCommentPrincipal: undefined, defaultSessionId: undefined,
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'safe-yolo' } } }))
      .toMatchObject({ ok: true });
    const finding = { id: 'f1', title: 'Example', severity: 'low', category: 'correctness', summary: 'Example',
      comment: { id: 'private', state: 'open', serverRevision: 1, projectId: 'project' } };
    expect.soft(await executor.execute('review.apply', { sessionId: 'session', reviews: [{ runId: 'run', findings: [finding] }] }, asked)).toMatchObject(refusal);
    const target = { reviewId: 'private', commentId: 'private', expectedServerRevision: 1, clientMutationId: 'change' };
    const evidence = [{ kind: 'reasoning', message: 'Checked' }];
    const changes: readonly [ActionId, object][] = [
      ['reviews.comments.transition', { ...target, toState: 'resolved', expectedState: 'open', reason: 'Done' }],
      ['reviews.comments.reply', { reviewId: 'private', parentCommentId: 'private', body: 'Checked', expectedParentServerRevision: 1, clientMutationId: 'reply' }],
      ['reviews.comments.create', { reviewId: 'private', anchor, snapshot, body: 'Checked', clientMutationId: 'create' }],
      ['reviews.comments.attachEvidence', { ...target, evidence }],
      ['reviews.comments.attachEvidence', { commentId: 'private', projectId: 'project', expectedServerRevision: 1, clientMutationId: 'evidence', evidence }],
    ];
    for (const [actionId, input] of changes) {
      expect.soft(await executor.execute(actionId, input, asked), actionId).toMatchObject(refusal);
    }
    expect.soft(writes).toEqual([]);
    expect(await executor.execute('reviews.comments.attachEvidence', { ...target, reviewId: 'child', commentId: 'child', evidence }, asked))
      .toMatchObject({ ok: true });
    const before = openedReviews.length;
    const own = turnOf('owner', { reviewCommentPrincipal: principal });
    expect(await executor.execute('reviews.comments.get', { reviewId: 'private', commentId: 'private' }, own)).toMatchObject({ ok: true });
    expect(await executor.execute('reviews.comments.attachEvidence', { ...target, evidence }, own)).toMatchObject({ ok: true });
    expect(openedReviews).toHaveLength(before);
  });

  it.each([
    { name: 'one Review', lastReview: 'session', opened: ['session'], denied: false },
    { name: 'two allowed Reviews', lastReview: 'child', opened: ['session', 'child'], denied: false },
    { name: 'a Review from another Session', lastReview: 'private', opened: ['session', 'private'], denied: true },
  ])('batches twenty named comments for $name', async ({ lastReview, opened, denied }) => {
    const rows = Array.from({ length: 20 }, (_, i) => {
      const sessionId = i === 19 ? lastReview : 'session';
      const id = `comment-${i}`;
      return { ...reviewComment(sessionId, sessionId), id, threadId: id };
    });
    const commentIds = rows.map(row => row.id);
    const reads: string[] = [];
    const openedReviews: string[] = [];
    const { executor } = home({
      homeDomainAction: async ({ input }) => {
        const { reviewId } = input as { reviewId: string };
        openedReviews.push(reviewId);
        return { review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison',
          sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2,
          sourceSessionId: reviewId, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } } };
      },
      reviewCommentAction: async ({ actionId, input }) => {
        reads.push(actionId);
        if (actionId === 'reviews.comments.get') {
          return { comment: rows.find(row => row.id === (input as { commentId: string }).commentId) };
        }
        const target = input as { commentIds: string[] };
        return { items: rows.filter(row => target.commentIds.includes(row.id)), cursor: null };
      },
    });
    const context = turnOf('guest', { reviewCommentPrincipal: {
      actor: { kind: 'agent', agentId: 'happier.agent.claude/claude', sessionId: 'session' },
    } });
    const result = await executor.execute('reviews.comments.list', { commentIds }, context);
    expect(result).toMatchObject(denied ? refusal : { ok: true, result: { items: rows } });
    // One admission list and, if admitted, the list the caller requested.
    expect(reads).toEqual(denied ? ['reviews.comments.list'] : ['reviews.comments.list', 'reviews.comments.list']);
    expect(openedReviews).toEqual(opened);
  });

  it('refuses a targeted comment list when one of the named comments belongs to another Session', async () => {
    const { executor } = home({
      reviewCommentAction: async ({ actionId, input }) => {
        if (actionId === 'reviews.comments.get') {
          const { commentId } = input as { commentId: string };
          return { comment: reviewComment(commentId) };
        }
        // The first page in this Session can contain only the first target.
        return { items: [reviewComment('session')], cursor: null };
      },
    });
    const context = turnOf('guest', { reviewCommentPrincipal: {
      actor: { kind: 'agent', agentId: 'happier.agent.claude/claude', sessionId: 'session' },
    } });
    expect(await executor.execute('reviews.comments.list', { commentIds: ['session'], limit: 1 }, context)).toMatchObject({ ok: true });
    expect(await executor.execute('reviews.comments.list', { commentIds: ['session', 'private'], limit: 1 }, context)).toMatchObject(refusal);
  });

  it('reads Project memory, never the Account memory, and lists none', async () => {
    const reached: string[] = [];
    const ref = (artifactId: string) => ({ kind: 'doc' as const, artifactId, serverId: 'home' });
    const { executor } = home({ memoryLibrary: { serverId: 'home', randomId: () => 'new', readExposure: async () => { throw new Error('unused'); },
      store: { read: async (artifactId: string) => { reached.push(artifactId); throw Object.assign(new Error('gone'), { code: 'memory_doc_invalid' }); } },
      readScopeContext: async () => ({ entries: [{ id: 'account.memory', ref: ref(ids.account), enabled: true, placement: 'system_append' }], safety: 'safe', attachMemory: async () => true }),
    } as unknown as ActionExecutorDeps['memoryLibrary'] });
    const read = (artifactId: string, requester: 'owner' | 'guest') => executor.execute('memory.read', { ref: ref(artifactId) }, turnOf(requester));
    expect(await read(ids.account, 'guest')).toMatchObject(refusal);
    expect(await executor.execute('memory.list', {}, turnOf('guest'))).toMatchObject(refusal);
    expect(reached).toEqual([]);
    await read(ids.project, 'guest');
    await read(ids.account, 'owner');
    expect(reached).toEqual([ids.project, ids.account]);
  });

  it('offers no choices that name the owner\'s Sessions, computers or accounts', async () => {
    const choices = async (optionsSourceId: string, requester: 'owner' | 'guest', values?: string[]) => {
      const { deps, reached } = home();
      const result = await resolveInputOptions({ deps, ctx: turnOf(requester), actionId: 'session.spawn_new', optionsSourceId, input: {}, values,
        readFailure: () => null, resolveSessionId: () => 'session' });
      return { refused: isRefusal(result), reached };
    };
    for (const source of ['sessions', 'sessions.spawn.machines.available', 'sessions.spawn.connected_services.available', 'agents.models.available', 'a.source.nobody.declared']) {
      expect(await choices(source, 'guest'), source).toEqual({ refused: true, reached: [] });
      expect((await choices(source, 'owner')).refused, source).toBe(false);
    }
    for (const id of ['session', 'private']) {
      expect(await choices('host-input:usageQuery:session', 'guest', [id]))
        .toEqual(await choices('host-input:usageQuery:session', 'guest'));
      expect(await choices('host-input:usageQuery:session', 'guest', [id])).toEqual({ refused: true, reached: [] });
    }
    expect((await choices('session.modes.available', 'guest')).refused).toBe(false);
  });
});
