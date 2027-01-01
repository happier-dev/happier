// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Collection, defineUiSurface, Text, usePluginTranslation, type CollectionAnatomy, type ListMultiSelectionStore } from '@happier-dev/plugin-ui';
import { useHappierCollection } from '@happier-dev/plugin-ui/presentation';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';

import { planTriageListItemsV1, readTriageRowHoldsSeveralTasksV1, type TriageListItemV1 } from './sections.js';
import { testkitEntryRef, testkitObservation, testkitPresentOutcome, testkitSnapshot } from '../../corpus/testkit/observations.test-support.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1, triageEntryRowKey } from '../../projection/listWindow.js';
// A mounted plugin renderer loads after its real declaration/registration entry.
import '../../manifest.js';
import { TRIAGE_ROW_REASON_TEST_ID_V1, triageListRowTestId, useTriageListAnatomyV1 } from './rows.js';
import { readTriageTaskDueV1 } from './taskColumns.js';
import type { TriageListDisplayRowV1 } from '../marks/pinnedRows.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { internalTaskStateV1 } from '../../internalTasks/source.js';
import { useTriageListSessionActivityV1 } from './useListSessionActivity.js';
import { useTriagePaneMinimumWidthsV1 } from '../shell/usePaneMinimumWidths.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../internalTasks/contribution.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } from '@happier-dev/triage-protocol/v1';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); });

async function readAnatomy(input: Parameters<typeof useTriageListAnatomyV1>[0]) {
  let anatomy: CollectionAnatomy<TriageListItemV1> | null = null;
  const surface = defineUiSurface(function Probe() {
    anatomy = useTriageListAnatomyV1(input);
    return <Text value="probe" />;
  });
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'triage-columns-test', mountNonce: 'triage-columns-mount' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface, surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
    });
  });
  mounted.push(fixture);
  await expect(fixture.getByText('probe')).resolves.toBeDefined();
  return anatomy as unknown as CollectionAnatomy<TriageListItemV1>;
}

function taskTransitionContribution(source: ReturnType<typeof testkitEntryRef>['source']) {
  const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } };
  const contributor = { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'source-one',
    sourceCustody: { kind: 'development' as const, registeredRootId: 'task-source' } };
  return { target: { pluginId: 'happier.triage', occurrenceId: 'triage-one',
    sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-source' } },
  points: [{ pointId: point.pointId, protocols: [{ protocol: point.protocol, contributions: [{ contributor,
    protocol: point.protocol, descriptor: INTERNAL_TASK_DESCRIPTOR_V1, surfaces: [],
    operations: [{ point, contributor, role: 'transition', action: { pluginId: source.pluginId, localId: 'transition' } }] }] }] }] };
}

