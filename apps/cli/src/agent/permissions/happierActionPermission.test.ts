import { describe, expect, it } from 'vitest';

import { resolveNativeSteerAuthority } from '@happier-dev/agent-session-host/nativeSessionInput';
import type { ActionId, SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';
import { ReviewVerificationScopeV1Schema, type ReviewVerificationScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { readToolPermissionFacts, resolveImmediateToolPermission, type ToolPermissionCallContext } from './providerEnforced/immediatePolicy';
import { createHappierActionIngressExecutor } from './happierActionPermission';

const callerSession = { sessionId: 'caller-session', serverId: 'home' };
const targetResult = { ok: true, result: null } as const;
const ownSessionControls = [
  ['session.mode.set', { modeId: 'default' }],
  ['session.goal.set', { objective: 'Review the patch' }],
  ['session.goal.clear', {}],
] as const;

describe('Try it Action ingress', () => {
  const view = { browserSessionId: callerSession.sessionId, viewId: 'attempt-view' };
  const scope = { reviewId: 'review', verify: true as const,
    tryIt: { browserSessionId: view.browserSessionId, viewIds: [view.viewId], origin: 'https://ledger.example.test' } };
  const open = { ...view, kind: 'openView', commandId: 'open', platform: 'web', engineOverride: 'managed',
    target: { kind: 'externalUrl', targetId: 'ledger', url: 'https://ledger.example.test/app' } };
  const refused = { ok: false, errorCode: 'permission_exceeds_ceiling' };
  function ingressFor(readScope: () => ReviewVerificationScopeV1 | undefined = () => scope) {
    return createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      readPermission: () => ({ mode: 'read-only', witness: { causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only', reviewVerification: readScope(),
      } } }),
      callerSession,
    });
  }

  it('lets a Try it Session tester request a confidential fill on its assigned view', async () => {
    const ingress = ingressFor();
    expect(await ingress.execute('browser.automation.secret.fill', { ...view, origin: scope.tryIt.origin }))
      .toEqual(targetResult);
  });

  it.each(['other view', 'other Browser session', 'other origin', 'repair', 'Plan', 'ordinary Read only'] as const)(
    'refuses a confidential fill in %s', async (kind) => {
      const reviewVerification = kind === 'ordinary Read only' ? undefined : kind === 'repair'
        ? { verify: true as const, tryIt: scope.tryIt } : scope;
      const ingress = createHappierActionIngressExecutor({
        executor: { execute: async () => { throw new Error('The denied fill reached the executor'); } },
        readPermission: () => ({ mode: 'read-only', witness: { causalPermissionAuthority: {
          kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only', reviewVerification,
        } }, ...(kind === 'Plan' ? { sessionModeKind: 'plan' as const } : {}) }),
        callerSession,
      });
      expect(await ingress.execute('browser.automation.secret.fill', { ...view,
        viewId: kind === 'other view' ? 'other-view' : view.viewId,
        browserSessionId: kind === 'other Browser session' ? 'other-browser' : view.browserSessionId,
        origin: kind === 'other origin' ? 'https://other.example.test' : scope.tryIt.origin,
      })).toMatchObject(refused);
    },
  );

  it('lets the admitted turn open its view and expires the exception on the next turn', async () => {
    let current: typeof scope | undefined = scope;
    const ingress = ingressFor(() => current);
    expect(await ingress.execute('browser.view.open', open)).toEqual(targetResult);
    current = undefined;
    expect(await ingress.execute('browser.view.open', open)).toMatchObject(refused);
  });

  it('keeps the running attempt open when its person adds an expectation, and gives another person no part in it', async () => {
    const attributionOf = (accountId: string) => ({ requestRef: accountId, requester: { serverId: 'home', accountId }, persona: callerSession, origin: null });
    const admitted = { inputId: 'try-it', turnId: 'turn', userMessageSeq: 1, userMessageSeqs: [1], actionRequestAttributionV1: attributionOf('owner'),
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const, reviewVerification: scope } };
    const added = (accountId: string, reviewVerification?: ReviewVerificationScopeV1) => resolveNativeSteerAuthority(admitted, {
      inputId: 'added', actionRequestAttributionV1: attributionOf(accountId),
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only', ...(reviewVerification ? { reviewVerification } : {}) },
    });
    const ingressAfter = (causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1 | undefined) => createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult }, callerSession,
      readPermission: () => ({ mode: 'read-only', witness: { ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}) } }),
    });

    const joined = added('owner');
    expect(joined?.inputId).toBe('try-it');
    const ingress = ingressAfter(joined?.permissionAuthority);
    expect(await ingress.execute('browser.automation.tap', view)).toEqual(targetResult);
    expect(await ingress.execute('browser.automation.tap', { ...view, viewId: 'other-attempt' })).toMatchObject(refused);
    expect(await ingress.execute('scm.suggestion.apply', { path: '/repo/file', content: 'changed' })).toMatchObject(refused);
    const ownScope = { ...scope, tryIt: { ...scope.tryIt, viewIds: ['later-view'] } };
    expect(added('owner', ownScope)).toMatchObject({ inputId: 'added', permissionAuthority: { reviewVerification: ownScope } });
    expect(added('other')).toBeNull();
  });

  it('tells the tester that its input was not readable JSON', async () => {
    expect(await ingressFor().execute('browser.automation.check', JSON.stringify(view).slice(0, -1))).toMatchObject({
      ...refused, error: expect.stringContaining('valid JSON'),
    });
  });

  it('explains why the observed Try it open without an engine was refused', async () => {
    const round1View = {
      browserSessionId: '4e49b04f-3a85-4c7c-94a0-93a653398648',
      viewId: '44151a78-47a0-561f-8f35-0f939b819366',
    };
    const ledgerOrigin = 'http://127.0.0.1:39430';
    const missingEngine = { ...round1View, commandId: `open-${round1View.viewId}`, kind: 'openView', platform: 'web',
      target: { kind: 'externalUrl', targetId: 'ledger', url: `${ledgerOrigin}/` } };
    const ingress = ingressFor(() => ({ ...scope, tryIt: {
      browserSessionId: round1View.browserSessionId, viewIds: [round1View.viewId], origin: ledgerOrigin,
    } }));

    expect(await ingress.execute('browser.view.open', missingEngine)).toMatchObject({
      ...refused, error: expect.stringContaining('engineOverride "managed"'),
    });
    const corrected = { ...missingEngine, engineOverride: 'managed' };
    expect(await ingress.execute('browser.view.open', corrected)).toEqual(targetResult);
    expect(await ingress.execute('browser.view.open', { ...corrected, viewId: 'foreign-view' })).toMatchObject({
      ...refused, error: expect.stringContaining(`viewId "${round1View.viewId}"`),
    });
    expect(await ingress.execute('browser.view.open', {
      ...corrected, target: { ...corrected.target, url: 'https://other.example.test/' },
    })).toMatchObject({ ...refused, error: expect.stringContaining(`Open only ${ledgerOrigin}`) });
  });

  it('names the assigned address when the observed Try it check supplies an empty object', async () => {
    const round2View = {
      browserSessionId: 'a25be4f5-57f7-4535-be87-0fba797cf1e8',
      viewId: 'cbd4aff7-b6fe-57a4-a934-7168130a90fd',
    };
    const ingress = ingressFor(() => ({ ...scope, tryIt: {
      browserSessionId: round2View.browserSessionId, viewIds: [round2View.viewId], origin: 'http://127.0.0.1:39430',
    } }));

    expect(await ingress.execute('browser.automation.check', {})).toMatchObject({
      ...refused, error: expect.stringContaining(`Pass browserSessionId "${round2View.browserSessionId}" and viewId "${round2View.viewId}"`),
    });
    expect(await ingress.execute('browser.automation.check', round2View)).toEqual(targetResult);
    const generic = { ...refused, error: 'permission_exceeds_ceiling: This Action is unavailable in read-only mode.' };
    expect(await ingressFor(() => undefined).execute('browser.automation.check', {})).toMatchObject(generic);
    expect(await ingress.execute('browser.diagnostics.eval', {})).toMatchObject(generic);
  });

  it('reloads only the admitted Try it view', async () => {
    const ingress = ingressFor();
    expect(await ingress.execute('browser.automation.reload', view)).toEqual(targetResult);
    expect(await ingress.execute('browser.automation.reload', { ...view, viewId: 'other-attempt' })).toMatchObject(refused);
  });

  it.each(['browser.view.list', 'browser.recording.status', 'browser.diagnostics.snapshot'] as const)(
    'retains the ordinary read-only Action %s during Try it', async actionId => {
      expect(await ingressFor().execute(actionId, view)).toEqual(targetResult);
    },
  );

  it('keeps Browser effects inside the admitted attempt and preserves the workspace ceiling', async () => {
    const ingress = ingressFor();
    expect(await ingress.execute('browser.automation.check', { ...view })).toEqual(targetResult);
    expect(await ingress.execute('browser.view.open', { ...open, viewId: 'other-attempt' })).toMatchObject(refused);
    expect(await ingress.execute('browser.view.open', { ...open, target: { ...open.target, url: 'https://other.example.test' } })).toMatchObject(refused);
    expect(await ingress.execute('browser.view.open', { ...open, currentUrl: 'https://other.example.test' })).toMatchObject(refused);
    expect(await ingress.execute('browser.automation.check', { ...view, browserSessionId: 'other-session' })).toMatchObject(refused);
    expect(await ingress.execute('browser.recording.stop', { recordingId: 'recording' })).toMatchObject({
      ...refused, error: expect.stringContaining('Pass expectedView with browserSessionId "caller-session" and viewId "attempt-view".'),
    });
    expect(await ingress.execute('browser.diagnostics.eval', view)).toMatchObject(refused);
    expect(await ingress.execute('scm.suggestion.apply', { path: '/repo/file', content: 'changed' })).toMatchObject(refused);
    expect(await ingress.execute('reviews.comments.setDisposition', { reviewId: scope.reviewId, disposition: 'suggest_fix' })).toMatchObject(refused);
  });
  it('confines locator repair to its admitted Browser and preserves the native read-only ceiling', async () => {
    const repair = ReviewVerificationScopeV1Schema.parse({ verify: true,
      tryIt: { browserSessionId: view.browserSessionId, viewIds: [view.viewId], profileIdsByView: { [view.viewId]: 'saved' } } });
    const ingress = ingressFor(() => repair);
    const repairOpen = { ...open, profileId: 'saved', target: { ...open.target, url: 'http://localhost:3000/test' } };
    expect(await ingress.execute('browser.view.open', repairOpen)).toEqual(targetResult);
    for (const actionId of ['browser.automation.click', 'browser.automation.check'] as const) {
      expect(await ingress.execute(actionId, view)).toEqual(targetResult);
      expect(await ingress.execute(actionId, { ...view, viewId: 'another-view' })).toMatchObject(refused);
      expect(await ingress.execute(actionId, { ...view, browserSessionId: 'another-session' })).toMatchObject(refused);
      expect(await ingress.execute(actionId, { ...view, viewerId: 'another-viewer' })).toMatchObject(refused);
    }
    expect(await ingress.execute('browser.view.open', { ...repairOpen, openerViewId: 'opener' })).toMatchObject(refused);
    expect(await ingress.execute('browser.view.open', { ...repairOpen, profileId: 'another-profile' })).toMatchObject(refused);
    expect(await ingress.execute('browser.recording.start', { ...view, captureKind: 'cdpScreencast' })).toMatchObject(refused);
    expect(await ingress.execute('reviews.comments.setDisposition', { reviewId: scope.reviewId, disposition: 'suggest_fix' })).toMatchObject(refused);

    for (const [toolName, toolInput, origin] of [
      ['Bash', { command: 'touch changed.txt' }, 'host_acp_terminal'],
      ['writeTextFile', { path: '/repo/file', content: 'changed' }, 'host_acp_fs_write'],
    ] as const) {
      const context: ToolPermissionCallContext = { origin, causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only', reviewVerification: repair,
      } };
      const facts = readToolPermissionFacts({ toolName, context, currentMode: 'default', readMcpToolContext: () => null });
      expect(resolveImmediateToolPermission({ toolName, toolInput, context, facts })).toMatchObject({
        decision: 'denied', reasonCode: 'permission_exceeds_ceiling',
      });
    }
  });
});

