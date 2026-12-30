import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowAttachedTriggerPageV1Schema,
  WorkflowTriggerAddRequestV1Schema,
  WorkflowTriggerSetV1Schema,
  WorkflowTriggerUpdateRequestV1Schema,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

const {
  buildReviewHabitTesting,
  buildReviewHabitTriggerRequest,
  findAccountReviewHabit,
  findReviewHabitRow,
  projectReviewHabitPlacement,
  readReviewHabitReviewers,
  readReviewHabitTesting,
  REVIEW_HABIT_WORKFLOW_ID,
  setReviewHabitReviewers,
  setReviewHabitTesters,
} = await import('./reviewHabit');
const { projectAccountTriggerRows } =
  await import('@/components/workflows/triggers/accountTriggerRows');

const reviewer = { kind: 'engine' as const, engineId: 'coderabbit' };
const changedFiles = {
  v: 1,
  all: [{ op: 'eq', field: '/changedFiles', value: true }],
};

describe('buildReviewHabitTriggerRequest', () => {
  it("links this Session's turns that end with changes to the built-in review, with the reviewers chosen at setup", () => {
    const request = buildReviewHabitTriggerRequest(
      { kind: 'session', homeId: 'home-1', sessionId: 'session-1' },
      [reviewer],
    );
    expect(WorkflowTriggerAddRequestV1Schema.parse(request)).toMatchObject({
      workflow: REVIEW_HABIT_WORKFLOW_ID,
      lifetimeSession: { sessionId: 'session-1' },
      inputs: { reviewers: [reviewer] },
      trigger: {
        kind: 'sessionLifecycle',
        enabled: true,
        events: ['parentTurnCompleted'],
        filter: changedFiles,
        subject: {
          kind: 'session',
          serverId: 'home-1',
          sessionId: 'session-1',
        },
      },
    });
    expect(WorkflowTriggerAddRequestV1Schema.parse(request)).toHaveProperty('inputs', { reviewers: [reviewer] });
  });
  it('makes the all-sessions habit an Account trigger with no Session subject, placed where the reviewer runs', () => {
    const project = { machineId: 'machine-1', directory: '/code/app' };
    const request = buildReviewHabitTriggerRequest(
      { kind: 'account', project },
      [reviewer],
    );
    const parsed = WorkflowTriggerAddRequestV1Schema.parse(request);
    expect(parsed).toMatchObject({
      workflow: REVIEW_HABIT_WORKFLOW_ID,
      project,
      inputs: { reviewers: [reviewer] },
      trigger: {
        kind: 'sessionLifecycle',
        events: ['parentTurnCompleted'],
        filter: changedFiles,
      },
    });
    expect(parsed).not.toHaveProperty('lifetimeSession');
    expect((parsed as { trigger: object }).trigger).not.toHaveProperty(
      'subject',
    );
  });
  it('adds an Account habit for commits without requiring changed files, keeping the launch profile and reviewers', () => {
    const project = { machineId: 'machine-1', directory: '/code/app' };
    const request = buildReviewHabitTriggerRequest({ kind: 'account', project, launchProfileId: 'profile-2' }, [reviewer], 'eachCommit');
    expect(WorkflowTriggerAddRequestV1Schema.parse(request)).toMatchObject({
      workflow: REVIEW_HABIT_WORKFLOW_ID,
      inputs: { reviewers: [reviewer] },
      project,
      trigger: { kind: 'sessionLifecycle', events: ['turnCommitted'],
        filter: { v: 1, all: [{ op: 'eq', field: '/launchProfileId', value: 'profile-2' }] } },
    });
  });
  it('only admits changed turns from the selected launch profile', () => {
    const request = buildReviewHabitTriggerRequest(
      { kind: 'account', project: { machineId: 'machine-1', directory: '/code/app' }, launchProfileId: 'profile-2' },
      [reviewer],
    );
    expect(WorkflowTriggerAddRequestV1Schema.parse(request)).toMatchObject({
      trigger: { filter: { v: 1, all: [...changedFiles.all, { op: 'eq', field: '/launchProfileId', value: 'profile-2' }] } },
    });
  });
});