describe('Task list status', () => {
  it.each(['table', 'list', 'board'] as const)('shows derived Task status in the %s presentation', async presentation => {
    const settled = testkitEntryRef({ source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: 'personal', entryId: 'settled' });
    const unknown = { ...settled, entryId: 'unknown' };
    const phase = { ...settled, entryId: 'phase' };
    const job = { ...settled, entryId: 'job' };
    const handedOver = { ...settled, entryId: 'handed-over' };
    const stopped = { ...settled, entryId: 'stopped' };
    const released = { ...settled, entryId: 'released' };
    const returned = { ...settled, entryId: 'returned' };
    const manuallyLinked = { ...settled, entryId: 'manually-linked' };
    const github = testkitEntryRef({ source: { pluginId: 'happier.github', localId: 'github' }, kindId: 'issue', entryId: 'github' });
    const githubInstanceId = '22222222-2222-4222-8222-222222222222';
    const base = testkitObservation();
    const entries = [
      { entryRef: settled, title: 'Put the winter banner on the start page', sessionId: 'answered', sourceInstanceId: base.sourceInstanceId },
      { entryRef: unknown, title: 'Check the sale dates', sessionId: 'unreadable', sourceInstanceId: base.sourceInstanceId },
      { entryRef: github, title: 'Update the GitHub issue', sessionId: 'answered', sourceInstanceId: githubInstanceId },
      { entryRef: phase, title: 'Prepare the release', sessionId: 'answered', sourceInstanceId: base.sourceInstanceId },
      { entryRef: job, title: 'Open the shop', sessionId: 'answered', sourceInstanceId: base.sourceInstanceId },
      { entryRef: handedOver, title: 'Finish the migration', sessionId: 'worker', sourceInstanceId: base.sourceInstanceId },
      { entryRef: stopped, title: 'Write the banner words', sessionId: 'stopped-worker', sourceInstanceId: base.sourceInstanceId },
      ...(presentation === 'board' ? [{ entryRef: released, title: 'Released banner task', sessionId: 'stopped-worker', sourceInstanceId: base.sourceInstanceId }] : []),
      { entryRef: returned, title: 'Review the migration', sessionId: 'stopped-worker', sourceInstanceId: base.sourceInstanceId },
      { entryRef: manuallyLinked, title: 'Review the rollout', sessionId: 'manual', sourceInstanceId: base.sourceInstanceId },
    ];
    const entryRefs = entries.map(({ entryRef }) => entryRef);
    const window = foldTriageListWindow({
      observations: entries.map(({ entryRef, title, sourceInstanceId }) => ({
        ...base, entryRef, sourceInstanceId,
        outcome: testkitPresentOutcome({ snapshot: testkitSnapshot({
          title, state: entryRef === github ? { presentation: 'active', stage: 'started', nativeLabel: 'Investigating' }
            : internalTaskStateV1(entryRef === phase ? 'completed' : entryRef === released ? 'unstarted'
              : entryRef === returned || entryRef === manuallyLinked ? 'ready_for_review' : 'started'),
          ...(entryRef === phase ? { relations: {
            parent: { ...phase, entryId: 'job' }, children: { total: 1, completed: 1, complete: true as const },
          } } : {}),
        }) }),
      })),
      lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [base.sourceInstanceId, githubInstanceId],
      lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs,
    });
    const relationOf = ({ entryRef, sessionId, title }: typeof entries[number]) => ({
      kind: 'complete' as const, links: [{ entryRef, sessionId, linkedAtMs: 1, displayPath: title }],
    });
    const taskProjection = {
      sourceInstanceId: base.sourceInstanceId,
      entries: [...entries.filter(({ entryRef }) => entryRef !== github && entryRef !== phase && entryRef !== job).map(entry => {
        const { entryRef, sessionId } = entry;
        const link = relationOf(entry).links[0]!;
        if (entryRef === released) return { entryRef, result: { kind: 'complete' as const, links: [link] } };
        if (entryRef === stopped) return {
          entryRef, claim: { version: 1, claimedAt: 2, attemptBinding: { sessionId } },
          result: { kind: 'complete' as const, links: [link] },
        };
        if (entryRef === returned || entryRef === manuallyLinked) {
          return { entryRef, hasEarlierWork: true as const, result: { kind: 'complete' as const, links: [
            { ...link, sessionId: 'former' }, { ...link, sessionId: 'worker', linkedAtMs: 2 },
            { ...link, linkedAtMs: 3 },
          ] } };
        }
        return { entryRef, claim: { version: 1, claimedAt: 2, attemptBinding: { sessionId, runId: 'run' } },
          result: { kind: 'complete' as const, links: [
            { ...link, sessionId: entryRef === handedOver ? 'stopped-worker' : 'former', linkedAtMs: 1 },
            { ...link, linkedAtMs: 2 },
          ] } };
      }), { entryRef: phase, result: { kind: 'complete' as const, links: [] }, groupTask: true as const },
      { entryRef: job, result: { kind: 'complete' as const, links: [] }, groupTask: true as const,
        jobTasks: { total: 6, completed: 0, claims: [{ sessionId: 'answered' }] } }],
    };
    const reads: string[] = [];
    const watches: string[] = [];
    let workerStopped = false;
    let lastTurnCancelled = false;
    let itemOrder: string[] = [];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'task-list-status', mountNonce: 'task-list-status' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const text = usePluginTranslation();
          const activity = useTriageListSessionActivityV1({ entryRefs, acquisition: 1, active: true,
            taskProjection, observeClaimRelease: true });
          const previousItems = React.useRef<readonly TriageListItemV1[]>([]);
          const items = planTriageListItemsV1({
            rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
            agentStatesOf: key => activity.agentStates.get(key) ?? [],
            readStoppedTaskWorker: activity.readStoppedTaskWorker,
            tasks: { audience: 'everyone', isTask: () => true, hasSessions: key => activity.linkedSessions.has(key),
              urgency: { nowMs: base.observedAtMs, locale: 'en', text },
              isGroupTask: key => taskProjection.entries.some(entry => 'groupTask' in entry && entry.groupTask && triageEntryRowKey(entry.entryRef) === key),
              jobTasksOf: key => taskProjection.entries.find(entry => triageEntryRowKey(entry.entryRef) === key)?.jobTasks,
              capabilitiesOf: ref => isInternalTaskReferenceV1(ref) ? INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities : undefined },
          }, previousItems.current);
          previousItems.current = items;
          itemOrder = items.map(item => item.row.entryRef.entryId);
          const model = useHappierCollection({ items, keyOf: item => item.key, openKey: null, onOpenChange: () => undefined,
            groups: { groupOf: item => presentation === 'board' ? item.statusGroup : item.group, axis: [{ key: 'started', title: 'In progress' }, { key: 'unstarted', title: 'To do' }, { key: 'ready_for_review', title: 'Ready for review' }, { key: 'completed', title: 'Done' }] } });
          const anatomy = useTriageListAnatomyV1({
            tasks: true, taskAudience: 'everyone', ...(presentation === 'board' ? { widgetTaskPresentation: 'board' } : {}),
          });
          const paneMinimums = useTriagePaneMinimumWidthsV1();
          return <Collection model={model} anatomy={anatomy} accessibilityLabel="Tasks" presentation={presentation}
            detail="none" scroll="page" {...paneMinimums} preferredListRatio={0.4} testID="task-status-collection" />;
        }),
        surfaceContext: createSurfaceContextFixture({ targetedContributions: taskTransitionContribution(INTERNAL_TASK_SOURCE_V1) }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
        handlers: {
          executeAction: async () => ({ kind: 'entries', entries: [{ entryRef: github, result: relationOf(entries[2]!) }] }),
          readSession: ({ sessionId, includeArchivedStop }) => {
            reads.push(sessionId);
            if (sessionId === 'former' || sessionId === 'manual') return {
              sessionId, lifecycle: 'active', runtime: 'waiting', operational: 'permission_required',
              agent: { agentId: 'codex', displayName: 'Codex' },
              pendingPermissions: [{ requestId: 'permission', toolName: 'Bash', summary: 'Check the migration', answers: ['allowOnce'] }],
              workStatus: { state: 'permission_required', bucket: 'needs_you', tone: 'attention', attentionType: 'approval', word: 'Permission required' },
            };
            if (sessionId === 'stopped-worker') return {
              sessionId, lifecycle: 'archived', runtime: 'offline', operational: 'none', pendingPermissions: [],
              workStatus: { state: 'archived', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Archived' },
              ...(workerStopped && includeArchivedStop ? { archivedStopWord: 'Stopped' } : {}),
            };
            if (sessionId === 'worker') return {
              sessionId, lifecycle: 'active', runtime: 'working', operational: 'working',
              agent: { agentId: 'pi', displayName: 'Pi' }, pendingPermissions: [],
              workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
            };
            if (sessionId === 'answered' && lastTurnCancelled) return {
              sessionId, lifecycle: 'cancelled', runtime: 'idle', operational: 'none', pendingPermissions: [],
              workStatus: { state: 'waiting', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Waiting' },
            };
            return sessionId === 'unreadable' ? null : {
              sessionId, lifecycle: 'active', runtime: 'idle', operational: 'ready', settled: true, pendingPermissions: [],
              workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' },
            };
          },
          watchSession: ({ sessionId }) => {
            watches.push(sessionId);
          },
        },
      });
      mounted.push(fixture);
    });
    const stage = document.querySelector('[data-testid="task-status-collection:stage"]');
    const onLayout = (stage as unknown as { __reactLayoutHandler: (event: unknown) => void }).__reactLayoutHandler;
    await act(async () => { onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: presentation === 'list' ? 390 : 1440, height: 1440 } } }); });
    const collection = document.querySelector('[data-testid="task-status-collection:stage"]')!;
    expect(collection.textContent).toContain('In progress');
    if (presentation === 'table') expect(collection.textContent).toContain('Status');

    const row = (title: string) => {
      if (presentation === 'board') {
        const ref = entries.find(entry => entry.title === title)!.entryRef;
        return collection.querySelector<HTMLElement>(
          `[data-testid="${triageListRowTestId(triageEntryRowKey(ref))}:chrome"]`,
        )!;
      }
      const button = collection.querySelector<HTMLElement>(`[aria-label="${title}"]`);
      expect(button, title).not.toBeNull();
      const rendered = (button!.closest('[role="row"]') ?? button!).cloneNode(true) as HTMLElement;
      rendered.querySelectorAll('[id^="happier-list-item-description-"]').forEach(node => node.remove());
      return rendered;
    };
    expect(row('Write the banner words').querySelector('[aria-label="Change status, In progress"]')).not.toBeNull();
    expect(row('Write the banner words').textContent).not.toContain('Stopped');
    expect(reads.sort()).toEqual(['answered', 'stopped-worker', 'unreadable', 'worker']);
    expect(watches.sort()).toEqual(['answered', 'stopped-worker', 'unreadable', 'worker']);
    workerStopped = true;
    await act(async () => { fixture.invalidateSession('stopped-worker', `sha256:${'1'.repeat(64)}`); });
    await vi.waitFor(() => expect(row('Write the banner words').textContent).toContain('Stopped'));
    expect(row('Open the shop').textContent).toContain('Stopped');
    if (presentation !== 'table') expect(row('Open the shop').textContent).toContain('0 of 6');
    expect(row(entries[0]!.title).textContent).toContain('Stopped');
    expect(row('Finish the migration').textContent).toContain('Working');
    expect(row('Finish the migration').textContent).not.toContain('Stopped');
    expect(row('Review the migration').querySelector('[aria-label="Change status, Ready for review"]')).not.toBeNull();
    expect(row('Review the migration').textContent).not.toContain('Stopped');
    expect(reads.sort()).toEqual(['answered', 'stopped-worker', 'stopped-worker', 'unreadable', 'worker']);
    expect(watches.sort()).toEqual(['answered', 'stopped-worker', 'unreadable', 'worker']);
    if (presentation === 'board') {
      expect(row('Released banner task').textContent).not.toContain('Stopped');
      return;
    }
    expect(row('Finish the migration').textContent).not.toContain('Codex needs you');
    expect(row(entries[1]!.title).textContent).toContain('In progress');
    expect(row(entries[1]!.title).textContent).not.toContain('Codex needs you');
    expect(row('Review the migration').textContent).toContain('Ready for review');
    expect(row('Review the migration').textContent).not.toContain('Codex needs you');
    expect(row('Review the rollout').textContent).toContain('Ready for review');
    expect(row('Review the rollout').textContent).not.toContain('Codex needs you');
    expect(itemOrder.indexOf(handedOver.entryId)).toBeLessThan(itemOrder.indexOf(manuallyLinked.entryId));
    expect(itemOrder.indexOf(handedOver.entryId)).toBeLessThan(itemOrder.indexOf(returned.entryId));
    expect(row(entries[2]!.title).textContent).toContain('Investigating');
    expect(row(entries[0]!.title).textContent).toContain('In progress');
    expect(row(entries[0]!.title).querySelector('[aria-label="Change status, In progress"]')).not.toBeNull();
    expect(row('Prepare the release').textContent).toContain('Done');
    expect(row('Prepare the release').querySelector('[aria-label="Change status, Done"]')).not.toBeNull();
    const accessibleRow = document.querySelector(`[aria-label="${entries[0]!.title}"]`)!;
    const descriptionId = accessibleRow.getAttribute('aria-describedby');
    expect(document.getElementById(descriptionId ?? '')?.textContent).toContain('In progress');
    lastTurnCancelled = true;
    await act(async () => { fixture.invalidateSession('answered', `sha256:${'2'.repeat(64)}`); });
    await vi.waitFor(() => expect(row(entries[2]!.title).textContent).toContain('Stopped'));
  });
});