describe('Happier Action ingress in native Plan', () => {
  it('lets a host-admitted verifier only suggest a disposition for findings of its Review', async () => {
    const admission = { reviewId: 'bound-review', verify: true as const };
    const permission = { mode: 'read-only' as const, witness: null, reviewVerification: admission };
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      readPermission: () => permission,
    });

    for (const disposition of ['suggest_fix', 'suggest_ignore'] as const) {
      expect(await ingress.execute('reviews.comments.setDisposition', { reviewId: admission.reviewId, disposition })).toEqual(targetResult);
    }
    for (const [actionId, input] of [
      ['reviews.comments.setDisposition', { reviewId: 'other-review', disposition: 'suggest_fix' }],
      ['reviews.comments.setDisposition', { reviewId: admission.reviewId, disposition: 'satisfied' }],
      ['reviews.comments.setDisposition', { reviewId: admission.reviewId }],
      ['reviews.comments.transition', { reviewId: admission.reviewId }],
      ['reviews.comments.edit', { reviewId: admission.reviewId }],
    ] as const) {
      expect(await ingress.execute(actionId, input)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
  });

  it('lets a fix checker reopen only a resolved finding admitted for that group, with a reason', async () => {
    const reviewVerification = { reviewId: 'bound-review', verify: true as const, commentIds: ['fixed'] };
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      readPermission: () => ({ mode: 'read-only', witness: null, reviewVerification }),
    });
    const reopen = { reviewId: 'bound-review', commentId: 'fixed', expectedState: 'resolved', toState: 'open',
      expectedServerRevision: 7, clientMutationId: 'reopen', reason: 'Retrying still duplicates the result.' };
    expect(await ingress.execute('reviews.comments.transition', reopen)).toEqual(targetResult);
    for (const change of [{ reviewId: 'other-review' }, { commentId: 'another-group' }, { reason: ' ' },
      { toState: 'dismissed' }, { expectedState: 'open' }, { reviewTriageStatus: 'reject' }]) {
      expect(await ingress.execute('reviews.comments.transition', { ...reopen, ...change }))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
    const suggestion = { reviewId: 'bound-review', commentId: 'fixed', disposition: 'suggest_ignore' };
    expect(await ingress.execute('reviews.comments.setDisposition', suggestion)).toEqual(targetResult);
    expect(await ingress.execute('reviews.comments.setDisposition', { ...suggestion, commentId: 'another-group' }))
      .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
  });

  it('forwards ordinary reads and refuses even the caller’s own mode and Goal controls', async () => {
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      callerSession,
      readPermission: () => ({ mode: 'default', witness: null, sessionModeKind: 'plan' }),
    });
    const context = { defaultSessionId: callerSession.sessionId };

    expect(await ingress.execute('session.transcript.get', { limit: 10 }, context)).toEqual(targetResult);
    for (const [actionId, input] of ownSessionControls) {
      expect(await ingress.execute(actionId, input, context))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling', error: expect.stringContaining('wait for the person') });
      expect(await ingress.execute(actionId, { ...input, sessionId: 'other-session' }, context))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
  });

  it.each(['live', 'admitted'] as const)('preserves the stricter %s Read-only permission', async source => {
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      callerSession,
      readPermission: () => ({
        mode: source === 'live' ? 'read-only' : 'default',
        witness: source === 'admitted'
          ? { causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }
          : null,
        sessionModeKind: 'plan',
      }),
    });
    const context = { defaultSessionId: callerSession.sessionId };

    expect(await ingress.execute('session.transcript.get', { limit: 10 }, context)).toEqual(targetResult);
    for (const [actionId, input] of ownSessionControls) {
      expect(await ingress.execute(actionId, input, context))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
  });
});