describe('findReviewHabitRow', () => {
  const attached = (
    automationId: string,
    workflowDefinitionId: string,
    summary: object,
    enabled = true,
  ) => ({
    automationId,
    triggerId: `${automationId}-t`,
    workflowDefinitionId,
    relation: 'direct' as const,
    enabled,
    revision: 1,
    summary,
    setUpBy: { accountId: 'viewer', displayName: null },
  });
  const rows = (...attachedRows: ReturnType<typeof attached>[]) =>
    projectAccountTriggerRows({
      sets: [],
      accountId: 'viewer',
      attachedPage: WorkflowAttachedTriggerPageV1Schema.parse({
        attached: attachedRows,
        nextCursor: null,
        skippedNotSharedCount: 0,
      }),
      resolveWorkflowTitle: () => null,
    });
  const turnEnds = {
    kind: 'sessionLifecycle',
    events: ['parentTurnCompleted'],
  };

  it("reads the Session's review habit from its own trigger rows, off when its trigger is off", () => {
    const other = attached(
      'other',
      '00000000-0000-4000-8000-000000000001',
      turnEnds,
    );
    const habit = attached('habit', REVIEW_HABIT_WORKFLOW_ID, turnEnds, false);
    expect(findReviewHabitRow(rows(other, habit))).toMatchObject({
      automationId: 'habit',
      off: true,
    });
  });
  it('has no habit when the built-in review runs on something other than a turn ending', () => {
    const nightly = attached('nightly', REVIEW_HABIT_WORKFLOW_ID, {
      kind: 'schedule',
      schedule: {
        kind: 'cron',
        scheduleExpr: '0 3 * * *',
        everyMs: null,
        timezone: null,
      },
      remainingOccurrences: null,
    });
    expect(findReviewHabitRow(rows(nightly))).toBeNull();
  });
});

describe('the all-sessions review habit', () => {
    const modelReviewer = (directory: object) => ({ kind: 'model' as const, launch: {
        executionTarget: { serverId: 'home-1', machineId: 'machine-1' }, directory,
        agentTarget: { kind: 'builtIn', agentId: 'claude' } } }) as never;

    it('runs where its reviewer was set up: the reviewer\'s Machine and folder', () => {
        expect(projectReviewHabitPlacement(modelReviewer({ kind: 'path', path: '/code/app' })))
            .toEqual({ machineId: 'machine-1', directory: '/code/app' });
        expect(projectReviewHabitPlacement(modelReviewer({ kind: 'managed' }))).toBeNull();
    });
    it('is the Account trigger that runs the built-in review when any session\'s turn completes', () => {
        const set = (automationId: string, trigger: object, scopeSessionId: string | null = null) => WorkflowTriggerSetV1Schema.parse({
            automationId, revision: 1, enabled: true, health: 'available', scopeSessionId,
            target: { kind: 'workflow', ref: REVIEW_HABIT_WORKFLOW_ID }, triggers: [trigger] });
        const lifecycle = (id: string, extra: object = {}) => ({ id, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
            kind: 'sessionLifecycle', triggerDefinitionEnvelope: 'opened-definition', events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' },
            remainingOccurrences: null, status: { state: 'waiting', runId: null }, ...extra });
        const sessionScoped = set('session-habit', lifecycle('t1'), 'session-1');
        const accountHabit = set('account-habit', lifecycle('t2'));
        expect(findAccountReviewHabit([sessionScoped])).toBeNull();
        expect(findAccountReviewHabit([sessionScoped, accountHabit])).toMatchObject({ automationId: 'account-habit', triggerId: 't2', enabled: true });
    });
});

