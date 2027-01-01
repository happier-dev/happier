// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import {
  createPluginUiActionControlTestHost,
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { Button, defineUiSurface } from '@happier-dev/plugin-ui';
import { TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { TRIAGE_DEFAULT_ACTIONS_V1, type TriageActionV1 } from '../../settings/actions.js';
import { REVIEW_TRIAGE_SOURCE_V1, reviewTriageLocalRefV1, TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1, TriagePullRequestStatusV1Schema } from '@happier-dev/triage-protocol/v1';
import {
  readTriagePrimaryActionIdV1,
  resolveTriageReviewPreparationV1,
  TRIAGE_ACTION_BAND_CONTROLS_TEST_ID_V1,
  TRIAGE_ACTION_BAND_ROOM_TEST_ID_V1,
  TRIAGE_ACTION_ROW_VERBS_TEST_ID_V1,
  TriageEntryActionControls,
  type TriageEntryActionRequestV1,
} from './entryActionControls.js';
import { resolveTriageActionTargetV1 } from '../state/actionTarget.js';
import { TriageAgentStep, type TriageAgentEntryV1 } from '../detail/storyRail.js';
import { TriageEvidenceDisclosureProvider, TriageSourceWrites, type TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';
import { TriageSourceWriteCluster } from './sourceWriteCluster.js';
import { operationOffers } from '../../sessions/testkit/sessionPullRequestOperations.test-support.js';

const PR_AGENT_ACTIONS = TRIAGE_DEFAULT_ACTIONS_V1.filter(action => action.target.kind !== 'reviewStart');

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

function formalAction(actionId: string, label: string): TriageActionV1 {
  return Object.freeze({
    actionId,
    label,
    enabled: true,
    appliesTo: ['pullRequest'],
    profileId: null,
    workspaceMode: 'pull_request',
    target: {
      kind: 'reviewStart',
      promptInvocationId: null,
      seededFallbackInstruction: 'Review this change.',
    },
  });
}

const REVIEW_ENTRY = { source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1('review-1') };
const REVIEW_DIGEST = `sha256:${'2'.repeat(64)}`;
function reviewResource(total: number, needsYou = false) {
  return { contentType: 'application/json', digest: REVIEW_DIGEST, bytes: new TextEncoder().encode(JSON.stringify({
    review: { reviewId: REVIEW_ENTRY.entryId, counts: { total } }, human: { needsYou: { needsYou } },
  })) };
}

describe('the mounted configured entry action controls', () => {
  it('offers only the exact configured Fix in History, or the already-taken Session', async () => {
    const entryRef = testkitEntryRef({ kindId: 'issue', entryId: 'missed-issue' });
    const target = { kind: 'entry' as const, sectionId: 'open', entryRef, sourceInstanceId: '11111111-1111-4111-8111-111111111111' };
    const presses = vi.fn().mockResolvedValueOnce({ kind: 'unavailable' });
    const open = vi.fn();
    let settleTake: (() => void) | undefined;
    function HistoryFix() {
      const [taken, setTaken] = React.useState(false);
      settleTake = () => setTaken(true);
      return <TriageEntryActionControls onlyFix target={target} actions={TRIAGE_DEFAULT_ACTIONS_V1}
        workflowSubject="issue" viewerIsAuthor={false} reviewPreparation="ready" onAction={presses}
        {...(taken ? { worked: { title: 'Open Session', open, busy: false } } : {})} />;
    }
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'history-fix', mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <HistoryFix />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);
    expect(presses).not.toHaveBeenCalled();
    await expect(fixture.queryByRole('button', { name: 'Ask' })).resolves.toBeUndefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Fix' })); });
    expect(presses).toHaveBeenCalledWith(expect.objectContaining({ entryRef, sourceInstanceId: target.sourceInstanceId,
      action: expect.objectContaining({ actionId: TRIAGE_DEFAULT_FIX_ACTION_ID_V1 }) }));
    await expect(fixture.getByText('Happier cannot reach your account right now, so this action cannot start. Try again in a moment.')).resolves.toBeDefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Fix' })); });
    expect(presses).toHaveBeenCalledTimes(2);
    await act(async () => { settleTake?.(); });
    await expect(fixture.queryByRole('button', { name: 'Fix' })).resolves.toBeUndefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open Session' })); });
    expect(open).toHaveBeenCalledOnce();
  });

  it('keeps the Tasks page usable after closing its selected Task', async () => {
    const task = {
      sectionId: 'open',
      entryRef: testkitEntryRef({ entryId: 't1', kindId: 'task' }),
      sourceInstanceId: '11111111-1111-4111-8111-111111111111',
    };
    function TasksPage() {
      const [selection, select] = React.useState<typeof task | null>(task);
      return <>
        <Button title={selection === null ? 'Open task' : 'Close task'}
          onPress={() => select(selection === null ? task : null)} />
        <TriageEntryActionControls target={resolveTriageActionTargetV1({ selection })}
          actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor
          reviewPreparation="unsupported" withoutRepository onAction={() => undefined} />
      </>;
    }
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'task-action-close', mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TasksPage />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);

    await fixture.getByRole('button', { name: 'Start' });
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Close task' })); });
    await expect(fixture.queryByRole('button', { name: 'Start' })).resolves.toBeUndefined();
    await expect(fixture.getByText('Select an entry to start a session from it.')).resolves.toBeDefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open task' })); });
    await expect(fixture.getByRole('button', { name: 'Start' })).resolves.toBeDefined();
  });

  it('opens the existing task draft from an error with its exact origin, without creating anything', async () => {
    const entryRef = testkitEntryRef({ kindId: 'error-issue', entryId: 'checkout-error' });
    const originError = { entryRef, display: { title: 'Checkout fails after payment', scopeLabel: 'Production' } };
    const writes: Array<{ action: string; input: unknown }> = [];
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'error-make-task', mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef, sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="errorIssue" viewerIsAuthor={false}
        reviewPreparation="unsupported" taskDraft={{ title: originError.display.title, originError }}
        onAction={() => undefined} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { executeAction: ({ action, input }) => { writes.push({ action, input }); return { status: 'applied' }; } },
    });
    mounted.push(fixture);
    // Make task is a rarer action than Ask: it waits behind More, so the row is the primary, Ask and ⋯.
    await expect(fixture.queryByRole('button', { name: 'Make task' })).resolves.toBeUndefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'More actions' })); });
    await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'Make task' })); });
    expect(writes.filter(write => write.action.startsWith('tasks/'))).toEqual([{ action: 'tasks/open-create-v1', input: { title: originError.display.title, originError } }]);
  });
  it('quiets the agent action while the entry asks for a decision first, keeping its place and press', async () => {
    const fillOfFix = async (decisionFirst: boolean, agentAtWork = false) => {
      const requests: TriageEntryActionRequestV1[] = [];
      const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'fixture-instance-decision', mountNonce: `decision-${String(decisionFirst)}-${String(agentAtWork)}` },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => <TriageEntryActionControls
          target={{ kind: 'entry', sectionId: 'open', entryRef: REVIEW_ENTRY,
            sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
          actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor={false}
          reviewPreparation="unsupported" agentAtWork={agentAtWork}
          onAction={(request) => { requests.push(request); }} />),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        handlers: { readResource: async () => reviewResource(1, decisionFirst), watchResource: async () => ({ digest: REVIEW_DIGEST }) },
      });
      try {
        const fix = await fixture.findByRole('button', { name: 'Fix' });
        const node = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(candidate => candidate.textContent === 'Fix');
        if (node === undefined) throw new Error('No Fix button');
        const fill = getComputedStyle(node).backgroundColor;
        await act(async () => { await fixture.press(fix); });
        return { fill, pressed: requests.map(request => request.action.actionId) };
      } finally { await fixture.dispose(); }
    };
    const leading = await fillOfFix(false);
    const deciding = await fillOfFix(true);
    // Same action, same press; only its emphasis yields to the body's way to decide.
    expect(deciding.pressed).toEqual(leading.pressed);
    expect(deciding.fill).not.toBe(leading.fill);
    // An Agent already on it: another start stays possible, but no longer leads as if nothing ran.
    expect(await fillOfFix(false, true)).toEqual(deciding);
  });
  it('names the seeded Fix "Start" on an entry with no code repository, and leads the row with its status control', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{
          kind: 'entry',
          sectionId: 'open',
          entryRef: testkitEntryRef({ entryId: 't1', kindId: 'task' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111',
        }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1}
        workflowSubject="issue"
        viewerIsAuthor
        reviewPreparation="unsupported"
        withoutRepository
        leading={(verbs) => <><Button title="In progress" variant="secondary" onPress={() => undefined} />{verbs}</>}
        onAction={(request) => { requests.push(request); }}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-start', mountNonce: 'fixture-mount-start' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);

    await expect(fixture.queryByRole('button', { name: 'Fix' })).resolves.toBeUndefined();
    await fixture.getByRole('button', { name: 'In progress' });
    await fixture.press(await fixture.getByRole('button', { name: 'Start' }));
    expect(requests[0]?.action.actionId).toBe(TRIAGE_DEFAULT_FIX_ACTION_ID_V1);
  });

  it('lends its primary agent Start and Send to a Session to the story, through the same press', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const sends: TriageEntryActionRequestV1[] = [];
    let entry: TriageAgentEntryV1 | null = null;
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 't1', kindId: 'task' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1}
        workflowSubject="issue"
        viewerIsAuthor
        reviewPreparation="unsupported"
        withoutRepository
        onAction={(request) => { requests.push(request); }}
        sendControl={{ prepare: async request => { sends.push(request); return { input: { v: 1 } }; },
          onSettled: () => undefined }}
        onAgentEntry={(next) => { entry = next; }}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-entry', mountNonce: 'fixture-mount-entry' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);
    expect(entry).not.toBeNull();
    entry!.start();
    await entry!.sendControl.prepare({ signal: new AbortController().signal });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.action.target.kind).toBe('agent');
    expect(requests[0]).not.toHaveProperty('destinationChoice');
    expect(sends).toEqual(requests);
  });

  it('offers no second start in the agent step while the first one is starting', async () => {
    const onAction = vi.fn();
    let setStarting: (starting: boolean) => void = () => undefined;
    const surface = defineUiSurface(() => {
      const [starting, change] = React.useState(false);
      const [entry, setEntry] = React.useState<TriageAgentEntryV1 | null>(null);
      setStarting = change;
      return <>
        <TriageEntryActionControls
          target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ kindId: 'issue' }),
            sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
          actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor={false} reviewPreparation="unsupported"
          starting={starting} onAction={onAction} onAgentEntry={setEntry}
          sendControl={{ prepare: async () => ({ input: { v: 1 } }), onSettled: () => undefined }} />
        <TriageAgentStep sessions={[]} hasMore={false} live={{ status: 'ready', state: null }} entry={entry}
          reviewEntry={{ kind: 'pullRequest', url: 'https://example.test/pull/1' }} />
      </>;
    });
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'step-while-starting', mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {},
    });
    mounted.push(fixture);
    const isOff = async (name: string) => (await fixture.findByRole('button', { name })).state?.disabled === true;
    await act(async () => { setStarting(true); });
    expect(await isOff('Start a Session')).toBe(true);
    expect(await isOff('Send to a Session…')).toBe(true);
    await act(async () => { setStarting(false); });
    expect(await isOff('Start a Session')).toBe(false);
    await act(async () => { await fixture.press(await fixture.findByRole('button', { name: 'Start a Session' })); });
    expect(onAction).toHaveBeenCalledOnce();
  });

  it('lends its Review action\'s own press to the frame, and withdraws it while the workspace cannot be prepared', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const lent: Array<{ start(): void } | null> = [];
    let preparation: 'ready' | 'unsupported' = 'ready';
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open',
          entryRef: testkitEntryRef({ entryId: '17', kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={[formalAction('formal-review-one', 'Review')]}
        workflowSubject="pullRequest"
        viewerIsAuthor={false}
        reviewPreparation={preparation}
        onAction={(request) => { requests.push(request); }}
        onReviewEntry={(entry) => { lent.push(entry); }}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-review-entry', mountNonce: 'fixture-mount-review-entry' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);

    const entry = lent.at(-1);
    expect(entry).not.toBeNull();
    await act(async () => { entry?.start(); });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ action: { actionId: 'formal-review-one' }, sourceInstanceId: '11111111-1111-4111-8111-111111111111' });
    preparation = 'unsupported';
    await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
    expect(lent.at(-1)).toBeNull();
  });

  it('quiets Fix on a pull request whose Review of the shown commit found nothing, and only there', async () => {
    const shown = 'a'.repeat(40);
    const fillOfFix = async (read: Readonly<{ state: string; total: number; reviewedHead: string }>) => {
      const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'fixture-instance-nothing-found', mountNonce: `${read.state}-${String(read.total)}-${read.reviewedHead.slice(0, 1)}` },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => <TriageEntryActionControls
          target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ kindId: 'pull-request', entryId: '7' }),
            sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
          actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="pullRequest" viewerIsAuthor
          reviewPreparation="ready" review={{ reviewId: 'review-1', roundOrdinal: 1, observedHead: shown }}
          onAction={() => undefined} />),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        handlers: {
          readResource: async () => ({ contentType: 'application/json', digest: REVIEW_DIGEST, bytes: new TextEncoder().encode(JSON.stringify({
            review: { reviewId: 'review-1', state: read.state, currentRoundOrdinal: 1, counts: { total: read.total, needsDecision: 0 } },
            human: { needsYou: { needsYou: false } }, roundRevision: { roundOrdinal: 1, reviewedHead: read.reviewedHead },
          })) }),
          watchResource: async () => ({ digest: REVIEW_DIGEST }),
        },
      });
      try {
        await fixture.findByRole('button', { name: 'Fix' });
        await act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });
        const node = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(candidate => candidate.textContent === 'Fix');
        if (node === undefined) throw new Error('No Fix button');
        return getComputedStyle(node).backgroundColor;
      } finally { await fixture.dispose(); }
    };
    const leading = await fillOfFix({ state: 'completed', total: 1, reviewedHead: shown });
    expect(await fillOfFix({ state: 'completed', total: 0, reviewedHead: shown })).not.toBe(leading);
    // An older commit's clean Review, or one that didn't finish, says nothing about the commit shown.
    expect(await fillOfFix({ state: 'completed', total: 0, reviewedHead: 'b'.repeat(40) })).toBe(leading);
    expect(await fillOfFix({ state: 'partial', total: 0, reviewedHead: shown })).toBe(leading);
  });

  it.each([0, 1])('keeps Fix out of a cold Review until its read reports findings (total=%s)', async total => {
    const pending = Promise.withResolvers<void>();
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open',
          entryRef: REVIEW_ENTRY,
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1}
        workflowSubject="issue"
        viewerIsAuthor
        reviewPreparation="unsupported"
        onAction={() => null}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-nothing-to-fix', mountNonce: 'fixture-mount-nothing-to-fix' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        readResource: async ({ resource }) => {
          expect(resource).toEqual({ hostRead: 'review.get', input: { reviewId: 'review-1', includeWalkthrough: false } });
          await pending.promise;
          return reviewResource(total);
        },
        watchResource: async () => ({ digest: REVIEW_DIGEST }),
      },
    });
    mounted.push(fixture);
    const names = Array.from(document.querySelectorAll('button, [role="button"]'))
      .map((node) => node.getAttribute('aria-label') ?? node.textContent ?? '');
    expect(names.some((name) => /^Fix\b/u.test(name))).toBe(false);
    const more = await fixture.queryByRole('button', { name: 'More actions' });
    if (more !== undefined) {
      await fixture.press(more);
      await expect(fixture.queryByRole('menuitem', { name: 'Fix' })).resolves.toBeUndefined();
    }
    // What the entry can do still stands: its question.
    await expect(fixture.getByRole('button', { name: 'Ask' })).resolves.toBeDefined();
    await act(async () => { pending.resolve(); });
    if (total === 0) await expect(fixture.queryByRole('button', { name: 'Fix' })).resolves.toBeUndefined();
    else await expect(fixture.findByRole('button', { name: 'Fix' })).resolves.toBeDefined();
  });

  it('disables the start face and work-launch choices during a pause while Ask stays available', async () => {
    const launch = vi.fn();
    const reason = 'New work is paused';
    let allowNewWork: () => void = () => {};
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'paused-start', mountNonce: 'paused-start' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const [pauseReason, setPauseReason] = React.useState<string | undefined>(reason);
        allowNewWork = () => setPauseReason(undefined);
        return <TriageEntryActionControls
          target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 'task', kindId: 'task' }),
            sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
          actions={PR_AGENT_ACTIONS.map(action => ({ ...action, appliesTo: ['task'] }))}
          workflowSubject="task" viewerIsAuthor={false} reviewPreparation="ready" withoutRepository
          startDisabledReason={pauseReason} onAction={launch}
        />;
      }),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {},
    });
    mounted.push(fixture);
    const start = document.querySelector('[aria-label="Start"]');
    expect(start?.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(start!.getAttribute('aria-describedby')!)?.textContent).toBe(reason);
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Start options' })); });
    const choices = [...document.querySelectorAll('[role="menuitem"]')];
    for (const name of ['Start now', 'Add instructions…']) {
      const row = choices.find(item => item.textContent?.includes(name));
      expect(row?.getAttribute('aria-disabled')).toBe('true');
      expect(document.getElementById(row!.getAttribute('aria-describedby')!)?.textContent).toBe(reason);
    }
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Ask' })); });
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ action: expect.objectContaining({ actionId: 'ask' }) }));
    await act(async () => { allowNewWork(); });
    const allowedStart = document.querySelector('[aria-label="Start"]');
    expect(allowedStart?.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Start' })); });
    expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ action: expect.objectContaining({ actionId: 'fix' }) }));
  });

  it('names the settled agent on a row-opened pull request from first paint, while its workspace still reads (F10)', async () => {
    // Opening a row: the next pull request's placement data is still pending at first paint. The primary already
    // names the agent the last entry settled on, so "Fix with Claude Code" never draws as "Fix" and grows,
    // and Ask and ⋯ beside it never move when the preparation and the default agent land.
    let entryId = 'pr-a';
    let preparation: 'ready' | 'pending' = 'ready';
    let holdReads = false;
    const held: Array<() => void> = [];
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId, kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={PR_AGENT_ACTIONS}
        workflowSubject="pullRequest"
        viewerIsAuthor={false}
        reviewPreparation={preparation}
        onAction={() => null}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-row-width', mountNonce: 'fixture-mount-row-width' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { executeAction: async ({ action }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (holdReads) await new Promise<void>((resolve) => { held.push(resolve); });
        if (id === 'agents.backends.list') return { defaultTargetKey: 'backend:claude', items: [{
          targetKey: 'backend:claude', label: 'Claude Code', enabled: true,
          identity: { pluginId: 'happier.claude', localId: 'claude' },
        }] } as never;
        if (id === 'projects.list') return { items: [], truncated: false } as never;
        throw new Error(`Unexpected Action ${id}`);
      } },
    });
    mounted.push(fixture);
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    await expect(fixture.getByRole('button', { name: 'Fix with Claude Code' })).resolves.toBeDefined();
    const row = () => Array.from(document.querySelectorAll('button, [role="button"]'))
      .map((node) => node.getAttribute('aria-label') ?? node.textContent ?? '').filter((name) => name !== '');
    const settledRow = row();

    // The row opens the next pull request: its workspace and its own default agent both still read.
    holdReads = true;
    entryId = 'pr-b';
    preparation = 'pending';
    await act(async () => { await fixture.updateSurface(createSurfaceContextFixture()); });
    expect(row()).toEqual(settledRow);

    preparation = 'ready';
    holdReads = false;
    await act(async () => {
      for (const release of held.splice(0)) release();
      await fixture.updateSurface(createSurfaceContextFixture());
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(row()).toEqual(settledRow);
  });

  it('names the Account\'s preferred Agent from first paint, unchanged when the catalog read lands (F10)', async () => {
    // A cold document: the host's surface context already names the preferred Agent, so the primary draws
    // "Fix with Codex" before `agents.backends.list` answers, and the same words after.
    const held: Array<() => void> = [];
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 'pr-preferred', kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={PR_AGENT_ACTIONS}
        workflowSubject="pullRequest"
        viewerIsAuthor={false}
        reviewPreparation="ready"
        onAction={() => null}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-preferred', mountNonce: 'fixture-mount-preferred' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({ preferredAgent: { targetKey: 'backend:codex', label: 'Codex' } }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { executeAction: async ({ action }) => {
        const id = typeof action === 'string' ? action : action.localId;
        await new Promise<void>((resolve) => { held.push(resolve); });
        if (id === 'agents.backends.list') return { defaultTargetKey: 'backend:codex', items: [{
          targetKey: 'backend:codex', label: 'Codex', enabled: true,
          identity: { pluginId: 'happier.codex', localId: 'codex' },
        }] } as never;
        if (id === 'projects.list') return { items: [], truncated: false } as never;
        throw new Error(`Unexpected Action ${id}`);
      } },
    });
    mounted.push(fixture);
    const row = () => Array.from(document.querySelectorAll('button, [role="button"]'))
      .map((node) => node.getAttribute('aria-label') ?? node.textContent ?? '').filter((name) => name !== '');
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    const firstPaint = row();
    expect(firstPaint).toContain('Fix with Codex');
    const face = Array.from(document.querySelectorAll('button, [role="button"]'))
      .find(node => node.getAttribute('aria-label') === 'Fix with Codex');
    expect(face?.textContent).toContain('Fix with Codex');
    expect(face?.querySelector('[style*="opacity: 0"]')).toBeNull();
    await act(async () => {
      for (const release of held.splice(0)) release();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      for (const release of held.splice(0)) release();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(row()).toEqual(firstPaint);
  });

  it('keeps Ask quiet on a Task that waits, where there is nothing to start', async () => {
    const fillOfAsk = async (waiting: boolean) => {
      const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'fixture-instance-waiting', mountNonce: `waiting-${String(waiting)}` },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => <TriageEntryActionControls
          target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 'task', kindId: 'task' }),
            sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
          actions={PR_AGENT_ACTIONS.map(action => ({ ...action, appliesTo: ['task'] }))}
          workflowSubject="task" viewerIsAuthor={false} reviewPreparation="ready" withoutRepository
          {...(waiting ? { hideStart: true, startDisabledReason: 'Waits for another Task' } : {})} onAction={() => {}} />),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        handlers: {},
      });
      try {
        await fixture.findByRole('button', { name: 'Ask' });
        const ask = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(node => node.textContent === 'Ask');
        if (ask === undefined) throw new Error('No Ask button');
        return { fill: getComputedStyle(ask).backgroundColor, starts: document.querySelectorAll('[aria-label="Start"]').length };
      } finally { await fixture.dispose(); }
    };
    const beside = await fillOfAsk(false);
    expect(beside.starts).toBe(1);
    expect(await fillOfAsk(true)).toEqual({ fill: beside.fill, starts: 0 });
  });

  it('leaves the row to Ask when the entry’s work came back, and keeps the start as a row of ⋯', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-came-back', mountNonce: 'came-back' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 'came-back', kindId: 'issue' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor={false}
        reviewPreparation="ready" leadInstead={null} withoutRepository
        onAction={(request) => { requests.push(request); }} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);
    expect(await fixture.findByRole('button', { name: 'Ask' })).toBeDefined();
    expect((await fixture.queryAllByRole('button')).filter(button => button.name?.startsWith('Start'))).toEqual([]);
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'More actions' })); });
    await act(async () => { await fixture.press(await fixture.findByRole('menuitem', { name: 'Start' })); });
    expect(requests.map(request => request.action.actionId)).toEqual([TRIAGE_DEFAULT_FIX_ACTION_ID_V1]);
  });

  it.each([false, true])('leads to the work already on an issue instead of offering another Fix (phone: %s)', async (compact) => {
    const requests: TriageEntryActionRequestV1[] = [];
    const opened = vi.fn();
    let setStarting!: (starting: boolean) => void;
    const Controls = () => {
      const [starting, update] = React.useState(true);
      setStarting = update;
      return <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ kindId: 'issue' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor={false} reviewPreparation="unsupported"
        compact={compact} starting={starting} worked={{ title: 'Open Session', busy: false, open: opened }}
        onAction={(request) => { requests.push(request); }} />;
    };
    let firstMenuItem: Readonly<{ label: string; icon?: string | undefined }> | undefined;
    const Surface = () => {
      const host = useOptionalPluginUiPresentationHost()!;
      return <PluginUiPresentationHostProviderInternal host={{ ...host, renderPopover: (popover) => {
        if (popover.menu?.accessibilityLabel === 'More actions') firstMenuItem = popover.menu.items[0];
        return host.renderPopover(popover);
      } }}>
        <Controls />
      </PluginUiPresentationHostProviderInternal>;
    };
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'worked-issue', mountNonce: String(compact) },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(Surface),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {},
    });
    mounted.push(fixture);
    // The press that took the issue is still starting: its own button stays until it has settled.
    await expect(fixture.findByRole('button', { name: 'Fix' })).resolves.toBeDefined();
    await act(async () => { setStarting(false); });
    await act(async () => { await fixture.press(await fixture.findByRole('button', { name: 'Open Session' })); });
    expect(opened).toHaveBeenCalledOnce();
    await expect(fixture.queryByRole('button', { name: 'Fix' })).resolves.toBeUndefined();
    await expect(fixture.queryByRole('button', { name: 'Ask' })).resolves.toBeUndefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'More actions' })); });
    await expect(fixture.queryByRole('menuitem', { name: 'Fix' })).resolves.toBeUndefined();
    const askRow = await fixture.getByRole('menuitem', { name: 'Ask' });
    expect(firstMenuItem).toMatchObject({ label: 'Ask', icon: 'chat' });
    await act(async () => { await fixture.press(askRow); });
    expect(requests.map(request => request.action.actionId)).toEqual(['ask']);
  });

  it.each([
    ['issue', 'none'],
    // Its field doesn't name the work in a head of its own, so its verbs stay.
    ['pullRequest', 'flex'],
  ] as const)('leaves acting to the open field on a page about %s (verbs: %s) and gives the verbs back when it closes', async (workflowSubject, whileOpen) => {
    let setOpen!: (open: boolean) => void;
    const Page = () => {
      const [open, update] = React.useState(false);
      setOpen = update;
      const host = useOptionalPluginUiPresentationHost()!;
      return <PluginUiPresentationHostProviderInternal host={{ ...host, usePageFieldOpen: () => open }}>
        <TriageEntryActionControls
          target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef(), sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
          actions={PR_AGENT_ACTIONS} workflowSubject={workflowSubject} viewerIsAuthor={false} reviewPreparation="unsupported"
          onAction={() => undefined} />
      </PluginUiPresentationHostProviderInternal>;
    };
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'field-open', mountNonce: whileOpen },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(Page),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {},
    });
    mounted.push(fixture);
    await fixture.findByRole('button', { name: 'Ask' });
    const verbs = document.querySelector(`[data-testid="${TRIAGE_ACTION_ROW_VERBS_TEST_ID_V1}"]`)!;
    expect(getComputedStyle(verbs).display).toBe('flex');
    await act(async () => { setOpen(true); });
    expect(getComputedStyle(verbs).display).toBe(whileOpen);
    await act(async () => { setOpen(false); });
    expect(getComputedStyle(verbs).display).toBe('flex');
  });

  it('names the Tasks when several are about the issue, and opens the pressed one', async () => {
    const opened: string[] = [];
    const task = (id: string, title: string, state: 'started' | 'completed') => ({ id, title, open: () => { opened.push(id); },
      facts: { state, createdAt: 1, updatedAt: Date.now() - 2 * 86_400_000 } });
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'several-tasks', mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ kindId: 'issue' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor={false} reviewPreparation="unsupported"
        onAction={() => ({ kind: 'severalTasks', tasks: [task('a', 'Accept every postcode', 'started'), task('b', 'Tell the customers', 'completed')] })} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {},
    });
    mounted.push(fixture);
    await act(async () => { await fixture.press(await fixture.findByRole('button', { name: 'Fix' })); });
    await expect(fixture.findByRole('button', { name: 'Accept every postcode, In progress · 2 days ago' })).resolves.toBeDefined();
    await act(async () => { await fixture.press(await fixture.findByRole('button', { name: 'Tell the customers, Done · 2 days ago' })); });
    expect(opened).toEqual(['b']);
  });

  it('orders the wide row as the house header does: Ask, the primary, then ⋯ on the trailing edge', async () => {
    // UI refinements 2026-11-23 08:22Z: "…" sits on the trailing edge at the same x on every page, the primary nearest it.
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 'pr-order', kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={PR_AGENT_ACTIONS}
        workflowSubject="pullRequest"
        viewerIsAuthor={false}
        reviewPreparation="ready"
        onAction={() => null}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-row-order', mountNonce: 'fixture-mount-row-order' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { executeAction: async ({ action }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === 'agents.backends.list') return { defaultTargetKey: 'backend:claude', items: [{
          targetKey: 'backend:claude', label: 'Claude Code', enabled: true,
          identity: { pluginId: 'happier.claude', localId: 'claude' },
        }] } as never;
        if (id === 'projects.list') return { items: [], truncated: false } as never;
        throw new Error(`Unexpected Action ${id}`);
      } },
    });
    mounted.push(fixture);
    await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    await expect(fixture.getByRole('button', { name: 'Fix with Claude Code' })).resolves.toBeDefined();
    const names = Array.from(document.querySelectorAll('button, [role="button"]'))
      .map((node) => node.getAttribute('aria-label') ?? node.textContent ?? '');
    const primary = names.indexOf('Fix with Claude Code');
    expect(names.indexOf('Ask')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('Ask')).toBeLessThan(primary);
    expect(names.indexOf('More actions')).toBeGreaterThan(primary);
  });

  it('dispatches the exact formal review action that was pressed', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const actions = [
      formalAction('formal-review-one', 'Security review'),
      formalAction('formal-review-two', 'Architecture review'),
    ];
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{
          kind: 'entry',
          sectionId: 'open',
          entryRef: testkitEntryRef({ entryId: '17', kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111',
        }}
        actions={actions}
        workflowSubject="pullRequest"
        viewerIsAuthor={false}
        reviewPreparation="ready"
        onAction={(request) => { requests.push(request); }}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-192', mountNonce: 'fixture-mount-192' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);

    await fixture.press(await fixture.getByRole('button', { name: 'Security review' }));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.action.actionId).toBe('formal-review-one');

    // One filled primary; every other action is one press behind the header's More actions.
    await expect(fixture.queryByRole('button', { name: 'Architecture review' })).resolves.toBeUndefined();
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    // More is the shared menu: its rows are menu items in the menu's own anatomy, never buttons or a form.
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Architecture review' }));
    expect(requests).toHaveLength(2);
    expect(requests[1]?.action.actionId).toBe('formal-review-two');
  });

  it('keeps the agent start destinations on the primary\'s own caret, not in the row\'s ⋯', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const edited: string[] = [];
    const startByItself = vi.fn();
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{
          kind: 'entry',
          sectionId: 'open',
          entryRef: testkitEntryRef({ entryId: 't2', kindId: 'task' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111',
        }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1}
        workflowSubject="issue"
        viewerIsAuthor
        reviewPreparation="unsupported"
        withoutRepository
        onAction={(request) => { requests.push(request); }}
        onStartByItself={startByItself}
        onEditAction={(actionId) => { edited.push(actionId); }}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-split', mountNonce: 'fixture-mount-split' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);

    // One split (owner ruling 2026-11-07): the face uses the action's launch mode; the chevron offers the other one.
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Add instructions…' }));
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Start now' }));
    expect(requests.map((request) => request.launchMode)).toEqual(['review', 'start']);
    expect(requests.every((request) => request.destinationChoice === undefined)).toBe(true);
    // Edit action… follows the launches, parted from them, and opens the actions editor on the primary action itself.
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map((node) => node.textContent?.trim());
    expect(items.slice(0, 3)).toEqual(['Start now', 'Add instructions…', 'Edit action…']);
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Edit action…' }));
    expect(edited).toHaveLength(1);
    expect(TRIAGE_DEFAULT_ACTIONS_V1.some((action) => action.actionId === edited[0])).toBe(true);
    expect(requests).toHaveLength(2);
    // The switch that starts Fix by itself follows Edit and starts nothing on this entry.
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Start by itself… · When an issue is given to you' }));
    expect(startByItself).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(2);
    // The chooser it replaces is gone: the composer's own agent and where chips are that choice.
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    await expect(fixture.queryByRole('menuitem', { name: 'Choose agent and machine…' })).resolves.toBeUndefined();

    // Nothing but those destinations lived in ⋯ for this entry, so the row draws none.
    await expect(fixture.queryByRole('button', { name: 'More actions' })).resolves.toBeUndefined();
  });

  it('settles a declined "Send to this Session?" silently: no notice, nothing under the row (N27)', async () => {
    const settled: unknown[] = [];
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: 't3', kindId: 'task' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1}
        workflowSubject="issue"
        viewerIsAuthor
        reviewPreparation="unsupported"
        withoutRepository
        onAction={() => undefined}
        sendControl={{ prepare: async () => ({ input: { v: 1 } }), onSettled: (execution) => { settled.push(execution); } }}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-send-decline', mountNonce: 'fixture-mount-send-decline' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      // The host's Send press: the person cancels "Send to this Session?", so the host settles the current-intent refusal.
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, actionBindings: createPluginUiActionControlTestHost(async () => ({
        ok: false, errorCode: 'plugin_action_current_intent_rejected', error: 'plugin_action_current_intent_rejected' })) }),
    });
    mounted.push(fixture);
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Start options' })); });
    await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'Send to a Session…' })); });
    await vi.waitFor(() => expect(settled).toHaveLength(1));
    expect(document.body.textContent).not.toContain('not applied');
    expect(document.body.textContent).not.toContain('Refresh this page');
  });

  it('says a start is in flight on the control that was pressed, inserting nothing under the row (N31)', async () => {
    function Starting() {
      const [starting, setStarting] = React.useState(false);
      return <TriageEntryActionControls
        target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef({ entryId: '18', kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={[formalAction('formal-review-one', 'Security review')]}
        workflowSubject="pullRequest" viewerIsAuthor={false} reviewPreparation="ready" starting={starting}
        onAction={() => { setStarting(true); }} />;
    }
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-starting', mountNonce: 'fixture-mount-starting' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <Starting />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
    mounted.push(fixture);
    const text = document.body.textContent;
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Security review' })); });
    await expect(fixture.getByRole('button', { name: 'Security review', state: { busy: true } })).resolves.toBeDefined();
    expect(document.body.textContent).toBe(text);
  });

  it('says why a press started nothing instead of doing nothing', async () => {
    const surface = defineUiSurface(() => (
      <TriageEntryActionControls
        target={{
          kind: 'entry',
          sectionId: 'open',
          entryRef: testkitEntryRef({ entryId: '17', kindId: 'pull-request' }),
          sourceInstanceId: '11111111-1111-4111-8111-111111111111',
        }}
        actions={[formalAction('formal-review-one', 'Security review')]}
        workflowSubject="pullRequest"
        viewerIsAuthor={false}
        reviewPreparation="ready"
        // The catalog changed between render and press: the action is gone.
        onAction={async () => ({ kind: 'missing' as const })}
      />
    ));
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-refused', mountNonce: 'fixture-mount-refused' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
    mounted.push(fixture);

    await fixture.press(await fixture.getByRole('button', { name: 'Security review' }));
    await expect(fixture.getByText('That action is no longer available for this entry.'))
      .resolves.toBeDefined();
  });

  it('keeps the primary\'s whole word in a narrow phone band: Fix yields into ⋯, and comes back when the band widens', async () => {
    const requests: TriageEntryActionRequestV1[] = [];
    const entryRef = testkitEntryRef({ kindId: 'error-issue', entryId: 'narrow-band' });
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'narrow-band', mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageEntryActionControls compact
        target={{ kind: 'entry', sectionId: 'open', entryRef, sourceInstanceId: '11111111-1111-4111-8111-111111111111' }}
        actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="errorIssue" viewerIsAuthor={false}
        reviewPreparation="unsupported" taskDraft={{ title: 'Checkout fails after payment', originError: { entryRef,
          display: { title: 'Checkout fails after payment', scopeLabel: 'Production' } } }}
        onAction={(request) => { requests.push(request); }} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);
    await fixture.getByRole('button', { name: 'Investigate' });
    await fixture.getByRole('button', { name: 'Fix' });
    // RNW reports layout through the element's handler; jsdom lays nothing out, so the test hands it the widths.
    const layout = (testID: string, width: number) => act(() => {
      const node = document.querySelector(`[data-testid="${testID}"]`) as unknown as
        { __reactLayoutHandler?: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void } | null;
      node?.__reactLayoutHandler?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } } });
    });
    // The band has 200 px; the primary, Fix and ⋯ need 260 at their own widths.
    layout(TRIAGE_ACTION_BAND_ROOM_TEST_ID_V1, 200);
    layout(TRIAGE_ACTION_BAND_CONTROLS_TEST_ID_V1, 260);
    await expect(fixture.queryByRole('button', { name: 'Fix' })).resolves.toBeUndefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'More actions' })); });
    // The question that left the band leads the menu, ahead of rarer rows such as Make task.
    expect((await fixture.getAllByRole('menuitem'))[0]?.name).toBe('Fix');
    await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'Fix' })); });
    expect(requests.map((request) => request.action.actionId)).toEqual([TRIAGE_DEFAULT_FIX_ACTION_ID_V1]);
    // Room for all three again: Fix returns beside the primary.
    layout(TRIAGE_ACTION_BAND_ROOM_TEST_ID_V1, 300);
    await expect(fixture.getByRole('button', { name: 'Fix' })).resolves.toBeDefined();
  });
});