describe('a Read only or Plan member reporting to its lead', () => {
  const ingress = (mode: 'read-only' | 'plan', callerIsSession: boolean) => createHappierActionIngressExecutor({
    executor: { execute: async () => targetResult }, callerSession, callerIsSession,
    readPermission: () => ({ mode, witness: null }),
  });
  const refused = { ok: false, errorCode: 'permission_exceeds_ceiling' };

  it.each(['read-only', 'plan'] as const)('posts in its own Session and nowhere else (%s)', async mode => {
    const own = { defaultSessionId: callerSession.sessionId };
    const report = { summary: 'Done' };
    expect(await ingress(mode, true).execute('session.update.post', report, own)).toEqual(targetResult);
    expect(await ingress(mode, true).execute('session.update.post', { ...report, sessionId: 'other-session' }, own)).toMatchObject(refused);
    expect(await ingress(mode, true).execute('session.update.post', report, { defaultSessionId: 'other-session' })).toMatchObject(refused);
    expect(await ingress(mode, false).execute('session.update.post', report, own)).toMatchObject(refused);
    expect(await ingress(mode, true).execute('session.message.send', { sessionId: callerSession.sessionId, message: 'Go', reply: 'none' }, own))
      .toMatchObject(refused);
  });
});

describe('a Read only or Plan step publishing its draft', () => {
  const draft = 'workflow.run.invocations.publish_draft';
  const refused = { ok: false, errorCode: 'permission_exceeds_ceiling' };
  const publish = (runId: string, recordId: string) => ({ runId, invocation: { recordId }, expectedContentRevision: '1', value: 'One idea' });
  /** The Run as its host keeps it: each record names who was given that step's input. */
  const executions: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    'run/own': { kind: 'session', sessionId: callerSession.sessionId, localInputId: 'input' },
    'run/other-step': { kind: 'session', sessionId: 'other-session', localInputId: 'input' },
    'run/opening': { kind: 'session_ready', sessionId: callerSession.sessionId },
    'run/background': { kind: 'detached_run', runId: 'background-run', localInputId: 'input' },
    'run/action': { kind: 'action', actionId: 'session.stop', actionRequestId: callerSession.sessionId, input: {} },
    'run/not-started': {},
    'other-run/step': { kind: 'session', sessionId: 'other-session', localInputId: 'input' },
  };
  function step(caller: Partial<Parameters<typeof createHappierActionIngressExecutor>[0]>,
    permission: Partial<ReturnType<Parameters<typeof createHappierActionIngressExecutor>[0]['readPermission']>> = {}) {
    const ran: unknown[] = [];
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async (actionId, input) => {
        if (actionId !== 'workflow.run.invocations.get') { ran.push([actionId, input]); return targetResult; }
        const { runId, invocationId } = input as { runId: string; invocationId: string };
        const execution = executions[`${runId}/${invocationId}`];
        if (!execution) return { ok: false, errorCode: 'run_not_found', error: 'run_not_found' };
        return { ok: true, result: { invocation: { index: { id: invocationId, runId, lifecycle: 'running' }, parentRevision: 1,
          progress: 'kind' in execution ? { execution } : {} } } };
      } },
      readPermission: () => ({ mode: 'read-only', witness: null, ...permission }), ...caller,
    });
    return { ran, execute: (actionId: ActionId, input: unknown) => ingress.execute(actionId, input, { defaultSessionId: callerSession.sessionId }) };
  }
  const session = { callerSession, callerIsSession: true };

  it.each(['read-only', 'plan'] as const)('publishes the step its own Session was given and no other one (%s)', async mode => {
    const own = step(session, { mode });
    expect(await own.execute(draft, publish('run', 'own'))).toEqual(targetResult);
    expect(own.ran).toEqual([[draft, publish('run', 'own')]]);
    for (const [runId, recordId] of [['run', 'other-step'], ['run', 'background'], ['run', 'opening'], ['run', 'action'],
      ['run', 'not-started'], ['other-run', 'step']] as const) {
      expect(await own.execute(draft, publish(runId, recordId)), `${runId}/${recordId}`)
        .toMatchObject({ ...refused, error: expect.stringContaining('own step') });
    }
    expect(own.ran).toHaveLength(1);
  });

  it('refuses whoever the host does not know as that step’s Agent, whatever the input claims', async () => {
    const claimed = { ...publish('run', 'own'), sessionId: callerSession.sessionId, execution: executions['run/own'] };
    for (const caller of [
      { callerSession: { ...callerSession, sessionId: 'ordinary-session' }, callerIsSession: true },
      // A helper Run has its lead's Session.
      { callerSession, callerIsSession: false },
      { callerSession },
      {},
      { callerRunId: 'another-background-run' },
    ]) {
      const other = step(caller);
      expect(await other.execute(draft, publish('run', 'own'))).toMatchObject(refused);
      expect(await other.execute(draft, claimed)).toMatchObject(refused);
      expect(await other.execute(draft, {})).toMatchObject(refused);
      expect(other.ran).toEqual([]);
    }
  });

  it('lets a background Run publish its own step only', async () => {
    const run = step({ callerRunId: 'background-run' });
    expect(await run.execute(draft, publish('run', 'background'))).toEqual(targetResult);
    expect(await run.execute(draft, publish('run', 'own'))).toMatchObject(refused);
    expect(run.ran).toHaveLength(1);
  });

  it('keeps every other write of that step’s Agent refused, also completing its own review', async () => {
    const own = step(session);
    const review = { runId: 'run', invocation: { recordId: 'own' }, expectedContentRevision: '1', mode: 'use_result' };
    for (const [actionId, input] of [['workflow.run.invocations.complete_review', review], ['workflow.run.cancel', { runId: 'run' }],
      ['workflow.run.update', { runId: 'run' }]] as const) {
      expect(await own.execute(actionId, input)).toMatchObject(refused);
    }
    expect(own.ran).toEqual([]);
    const waiting = step(session, { sessionModeKind: 'plan', waitingPlanOffer: true });
    expect(await waiting.execute(draft, publish('run', 'own'))).toMatchObject(refused);
  });

  it('answers with the Run’s own refusal when the step cannot be read', async () => {
    expect(await step(session).execute(draft, publish('run', 'gone'))).toMatchObject({ ok: false, errorCode: 'run_not_found' });
  });
});