describe('PRs & Issues table columns', () => {
  it.each(['deploymentEnvironment', undefined] as const)('names the Environment before an entry’s place only where the source declares it (%s)', async subject => {
    const base = testkitObservation();
    const present = testkitPresentOutcome();
    const window = foldTriageListWindow({ observations: [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'exception' }),
      outcome: { ...present, snapshot: { ...present.snapshot, scopeDisplayName: 'checkout-api', scopeUnitId: 'env-production' } } }],
      lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [base.sourceInstanceId],
      lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const [item] = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'errorIssue' });
    const descriptor = { ...INTERNAL_TASK_DESCRIPTOR_V1, scopeUnit: { singularLabel: 'Environment', pluralLabel: 'Environments', ...(subject === undefined ? {} : { subject }) } };
    const bytes = new TextEncoder().encode(JSON.stringify({ items: [{ environment: { id: 'env-production' }, title: 'Production' }] }));
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const;
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'environment-place', mountNonce: 'environment-place' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(function Probe() { return <>{useTriageListAnatomyV1({ readSourceDescriptor: () => descriptor }).where?.(item!)}</>; }),
        surfaceContext: createSurfaceContextFixture({ accountScope: { accountId: 'account-1', serverId: 'home' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { readResource: async () => ({ contentType: 'application/json', bytes, digest }), watchResource: async () => ({ digest }) },
      });
    });
    mounted.push(fixture);
    await vi.waitFor(async () => {
      await expect(fixture.getByText(subject === undefined ? 'checkout-api' : 'Production · checkout-api')).resolves.toBeDefined();
    });
  });
  it('gives a task row\'s press and its mark to selection while selecting, and its status control back after', async () => {
    const base = testkitObservation();
    const window = foldTriageListWindow({ observations: [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'task' }) }],
      lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [base.sourceInstanceId],
      lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const [planned] = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    const items: TriageListItemV1[] = [
      { ...planned!, key: 'status-control', locator: testkitPresentOutcome().locator,
        row: { ...planned!.row, key: 'status-control', title: 'Editable task', sourceInstanceId: base.sourceInstanceId },
        task: { ...planned!.task!, category: 'unstarted', transitions: INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities!.transitions! } },
      { ...planned!, key: 'status-mark', row: { ...planned!.row, key: 'status-mark', title: 'Read-only task' },
        task: { ...planned!.task!, category: 'unstarted', transitions: [] } },
    ];
    const targetedContributions = taskTransitionContribution(planned!.row.entryRef.source);
    let store!: ListMultiSelectionStore;
    await act(async () => {
      const fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-selection', mountNonce: 'task-selection' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const model = useHappierCollection({ items, keyOf: item => item.key, selection: 'multiple',
            openKey: null, onOpenChange: () => undefined });
          store = model.selectionStore!;
          const anatomy = useTriageListAnatomyV1({ tasks: true });
          return <Collection model={model} anatomy={anatomy} accessibilityLabel="Tasks" presentation="list"
            detail="none" selection={{ multiple: { store } }} />;
        }),
        surfaceContext: createSurfaceContextFixture({ targetedContributions }), handlers: {},
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      });
      mounted.push(fixture);
    });
    const row = (key: string) => document.querySelector<HTMLElement>(`[data-testid="triage-entry-row:${key}"]`)!;
    const gridRow = (key: string) => row(key).closest<HTMLElement>('[role="row"]')!;
    const statusControls = () => ['status-control', 'status-mark'].map(key =>
      gridRow(key).querySelectorAll('[aria-label^="Change status"]').length);
    expect(statusControls()).toEqual([1, 0]);
    await act(async () => { store.replaceWith('status-control'); });
    // The shared Collection marks every row and takes the whole row's press; no status can change from here.
    expect(statusControls()).toEqual([0, 0]);
    expect(['status-control', 'status-mark'].map(key => gridRow(key).getAttribute('aria-selected'))).toEqual(['true', 'false']);
    await act(async () => { row('status-mark').click(); });
    expect([...store.getSnapshot().selectedKeys]).toEqual(['status-control', 'status-mark']);
    await act(async () => { store.exit(); });
    expect(statusControls()).toEqual([1, 0]);
  });
  it('lets a row be dragged, selected and changed only while it stands for one Task', async () => {
    const base = testkitObservation();
    const window = foldTriageListWindow({ observations: [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'issue' }) }],
      lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [base.sourceInstanceId],
      lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const [planned] = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    const task = (id: string) => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id) });
    const row = (key: string, ids: readonly string[]): TriageListItemV1 => ({ ...planned!, key, locator: testkitPresentOutcome().locator,
      row: { ...planned!.row, key, entryRef: task(ids[0]!), title: key, sourceInstanceId: base.sourceInstanceId },
      task: { ...planned!.task!, category: 'unstarted', transitions: INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities!.transitions! },
      issueWork: { about: planned!.row.entryRef, tasks: ids.map(id => ({ entryRef: task(id), title: id, status: 'To do' })) } });
    const items = [row('one', ['a']), row('several', ['b', 'c'])];
    const targetedContributions = taskTransitionContribution(INTERNAL_TASK_SOURCE_V1);
    let store!: ListMultiSelectionStore;
    await act(async () => {
      const fixture = await createPluginUiTestkit({ identity: { instanceId: 'several-tasks', mountNonce: 'several-tasks' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const model = useHappierCollection({ items, keyOf: item => item.key, selection: 'multiple',
            openKey: null, onOpenChange: () => undefined });
          store = model.selectionStore!;
          const anatomy = useTriageListAnatomyV1({ tasks: true });
          return <Collection model={model} anatomy={anatomy} accessibilityLabel="Tasks" presentation="list" detail="none"
            selection={{ multiple: { store, isItemSelectable: item => !readTriageRowHoldsSeveralTasksV1(item) } }} />;
        }),
        surfaceContext: createSurfaceContextFixture({ targetedContributions }), handlers: {},
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      });
      mounted.push(fixture);
    });
    const gridRow = (key: string) => document.querySelector<HTMLElement>(`[data-testid="triage-entry-row:${key}"]`)!.closest<HTMLElement>('[role="row"]')!;
    const each = <Value,>(read: (row: HTMLElement) => Value) => ['one', 'several'].map(key => read(gridRow(key)));
    expect(each(found => found.closest('[data-testid^="triage-entry-drag:"]') !== null)).toEqual([true, false]);
    expect(each(found => found.querySelectorAll('[aria-label^="Change status"]').length)).toEqual([1, 0]);
    await act(async () => { store.replaceWith('one'); });
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="triage-entry-row:several"]')!.click(); });
    expect([...store.getSnapshot().selectedKeys]).toEqual(['one']);
  });
  it('renders the source’s Owner value and distinguishes unassigned from unknown', async () => {
    const base = testkitObservation();
    const present = testkitPresentOutcome();
    const observations = ['Mara', null, undefined].map((assigneeLabel, index) => ({ ...base,
      entryRef: testkitEntryRef({ kindId: 'issue', entryId: String(index) }),
      outcome: { ...present, snapshot: { ...present.snapshot, authorLabel: 'A different author',
        ...(assigneeLabel === undefined ? {} : { assigneeLabel }) } },
    }));
    const window = foldTriageListWindow({ observations, lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const items = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'owner-column', mountNonce: 'owner-column' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const anatomy = useTriageListAnatomyV1({ tasks: true, taskAudience: 'everyone' });
          const owner = anatomy.fields?.find(field => field.key === 'owner');
          return <>{items.map(item => <React.Fragment key={item.key}>{owner?.render(item)}</React.Fragment>)}</>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    for (const label of ['Mara', 'Unassigned']) await expect(fixture.getByText(label)).resolves.toBeDefined();
    // An owner the read could not say leaves the cell blank, never a dash (owner 2026-12-01, lab polish-1130 D12).
    await expect(fixture.queryByText('—')).resolves.toBeUndefined();
    await expect(fixture.queryByText('A different author')).resolves.toBeUndefined();
    // A person is drawn with their mark (lab `tasks-everyone`); nobody, or an unknown owner, has none.
    await expect(fixture.getByRole('image', { name: 'Mara' })).resolves.toBeDefined();
    await expect(fixture.queryByRole('image', { name: 'Unassigned' })).resolves.toBeUndefined();
  });
  it('draws the owner with the face of their Account, and only with their name when a source has no Account', async () => {
    const base = testkitObservation();
    const present = testkitPresentOutcome();
    const observations = [{ assigneeLabel: 'Mara', assigneeAccountId: 'account-mara' }, { assigneeLabel: 'Octavia' }].map((owner, index) => ({
      ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: String(index) }),
      outcome: { ...present, snapshot: { ...present.snapshot, ...owner } } }));
    const window = foldTriageListWindow({ observations, lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const items = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    function Faces({ children }: React.PropsWithChildren) {
      const host = useOptionalPluginUiPresentationHost()!;
      return <PluginUiPresentationHostProviderInternal host={{ ...host,
        renderAvatar: input => <Text value={`Face: ${input.accountId ?? input.name}`} /> }}>{children}</PluginUiPresentationHostProviderInternal>;
    }
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'owner-face', mountNonce: 'owner-face' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const anatomy = useTriageListAnatomyV1({ tasks: true, taskAudience: 'everyone' });
          const owner = anatomy.fields?.find(field => field.key === 'owner');
          return <Faces>{items.map(item => <React.Fragment key={item.key}>{owner?.render(item)}</React.Fragment>)}</Faces>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    for (const face of ['Face: account-mara', 'Face: Octavia']) await expect(fixture.getByText(face)).resolves.toBeDefined();
  });
  it('names the person a Task was given to from the people directory, and leaves a person it doesn\'t know blank', async () => {
    const base = testkitObservation();
    const present = testkitPresentOutcome();
    const observations = [{ assigneeAccountId: 'account-tom' }, { assigneeAccountId: 'account-gone' }].map((owner, index) => ({
      ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: String(index) }),
      outcome: { ...present, snapshot: { ...present.snapshot, ...owner } } }));
    const window = foldTriageListWindow({ observations, lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const items = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    function Faces({ children }: React.PropsWithChildren) {
      const host = useOptionalPluginUiPresentationHost()!;
      return <PluginUiPresentationHostProviderInternal host={{ ...host,
        renderAvatar: input => <Text value={`Face: ${input.accountId ?? input.name}`} /> }}>{children}</PluginUiPresentationHostProviderInternal>;
    }
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'owner-given', mountNonce: 'owner-given' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const anatomy = useTriageListAnatomyV1({ tasks: true, taskAudience: 'everyone', taskItems: items });
          const owner = anatomy.fields?.find(field => field.key === 'owner');
          return <Faces>{items.map(item => <React.Fragment key={item.key}>{owner?.render(item)}</React.Fragment>)}</Faces>;
        }),
        surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'home', accountId: 'viewer' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({
          peopleDirectory: () => ({ status: 'ready', retry: () => undefined, people: [{ accountId: 'account-tom', name: 'Tom' }] }) }),
        handlers: {},
      });
    });
    mounted.push(fixture);
    for (const words of ['Tom', 'Face: account-tom']) await expect(fixture.getByText(words)).resolves.toBeDefined();
    for (const words of ['account-gone', 'Face: account-gone', 'Unassigned']) await expect(fixture.queryByText(words)).resolves.toBeUndefined();
  });
  it("gives a task's list row its one loudest fact: an agent asking, then an urgent due date, Blocked, then a working agent", async () => {
    const base = testkitObservation();
    const present = testkitPresentOutcome();
    const observations = [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'task' }),
      outcome: present }];
    const window = foldTriageListWindow({ observations, lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const [planned] = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    const task = { ...planned!.task!, category: 'unstarted' as const };
    const asking = { kind: 'permission' as const, labelKey: 'x.asking', label: 'Codex needs you', tone: 'attention' as const, live: false };
    const working = { kind: 'working' as const, labelKey: 'x.working', label: 'Working', tone: 'neutral' as const, live: true };
    const blocked = { ...task, relations: { blockedBy: [planned!.row.entryRef] },
      readiness: { ready: false, reason: 'blocker_not_terminal' } as const };
    const overdue = { ...task, dueDate: '2020-01-01' };
    const cases: ReadonlyArray<readonly [string, TriageListItemV1]> = [
      ['asking', { ...planned!, key: 'asking', agent: asking, task: { ...overdue, relations: blocked.relations } }],
      ['overdue', { ...planned!, key: 'overdue', agent: working, task: { ...overdue, relations: blocked.relations } }],
      ['blocked', { ...planned!, key: 'blocked', agent: working, task: blocked }],
      ['working', { ...planned!, key: 'working', agent: working, task }],
      ['quiet', { ...planned!, key: 'quiet', agent: null, task }],
      ['working under a paused job', { ...planned!, key: 'held', agent: { ...working, label: 'Still at it', labelKey: 'x.stillAtIt' }, task: { ...task,
        readiness: { ready: false, reason: 'on_hold', taskId: 'job', hold: { at: 1, by: { kind: 'person', accountId: 'ann' } } } as const } }],
    ];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-fact', mountNonce: 'task-fact' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const anatomy = useTriageListAnatomyV1({ tasks: true, taskAudience: 'everyone' });
          return <>{cases.map(([id, item]) => <React.Fragment key={id}>{anatomy.listFact?.(item)}</React.Fragment>)}</>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Codex needs you')).resolves.toBeDefined();
    const overdueLabel = readTriageTaskDueV1('2020-01-01', task.category, createSurfaceContextFixture().locale, Date.now(), (_key, fallback = '', params) =>
      Object.entries(params ?? {}).reduce((value, [name, part]) => value.replace(`{${name}}`, String(part)), fallback))!.label;
    await expect(fixture.getByText(overdueLabel)).resolves.toBeDefined();
    await expect(fixture.getByText('Blocked')).resolves.toBeDefined();
    await expect(fixture.getByText('Working')).resolves.toBeDefined();
    await expect(fixture.getByText('Still at it')).resolves.toBeDefined();
    await expect(fixture.queryByText('Paused')).resolves.toBeUndefined();
  });
  it('says a task row\'s agent at the end of its line (lab tasks-list), and keeps the glyph badge to PRs & Issues (lab merged-detail)', async () => {
    const base = testkitObservation();
    const window = foldTriageListWindow({ observations: [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'task' }), outcome: testkitPresentOutcome() }],
      lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const [planned] = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    const ready = { kind: 'ready' as const, labelKey: 'x.ready', label: 'Ready', tone: 'neutral' as const, live: false };
    const item: TriageListItemV1 = { ...planned!, agent: ready };
    const seen: { taskBadge?: unknown; prBadge?: unknown } = {};
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-agent', mountNonce: 'task-agent' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const tasks = useTriageListAnatomyV1({ tasks: true, taskAudience: 'mine' });
          const prs = useTriageListAnatomyV1({  });
          seen.taskBadge = tasks.glyphBadge?.(item) ?? null;
          seen.prBadge = prs.glyphBadge?.(item) ?? null;
          return <>{tasks.listFact?.(item)}</>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Ready')).resolves.toBeDefined();
    expect(seen.taskBadge).toBeNull();
    expect(seen.prBadge).not.toBeNull();
  });

  it('names the reader as You when the source says the reader is the assignee', async () => {
    const base = testkitObservation();
    const present = testkitPresentOutcome();
    const observations = [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'mine' }),
      outcome: { ...present, viewer: { ...present.viewer, involvement: ['assignee' as const] },
        snapshot: { ...present.snapshot, assigneeLabel: 'qa-usage-visuals-owner' } } }];
    const window = foldTriageListWindow({ observations, lanes: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const items = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false } });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'owner-you', mountNonce: 'owner-you' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const anatomy = useTriageListAnatomyV1({ tasks: true, taskAudience: 'everyone' });
          const owner = anatomy.fields?.find(field => field.key === 'owner');
          return <>{items.map(item => <React.Fragment key={item.key}>{owner?.render(item)}</React.Fragment>)}</>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('You')).resolves.toBeDefined();
    await expect(fixture.queryByText('qa-usage-visuals-owner')).resolves.toBeUndefined();
  });
  it('gives Everyone its Owner field and Agents its declared Agent field', async () => {
    const mine = await readAnatomy({ tasks: true, taskAudience: 'mine' });
    const everyone = await readAnatomy({ tasks: true, taskAudience: 'everyone' });
    const agents = await readAnatomy({ tasks: true, taskAudience: 'agents' });
    expect(mine.fields?.some(field => field.key === 'owner')).toBe(false);
    expect(everyone.fields?.some(field => field.key === 'owner')).toBe(true);
    expect(agents.fields?.some(field => field.key === 'agent')).toBe(true);
    expect(agents.agent).toBeUndefined();
  });
  it('gives each lens the lab’s column set: Agents leads with the agent before Where and drops Progress and Due', async () => {
    const keys = async (audience: 'mine' | 'agents' | 'everyone') =>
      (await readAnatomy({ tasks: true, taskAudience: audience })).fields?.map(field =>
        `${field.key}${field.leading === true ? ':lead' : ''}`);
    expect(await keys('mine')).toEqual(['status:lead', 'progress', 'due']);
    expect(await keys('agents')).toEqual(['status:lead', 'agent:lead']);
    expect(await keys('everyone')).toEqual(['status:lead', 'owner:lead', 'due']);
  });
  it('widens the Agents lens’ agent to what its Session is about', async () => {
    const base = testkitObservation();
    const window = foldTriageListWindow({ observations: [{ ...base, entryRef: testkitEntryRef({ kindId: 'issue', entryId: 'a' }) }],
      lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [base.sourceInstanceId],
      lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: base.observedAtMs });
    const [planned] = planTriageListItemsV1({ rows: window.rows, pins: [], workflowSubjectOf: () => 'issue',
      tasks: { audience: 'agents', isTask: () => true, hasSessions: () => true } });
    const item: TriageListItemV1 = { ...planned!, agent: { kind: 'working', labelKey: 'x.working', label: 'Working', tone: 'neutral',
      live: true, sessionTitle: 'Writing a regression test' } };
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'agents-wide', mountNonce: 'agents-wide' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => {
          const anatomy = useTriageListAnatomyV1({ tasks: true, taskAudience: 'agents' });
          return <>{anatomy.fields?.find(field => field.key === 'agent')?.render(item)}</>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Working')).resolves.toBeDefined();
    await expect(fixture.getByText('· Writing a regression test')).resolves.toBeDefined();
  });
  it('ends a PRs & Issues list row with its Signal when nothing louder needs the reader (lab p7Issues/inboxp)', async () => {
    const row = {
      key: 'happier.telemetry/exceptions|exception|personal|e1',
      entryRef: { source: { pluginId: 'happier.telemetry', sourceId: 'exceptions' }, kindId: 'exception', collisionScope: 'personal', entryId: 'e1' },
      title: 'TypeError: Cannot read properties of undefined', scopeLabel: 'billing-api',
      detail: null, tone: 'neutral', detailKind: null, authorLabel: null, designation: null,
      lifecyclePresentation: 'active', activityAtMs: null, pinned: false, materialized: true, sourceInstanceId: null,
      kindId: 'exception', lifecycleLabel: 'Regressed', observedAtMs: 1_000, stale: false,
    } as unknown as TriageListDisplayRowV1;
    const item: TriageListItemV1 = { key: row.key, row, group: 'everythingElse', statusGroup: 'everythingElse', summary: null,
      signal: { label: 'Regressed', tone: 'danger' }, agent: null };
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({ identity: { instanceId: 'pr-signal', mountNonce: 'pr-signal' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => <>{useTriageListAnatomyV1({}).listFact?.(item)}</>),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Regressed')).resolves.toBeDefined();
  });

  it('declares PRs & Issues fact slots even before any row fills them', async () => {
    const anatomy = await readAnatomy({});
    expect(anatomy.agent).toBeDefined();
    expect(anatomy.signal).toBeDefined();
    expect(anatomy.reason).toBeDefined();
  });

  it('keeps a suggestion quiet, draws attention reasons as words and omits unmaterialized pin help from the reason column', async () => {
    const row = {
      key: 'happier.forge/items|pull-request|origin|31',
      entryRef: { source: { pluginId: 'happier.forge', sourceId: 'items' }, kindId: 'pull-request', collisionScope: 'origin', entryId: '31' },
      title: 'Replace the duplicated normalizer', scopeLabel: 'example/repository',
      detail: 'Mentioned', tone: 'neutral', detailKind: 'suggestion', detailIcon: 'mention',
      authorLabel: null, designation: '#31', lifecyclePresentation: 'active', activityAtMs: null,
      pinned: false, materialized: true, sourceInstanceId: null, kindId: 'pull-request', lifecycleLabel: 'Open',
      observedAtMs: 1_000, stale: false,
    } as unknown as TriageListDisplayRowV1;
    const item: TriageListItemV1 = { key: row.key, row, group: 'everythingElse', statusGroup: 'everythingElse', summary: null, signal: null, agent: null };
    const surface = defineUiSurface(function Probe() {
      const anatomy = useTriageListAnatomyV1({ });
      return <>{anatomy.reason?.(item)}
        {anatomy.reason?.({ ...item, row: { ...row, pinned: true, materialized: false, detailKind: 'presence', detail: 'Open to read details' } })}
        {anatomy.reason?.({ ...item, row: { ...row, detailKind: 'attention', detail: 'Review requested' } })}
      </>;
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'triage-reason-test', mountNonce: 'triage-reason-mount' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface, surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Mentioned')).resolves.toBeDefined();
    expect(document.querySelector(`[data-testid="${TRIAGE_ROW_REASON_TEST_ID_V1}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-testid="${TRIAGE_ROW_REASON_TEST_ID_V1}:icon"]`)).toBeNull();
    await expect(fixture.queryByText('Open to read details')).resolves.toBeUndefined();
    // Only what waits for the person takes the attention colour; why else a row is here stays quiet.
    const [suggestion, attention] = [...document.querySelectorAll<HTMLElement>(`[data-testid="${TRIAGE_ROW_REASON_TEST_ID_V1}"]`)]
      .map(element => getComputedStyle(element).color);
    expect(attention).toBeTruthy();
    expect(suggestion).not.toBe(attention);
  });
});