async function mountSourceWrite(sourceWrite: TriageDetailPrimaryWriteV1, id: string, compact = false,
  actions: readonly TriageActionV1[] = [formalAction('formal-review-one', 'Review')],
  actionHost?: ReturnType<typeof createPluginUiActionControlTestHost>): Promise<PluginUiTestkit> {
  const surface = defineUiSurface(() => (
    <TriageEntryActionControls
      target={{
        kind: 'entry',
        sectionId: 'open',
        entryRef: testkitEntryRef({ entryId: '17', kindId: 'pull-request' }),
        sourceInstanceId: '11111111-1111-4111-8111-111111111111',
      }}
      actions={actions}
      workflowSubject="pullRequest"
      viewerIsAuthor={false}
      reviewPreparation="ready"
      onAction={() => null}
      sourceWrite={sourceWrite}
      compact={compact}
    />
  ));
  const fixture = await createPluginUiTestkit({
    ...(actionHost ? { handlers: { actionControl: actionHost.handler } } : {}),
    identity: { instanceId: `fixture-instance-${id}`, mountNonce: `fixture-mount-${id}` },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface,
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
  });
  mounted.push(fixture);
  return fixture;
}

describe("the source's own write in the header", () => {
  it('shows the source failure when the host refuses Resolve pressed in the phone menu', async () => {
    const input = { environmentId: 'shared-environment', issueId: 'opened-exception', action: 'resolve' };
    const refusal = { ok: false as const, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', effectAttempted: false };
    const execute = vi.fn(async () => refusal);
    const host = createPluginUiActionControlTestHost(execute);
    const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)!;
    const writes = [{ id: 'resolve', title: 'Resolve', action, input }];
    const surface = defineUiSurface(() => {
      const [write, offer] = React.useState<TriageDetailPrimaryWriteV1 | null>(null);
      const disclosure = React.useMemo(() => ({
        primaryWrite: { offer },
        available: false,
        disclose: async () => ({ kind: 'inert' as const }),
      }), []);
      return <TriageEvidenceDisclosureProvider disclosure={disclosure}>
        <TriageSourceWrites headerWrite="resolve" sourceName="Telemetry" writes={writes} />
        <TriageEntryActionControls
          target={{
            kind: 'entry', sectionId: 'open',
            entryRef: testkitEntryRef({ entryId: 'opened-exception', kindId: 'pull-request' }),
            sourceInstanceId: '11111111-1111-4111-8111-111111111111',
          }}
          actions={[]} workflowSubject="pullRequest" viewerIsAuthor={false} reviewPreparation="ready"
          onAction={() => null} sourceWrite={write ?? undefined} compact
        />
      </TriageEvidenceDisclosureProvider>;
    });
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'compact-source-refusal', mountNonce: 'compact-source-refusal' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, actionBindings: host }),
    });
    mounted.push(fixture);
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Resolve' }));
    expect(execute).toHaveBeenCalledExactlyOnceWith({ action, input, signal: expect.any(AbortSignal) });
    await expect(fixture.getByText('Telemetry could not make this change.')).resolves.toBeDefined();
  });

  it('lets the host own an offered PR button press without calling plugin automation', async () => {
    const sent: unknown[] = [];
    const host = createPluginUiActionControlTestHost(async request => { sent.push(request); return { ok: true, result: null }; });
    const actionRef = { pluginId: 'happier.scm-github', localId: 'mark-ready' };
    const settlements: unknown[] = [];
    await mountSourceWrite({ title: 'Mark ready', disabledReason: null, pending: false, actionRef,
      execute: async () => { throw new Error('Raw execution is not a UI press'); },
      controllerFor: () => ({ prepare: async () => ({ input: { revision: 'reviewed' } }),
        onSettled: execution => { settlements.push(execution); } }) }, 'host-primary', false, [], host);
    await act(async () => { await host.press('Mark ready'); });
    expect(sent).toEqual([{ action: actionRef, input: { revision: 'reviewed' }, signal: expect.any(AbortSignal) }]);
    expect(settlements).toEqual([{ ok: true, result: null }]);
  });

  // Mirrors the existing expanded-status carrier emitted by the GitLab jobs read, including its issued request ID.
  const checksRequestId = 'gitlab-pipeline-jobs-request-91';
  function checksWrite(state: 'merge' | 'queue' | 'autoMerge' = 'merge', failedRead = true): TriageDetailPrimaryWriteV1 {
    const value = TriagePullRequestStatusV1Schema.parse({
      kind: 'status', observedAtMs: 1_000,
      branch: { head: 'topic', base: 'main', headRevision: 'a'.repeat(40) },
      checks: { state: 'unknown', passed: null, failed: null, pending: null, total: null, rows: [], incomplete: true,
        ...(failedRead ? { failure: { class: 'permission', code: 'forbidden', requestId: checksRequestId } } : {}) },
      review: { decision: 'approved', reviewers: [{ id: '41', name: 'Mara Chen', verb: 'approved' }], incomplete: false },
      merge: { state: 'mergeable', blocker: null, conflicts: false,
        ...(state === 'queue' ? { queue: { id: 'queue-7', state: 'queued', position: 2 } } : {}),
        ...(state === 'autoMerge' ? { autoMerge: { enabled: true, method: 'squash' } } : {}) },
      facts: [], operations: operationOffers,
    });
    return {
      id: state === 'queue' ? 'dequeue' : 'merge', title: state === 'queue' ? 'Leave queue' : 'Merge',
      disabledReason: null, pending: false, nativeStatus: { kind: 'current', value, checkedAtMs: 2_000 },
      readiness: { label: 'Status incomplete', enabled: true, reason: null }, unmetRequirements: [],
      alternatives: [{ id: state === 'autoMerge' ? 'cancelAutoMerge' : 'updateBranch',
        title: state === 'autoMerge' ? 'Cancel auto-merge' : 'Update branch', disabledReason: null, pending: false,
        execute: async () => { throw new Error('Reading diagnostics must not write'); } }],
      execute: async () => { throw new Error('Reading diagnostics must not write'); },
    };
  }

  async function expectChecksDetails(fixture: PluginUiTestkit): Promise<void> {
    await expect(fixture.queryByText(checksRequestId)).resolves.toBeUndefined();
    await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
    await expect(fixture.getByText('forbidden')).resolves.toBeDefined();
    await expect(fixture.getByText(checksRequestId)).resolves.toBeDefined();
  }

  it.each([false, true])('discloses the issued Checks failure in the header menu while retaining observed facts and choices (compact=%s)', async (compact) => {
    const fixture = await mountSourceWrite(checksWrite(), `checks-diagnostic-${compact}`, compact);
    expect((await fixture.getByRole('button', { name: 'Review' })).state?.disabled).not.toBe(true);
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    await fixture.getByText('Approved by Mara Chen');
    await fixture.getByRole('menuitem', { name: 'Update branch' });
    await expectChecksDetails(fixture);
  });

  it.each(['queue', 'autoMerge'] as const)('discloses the issued Checks failure beside the native %s state and its existing action', async (state) => {
    const fixture = await mountSourceWrite(checksWrite(state), `checks-diagnostic-${state}`);
    await fixture.getByText(state === 'queue' ? '#2 in the merge queue' : 'Merges when the requirements are met');
    await fixture.getByRole('button', { name: state === 'queue' ? 'Leave queue' : 'Cancel auto-merge' });
    await expectChecksDetails(fixture);
  });

  it.each([true, false])('keeps Checks diagnostics in the existing card readiness disclosure only when a failed read exists (failedRead=%s)', async (failedRead) => {
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: `checks-diagnostic-card-${failedRead}`, mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageSourceWriteCluster write={checksWrite('merge', failedRead)} sourceLabel="GitLab" />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    });
    mounted.push(fixture);
    await fixture.press(await fixture.getByRole('button', { name: 'Merge readiness: Status incomplete, GitLab sent only part of it' }));
    await fixture.getByText('Approved by Mara Chen');
    if (failedRead) await expectChecksDetails(fixture);
    else await expect(fixture.queryByRole('button', { name: 'Details' })).resolves.toBeUndefined();
  });

  it('keeps the wide header overflow at the trailing edge when a source write is present', async () => {
    const fixture = await mountSourceWrite({
      title: 'Dismiss…', reading: true, disabledReason: null, pending: false, execute: async () => {},
    }, 'write-after-more', false, [formalAction('formal-review-one', 'Review'), formalAction('formal-review-two', 'Architecture review')]);
    const labels = [...document.querySelectorAll('[role="button"],button')]
      .map(node => node.getAttribute('aria-label') ?? node.textContent ?? '');
    const more = labels.findIndex(label => label === 'More actions');
    const write = labels.findIndex(label => label.includes('Dismiss…'));
    expect(write).toBeGreaterThanOrEqual(0);
    expect(more).toBeGreaterThan(write);
    await expect(fixture.getByRole('button', { name: 'More actions' })).resolves.toBeDefined();
  });

  it('keeps a phone band to one row: the source write is a row of ⋯, not a button beside the primary', async () => {
    const calls: (string | undefined)[] = [];
    const fixture = await mountSourceWrite({
      title: 'Merge', disabledReason: null, pending: false,
      execute: async (methodId) => { calls.push(methodId); },
    }, 'compact-band', true);
    await expect(fixture.queryByRole('button', { name: 'Merge' })).resolves.toBeUndefined();
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Merge' }));
    expect(calls).toEqual([undefined]);
  });

  it('keeps Review pressable while the independent source writer is reading', async () => {
    const fixture = await mountSourceWrite({
      title: 'Merge', reading: true, disabledReason: null, pending: false,
      execute: async () => { throw new Error('Merge must not run'); },
    }, 'independent-source-read');
    expect((await fixture.getByRole('button', { name: 'Review' })).state?.disabled).not.toBe(true);
  });

  it('says nothing under the row while the source read is still out, so the tabs below do not move', async () => {
    const fixture = await mountSourceWrite({
      title: 'Merge', reading: true, disabledReason: 'Reading the current pull request…', pending: false,
      execute: async () => { throw new Error('Merge must not run'); },
    }, 'reading-keeps-the-row-still');
    await fixture.getByRole('button', { name: 'Review' });
    await expect(fixture.queryByText('Reading the current pull request…')).resolves.toBeUndefined();
  });

  it('asks which method before it merges, and passes exactly the chosen one', async () => {
    const calls: (string | undefined)[] = [];
    const fixture = await mountSourceWrite({
      title: 'Merge', disabledReason: null, pending: false,
      methods: [{ id: 'merge', title: 'Create a merge commit' }, { id: 'squash', title: 'Squash and merge' }],
      execute: async (methodId) => { calls.push(methodId); },
    }, 'write-methods');
    // Opening the choice is not a merge: there is no implicit default method.
    await fixture.press(await fixture.getByRole('button', { name: 'Merge' }));
    expect(calls).toEqual([]);
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Squash and merge' }));
    expect(calls).toEqual(['squash']);
  });

  it('offers Merge\'s alternatives in the row\'s one More menu, never a second ⋯ beside Merge', async () => {
    const calls: string[] = [];
    const fixture = await mountSourceWrite({
      id: 'merge', title: 'Merge', disabledReason: null, pending: false,
      readiness: { label: 'Ready to merge', enabled: true, reason: null },
      unmetRequirements: [],
      alternatives: [{
        id: 'updateBranch', title: 'Update branch', disabledReason: null, pending: false,
        execute: async () => { calls.push('updateBranch'); },
      }],
      execute: async () => { calls.push('merge'); },
    }, 'write-alternatives');
    await expect(fixture.queryByRole('button', { name: 'Merge options' })).resolves.toBeUndefined();
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Update branch' }));
    expect(calls).toEqual(['updateBranch']);
  });

  it.each([false, true])('offers the merge message choice by its name in the More menu, not as a bare switch (compact %s)', async (compact) => {
    const choices: boolean[] = [];
    const fixture = await mountSourceWrite({
      id: 'merge', title: 'Merge', disabledReason: null, pending: false,
      readiness: { label: 'Ready to merge', enabled: true, reason: null }, unmetRequirements: [],
      mergeMessageChoice: () => ({ label: 'Remove agent co-author credits', value: true, disabled: false,
        onChange: (value) => { choices.push(value); } }),
      execute: async () => { throw new Error('Choosing the message is not a merge'); },
    }, `merge-message-${compact}`, compact);
    await expect(fixture.queryByRole('switch', { name: 'Remove agent co-author credits' })).resolves.toBeUndefined();
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    const choice = await fixture.getByRole('menuitemcheckbox', { name: 'Remove agent co-author credits' });
    expect(choice.state?.checked).toBe(true);
    await fixture.press(choice);
    expect(choices).toEqual([false]);
  });

  it('runs a write without methods directly (Mark ready)', async () => {
    const calls: (string | undefined)[] = [];
    const fixture = await mountSourceWrite({
      title: 'Mark ready', disabledReason: null, pending: false,
      execute: async (methodId) => { calls.push(methodId); },
    }, 'write-ready');
    await fixture.press(await fixture.getByRole('button', { name: 'Mark ready' }));
    expect(calls).toEqual([undefined]);
  });

  it('says why it cannot run beside a disabled control, and shows the source feedback', async () => {
    const calls: (string | undefined)[] = [];
    const fixture = await mountSourceWrite({
      title: 'Merge', disabledReason: 'This branch has conflicts with the base branch.', pending: false,
      methods: [{ id: 'merge', title: 'Create a merge commit' }],
      feedback: 'Merged by someone else a moment ago.',
      execute: async (methodId) => { calls.push(methodId); },
    }, 'write-disabled');
    const control = await fixture.getByRole('button', { name: 'Merge' });
    expect(control.state?.disabled).toBe(true);
    await expect(fixture.getByText('This branch has conflicts with the base branch.')).resolves.toBeDefined();
    await expect(fixture.getByText('Merged by someone else a moment ago.')).resolves.toBeDefined();
    expect(calls).toEqual([]);
  });

  it('offers the source\'s re-read beside a write that waits on a failed read', async () => {
    let retries = 0;
    const fixture = await mountSourceWrite({
      title: 'Merge', disabledReason: 'Needs a fresh read of this pull request.', pending: false,
      retry: () => { retries += 1; }, execute: async () => { throw new Error('Merge must not run'); },
    }, 'write-retry');
    expect((await fixture.getByRole('button', { name: 'Merge' })).state?.disabled).toBe(true);
    await expect(fixture.getByText('Needs a fresh read of this pull request.')).resolves.toBeDefined();
    await fixture.press(await fixture.getByRole('button', { name: 'Retry' }));
    expect(retries).toBe(1);
  });

  it('keeps that reason and its re-read with Merge on a phone, not as a second line under the band', async () => {
    let retries = 0;
    const fixture = await mountSourceWrite({
      title: 'Merge', disabledReason: 'Needs a fresh read of this pull request.', pending: false,
      retry: () => { retries += 1; }, execute: async () => { throw new Error('Merge must not run'); },
    }, 'write-retry-compact', true);
    await expect(fixture.queryByText('Needs a fresh read of this pull request.')).resolves.toBeUndefined();
    await fixture.press(await fixture.getByRole('button', { name: 'More actions' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Retry' }));
    expect(retries).toBe(1);
  });

  it('cannot be pressed again while its write is pending', async () => {
    const calls: (string | undefined)[] = [];
    const fixture = await mountSourceWrite({
      title: 'Merge', disabledReason: null, pending: true,
      methods: [{ id: 'merge', title: 'Create a merge commit' }, { id: 'squash', title: 'Squash and merge' }],
      execute: async (methodId) => { calls.push(methodId); },
    }, 'write-pending');
    const control = await fixture.getByRole('button', { name: 'Merge' });
    expect(control.state?.disabled).toBe(true);
    await expect(fixture.queryByRole('menuitem', { name: 'Squash and merge' })).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });
});

describe('the one primary entry action', () => {
  const ask = Object.freeze({ ...formalAction('ask', 'Ask'), appliesTo: ['pullRequest', 'issue', 'errorIssue', 'other'] as const, workspaceMode: 'reference_only' as const, target: { kind: 'agent' as const, promptInvocationId: null, delivery: 'compose' as const } });
  const fix = Object.freeze({ ...ask, actionId: 'fix', label: 'Fix', workspaceMode: 'repository' as const });
  const review = Object.freeze({ ...ask, actionId: 'review', label: 'Review', appliesTo: ['pullRequest'] as const, workspaceMode: 'pull_request' as const });

  it('leads an error with the existing Investigate action, retaining the configured label and Fix fallback', () => {
    const investigate = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1);
    if (investigate === undefined) throw new Error('the shipped catalog must offer investigation');
    const error = { workflowSubject: 'errorIssue' as const, viewerIsAuthor: false };
    expect(readTriagePrimaryActionIdV1([ask, fix, investigate], 'unsupported', error)).toBe(investigate.actionId);
    expect(readTriagePrimaryActionIdV1([ask, fix, { ...investigate, label: 'Diagnose checkout' }], 'unsupported', error)).toBe(investigate.actionId);
    expect(readTriagePrimaryActionIdV1([ask, fix], 'unsupported', error)).toBe(fix.actionId);
  });

  it('is what the entry asks of the reader: review someone else\'s change, fix your own, fix an issue or an error', () => {
    const offered = [ask, fix, review];
    expect(readTriagePrimaryActionIdV1(offered, 'ready', { workflowSubject: 'pullRequest', viewerIsAuthor: false })).toBe('review');
    expect(readTriagePrimaryActionIdV1(offered, 'ready', { workflowSubject: 'pullRequest', viewerIsAuthor: true })).toBe('fix');
    expect(readTriagePrimaryActionIdV1([ask, fix], 'ready', { workflowSubject: 'issue', viewerIsAuthor: false })).toBe('fix');
    expect(readTriagePrimaryActionIdV1([ask, fix], 'ready', { workflowSubject: 'errorIssue', viewerIsAuthor: false })).toBe('fix');
  });

  it('never makes Ask primary while a working action exists, and never a blocked one', () => {
    const security = formalAction('formal-review-one', 'Security review');
    const pr = { workflowSubject: 'pullRequest' as const, viewerIsAuthor: false };
    // A review the source cannot prepare is blocked; the next action that does work leads.
    expect(readTriagePrimaryActionIdV1([ask, security, fix], 'unsupported', pr)).toBe('fix');
    expect(readTriagePrimaryActionIdV1([ask, security], 'unsupported', pr)).toBe('ask');
    expect(readTriagePrimaryActionIdV1([security], 'unsupported', pr)).toBeNull();
    expect(readTriagePrimaryActionIdV1([], 'ready', pr)).toBeNull();
  });

  it('keeps a review that only waits on this entry\'s read in its place, so the kind\'s verb does not flip when the read lands', () => {
    const pr = { workflowSubject: 'pullRequest' as const, viewerIsAuthor: false };
    expect(readTriagePrimaryActionIdV1([ask, fix, review], 'pending', pr)).toBe('review');
  });

  it('keeps Review primary while durable detail is ready and the exact head is still arriving', () => {
    const pr = { workflowSubject: 'pullRequest' as const, viewerIsAuthor: false };
    const pendingHead = resolveTriageReviewPreparationV1({ sourceCanPrepare: true, entryReady: false });
    expect(pendingHead).toBe('pending');
    expect(readTriagePrimaryActionIdV1([ask, fix, review], pendingHead, pr)).toBe('review');
    expect(resolveTriageReviewPreparationV1({ sourceCanPrepare: true, entryReady: true })).toBe('ready');
    expect(resolveTriageReviewPreparationV1({ sourceCanPrepare: false, entryReady: false })).toBe('unsupported');
    expect(resolveTriageReviewPreparationV1({ sourceCanPrepare: false, entryReady: true })).toBe('unsupported');
  });
});