it('allows a read-only turn to enter its own Session’s Plan', async () => {
  const ingress = createHappierActionIngressExecutor({
    executor: { execute: async (_id, input) => ({ ok: true, result: input }) },
    callerSession, callerIsSession: true, readPlanModeId: () => 'native-plan',
    readPermission: () => ({ mode: 'yolo', witness: { callerPermissionMode: 'read-only' } }),
  });
  const input = { modeId: 'plan' };
  const context = { defaultSessionId: callerSession.sessionId };
  expect(await ingress.execute('session.mode.set', input, context)).toEqual({ ok: true, result: { modeId: 'native-plan' } });
  expect(await ingress.execute('session.mode.set', { ...input, sessionId: 'other-session' }, context))
    .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
});

describe('Happier Action ingress under a tool list', () => {
  const run = (onlyTools: readonly string[], actionId: ActionId, input: unknown = {}) => createHappierActionIngressExecutor({
    executor: { execute: async () => targetResult },
    readPermission: () => ({ mode: 'yolo', witness: null, onlyTools }),
  }).execute(actionId, input);

  it('runs the Action the list names and refuses every other one, whatever tool carried it', async () => {
    const list = ['Read', 'workflow.run.start', 'mcp__happier__session_list'];
    expect(await run(list, 'workflow.run.start')).toEqual(targetResult);
    expect(await run(list, 'session.list')).toEqual(targetResult);
    for (const actionId of ['session.message.send', 'workflow.run.cancel', 'action.spec.get'] as const) {
      expect(await run(list, actionId)).toMatchObject({ ok: false, errorCode: 'unlisted_tool_denied', error: expect.stringContaining(actionId) });
    }
    expect(await run(list, 'action.spec.get', { id: 'workflow.run.start' })).toEqual(targetResult);
  });

  it('leaves a list that names action_execute itself, or no Action, as it was', async () => {
    expect(await run(['workflow.run.start', 'mcp__happier__action_execute'], 'session.message.send')).toEqual(targetResult);
    expect(await run(['workflow.run.start', 'mcp__happier__*'], 'session.message.send')).toEqual(targetResult);
    expect(await run(['Bash'], 'session.message.send')).toEqual(targetResult);
  });
});
