// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TRIAGE_READ_FIX_PULL_REQUESTS_ACTION_LOCAL_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1 } from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { describe, expect, it, vi } from 'vitest';

import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../../actions/entryDetailProtocol.js';
import { TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } from '../../actions/tasksProtocol.js';
import { testkitEntryRef, testkitObservation, testkitPresentOutcome, testkitSnapshot } from '../../corpus/testkit/observations.test-support.js';
import { toTriageWireObservation } from '../../projection/listWindowWire.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { projectPullRequestStatusFactsV1 } from '../../sessions/pullRequestGlance/glanceModel.js';
import { TriageCameBack } from './delivery.js';
import type { TriageWhereItStands } from './deliveryFacts.js';
import { TriageFixPullRequests } from './fixPullRequests.js';
import { TRIAGE_UNREAD_ACTIONS_V1 } from '../actions/actionsCommand.js';
import type { TriageMountedActionsV1 } from '../actions/useTriageActions.js';
import { projectTriageWindowRow } from '../marks/pinnedRows.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { TriageDetailHeaderFacts } from './headerFacts.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from '../../actions/reobserveEntryProtocol.js';
import { useTriagePostMutationRow } from './useTriagePostMutationRow.js';
import { TriageDetailRegion } from './region.js';
import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CommentOffered = React.createContext(false);
const commentOffer = {
  sourceName: 'Forge',
  prepare: () => ({ post: async () => ({ kind: 'applied' } as const), find: async () => 'absent' as const }),
};

// The source's own surface offers the comment; only that offer is stood in for.
vi.mock('./issueCompletion.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./issueCompletion.js')>();
  return { ...actual, TriageIssueCompletionScope: (props: React.ComponentProps<typeof actual.TriageIssueCompletionScope>) => {
    return <actual.TriageIssueCompletionScope {...props} comment={React.useContext(CommentOffered) ? commentOffer : props.comment} />;
  } };
});

const mount = (element: React.ReactElement) => createPluginUiTestkit({
  identity: { instanceId: 'delivery', mountNonce: 'delivery-mount' },
  authorPlugin: { id: 'happier.triage', version: '0.0.0' },
  surface: defineUiSurface(() => element),
  surfaceContext: createSurfaceContextFixture(),
  adapter: createPluginUiRnwSemanticSurfaceAdapter(),
});
const words = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent;
const ref = (entryId: string, collisionScope = 'kiln/shop') => ({ source: { pluginId: 'happier.example.source', localId: 'example-forge' }, kindId: 'pull-request', collisionScope, entryId });
const merged: TriageWhereItStands = [
  { key: 'reviewed', state: 'done', by: { name: 'Codex' } },
  { key: 'merged', state: 'done', by: { you: true }, place: 'main', note: { kind: 'takenBack', reference: '#61' } },
  { key: 'issueClosed', state: 'open', place: '#47', suggested: true },
];