describe('readReviewHabitReviewers', () => {
    const launch = { executionTarget: { serverId: 'home-1', machineId: 'machine-1' },
        directory: { kind: 'path', path: '/code/app' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };

    it('reads who reviews from the saved trigger\'s reviewers input', () => {
        const set = { context: { inputs: { reviewers: [{ kind: 'model', launch }] } } } as never;
        expect(readReviewHabitReviewers(set)).toMatchObject([{ kind: 'model', launch: { executionTarget: { machineId: 'machine-1' } } }]);
    });

    it('names nobody when the saved trigger carries no reviewers it can read', () => {
        expect(readReviewHabitReviewers({ context: { inputs: {} } } as never)).toEqual([]);
        expect(readReviewHabitReviewers({} as never)).toEqual([]);
        expect(readReviewHabitReviewers(null)).toEqual([]);
    });
});

describe('saved review habit testing', () => {
    const scope = { kind: 'session' as const, homeId: 'home-1', sessionId: 'session-1' };
    const testing = {
        testers: [{
            kind: 'model' as const,
            launch: {
                executionTarget: { serverId: 'home-1', machineId: 'machine-1' },
                directory: { kind: 'path' as const, path: '/code/browser-app' },
                agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            },
            targetIds: ['browser-small'],
        }],
        tryIt: {
            app: { url: 'http://localhost:3000' },
            signIn: { profileId: 'test-sign-in' },
            targets: [{ targetId: 'browser-small', kind: 'browser' as const, viewport: { width: 390, height: 844 } }],
        },
    };
    const savedReviewer = {
        kind: 'model' as const,
        launch: { ...testing.testers[0]!.launch, directory: { kind: 'path' as const, path: '/code/review-app' } },
    };

    function savedHabit(inputs: unknown) {
        return WorkflowTriggerSetV1Schema.parse({
            automationId: 'habit', revision: 1, enabled: true, health: 'available', scopeSessionId: scope.sessionId,
            target: { kind: 'workflow', ref: REVIEW_HABIT_WORKFLOW_ID }, triggers: [],
            context: { executionTarget: { kind: 'session' }, inputs },
        });
    }

    it('saves and reads the selected testers and browser settings next to the existing reviewers', () => {
        const request = WorkflowTriggerAddRequestV1Schema.parse(buildReviewHabitTriggerRequest(scope, [savedReviewer], 'eachTurn', testing));
        expect(request).toHaveProperty('inputs', { reviewers: [savedReviewer], ...testing });
        if (!('inputs' in request)) throw new Error('Review habit request must be executable');
        const habit = savedHabit(request.inputs);
        expect(readReviewHabitTesting(habit)).toEqual(testing);
        expect(readReviewHabitReviewers(habit)).toEqual([savedReviewer]);
    });

    it('switches testing off and on and changes reviewers without replacing their independent inputs', () => {
        const habit = savedHabit({ reviewers: [savedReviewer], someOtherInput: { retain: true } });
        expect(readReviewHabitTesting(habit)).toBeNull();
        const pending = { testers: testing.testers, tryIt: { targets: testing.tryIt.targets } };
        const updateInputs = (set: ReturnType<typeof savedHabit>, inputs: ReturnType<typeof setReviewHabitTesters>) => {
            const request = WorkflowTriggerUpdateRequestV1Schema.parse({
                automationId: set.automationId,
                expectedRevision: set.revision,
                patch: { inputs },
            });
            return savedHabit(request.patch.inputs);
        };
        const on = updateInputs(habit, setReviewHabitTesters(habit.context?.inputs, pending));
        expect(readReviewHabitTesting(on)).toEqual(pending);
        const changedReviewer = { ...savedReviewer, launch: { ...savedReviewer.launch, directory: { kind: 'path' as const, path: '/code/next-review' } } };
        const newInputs = setReviewHabitReviewers(on.context?.inputs, [changedReviewer]);
        expect(newInputs).not.toBeNull();
        const changed = updateInputs(on, newInputs!);
        expect(readReviewHabitTesting(changed)).toEqual(pending);
        const off = updateInputs(changed, setReviewHabitTesters(changed.context?.inputs, null));
        expect(off.context?.inputs).toEqual({ reviewers: [changedReviewer], someOtherInput: { retain: true } });
        expect(readReviewHabitTesting(off)).toBeNull();
        const onAgain = updateInputs(off, setReviewHabitTesters(off.context?.inputs, testing));
        expect(readReviewHabitTesting(onAgain)).toEqual(testing);
        expect(readReviewHabitReviewers(onAgain)).toEqual([changedReviewer]);
    });

    it('commits the app address shown by Run QA unless the habit names its own', () => {
        const { app: _app, ...tryIt } = testing.tryIt;
        const { targetIds: _targetIds, ...tester } = testing.testers[0]!;
        const step = { kind: 'try' as const, instructions: '', reviewers: [tester] };
        const shownAppUrl = 'http://localhost:5173/';
        expect(buildReviewHabitTesting({ ...step, tryIt }, shownAppUrl)?.tryIt.app?.url).toBe(shownAppUrl);
        expect(buildReviewHabitTesting({ ...step, tryIt: testing.tryIt }, shownAppUrl)?.tryIt.app?.url).toBe(testing.tryIt.app.url);
        expect(buildReviewHabitTesting({ ...step, tryIt }, null)?.tryIt).toEqual(tryIt);
    });
});