describe('where a pull request stands', () => {
  it('closes the header facts with its steps, each in the tense of what is known', async () => {
    const facts = { attention: null, sourceLabel: null, pullRequestFacts: projectPullRequestStatusFactsV1(null, undefined, { reading: true }) };
    const waiting = await mount(<TriageDetailHeaderFacts header={facts} stands={[
      { key: 'reviewed', state: 'open', waitsFor: 'Sam' }, { key: 'merged', state: 'open', place: 'main' },
    ]} />);
    try {
      expect(words('triage-stands.reviewed')).toBe('ReviewWaiting for Sam');
      expect(words('triage-stands.merged')).toBe('Mergeinto main');
    } finally { await waiting.dispose(); }
    const done = await mount(<TriageDetailHeaderFacts header={facts} stands={merged} />);
    try {
      expect(words('triage-stands.reviewed')).toBe('Reviewedby Codex');
      expect(words('triage-stands.merged')).toBe('Mergedby youTaken back in #61');
      expect(words('triage-stands.issueClosed')).toBe('Close the issue#47');
    } finally { await done.dispose(); }
  });

  it.each([['open', 'Alert open'], ['done', 'Alert closed']] as const)('calls a security alert an alert while it is %s', async (state, label) => {
    const facts = { attention: null, sourceLabel: null, pullRequestFacts: projectPullRequestStatusFactsV1(null, undefined, { reading: true }) };
    const kit = await mount(<TriageDetailHeaderFacts header={facts} stands={[
      { key: 'merged', state }, { key: 'issueClosed', state, place: '#1', alert: true },
    ]} />);
    try { expect(words('triage-stands.issueClosed')).toBe(`${label}#1`); } finally { await kit.dispose(); }
  });

  it('gives each pull request of one fix its own card, state and way in', async () => {
    const shop = { entryRef: ref('48'), origins: ['session' as const], status: 'merged' as const, display: { title: 'Postcodes keep their zero', displayPath: 'kiln/shop#48', scopeLabel: 'kiln/shop' } };
    const server = { entryRef: ref('62', 'kiln/server'), origins: ['user' as const], status: 'open' as const, display: { title: 'The server takes postcodes as typed', displayPath: 'kiln/server#62', scopeLabel: 'kiln/server' } };
    const given = { entryRef: ref('44'), origins: ['user' as const], status: 'closed' as const, display: { title: 'First try', displayPath: 'kiln/shop#44', scopeLabel: 'kiln/shop' } };
    const opened: string[] = [];
    const kit = await mount(<TriageFixPullRequests chapter={2} pickable={[]} onOpenPrimary={() => { opened.push('primary'); }}
      onOpenOther={(entryRef) => { opened.push(entryRef.entryId); }}
      returned={{ firstSentence: 'Norway can pay again.', earlierCode: true }}
      state={{ kind: 'ready', candidates: [shop, server, given], primary: shop, incomplete: false, busy: false, refusal: null,
        link: () => undefined, unlink: () => undefined, unlinkControl: () => ({ prepare: () => null, onSettled() {} }) }} />);
    try {
      const step = words('triage-story-fix-pr');
      expect(step).toContain('1 of 2 merged');
      expect(step).toContain('Pull request #48 · Merged · An earlier state of the code · kiln/shopNorway can pay again.');
      expect(step).toContain('Pull request #62 · Open · kiln/server');
      expect(step).toContain('Closed without merging');
      const open = await kit.getAllByRole('button', { name: 'Open pull request' });
      expect(open).toHaveLength(2);
      await React.act(async () => { await kit.press(open[1]!); });
      expect(opened).toEqual(['62']);
    } finally { await kit.dispose(); }
  });

  it("puts what the page itself read into the issue's Fix step", async () => {
    const fixture = createTriageSourceV1Fixture();
    const issue = testkitEntryRef({ kindId: 'issue' });
    const url = (path: string) => `https://forge.example/kiln/shop/${path}`;
    const present = (path: string, state: 'active' | 'resolved') => testkitObservation({ outcome: testkitPresentOutcome({
      locator: { v: 1, webUrl: url(path) }, snapshot: testkitSnapshot({ state: { presentation: state, ...(state === 'resolved' ? { completionReason: 'completed' } : {}) } }) }) });
    const observation = present('issues/47', 'active');
    const pullRequest = { ...issue, kindId: 'pull-request', entryId: '48' };
    const [row, fixRow] = [issue, pullRequest].map((entryRef) => foldTriageListWindow({ observations: [
      { ...(entryRef === issue ? observation : present('pull/48', 'resolved')), entryRef }], lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [observation.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 10 }).rows[0]!);
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
    const sourceCustody = { kind: 'development', registeredRootId: 'root' } as const;
    const contributor = { pluginId: issue.source.pluginId, contributionId: issue.source.localId, occurrenceId: 'source', sourceCustody };
    const descriptor = { ...fixture.descriptor, kinds: fixture.descriptor.kinds.map((kind) => (
      { ...kind, detailTabs: [{ kind: 'shared', id: 'overview', scrollOwner: 'scrollArea' }] })) };
    const actions: TriageMountedActionsV1 = { read: TRIAGE_UNREAD_ACTIONS_V1, revision: 'r', actions: [], loaded: true, busy: false, notice: null,
      unavailableReason: null, retry() {}, resolveForExecution: () => new Promise(() => {}), administer: async () => null } as never;
    const fix = { entryRef: pullRequest, origins: ['native'], status: 'merged',
      display: { title: 'Postcodes keep their zero', displayPath: 'kiln/shop#48' } };
    const kit = await createPluginUiTestkit({
      identity: { instanceId: 'delivery-page', mountNonce: 'delivery-page' }, authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageDetailRegion row={row!} rows={[row!, fixRow!]} lanes={[]} pushed={false} connectionLabel="Forge"
        completePostMutation={async () => {}} exactRead={{}} actions={actions} originComposer={null}
        target={{ kind: 'entry', sectionId: null, entryRef: issue, sourceInstanceId: observation.sourceInstanceId } as never}
        pin={{ row: projectTriageWindowRow(row!, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } } as never}
        tabSelection={{ value: 'overview', onChange() {} } as never}
        sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: { target: { pluginId: 'happier.triage', occurrenceId: 'triage', sourceCustody },
        points: [{ pointId: point.pointId, protocols: [{ protocol, contributions: [{ contributor, protocol, descriptor, operations: [],
          surfaces: [{ point, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content' }] }] }] }] } } as never),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(), overlays: true, sessions: true }),
      // The host answers the entry, its fix's links and the Task that worked on it; every other read is still on its way.
      handlers: { executeAction: async ({ action }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === TRIAGE_READ_FIX_PULL_REQUESTS_ACTION_LOCAL_ID_V1) return { v: 1, candidates: [fix], primary: fix, incomplete: false } as never;
        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) return { kind: 'read', instance: { ...fixture.configuredInstance,
          instance: { source: issue.source, sourceInstanceId: observation.sourceInstanceId } }, linkedSessions: [] } as never;
        if (id === 'tasks.internal.list') return { status: 'ok', scope: { serverId: 'home', accountId: 'reader' }, undoneOrder: [], completedOrder: [], unavailableTasks: [], todos: [{
          id: 'task', title: 'Postcodes', done: false, state: 'ready_for_review', createdAt: 1, updatedAt: 2, version: 3, about: issue, links: [],
          lastReturned: { by: { sessionId: 'returner' }, version: 3 }, report: 'Norway can pay again. I tried twelve countries.',
          handoff: { taskId: 'task', kind: 'mark_completed_on_merge', returnVersion: 3, attempt: { sessionId: 'returner' }, prRef: { url: url('pull/48') } } }] } as never;
        return await new Promise<never>(() => {});
      } },
    });
    try {
      await vi.waitFor(() => expect(words('triage-stands.merged'), document.body.textContent ?? '').toBe('Merged'));
      expect(words('triage-stands.issueClosed')).toBe('Issue open');
      await vi.waitFor(() => expect(words('triage-story-fix-pr')).toContain('Pull request #48Norway can pay again.'));
      expect(words('triage-story-fix-pr')).not.toContain('twelve countries');
    } finally { await kit.dispose(); }
  });

  it.each([
    { ended: 'merged', moves: 'Closed' }, { ended: 'merged', moves: 'Done' }, { ended: 'answered', moves: 'Closed' },
    { ended: 'unclear close', moves: 'Closed' }, { ended: 'refused close', moves: 'Closed' },
  ] as const)('asks to end an issue whose work $ended, in the words of a tracker that moves to $moves', async ({ ended, moves }) => {
    const fixture = createTriageSourceV1Fixture();
    const issue = testkitEntryRef({ kindId: 'issue' });
    const url = (path: string) => `https://forge.example/kiln/shop/${path}`;
    const present = (path: string, state: 'active' | 'resolved') => testkitObservation({ outcome: testkitPresentOutcome({
      locator: { v: 1, webUrl: url(path) }, snapshot: testkitSnapshot({ designation: path === 'issues/47' ? '#47' : '#48', state: { presentation: state, ...(state === 'resolved' ? { completionReason: 'completed' } : {}) } }) }) });
    const observation = present('issues/47', 'active');
    const pullRequest = { ...issue, kindId: 'pull-request', entryId: '48' };
    const [row, fixRow] = [issue, pullRequest].map((entryRef) => foldTriageListWindow({ observations: [
      { ...(entryRef === issue ? observation : present('pull/48', 'resolved')), entryRef }], lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [observation.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 10 }).rows[0]!);
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
    const sourceCustody = { kind: 'development', registeredRootId: 'root' } as const;
    const contributor = { pluginId: issue.source.pluginId, contributionId: issue.source.localId, occurrenceId: 'source', sourceCustody };
    const descriptor = { ...fixture.descriptor, kinds: fixture.descriptor.kinds.map((kind) => (
      { ...kind, detailTabs: [{ kind: 'shared', id: 'overview', scrollOwner: 'scrollArea' }],
        ...(kind.id !== 'issue' ? {} : { task: true, workflowSubject: 'issue', taskCapabilities: { transitions: [
          ...(moves === 'Done' ? [{ id: 'review', label: 'In review', state: { presentation: 'active' } },
            { id: 'todo', label: 'Todo', state: { presentation: 'active' } }] : []),
          { id: 'end', label: moves, state: { presentation: 'resolved', completionReason: 'completed' } }] } }) })) };
    const actions: TriageMountedActionsV1 = { read: TRIAGE_UNREAD_ACTIONS_V1, revision: 'r', actions: [], loaded: true, busy: false, notice: null,
      unavailableReason: null, retry() {}, resolveForExecution: () => new Promise(() => {}), administer: async () => null } as never;
    const fix = { entryRef: pullRequest, origins: ['native'], status: 'merged',
      display: { title: 'Postcodes keep their zero', displayPath: 'kiln/shop#48' },
      sourceContext: { sourceInstanceId: observation.sourceInstanceId, lastKnownLocator: { v: 1, webUrl: url('pull/48') } } };
    const exerciseRecovery = ended === 'unclear close';
    const commented = exerciseRecovery || ended === 'refused close';
    const selection = { sectionId: null, entryRef: issue, sourceInstanceId: observation.sourceInstanceId };
    const instance = { ...fixture.configuredInstance, instance: { source: issue.source, sourceInstanceId: observation.sourceInstanceId } };
    let closed = false;
    let closePresses = 0;
    let readAfterPress: 'unknown' | 'closed' = 'unknown';
    const lanes = Object.freeze([]);
    const currentObservation = () => ({
      ...(closed ? present('issues/47', 'resolved') : observation),
      observedAtMs: observation.observedAtMs + Number(closed),
    });
    function Open() {
      const refreshed = useTriagePostMutationRow(exerciseRecovery ? row! : null, lanes, exerciseRecovery ? selection : null);
      const current = exerciseRecovery ? refreshed.row ?? row! : row!;
      const completePostMutation = exerciseRecovery ? refreshed.completePostMutation : async () => {};
      const exactRead = exerciseRecovery ? refreshed.exactRead : {};
      return <CommentOffered.Provider value={commented}><TriageDetailRegion row={current} rows={[current, fixRow!]} lanes={[]} pushed={false} connectionLabel="Forge"
        completePostMutation={completePostMutation} exactRead={exactRead} actions={actions} originComposer={null}
        target={{ kind: 'entry', ...selection }}
        pin={{ row: projectTriageWindowRow(row!, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } } as never}
        tabSelection={{ value: 'overview', onChange() {} } as never}
        sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }} /></CommentOffered.Provider>;
    }
    const kit = await createTaskActionControlTestkit({
      identity: { instanceId: 'delivery-page', mountNonce: 'delivery-page' }, authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <Open />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: { target: { pluginId: 'happier.triage', occurrenceId: 'triage', sourceCustody },
        points: [{ pointId: point.pointId, protocols: [{ protocol, contributions: [{ contributor, protocol, descriptor,
          operations: [{ point, contributor, role: 'transition', action: { pluginId: contributor.pluginId, localId: 'transition' } },
            { point, contributor, role: 'get', action: { pluginId: contributor.pluginId, localId: 'get' } }],
          surfaces: [{ point, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content' }] }] }] }] } } as never),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(), overlays: true, sessions: true }),
      // The host answers the entry, its fix's links and the Task that worked on it; every other read is still on its way.
      handlers: { executeAction: async ({ action }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1) {
          if (!exerciseRecovery) return { kind: 'failed', failure: { class: 'permission', code: 'github_forbidden' } } as never;
          closePresses += 1;
          closed = true;
          return { kind: 'uncertain' };
        }
        if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
          if (closed && readAfterPress === 'unknown') throw new Error('The source did not answer.');
          return { kind: 'observed', entryRef: issue, instance, observation: toTriageWireObservation(currentObservation()) } as never;
        }
        if (id === 'get') {
          if (closed && readAfterPress === 'unknown') return null;
          const state = currentObservation().outcome;
          if (state.kind !== 'present') throw new Error('Expected the refreshed issue');
          const { source: _source, ...localRef } = issue;
          return { ...state, localRef } as never;
        }
        if (id === TRIAGE_READ_FIX_PULL_REQUESTS_ACTION_LOCAL_ID_V1) return (ended === 'answered'
          ? { v: 1, candidates: [], primary: null, incomplete: false } : { v: 1, candidates: [fix], primary: fix, incomplete: false }) as never;
        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) return { kind: 'read', instance: { ...fixture.configuredInstance,
          instance: { source: issue.source, sourceInstanceId: observation.sourceInstanceId } }, linkedSessions: [] } as never;
        if (id === 'tasks.internal.list') return { status: 'ok', scope: { serverId: 'home', accountId: 'reader' }, undoneOrder: [], completedOrder: [], unavailableTasks: [], todos: [{
          id: 'task', title: 'Postcodes', done: true, state: 'completed', createdAt: 1, updatedAt: 2, version: 3, about: issue, links: [],
          lastReturned: { by: { sessionId: 'returner' }, version: 3 }, report: 'Norway can pay again. I tried twelve countries.',
          ...(ended === 'answered' ? {} : { handoff: { taskId: 'task', kind: 'mark_completed_on_merge', returnVersion: 3, attempt: { sessionId: 'returner' }, prRef: { url: url('pull/48') } } }) }] } as never;
        return await new Promise<never>(() => {});
      }, presentActionFailure: async ({ failure }) => ({ reason: failure.message ?? 'Request failed.', nextStep: null, technicalDetails: [] }) },
    });
    try {
      const step = ended === 'answered' ? 'triage-story-answer' : 'triage-story-still-open';
      await vi.waitFor(() => expect(words(step), document.body.textContent ?? '').toBeDefined());
      // The App draws the button of an Action itself.
      await vi.waitFor(() => kit.getByRole('button', { name: commented ? 'Comment and close #47' : moves === 'Done' ? 'Move #47 to Done' : 'Close #47' }));
      const inStep = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${step}"] button, [data-testid="${step}"] [role="button"]`)]
        .find(button => (button.getAttribute('aria-label') ?? button.textContent) === name);
      if (commented) {
        // Nothing goes out before the press, and the comment stands there to be changed.
        expect(words(step)).toContain('#47 is still openMerging didn’t close it. This would go there in your name:');
        const press = (name: string) => act(async () => { inStep(name)!.click(); });
        await press('Comment and close #47');
        if (exerciseRecovery) {
          const unclear = 'didn’t answer, so we don’t know yetYour comment is there. Whether #47 is closed isn’t known.';
          await vi.waitFor(() => expect(words(step)).toContain(unclear));
          expect(inStep('Look at #47')).toBeDefined();
          await press('Try again');
          await vi.waitFor(() => expect(words(step)).toContain(unclear));
          readAfterPress = 'closed';
          await press('Try again');
          await vi.waitFor(() => expect(words(step)).toContain('Issue closed'));
          expect(closePresses).toBe(1);
          return;
        }
      } else if (ended === 'answered') {
        // The whole answer stands ready as a comment, in the place of the Fix that isn't needed.
        expect(words(step)).toContain('Norway can pay again. I tried twelve countries.');
        await expect(kit.getByRole('button', { name: 'Copy' })).resolves.toBeDefined();
        expect(words('triage-story-fix-pr')).toBeUndefined();
      } else expect(words(step)).toContain('#47 is still openMerging didn’t close it.');
      // The source says no: its reason stands beside the button that was pressed, once, and the button is there to press again.
      const name = commented ? 'Try again' : moves === 'Done' ? 'Move #47 to Done' : 'Close #47';
      if (!commented) await act(async () => { await kit.press(await kit.getByRole('button', { name })); });
      const refusal = 'refused this. The account you signed in with isn’t allowed to change it.';
      await vi.waitFor(() => expect(words(step), document.body.textContent ?? '').toContain(refusal));
      expect(document.body.textContent!.split(refusal)).toHaveLength(2);
      if (commented) expect(inStep(name)).toBeDefined();
      else await expect(kit.getByRole('button', { name })).resolves.toBeDefined();
    } finally { await kit.dispose(); }
  });

  it('shows what came back only when there is a sentence for the person', async () => {
    const silent = await mount(<TriageCameBack returned={{ by: 'Claude', at: 1 }} />);
    try { expect(words('triage-came-back')).toBeUndefined(); } finally { await silent.dispose(); }
    const said = await mount(<TriageCameBack returned={{ by: 'Claude', earlierCode: true, firstSentence: 'Norway can pay again.' }} />);
    try { expect(words('triage-came-back')).toBe('What came backClaudeAn earlier state of the codeNorway can pay again.'); } finally { await said.dispose(); }
  });
});
