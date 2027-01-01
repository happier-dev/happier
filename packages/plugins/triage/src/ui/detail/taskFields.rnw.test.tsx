// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk';
import { InternalTaskEditInputSchema } from '@happier-dev/protocol/actions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { afterEach, expect, it, vi } from 'vitest';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { getLinearEntry } from '../../../../linear/src/source.js';
import { host as linearHost, instance as linearInstance, issue as linearIssue, localRef as linearRef, page as linearPage } from '../../../../linear/src/fixtures.test-support.js';
import { getJiraEntry } from '../../../../jira/src/source/operations.js';
import { transitionJiraIssue } from '../../../../jira/src/source/writes.js';
import { host as jiraHost, instance as jiraInstance, issue as jiraIssue, ref as jiraRef } from '../../../../jira/src/source/jiraHttp.test-support.js';
import { Button, defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';
import type { HostPeopleDirectory, HostPeopleDirectoryRequest } from '@happier-dev/plugin-ui/hostApi';
import type { PluginUiDataClient, PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TriageDetailSurfaceInputV1Schema, TriageSourceDescriptorV1Schema,
  type TriageTaskCapabilitiesV1, type TriageTaskFieldV1, type TriageTaskFieldsV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { testkitEntryRef, testkitObservation } from '../../corpus/testkit/observations.test-support.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { TriageCreateTaskActionInputV1Schema, TriageEditTaskActionInputV1Schema, TriageTaskDraftV1Schema, TriageTransitionTaskActionInputV1Schema } from '../../actions/tasksProtocol.js';
import { TriageListEntriesInputV1Schema } from '../../actions/listEntriesProtocol.js';
import type { TriageMountedConfiguredSourceV1 } from '../configuration/useTriageConfiguredSources.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { useTriageListWindow } from '../window/useTriageListWindow.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import type { TriageTaskFieldChoicesV1 } from '@happier-dev/triage-protocol/v1';
import { createTriageTaskDraftCrumbSlotV1, TriageTaskDraftCrumbSlotContext } from './taskDraftCrumb.js';
import { TRIAGE_TASK_DRAFT_DESTINATION_TEST_ID_V1, TRIAGE_TASK_DRAFT_TITLE_TEST_ID_V1, TRIAGE_TASK_PROPERTIES_TEST_ID_V1, TriageCreateTaskFields, TriageEditTaskScope, TriageTaskControlsPlacementContext, TriageTaskRowStatusControl, useTriageTaskCommit } from './taskFields.js';
import { TriageDetailStory } from '@happier-dev/triage-sources/ui';
import { TriageEntryActionControls } from '../header/entryActionControls.js';
import { TriageTaskStory, TriageTaskTopScope } from './taskStory.js';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { internalTaskRef, internalTaskStateV1 } from '../../internalTasks/source.js';
import { InternalTaskDetail } from '../../internalTasks/detail.js';
import { withInternalTaskDiscussionQuoteAuthors } from '../../internalTasks/detailData.js';
import { TriageTaskOriginText, useTriageTaskDiscussionOrigin, type TriageLinkedTaskDiscussion } from './taskDiscussionLink.js';
import { parseTriageRouteSubPathV1 } from '../navigation/location.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../../internalTasks/identity.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { triageTaskLinkInvocationFailureV1 } from '../../actions/taskWriteFailure.js';
import { checkTriageTaskWrite } from './taskWrite.js';
import { useTriageJob } from './job/useTriageJob.js';
import { useTriagePostMutationRow } from './useTriagePostMutationRow.js';
import { toTriageWireObservation } from '../../projection/listWindowWire.js';
import type { TriageListWindowSnapshotV1 } from '../../projection/listWindowStore.js';

import { commitTaskWriteForTest, createTaskActionControlTestkit as createPluginUiTestkit } from './taskActionControl.test-support.js';

/** The story under its page, which decides what the Task opens with. */
function TaskStoryPage(props: Omit<React.ComponentProps<typeof TriageTaskStory>, 'top'>) {
  return <TriageTaskTopScope task={props.task} review={props.review ?? null} own={false} unstarted={false} agentName={undefined}
    agentMark={null} acceptedBy={undefined} mergeFailure={null} narrow={props.narrow === true}>{top => <TriageTaskStory {...props} top={top} />}</TriageTaskTopScope>;
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); });

function targetedTaskSource(source: TriageEntryRefV1['source'], kindId: string, role: 'create' | 'edit', readOnly = false,
  fields: readonly TriageTaskFieldV1[] = ['title', 'body'],
  transitions: NonNullable<TriageTaskCapabilitiesV1['transitions']> = [],
  initialStatuses?: TriageTaskCapabilitiesV1['initialStatuses'], fieldChoices?: true, tabbed?: true, notTask?: true): PluginUiTargetedContributionsV1 {
  const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
  const contributor = { pluginId: source.pluginId, contributionId: source.localId,
    occurrenceId: source.pluginId === 'happier.triage' ? 'triage-one' : 'source-one',
    sourceCustody: { kind: 'development' as const, registeredRootId: source.pluginId === 'happier.triage' ? 'triage-source' : 'task-source' } };
  return {
    target: { pluginId: 'happier.triage', occurrenceId: 'triage-one',
      sourceCustody: { kind: 'development', registeredRootId: 'triage-source' } },
    points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol, contributions: [{
      contributor, protocol,
      descriptor: TriageSourceDescriptorV1Schema.parse({ ...createTriageSourceV1Fixture().descriptor,
        kinds: [notTask ? { id: kindId, workflowSubject: 'pullRequest', displayName: 'Pull request',
          ...(tabbed === undefined ? {} : { detailTabs: [{ kind: 'shared', id: 'overview' }] }) }
        : { id: kindId, task: true, workflowSubject: 'issue', displayName: 'Issue',
          ...(tabbed === undefined ? {} : { detailTabs: [{ kind: 'shared', id: 'overview' }] }),
          taskCapabilities: { [role === 'create' ? 'createFields' : 'editFields']: fields,
            ...(initialStatuses === undefined ? {} : { initialStatuses }),
            ...(fieldChoices === undefined ? {} : { fieldChoices }),
            ...(transitions.length === 0 ? {} : { transitions }) } }] }),
      operations: readOnly ? [] : [role, 'get', ...(transitions.length === 0 ? [] : ['transition'])].map(operationRole => ({ point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol },
        contributor, role: operationRole, action: { pluginId: source.pluginId, localId: operationRole } })), surfaces: [],
    }] }] }],
  };
}

it('hands a selected Crew member to the Task only after Create succeeds', async () => {
  const { configuredInstance: configured, getResult: observation } = createTriageSourceV1Fixture();
  const choice = { kind: 'crew', crewId: 'incident-crew', crewRowId: 'backend', label: 'Backend' } as const;
  const onCreated = vi.fn();
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'task-create-who', mountNonce: 'crew-member' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{
      configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: 'Engineering',
    }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Investigate the outage' }}
      onApplied={async () => undefined} onClose={() => undefined} onCreated={onCreated} />),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(configured.instance.source, 'issue', 'create'),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: {
      selectActionInput: () => ({ kind: 'taskParticipant', choice }),
      executeAction: ({ input }) => {
        expect(TriageCreateTaskActionInputV1Schema.parse(input).fields).toEqual({ title: 'Investigate the outage' });
        return { kind: 'applied', observation };
      },
    },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Who does it' })); });
  expect(onCreated).not.toHaveBeenCalled();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create and start' })); });
  expect(onCreated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: { participant: choice },
    entryRef: { source: configured.instance.source, ...observation.localRef }, sourceInstanceId: configured.instance.sourceInstanceId }));
});

it.each([
  { name: 'shares with Edit before assigning one saved Task', person: 'editor-account', share: 'applied', asked: true, retry: false },
  { name: 'doesn’t leave the Task to a person who couldn’t be given access', person: 'editor-account', share: 'refused', asked: false, retry: false },
  { name: 'uses the promoted encrypted Task version and retries only the assignment', person: 'editor-account', share: 'applied', asked: true, retry: true },
  { name: 'retries both the grant and the assignment on the saved Task', person: 'editor-account', share: 'refused', asked: true, retry: true },
  { name: 'asks on retry after a lost answer', person: 'editor-account', share: 'refused', asked: true, retry: 'lost' },
  { name: 'doesn’t leave an encrypted Task to a person whose Account can’t open it', person: 'editor-account', share: 'applied', asked: false, retry: false },
  { name: 'shows no warning when the grant answer was lost but the edit saved an ask', person: 'editor-account', share: 'lost', asked: true, retry: false },
  { name: 'creates for oneself without granting or assigning afterward', person: 'viewer-account', share: null, asked: false, retry: false },
])('$name', async ({ person, share, asked, retry }) => {
  const configured = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const scope = { serverId: 'fixture-home', accountId: 'viewer-account' };
  const { getResult } = createTriageSourceV1Fixture();
  const onCreated = vi.fn();
  const actions: string[] = [];
  let grants = 0;
  let edits = 0;
  let version = 1;
  let owner: string | undefined;
  const localRef = { kindId: 'task', collisionScope: 'personal', entryId: 'guide-task' };
  const createdRef = { source: configured.instance.source, ...localRef };
  const createdObservation = { ...getResult, localRef, snapshot: { ...getResult.snapshot, version: 1 } };
  const createdRow = foldTriageListWindow({ observations: [{ entryRef: createdRef,
    sourceInstanceId: configured.instance.sourceInstanceId, observedAtMs: 1_000, outcome: createdObservation }],
    lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [configured.instance.sourceInstanceId],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_000 }).rows[0]!;
  const shareRefusal = 'This account cannot share the Task with Sam.';
  const lostAnswer = 'The grant answer was lost.';
  const savedNotAsked = 'The task is saved, but Sam couldn’t be given access, so they weren’t asked.';
  const presentActionFailure = vi.fn(({ failure }: { failure: { errorCode: string } }) => ({
    reason: failure.errorCode === 'task_access_forbidden' ? shareRefusal
      : failure.errorCode === 'accountDataUnavailable' ? lostAnswer : null,
    nextStep: null, technicalDetails: [],
  }));
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'task-create-who', mountNonce: 'person' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => {
      const [opened, setOpened] = React.useState(false);
      return <AccountFaces>{opened ? <TriageEditTaskScope row={createdRow} instance={configured} disabled={false} onApplied={async () => undefined}>
        {placement => <>{placement.controls}</>}
      </TriageEditTaskScope> : <TriageCreateTaskFields sources={[{
        configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: 'Happier tasks',
      }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Update the guide' }}
        onApplied={async () => undefined} onClose={() => undefined} onCreated={value => {
          onCreated(value);
          if (share !== null) setOpened(true);
        }} />}</AccountFaces>;
    }),
    surfaceContext: createSurfaceContextFixture({ accountScope: scope,
      targetedContributions: targetedTaskSource(configured.instance.source, 'task', 'create', false, ['title', 'assigneeIds']),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: {
      presentActionFailure,
      selectActionInput: ({ request }) => {
        expect(request).toMatchObject({ includeAccountPeople: true });
        return { kind: 'taskParticipant', choice: { kind: 'person', id: person, label: 'Sam' } };
      },
      executeAction: ({ action, input }) => {
        actions.push(action);
        const address = { taskId: 'guide-task', ownerAccountId: scope.accountId };
        const todo = { id: address.taskId, title: 'Update the guide', done: false, createdAt: 1, updatedAt: 1, version,
          ...(owner === undefined ? {} : { owner }) };
        if (action === 'tasks/create-v1') {
          expect(TriageCreateTaskActionInputV1Schema.parse(input).fields).toEqual({ title: 'Update the guide',
            ...(share === null ? { assigneeIds: [person] } : {}) });
          return { kind: 'applied', observation: createdObservation };
        }
        if (action === 'tasks.internal.share') {
          expect(input).toEqual({ scope, ...address, principal: { kind: 'account', accountId: person }, accessLevel: 'edit' });
          grants++;
          if (share === 'lost') return { status: 'uncertain', reason: 'server_unreachable' };
          if (share === 'refused' && grants === 1) return { status: 'refused', reason: 'task_access_forbidden' };
          return { status: 'applied', scope, todo: { ...todo, version: ++version } };
        }
        if (action === 'tasks.internal.read') {
          expect(input).toEqual(address);
          return { status: 'applied', scope, todo };
        }
        expect(action).toBe('tasks.internal.edit');
        const edit = InternalTaskEditInputSchema.parse(input);
        edits++;
        expect(edit).toMatchObject({ ...address, expectedVersion: version, fields: { owner: person } });
        if (edits === 1 && retry === true) return { status: 'refused', reason: 'task_access_forbidden' };
        const canAsk = asked && (share !== 'refused' || grants > 1);
        if (edits === 1 && retry === 'lost') return { status: 'uncertain', reason: 'server_unreachable' };
        // An explicit Ask of somebody who can't open the Task saves nothing. A plain edit saves them without an Ask.
        if (!canAsk && edit.ask !== undefined) return { status: 'refused', reason: 'task_share_required' };
        const previousOwner = owner;
        owner = edit.fields?.owner ?? owner;
        version++;
        const askTo = !canAsk ? undefined : typeof edit.ask === 'object' ? edit.ask.ask
          : owner !== previousOwner ? owner : undefined;
        return { status: 'applied', scope, todo: { ...todo, owner, version,
          ...(askTo === undefined ? {} : { ask: { to: askTo, by: scope.accountId, at: 2 } }) } };
      },
    },
  });
  mounted.push(fixture);
  const place = await fixture.queryByRole('button', { name: 'Issue' });
  if (place != null) await act(async () => { await fixture.press(place); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Who does it' })); });
  // The person is drawn with the face their Account has everywhere else, not one made up from the name.
  expect(document.body.textContent).toContain(`Face: ${person}`);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: share === null ? 'Create task' : 'Create and ask' })); });
  if (retry) {
    expect(onCreated).not.toHaveBeenCalled();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Try again' })); });
  }
  expect(actions).toEqual(['tasks/create-v1', ...(share === null ? [] : ['tasks.internal.share', 'tasks.internal.edit']),
    ...(retry ? [...(retry === 'lost' ? ['tasks.internal.read'] : []),
      ...(share === 'refused' ? ['tasks.internal.share'] : []), 'tasks.internal.edit'] : [])]);
  expect(owner).toBe(share !== null && asked ? person : undefined);
  if (share === 'lost') expect(presentActionFailure).not.toHaveBeenCalled();
  if (share !== null) {
    await vi.waitFor(() => {
      const shown = document.body.textContent ?? '';
      expect(shown.split(savedNotAsked)).toHaveLength(asked ? 1 : 2);
      expect(shown.split(shareRefusal)).toHaveLength(!asked && share === 'refused' ? 2 : 1);
      expect(shown.split('Their account can’t open encrypted tasks.')).toHaveLength(!asked && share === 'applied' ? 2 : 1);
      expect(shown).not.toContain(lostAnswer);
      if (!asked) expect(shown).not.toContain('Saved at the source');
    });
  }
  expect(onCreated).toHaveBeenCalledExactlyOnceWith({
    entryRef: { source: configured.instance.source, kindId: 'task', collisionScope: 'personal', entryId: 'guide-task' },
    sourceInstanceId: configured.instance.sourceInstanceId,
  });
});

it('creates once from an error and repairs only its failed origin link before opening the task', async () => {
  const source = createTriageSourceV1Fixture();
  const diagnostic = 'Account Collection server rejected the operation: collection_unavailable';
  const originError = { entryRef: testkitEntryRef({ kindId: 'error-issue', entryId: 'checkout-error' }),
    display: { title: 'Checkout fails after payment', scopeLabel: 'Production' } };
  const actions: string[] = [];
  const created: TriageEntryRefV1[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'error-create-repair', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{
      configured: source.configuredInstance, sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
      displayLabel: 'Engineering',
    }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Fix checkout', originError, linkSession: 'task-session' }}
      onApplied={async () => undefined} onClose={() => undefined} onCreated={value => created.push(value.entryRef)} />),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create'),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: ({ action, input }) => {
      actions.push(action);
      if (action === 'tasks/create-v1') {
        expect(TriageCreateTaskActionInputV1Schema.parse(input)).toMatchObject({ originError, linkSession: 'task-session' });
        return { kind: 'createdAndLinkAttempted', creation: { kind: 'applied', observation: source.getResult }, originErrorLink: 'failed', sessionLink: 'linked',
          originErrorLinkFailure: triageTaskLinkInvocationFailureV1(new PluginError({ code: 'collection_unavailable', message: diagnostic })) };
      }
      expect(action).toBe('tasks/set-origin-error-v1');
      expect(input).toMatchObject({ originError, entryRef: { source: source.configuredInstance.instance.source, ...source.getResult.localRef } });
      if (actions.length === 2) throw new PluginError({ code: 'triage_tasks_origin_forbidden',
        message: 'The owner refused the origin link.', details: { requestId: 'request-origin-repair-1' } });
      return { v: 1, status: 'linked' };
    } },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(fixture.rawTaskWrites).toEqual([]);
  expect(created).toEqual([]);
  expect(document.body.textContent).not.toContain(diagnostic);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(await fixture.getByText('collection_unavailable')).toBeDefined();
  expect(await fixture.getByText(diagnostic)).toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Repair origin link' })); });
  expect(created).toEqual([]);
  expect(document.body.textContent).not.toContain('The owner refused the origin link.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(await fixture.getByText('The owner refused the origin link.')).toBeDefined();
  expect(await fixture.getByText('request-origin-repair-1')).toBeDefined();
  expect(await fixture.getByText('triage_tasks_origin_forbidden')).toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Repair origin link' })); });
  expect(actions).toEqual(['tasks/create-v1', 'tasks/set-origin-error-v1', 'tasks/set-origin-error-v1']);
  expect(created).toEqual([{ source: source.configuredInstance.instance.source, ...source.getResult.localRef }]);
});

it('creates once from selected Review findings and repairs only the relationship before opening the task', async () => {
  const source = createTriageSourceV1Fixture();
  const originReview = { reviewId: 'review-1', findingIds: ['finding-1', 'finding-2'] };
  const actions: string[] = [];
  const created: TriageEntryRefV1[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'review-create-repair', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{
      configured: source.configuredInstance, sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
      displayLabel: 'Engineering',
    }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Fix selected findings', originReview }}
      onApplied={async () => undefined} onClose={() => undefined} onCreated={value => created.push(value.entryRef)} />),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create'),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: ({ action, input }) => {
      actions.push(action);
      if (action === 'tasks/create-v1') {
        expect(TriageCreateTaskActionInputV1Schema.parse(input)).toMatchObject({ originReview });
        return { kind: 'createdAndLinkAttempted', creation: { kind: 'applied', observation: source.getResult }, reviewLink: 'failed' };
      }
      expect(action).toBe('tasks/set-origin-review-v1');
      expect(input).toMatchObject({ originReview, entryRef: { source: source.configuredInstance.instance.source, ...source.getResult.localRef } });
      if (actions.length === 2) throw new PluginError({ code: 'triage_tasks_review_forbidden',
        message: 'The owner refused the Review link.', details: { requestId: 'request-review-repair-1' } });
      return { v: 1, status: 'linked' };
    } },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(created).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Repair Review link' })); });
  expect(created).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(await fixture.getByText('request-review-repair-1')).toBeDefined();
  expect(await fixture.getByText('triage_tasks_review_forbidden')).toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Repair Review link' })); });
  expect(actions).toEqual(['tasks/create-v1', 'tasks/set-origin-review-v1', 'tasks/set-origin-review-v1']);
  expect(created).toEqual([{ source: source.configuredInstance.instance.source, ...source.getResult.localRef }]);
});

it('keeps the mounted create draft after the Home connection fails and applies it once after reconnecting', async () => {
  const source = createTriageSourceV1Fixture();
  const inputs: unknown[] = [];
  const created: TriageEntryRefV1[] = [];
  let online = false;
  const fixture = await createPluginUiTestkit({ identity: { instanceId: 'offline-create-draft', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ configured: source.configuredInstance,
      sourceInstanceId: source.configuredInstance.instance.sourceInstanceId, displayLabel: 'Engineering' }]}
      sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Keep my draft' }}
      onApplied={async () => undefined} onClose={() => undefined} onCreated={value => created.push(value.entryRef)} />),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create'),
    }), adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: ({ action, input }) => {
      expect(action).toBe('tasks/create-v1');
      inputs.push(TriageCreateTaskActionInputV1Schema.parse(input));
      if (!online) throw new PluginError({ code: 'server_unreachable' });
      return { kind: 'applied', observation: source.getResult };
    } },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(created).toEqual([]);
  expect(document.querySelector<HTMLInputElement>('[data-testid="triage-task-draft-title"]')?.value).toBe('Keep my draft');
  online = true;
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toEqual(inputs[0]);
  expect(created).toEqual([{ source: source.configuredInstance.instance.source, ...source.getResult.localRef }]);
});

it('keeps an uncertain creation at its named source and opens its observed locator without resubmitting', async () => {
  const source = createTriageSourceV1Fixture();
  const opened: string[] = [];
  let creates = 0;
  const fixture = await createPluginUiTestkit({ identity: { instanceId: 'create-uncertain-context', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ configured: source.configuredInstance,
      sourceInstanceId: source.configuredInstance.instance.sourceInstanceId, displayLabel: 'Engineering' }]}
      sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Fix checkout' }}
      onApplied={async () => undefined} onClose={() => undefined} />),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create'),
    }), adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { openExternalLink: async ({ url }) => { opened.push(url); }, executeAction: ({ action }) => {
      expect(action).toBe('tasks/create-v1'); creates++;
      return { kind: 'uncertain', observation: source.getResult };
    } },
  }); mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(document.body.textContent).toContain(`${source.descriptor.displayName} may have created`);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: `Open in ${source.descriptor.displayName}` })); });
  expect(opened).toEqual([source.getResult.locator.webUrl]);
  expect(creates).toBe(1);
});

it.each([false, true])('applies the late Happier tasks default only while the chooser is untouched (searching: %s)', async (searching) => {
  const internal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const external = createTriageSourceV1Fixture().configuredInstance;
  const own = targetedTaskSource(INTERNAL_TASK_SOURCE_V1, 'task', 'create', false, ['title', 'body'], [], [
    { id: 'todo-native', label: 'To do', state: { presentation: 'active', stage: 'unstarted' }, isDefault: true },
    { id: 'active-native', label: 'In progress', state: { presentation: 'active', stage: 'started' } },
  ]);
  const other = targetedTaskSource(external.instance.source, 'issue', 'create');
  const targetedContributions = { ...own, points: [{ ...own.points[0]!, protocols: [{ ...own.points[0]!.protocols[0]!,
    contributions: [...other.points[0]!.protocols[0]!.contributions, ...own.points[0]!.protocols[0]!.contributions] }] }] };
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let setSourceSnapshot!: React.Dispatch<React.SetStateAction<TriageListWindowSnapshotV1 | undefined>>;
  const sourceSnapshot: TriageListWindowSnapshotV1 = {
    configuredSources: [], freshness: 'fresh', pending: 'idle', passes: 1,
    window: foldTriageListWindow({ observations: [], configuredSourcesStatus: 'complete',
      activeSourceInstanceIds: [internal.instance.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1,
      lanes: [{ source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: internal.instance.sourceInstanceId,
        exhausted: false, health: { kind: 'unavailable' } }],
    }),
    unreadableSources: [{ sourceInstanceId: internal.instance.sourceInstanceId, message: 'Could not be reached just now.' }],
  };
  await act(async () => {
    mounted.push(await createPluginUiTestkit({ identity: { instanceId: 'task-default', mountNonce: 'default' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const [snapshot, setSnapshot] = React.useState<TriageListWindowSnapshotV1 | undefined>(undefined);
        setSourceSnapshot = setSnapshot;
        return <TriageCreateTaskFields sourceSnapshot={snapshot} sources={[external, internal].map(configured => ({
        configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: configured.locator!.displayLabel!,
      }))} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'My task' }}
        onApplied={async () => undefined} onClose={() => undefined} />;
      }),
      surfaceContext: createSurfaceContextFixture({ targetedContributions }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        physicalFocus: target => { target.focus(); return true; } }),
      handlers: { executeAction: ({ action, input }) => {
        expect(action).toBe('tasks/create-v1');
        saved.push(TriageCreateTaskActionInputV1Schema.parse(input));
        return { kind: 'refused', reason: 'unavailable' };
      } },
    }));
  });
  const fixture = mounted.at(-1)!;
  expect(document.querySelector('[data-testid="triage-task-draft-title"]')).toBeNull();
  expect(saved).toEqual([]);
  if (searching) {
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search places"]')!;
    await act(async () => {
      search.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Issue');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(search.value).toBe('Issue');
  }
  await act(async () => {
    setSourceSnapshot(sourceSnapshot);
  });
  if (searching) {
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search places"]');
    expect(search?.value).toBe('Issue');
    expect(document.activeElement).toBe(search);
    const externalPlace = document.querySelector<HTMLElement>('[role="button"][aria-label^="Issue"]');
    expect(externalPlace).not.toBeNull();
    await act(async () => { externalPlace!.click(); });
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      source: external.instance.source, sourceInstanceId: external.instance.sourceInstanceId, kindId: 'issue',
    });
    return;
  }
  expect(document.querySelector('[data-testid="triage-task-draft-title"]')).not.toBeNull();
  expect(document.querySelector<HTMLElement>('[aria-label^="Where: "]')?.getAttribute('aria-label')).toContain('Happier tasks');
  // Arriving at a task draft puts typing in its title, rather than the pane heading.
  expect(document.activeElement).toBe(document.querySelector('[data-testid="triage-task-draft-title"]'));
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved[0]).toMatchObject({ source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', fields: { title: 'My task' } });
  expect(saved[0]).not.toHaveProperty('initialStatusId');
  // The draft names the place's own starting state; leaving it untouched still sends no initialStatusId.
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Status, To do' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'In progress' })); });
  expect(saved).toHaveLength(1); // Choosing a draft value never writes before Create.
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved[1]?.initialStatusId).toBe('active-native');
  // The place chip opens the places as a menu anchored to it: the draft stays where it is, nothing is pushed.
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  expect(document.querySelector('[data-testid="triage-task-draft-title"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain('Where does it belong?');
  // The place the draft is going to is the checked one.
  const checkedPlaces = [...document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')].map(node => node.getAttribute('aria-label'));
  expect(checkedPlaces.length).toBeGreaterThan(0);
  expect(checkedPlaces).toEqual(expect.arrayContaining([expect.stringContaining('Happier tasks')]));
  await act(async () => { document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label^="Issue"]')!.click(); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved[2]).toMatchObject({ source: external.instance.source, sourceInstanceId: external.instance.sourceInstanceId, kindId: 'issue' });
  expect(saved[2]).not.toHaveProperty('initialStatusId');
  expect(document.body.textContent).not.toContain('In progress');
});

it('lists places by what they create, names a connection only among several, narrows by search and cancels from the footer', async () => {
  const first = createTriageSourceV1Fixture().configuredInstance;
  const second = { ...first, instance: { ...first.instance, sourceInstanceId: `${first.instance.sourceInstanceId}-b` },
    locator: { ...first.locator!, displayLabel: 'second-account' } };
  const own = targetedTaskSource(first.instance.source, 'issue', 'create');
  let closed = 0;
  const mountPlaces = async (sources: readonly (typeof first)[]) => {
    await act(async () => {
      mounted.push(await createPluginUiTestkit({ identity: { instanceId: `task-places-${sources.length}`, mountNonce: 'places' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: defineUiSurface(() => <TriageCreateTaskFields sources={sources.map(configured => ({
          configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: configured.locator!.displayLabel!,
        }))} sourcesLoaded sourcesUnavailableReason={null} onApplied={async () => undefined} onClose={() => { closed += 1; }} />),
        surfaceContext: createSurfaceContextFixture({ targetedContributions: own }),
        adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
        handlers: {},
      }));
    });
    return mounted.at(-1)!;
  };
  const one = await mountPlaces([first]);
  expect(document.body.textContent).not.toContain(first.locator!.displayLabel!);
  await act(async () => { await one.press(await one.getByRole('button', { name: 'Cancel' })); });
  expect(closed).toBe(1);
  await one.dispose(); mounted.pop();

  await mountPlaces([first, second]);
  expect(document.body.textContent).toContain('second-account');
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search places"]')!;
  expect(search).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'second');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.body.textContent).toContain('second-account');
  expect(document.body.textContent).not.toContain(first.locator!.displayLabel!);
});

it.each([false, true])('submits a create through the Account aggregate without a Machine once sources are ready (Account data: %s)', async (accountData) => {
  let setReadiness!: React.Dispatch<React.SetStateAction<{ loaded: boolean; unavailableReason: string | null }>>;
  let setSources!: React.Dispatch<React.SetStateAction<readonly TriageMountedConfiguredSourceV1[]>>;
  const sourceFixture = createTriageSourceV1Fixture();
  const source = { ...sourceFixture, configuredInstance: { ...sourceFixture.configuredInstance,
    binding: accountData ? { purpose: sourceFixture.descriptor.purpose, source: 'accountData' as const } : sourceFixture.configuredInstance.binding } };
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  await act(async () => {
    mounted.push(await createPluginUiTestkit({ identity: { instanceId: 'task-create', mountNonce: 'readiness' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const [readiness, update] = React.useState<{ loaded: boolean; unavailableReason: string | null }>({ loaded: false, unavailableReason: null });
        const [sources, updateSources] = React.useState<readonly TriageMountedConfiguredSourceV1[]>([]);
        setReadiness = update;
        setSources = updateSources;
        return <TriageCreateTaskFields sources={sources} sourcesLoaded={readiness.loaded}
          sourcesUnavailableReason={readiness.unavailableReason}
          draftId="ready-task-draft" draft={{ title: 'Fix reconnect handling' }}
          onApplied={async () => undefined} onClose={() => undefined} />;
      }),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create'),
        machineConnectionPending: true, machineExecutionReady: false }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        physicalFocus: target => { target.focus(); return true; } }),
      handlers: { executeAction: ({ action, input }) => {
        expect(action).toBe('tasks/create-v1');
        saved.push(TriageCreateTaskActionInputV1Schema.parse(input));
        return { kind: 'refused', reason: 'plugin_action_current_intent_unavailable' };
      } },
    }));
  });
  const fixture = mounted.at(-1)!;
  const place = () => fixture.getByRole('button', { name: 'Issue' });
  // Where comes first (lab `tasks-create`): no place can be chosen while the sources are still being read.
  await expect(place()).rejects.toBeDefined();
  expect(document.querySelector('[role="progressbar"]')).not.toBeNull();
  expect(document.querySelector('[aria-label="Title"]')).toBeNull();
  await act(async () => { setReadiness({ loaded: true, unavailableReason: null }); });
  expect(document.querySelector('[role="progressbar"]')).toBeNull();
  await expect(place()).rejects.toBeDefined();
  expect(document.body.textContent).toContain('Add a source that supports creating tasks');
  await act(async () => { setSources([{ sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
    configured: source.configuredInstance, displayLabel: 'Engineering' }]); });
  expect((await place()).state?.disabled).not.toBe(true);
  await act(async () => { await fixture.press(await place()); });
  expect(document.querySelector('[aria-label="Title"]')).not.toBeNull();
  expect(document.activeElement).toBe(document.querySelector('[aria-label="Title"]'));
  const createButton = document.querySelector<HTMLElement>('[role="button"][aria-label="Create task"]')!;
  act(() => { createButton.focus(); });
  await act(async () => { setSources(previous => [...previous]); });
  expect(document.activeElement).toBe(createButton);
  // The chosen place stays named above its form; its chip offers the places in place, without losing the draft.
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  expect(document.querySelector('[aria-label="Title"]')).not.toBeNull();
  await act(async () => { document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label^="Issue"]')!.click(); });
  expect(document.querySelector('[aria-label="Title"]')).not.toBeNull();
  expect((await fixture.getByRole('button', { name: 'Create task' })).state?.disabled).not.toBe(true);
  await act(async () => { setReadiness({ loaded: true, unavailableReason: 'The Account is unavailable.' }); });
  expect(document.body.textContent).toContain('The Account is unavailable.');
  expect(document.querySelector('[aria-label="Title"]')).toBeNull();
  expect(saved).toEqual([]);
  await act(async () => { setReadiness({ loaded: true, unavailableReason: null }); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved).toHaveLength(1);
  expect(saved[0]?.fields).toEqual({ title: 'Fix reconnect handling' });
  expect(saved[0]?.sourceInstanceId).toBe(source.configuredInstance.instance.sourceInstanceId);
  expect(document.querySelector<HTMLInputElement>('[aria-label="Title"]')?.value).toBe('Fix reconnect handling');
  expect((await fixture.getByRole('button', { name: 'Create task' })).state?.disabled).not.toBe(true);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain('plugin_action_current_intent_unavailable');
  expect(saved).toHaveLength(1);
});

/** The same admitted source, also declaring the optional `listCreationPlaces` role. */
function withCreationPlaces(targeted: PluginUiTargetedContributionsV1): PluginUiTargetedContributionsV1 {
  const point = targeted.points[0]!;
  const protocol = point.protocols[0]!;
  const contribution = protocol.contributions[0]!;
  const create = contribution.operations[0]!;
  return { ...targeted, points: [{ ...point, protocols: [{ ...protocol, contributions: [{ ...contribution, operations: [...contribution.operations,
    { ...create, role: 'listCreationPlaces', action: { ...create.action, localId: 'list-creation-places' } }] }] }] }] };
}

it('retries and continues a provider directory from the open destination menu without losing the draft', async () => {
  const internal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const external = createTriageSourceV1Fixture().configuredInstance;
  const own = targetedTaskSource(INTERNAL_TASK_SOURCE_V1, 'task', 'create');
  const other = withCreationPlaces(targetedTaskSource(external.instance.source, 'issue', 'create'));
  const protocol = own.points[0]!.protocols[0]!;
  const targetedContributions = { ...own, points: [{ ...own.points[0]!, protocols: [{ ...protocol,
    contributions: [...other.points[0]!.protocols[0]!.contributions, ...protocol.contributions] }] }] };
  let reads = 0;
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-place-retry', mountNonce: 'places' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[internal, external].map(configured => ({
        configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: configured.locator?.displayLabel ?? 'Issues',
      }))} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Update the guide' }}
        onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
        overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ action, input }) => {
        expect(action).toMatchObject({ localId: 'list-creation-places' });
        if (++reads === 1) throw new Error('Directory unavailable');
        if (reads === 2) return { kind: 'page', status: 'partial',
          places: [{ id: 'docs', label: 'Docs', kindId: 'issue', fields: {} }], nextCursor: { v: 1, token: 'repos-next' } };
        expect(input).toMatchObject({ cursor: { v: 1, token: 'repos-next' } });
        expect((input as { query?: string }).query ?? '').toBe('');
        return { kind: 'page', status: 'complete', places: [{ id: 'mobile', label: 'Mobile', kindId: 'issue', fields: {} }] };
      } },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  expect(reads).toBe(1);
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  const retry = document.querySelector<HTMLElement>('[role="menuitem"][aria-label^="Retry"]');
  expect(retry).not.toBeNull();
  await act(async () => { retry!.click(); });
  expect(reads).toBe(2);
  expect(document.body.textContent).toContain('Docs');
  expect(document.querySelector('[role="menuitemradio"][aria-label^="Docs"]')).not.toBeNull();
  const more = document.querySelector<HTMLElement>('[role="menuitem"][aria-label^="Show more places"]');
  expect(more).not.toBeNull();
  await act(async () => { more!.click(); });
  expect(reads).toBe(3);
  const mobile = document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label^="Mobile"]');
  expect(mobile).not.toBeNull();
  await act(async () => { mobile!.click(); });
  expect(document.querySelector('[aria-label^="Where: "]')?.textContent).toContain('Mobile');
  expect(document.querySelector<HTMLInputElement>('[aria-label="Title"]')?.value).toBe('Update the guide');
});

it('creates at the place the source names, narrowed by its own places, with the source’s operands and no typed ids', async () => {
  const source = createTriageSourceV1Fixture();
  const placeReads: (string | null)[] = [];
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  const page = (places: readonly unknown[]) => ({ kind: 'page', status: 'complete', places });
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-places', mountNonce: 'places' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
        configured: source.configuredInstance, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
        draft={{ title: 'Show the server total' }} onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: withCreationPlaces(targetedTaskSource(source.configuredInstance.instance.source,
        'issue', 'create', false, ['title', 'scopeId', 'projectId'])) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ action, input }) => {
        if (action === 'tasks/create-v1') { saved.push(TriageCreateTaskActionInputV1Schema.parse(input)); return { kind: 'refused', reason: 'unavailable' }; }
        expect(action).toMatchObject({ localId: 'list-creation-places' });
        const request = input as { scopeId?: string; cursor?: { token: string } };
        const scopeId = request.scopeId ?? null;
        placeReads.push(scopeId);
        if (request.cursor !== undefined) return page([{ id: 'project-q4', label: 'Q4 checkout reliability', kindId: 'issue', fields: { scopeId: 'team-chk', projectId: 'project-q4' } }]);
        if (scopeId === null) return page([
          { id: 'team-chk', label: 'Checkout', kindId: 'issue', fields: { scopeId: 'team-chk' }, childScopeId: 'team-chk' },
          { id: 'project-ops', label: 'Platform Ops', kindId: 'issue', fields: {}, childScopeId: 'project-ops', refusal: { reason: 'example/typeRequired' } },
          { id: 'team-mob', label: 'Mobile', kindId: 'issue', fields: {}, refusal: { reason: 'example/excluded', message: 'Not part of this connection' } },
        ]);
        if (scopeId === 'team-chk') return { kind: 'page', status: 'partial', places: [{ id: 'first', label: 'First project', kindId: 'issue', fields: { scopeId: 'team-chk', projectId: 'first' } }], nextCursor: { v: 1, token: 'projects-next' } };
        return page([{ id: 'project-ops/bug', placeId: 'project-ops/bug', label: 'Bug', kindId: 'issue', fields: {} }]);
      } },
    });
  });
  mounted.push(fixture);
  // Places are named, one read for the whole list; a place that can't be used says why and can't be chosen.
  expect(placeReads).toEqual([null]);
  expect((await fixture.getByRole('button', { name: 'Mobile' })).state?.disabled).toBe(true);
  expect(document.body.textContent).toContain('Not part of this connection');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Checkout' })); });
  // The place sets where the task goes: no typed team or project id, and its projects are picked by name.
  expect(document.querySelector('[aria-label^="Repository or project"]')).toBeNull();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Project, None' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Q4 checkout reliability' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.at(-1)).toMatchObject({ kindId: 'issue', fields: { title: 'Show the server total', scopeId: 'team-chk', projectId: 'project-q4' } });
  expect(saved.at(-1)).not.toHaveProperty('placeId');
  // A place the source must narrow first opens its own places; the narrower place's opaque id goes to the source unchanged.
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  await act(async () => { document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label^="Platform Ops"]')!.click(); });
  expect(placeReads).toEqual([null, 'team-chk', 'team-chk', 'project-ops']);
  await act(async () => { await fixture.press(await fixture.findByRole('button', { name: 'Bug' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.at(-1)).toMatchObject({ kindId: 'issue', placeId: 'project-ops/bug', fields: { title: 'Show the server total' } });
  expect(saved.at(-1)?.fields).not.toHaveProperty('scopeId');
  expect(saved).toHaveLength(2);
  expect(placeReads).toEqual([null, 'team-chk', 'team-chk', 'project-ops']);
});

it('lists the places a task can go before the ones the source refuses, whatever order the source sent', async () => {
  const source = createTriageSourceV1Fixture();
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-place-order', mountNonce: 'order' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
        configured: source.configuredInstance, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
        draft={{ title: 'Show the server total' }} onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: withCreationPlaces(targetedTaskSource(source.configuredInstance.instance.source,
        'issue', 'create', false, ['title', 'scopeId'])) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: () => ({ kind: 'page', status: 'complete', places: [
        // A source lists alphabetically: two refused repositories before the one a task can go to.
        { id: 'acme/archive', label: 'acme/archive', kindId: 'issue', fields: { scopeId: 'acme/archive' }, refusal: { reason: 'repository_archived', message: 'This repository is archived' } },
        { id: 'acme/backups', label: 'acme/backups', kindId: 'issue', fields: { scopeId: 'acme/backups' }, refusal: { reason: 'issues_disabled' } },
        { id: 'acme/checkout', label: 'acme/checkout', kindId: 'issue', fields: { scopeId: 'acme/checkout' } },
      ] }) },
    });
  });
  mounted.push(fixture);
  const usable = await fixture.getByRole('button', { name: 'acme/checkout' });
  expect(usable.state?.disabled).not.toBe(true);
  const order = ['acme/checkout', 'acme/archive', 'acme/backups'].map(label => document.body.textContent!.indexOf(label));
  expect(order.every(index => index >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

it('creates with the typed properties the chosen place accepts, in one write', async () => {
  const source = createTriageSourceV1Fixture();
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-typed', mountNonce: 'typed' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
        configured: source.configuredInstance, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
        draft={{ title: 'Write the replay runbook' }} onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create',
        false, ['title', 'body', 'labelIds', 'dueDate']) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ input }) => { saved.push(TriageCreateTaskActionInputV1Schema.parse(input)); return { kind: 'refused', reason: 'unavailable' }; } },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  // Only the fields this place accepts are offered, and editing one changes the draft, not the source.
  await expect(fixture.getByRole('button', { name: 'Labels, None' })).resolves.toBeDefined();
  await expect(fixture.queryByRole('button', { name: 'Estimate, None' })).resolves.toBeUndefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Due date, None' })); });
  const input = [...document.querySelectorAll<HTMLInputElement>('input')].at(-1)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2026-11-03');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save' })); });
  expect(saved).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Write the replay runbook', dueDate: '2026-11-03' }]);
});

// polish-1130 §4 (owner 2026-11-30): title first, the notes, the properties as pills with Parent and Blocked by behind
// ⋯, and a footer with Cancel and Create only. Owner decision 10: attach only where the destination declares it.
it('holds Create until there is a title and keeps a rarer property behind the pill row ⋯', async () => {
  const source = createTriageSourceV1Fixture();
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-pills', mountNonce: 'pills' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
        configured: source.configuredInstance, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
        onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create',
        false, ['title', 'body', 'labelIds', 'parent']) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ input }) => { saved.push(TriageCreateTaskActionInputV1Schema.parse(input)); return { kind: 'refused', reason: 'unavailable' }; } },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  // Where it goes is the crumb; the foot says nothing more and offers no attach control for this destination.
  expect(document.querySelector(`[data-testid="${TRIAGE_TASK_DRAFT_DESTINATION_TEST_ID_V1}"]`)?.getAttribute('aria-label')).toMatch(/^Where: .*Change$/u);
  expect(document.body.textContent).not.toContain('Nothing is sent');
  expect(document.querySelector('[aria-label*="ttach"]')).toBeNull();
  // Create waits for a title.
  expect((await fixture.getByRole('button', { name: 'Create task' })).state?.disabled).toBe(true);
  const title = document.querySelector<HTMLTextAreaElement>(`[data-testid="${TRIAGE_TASK_DRAFT_TITLE_TEST_ID_V1}"] textarea, textarea[data-testid="${TRIAGE_TASK_DRAFT_TITLE_TEST_ID_V1}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(title, 'Bucket usage by the Account time zone');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect((await fixture.getByRole('button', { name: 'Create task' })).state?.disabled).not.toBe(true);
  // Labels is a pill; Parent waits behind the pills' ⋯, whose submenu picks it in one step (host test:
  // pluginUiPrivatePresentationHost.dropdownFocus "keeps a rarer property behind ⋯").
  await expect(fixture.getByRole('button', { name: 'Labels, None' })).resolves.toBeDefined();
  await expect(fixture.queryByRole('button', { name: 'Parent, None' })).resolves.toBeUndefined();
  await expect(fixture.getByRole('button', { name: 'More properties' })).resolves.toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Bucket usage by the Account time zone' }]);
});

// Delta check 29 (e): a pushed (phone) New task keeps the pushed-page pattern. Its band names the page ("New task"),
// the destination is a chip in the body with no crumb arrow, and nothing is published to the pane band's crumb.
it.each([[false, false], [true, false], [true, true]])('places the New task destination in the head, and in the body only when pushed from a list (pushed: %s, own page: %s)', async (pushed, ownPage) => {
  const source = createTriageSourceV1Fixture();
  const slot = createTriageTaskDraftCrumbSlotV1(ownPage);
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-crumb', mountNonce: `crumb-${pushed}-${ownPage}` },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageTaskDraftCrumbSlotContext.Provider value={slot}>
        <TriageCreateTaskFields pushed={pushed} sources={[{ sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
          configured: source.configuredInstance, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
          onApplied={async () => undefined} onClose={() => undefined} />
      </TriageTaskDraftCrumbSlotContext.Provider>),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create',
        false, ['title', 'body']) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: () => ({ kind: 'refused', reason: 'unavailable' }) },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  const inBody = document.querySelector(`[data-testid="${TRIAGE_TASK_DRAFT_DESTINATION_TEST_ID_V1}"]`) !== null;
  expect({ published: slot.read() !== null, inBody }).toEqual(pushed && !ownPage ? { published: false, inBody: true } : { published: true, inBody: false });
});

async function mountAssigneeDraft(options: Readonly<{ internal: boolean;
  directory?: (request: HostPeopleDirectoryRequest) => HostPeopleDirectory | null }>) {
  const configured = options.internal ? INTERNAL_TASK_SOURCE_RECORD_V1.value.configured : createTriageSourceV1Fixture().configuredInstance;
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-assignees', mountNonce: `assignees-${mounted.length}` },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ sourceInstanceId: configured.instance.sourceInstanceId,
        configured, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
        draft={{ title: 'Pair on the release' }} onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'fixture-home', accountId: 'viewer-account' },
        targetedContributions: targetedTaskSource(configured.instance.source, options.internal ? 'task' : 'issue', 'create', false, ['title', 'assigneeIds'],
          [], undefined, options.internal ? undefined : true) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        ...(options.directory === undefined ? {} : { peopleDirectory: options.directory }) }),
      handlers: { executeAction: ({ input }) => { saved.push(TriageCreateTaskActionInputV1Schema.parse(input)); return { kind: 'refused', reason: 'unavailable' }; } },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  return { fixture, saved };
}

it('keeps the last Happier task owner picked from the host people directory', async () => {
  const requests: HostPeopleDirectoryRequest[] = [];
  const { fixture, saved } = await mountAssigneeDraft({ internal: true, directory: (request) => {
    requests.push(request);
    return { status: request.enabled ? 'ready' : 'idle', retry: () => undefined, people: request.enabled ? [
      { accountId: 'viewer-account', name: 'Lee', handle: 'You' }, { accountId: 'grace-account', name: 'Grace Hopper', handle: '@grace' },
    ] : [] };
  } });
  expect(requests.every(request => !request.enabled), 'nothing is read before the picker opens').toBe(true);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Unassigned' })); });
  expect(requests.at(-1)).toEqual({ scope: { serverId: 'fixture-home', accountId: 'viewer-account' }, enabled: true });
  expect(document.querySelector('[placeholder="Separate names with commas"]'), 'a person is picked, never typed').toBeNull();
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Grace Hopper \u00b7 @grace' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Grace Hopper' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Lee \u00b7 You' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Pair on the release', assigneeIds: ['viewer-account'] }]);
});

// Present the nested Parent choices from PropertyList through the same menu callback used by the app host.
/** Says whose face each mark is: the Account when the mark knows it, else only a name. */
function AccountFaces({ children }: { children: React.ReactNode }) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host,
    renderAvatar: input => <Text value={`Face: ${input.accountId ?? input.name}`} />,
  }}>{children}</PluginUiPresentationHostProviderInternal>;
}

function ParentMenuHost({ children }: React.PropsWithChildren) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host, renderPopover: popover => {
    const menu = popover.menu;
    const parent = popover.open ? menu?.items?.find(item => item.id === 'parent')?.submenu : undefined;
    if (parent === undefined) return host.renderPopover(popover);
    return parent.readChoices?.().map(choice => <Button key={choice.id} title={choice.label}
      onPress={() => menu?.onSelect?.(choice.id, { anchorRef: popover.anchorRef })} />);
  } }}>{children}</PluginUiPresentationHostProviderInternal>;
}

it.each([false, true])('keeps task notes and clears source-bound selections on changing destinations (refinement: %s)', async (refine) => {
  const personal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const external = createTriageSourceV1Fixture().configuredInstance;
  const parentRow = otherTaskRow('42', 'Release checklist');
  const personalParent = otherTaskRow('43', 'Personal checklist', undefined,
    testkitEntryRef({ entryId: '43', source: INTERNAL_TASK_SOURCE_V1, kindId: 'task' }));
  const sharedFields = ['title', 'body', 'assigneeIds', 'parent'] as const;
  const own = targetedTaskSource(INTERNAL_TASK_SOURCE_V1, 'task', 'create', false, sharedFields);
  const remote = withCreationPlaces(targetedTaskSource(external.instance.source, 'issue', 'create', false, [...sharedFields, 'scopeId']));
  const protocol = remote.points[0]!.protocols[0]!;
  const targetedContributions = { ...remote, points: [{ ...remote.points[0]!, protocols: [{ ...protocol,
    contributions: [...protocol.contributions, ...own.points[0]!.protocols[0]!.contributions] }] }] };
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-change-destination', mountNonce: 'places' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <ParentMenuHost><TriageCreateTaskFields sources={[personal, external].map(configured => ({
        configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: configured.locator?.displayLabel ?? 'Issues',
      }))} sourcesLoaded sourcesUnavailableReason={null} suggestionRows={[personalParent, parentRow]}
        draft={{ title: 'Check the release', body: 'Keep these notes' }} onApplied={async () => undefined} onClose={() => undefined} /></ParentMenuHost>),
      surfaceContext: createSurfaceContextFixture({ targetedContributions, accountScope: { serverId: 'fixture-home', accountId: 'viewer-account' } }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
        overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        peopleDirectory: () => ({ status: 'ready', retry: () => undefined, people: [{ accountId: 'grace-account', name: 'Grace' }] }) }),
      handlers: { executeAction: ({ action, input }) => {
        if (action === 'tasks/create-v1') {
          saved.push(TriageCreateTaskActionInputV1Schema.parse(input));
          return { kind: 'refused', reason: 'unavailable' };
        }
        const { scopeId } = input as { scopeId?: string };
        return { kind: 'page', status: 'complete', places: scopeId === 'team-a'
          ? [{ id: 'team-a/issue', label: 'Work item', kindId: 'issue', fields: { scopeId: 'team-a' } }]
          : [{ id: 'team-a', label: 'Engineering', kindId: 'issue', fields: { scopeId: 'team-a' },
            ...(refine ? { childScopeId: 'team-a', refusal: { reason: 'example/typeRequired' } } : {}) },
            { id: 'team-b', label: 'Operations', kindId: 'issue', fields: { scopeId: 'team-b' } }] };
      } },
    });
  });
  mounted.push(fixture);
  const pressButton = async (name: string) => act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
  const clickRow = async (selector: string, name: string) => act(async () => {
    const row = [...document.querySelectorAll<HTMLElement>(selector)].find(item => item.getAttribute('aria-label')?.startsWith(name));
    expect(row, document.body.textContent ?? '').toBeDefined();
    row!.click();
  });
  const menuRows = '[role="menuitemradio"], [role="menuitem"], [role="menuitemcheckbox"]';
  const pickParent = async (name: string) => {
    await pressButton('More properties');
    await pressButton(name);
  };
  await clickRow('[role="button"]', 'Issue');
  await pressButton('Assignees, Unassigned');
  await clickRow(menuRows, 'Grace');
  await pressButton('Assignees, Grace');
  await pickParent('Personal checklist');
  await pressButton('Create task');
  expect(saved[0]?.fields).toMatchObject({ assigneeIds: ['grace-account'], parent: personalParent.entryRef });
  await clickRow('[role="button"]', 'Where: ');
  await clickRow(menuRows, 'Engineering');
  if (refine) await pressButton('Work item');
  await pressButton('Create task');
  expect(saved[1]?.fields).toEqual({ title: 'Check the release', body: 'Keep these notes', scopeId: 'team-a' });
  await pickParent('Release checklist');
  await clickRow('[role="button"]', 'Where: ');
  await clickRow(menuRows, 'Operations');
  await pressButton('Create task');
  expect(saved[2]?.fields).toEqual({ title: 'Check the release', body: 'Keep these notes', scopeId: 'team-b', parent: parentRow.entryRef });
});

async function typeAssigneeQuery(query: string) {
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search"]')!;
  await act(async () => {
    search.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps an assignee from a continued people page when the picker is reopened', async () => {
  const { fixture, saved } = await mountAssigneeDraft({ internal: true, directory: (request) => {
    const [continued, setContinued] = React.useState(false);
    return {
      status: request.enabled ? 'ready' : 'idle',
      retry: () => undefined,
      searchable: true,
      people: !request.enabled ? [] : request.query === 'engineering' && continued
        ? [{ accountId: 'grace-account', name: 'Grace Hopper', handle: '@grace' }]
        : [{ accountId: 'viewer-account', name: 'Lee', handle: 'You' }],
      ...(request.query !== 'engineering' || continued ? {}
        : { continuation: { label: 'Load more', loading: false, load: () => setContinued(true) } }),
    };
  } });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Unassigned' })); });
  await typeAssigneeQuery('engineering');
  await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'Load more' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Grace Hopper \u00b7 @grace' })); });
  const picker = { name: 'Assignees, Grace Hopper' };
  const grace = { name: 'Grace Hopper \u00b7 @grace' };
  await expect(fixture.queryByRole('menuitemradio', grace)).resolves.toBeUndefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', picker)); });
  await expect(fixture.getByRole('menuitemradio', { ...grace, state: { checked: true } })).resolves.toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Pair on the release', assigneeIds: ['grace-account'] }]);
});

it('keeps a picked assignee named when the draft searches for someone else', async () => {
  const { fixture, saved } = await mountAssigneeDraft({ internal: true, directory: (request) => ({
    status: request.enabled ? 'ready' : 'idle',
    retry: () => undefined,
    searchable: true,
    people: !request.enabled ? [] : request.query === 'ann'
      ? [{ accountId: 'ann-account', name: 'Ann Lee' }]
      : [{ accountId: 'bob-account', name: 'Bob Jones' }],
  }) });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Unassigned' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Bob Jones' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Bob Jones' })); });
  await typeAssigneeQuery('ann');
  await expect(fixture.getByRole('menuitemradio', { name: 'Ann Lee' })).resolves.toBeDefined();
  await expect(fixture.queryByRole('button', { name: 'Assignees, Bob Jones' })).resolves.toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Pair on the release', assigneeIds: ['bob-account'] }]);
});

it('loads repository assignees on open and sends the selected ones with create after switching repositories', async () => {
  const configured = createTriageSourceV1Fixture().configuredInstance;
  const targetedContributions = withCreationPlaces(targetedTaskSource(configured.instance.source, 'issue', 'create',
    false, ['title', 'assigneeIds', 'scopeId'], [], undefined, true));
  const reads: string[] = [];
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'repository-assignees', mountNonce: 'draft' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{
        configured, sourceInstanceId: configured.instance.sourceInstanceId, displayLabel: 'GitHub',
      }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Update the guide' }}
        onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
        overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ action, input }) => {
        if (typeof action === 'object' && action.localId === 'list-creation-places') {
          const request = input as { scopeId?: string; includeAssignees?: boolean };
          const places = ['Docs', 'Mobile'].map(id => ({
            id, label: id, kindId: 'issue', fields: { scopeId: id }, assigneeDirectoryScopeId: id,
          }));
          if (request.scopeId === undefined) return { kind: 'page', status: 'complete', places };
          if (request.includeAssignees === true) reads.push(request.scopeId);
          const login = request.scopeId === 'Docs' ? 'ada' : 'grace';
          return { kind: 'page', status: 'complete', places: places.filter(p => p.id === request.scopeId)
            .map(p => ({ ...p, ...(request.includeAssignees ? { taskFieldChoices: { assigneeIds: [{ id: login, label: login }] } } : {}) })) };
        }
        saved.push(TriageCreateTaskActionInputV1Schema.parse(input));
        return { kind: 'refused', reason: 'unavailable' };
      } },
    });
  });
  mounted.push(fixture);
  const press = async (role: 'button' | 'menuitemcheckbox' | 'menuitemradio', name: string) => {
    await act(async () => { await fixture.press(await fixture.getByRole(role, { name })); });
  };
  await press('button', 'Docs');
  expect(reads).toEqual([]);
  await press('button', 'Assignees, Unassigned');
  expect(reads).toEqual(['Docs']);
  await press('menuitemcheckbox', 'ada');
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  await press('menuitemradio', 'Mobile');
  expect(reads).toEqual(['Docs']);
  await press('button', 'Assignees, Unassigned');
  expect(reads).toEqual(['Docs', 'Mobile']);
  await press('menuitemcheckbox', 'grace');
  await press('button', 'Create task');
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Update the guide', scopeId: 'Mobile', assigneeIds: ['grace'] }]);
});

it('drops a GitHub person when the draft moves to Happier tasks', async () => {
  const personal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const { configuredInstance: github, getResult } = createTriageSourceV1Fixture();
  const fields = ['title', 'assigneeIds'] as const;
  const own = targetedTaskSource(INTERNAL_TASK_SOURCE_V1, 'task', 'create', false, fields);
  const remote = withCreationPlaces(targetedTaskSource(github.instance.source, 'issue', 'create',
    false, [...fields, 'scopeId'], [], undefined, true));
  const protocol = remote.points[0]!.protocols[0]!;
  const targetedContributions = { ...remote, points: [{ ...remote.points[0]!, protocols: [{ ...protocol,
    contributions: [...protocol.contributions, ...own.points[0]!.protocols[0]!.contributions] }] }] };
  const writes: string[] = [];
  const onCreated = vi.fn();
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'repository-assignees', mountNonce: 'changed-source' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[
      { configured: personal, sourceInstanceId: personal.instance.sourceInstanceId, displayLabel: 'Happier tasks' },
      { configured: github, sourceInstanceId: github.instance.sourceInstanceId, displayLabel: 'GitHub' },
    ]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Update the guide' }}
      onApplied={async () => undefined} onClose={() => undefined} onCreated={onCreated} />),
    surfaceContext: createSurfaceContextFixture({ targetedContributions, accountScope: { serverId: 'fixture-home', accountId: 'viewer-account' } }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: {
      selectActionInput: ({ request }) => {
        expect(request).toMatchObject({ people: [{ id: 'ada', label: 'Ada' }] });
        return { kind: 'taskParticipant', choice: { kind: 'person', id: 'ada', label: 'Ada' } };
      },
      executeAction: ({ action, input }) => {
        if (typeof action === 'object' && action.localId === 'list-creation-places') return {
          kind: 'page', status: 'complete', places: [{ id: 'docs', label: 'Docs', kindId: 'issue',
            fields: { scopeId: 'docs' }, assigneeDirectoryScopeId: 'docs',
            taskFieldChoices: { assigneeIds: [{ id: 'ada', label: 'Ada' }] } }],
        };
        writes.push(String(action));
        expect(action).toBe('tasks/create-v1');
        expect(TriageCreateTaskActionInputV1Schema.parse(input)).toMatchObject({ kindId: 'task' });
        expect(TriageCreateTaskActionInputV1Schema.parse(input).fields).toEqual({ title: 'Update the guide' });
        return { kind: 'applied', observation: { ...getResult, localRef: { kindId: 'task', collisionScope: 'personal', entryId: 'guide-task' } } };
      },
    },
  });
  mounted.push(fixture);
  const press = async (role: 'button' | 'menuitemradio', name: string) => {
    const target = await fixture.queryByRole(role, { name });
    expect(target, `Looking for ${name} in ${document.body.textContent}`).toBeDefined();
    await act(async () => { await fixture.press(target!); });
  };
  await press('button', 'Docs, GitHub');
  await press('button', 'Who does it');
  expect(document.body.textContent).toContain('Ada');
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  await act(async () => {
    const personalPlace = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find(row => row.getAttribute('aria-label')?.includes('Happier tasks') || row.getAttribute('aria-label') === 'Issue');
    expect(personalPlace, document.body.textContent ?? '').toBeDefined();
    personalPlace!.click();
  });
  await press('button', 'Create task');
  expect(writes).toEqual(['tasks/create-v1']);
  expect(onCreated).toHaveBeenCalledOnce();
});

it('never offers a typed assignee field where the source has no people directory for a draft', async () => {
  const { fixture } = await mountAssigneeDraft({ internal: false });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Unassigned' })); });
  expect(document.querySelector('[placeholder="Separate names with commas"]')).toBeNull();
  await expect(fixture.getByRole('menuitem', { name: 'Assign people once the task is created' })).resolves.toBeDefined();
});

it('opens the created task before a mounted aggregate reread settles and preserves the applied write when that read fails', async () => {
  const source = createTriageSourceV1Fixture();
  const scope = createTriageEphemeralSharedScopeFixture();
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  let readStarted!: () => void;
  const reading = new Promise<void>(resolve => { readStarted = resolve; });
  let rejectRead!: (error: Error) => void;
  const heldRead = new Promise<never>((_resolve, reject) => { rejectRead = reject; });
  let window!: ReturnType<typeof useTriageListWindow>;
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'created-task', mountNonce: 'held-read' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        window = useTriageListWindow();
        const [created, setCreated] = React.useState<TriageEntryRefV1 | null>(null);
        return created === null ? <TriageCreateTaskFields sources={[{
          sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
          configured: source.configuredInstance, displayLabel: 'Engineering',
        }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Saved Account task' }}
          onApplied={() => window.refresh('manual')} onClose={() => undefined}
          onCreated={result => setCreated(result.entryRef)} />
          : <Text value={created.entryId} />;
      }),
      surfaceContext: createSurfaceContextFixture({
        targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create'),
        machineConnectionPending: true, machineExecutionReady: false,
      }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, ephemeralSharedScope: scope }),
      // The SDK host request is the genuine boundary. Commit, form and mounted
      // refresh/coalescing owners are real; only the aggregate transport is held.
      handlers: { executeAction: ({ action, input }) => {
        if (action === 'tasks/create-v1') {
          saved.push(TriageCreateTaskActionInputV1Schema.parse(input));
          return { kind: 'applied', observation: source.getResult };
        }
        expect(action).toBe('entries/list-v1');
        TriageListEntriesInputV1Schema.parse(input);
        readStarted();
        return heldRead;
      } },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  let submission: Promise<void> | undefined;
  try {
    await act(async () => {
      submission = fixture.press(await fixture.getByRole('button', { name: 'Create task' }));
      await reading;
    });
    expect(saved).toHaveLength(1);
    expect(window.snapshot.pending).not.toBe('idle');
    expect(document.querySelector('[aria-label="Title"]')).toBeNull();
    expect(document.body.textContent).toContain(source.getResult.localRef.entryId);
  } finally {
    await act(async () => {
      rejectRead(new Error('Another source could not finish its aggregate read'));
      await submission;
    });
  }
  expect(window.snapshot.error).toBeDefined();
  expect(document.querySelector('[aria-label="Title"]')).toBeNull();
  expect(document.body.textContent).toContain(source.getResult.localRef.entryId);
  expect(saved).toHaveLength(1);
});

it('keeps message context and an optional Session link through create, and shows the partial link outcome in the created detail', async () => {
  const source = createTriageSourceV1Fixture();
  const entryRef = { source: source.configuredInstance.instance.source, ...source.getResult.localRef };
  const observation = { entryRef, sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
    observedAtMs: 1_000, outcome: source.getResult };
  const row = foldTriageListWindow({ observations: [observation], lanes: [], configuredSourcesStatus: 'complete',
    activeSourceInstanceIds: [observation.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_000 }).rows[0]!;
  const saved: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  const opened: unknown[] = [];
  let confirmLink!: React.Dispatch<React.SetStateAction<readonly string[]>>;
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'message-create', mountNonce: 'link-partial' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const [created, setCreated] = React.useState(false);
        const [linkedSessionIds, setLinkedSessionIds] = React.useState<readonly string[]>([]);
        confirmLink = setLinkedSessionIds;
        return created ? <TriageEditTaskScope row={row} instance={source.configuredInstance} disabled={false} linkedSessionIds={linkedSessionIds} onApplied={async () => {}}>
          {placement => <>{placement.lead?.()}{placement.controls}<TaskStoryPage task={placement} notes={null} renderAgentStep={() => null} /></>}
        </TriageEditTaskScope> : <TriageCreateTaskFields sources={[{ sourceInstanceId: observation.sourceInstanceId,
          configured: source.configuredInstance, displayLabel: 'Engineering' }]} sourcesLoaded sourcesUnavailableReason={null}
          draft={{ title: 'Investigate reconnect', body: 'Explicit notes', origin: { sessionId: 'session-a', serverId: 'home-a',
            messageId: 'message-a', observedRevision: 'revision-a', role: 'agent', quote: 'The original answer', sessionTitle: 'Reconnect investigation' } }}
          onApplied={async () => {}} onClose={() => {}} onCreated={() => setCreated(true)} />;
      }),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(entryRef.source, entryRef.kindId, 'create') }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ action, input }) => {
        if (action === 'session.open') { opened.push(input); return { status: 'opened' } as never; }
        expect(action).toBe('tasks/create-v1');
        saved.push(TriageCreateTaskActionInputV1Schema.parse(input));
        return { kind: 'createdAndLinkAttempted', creation: { kind: 'applied', observation: source.getResult }, sessionLink: 'failed' };
      } },
    });
  });
  mounted.push(fixture);
  // One quiet line of the Session and its words; pressing it opens that Session.
  await act(async () => { await fixture.press(await fixture.getByRole('link', { name: 'Reconnect investigation, The original answer' })); });
  expect(opened).toEqual([{ sessionId: 'session-a', serverId: 'home-a' }]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  const link = await fixture.getByRole('switch', { name: 'Link this Session' });
  if (!link.state?.checked) await act(async () => { await fixture.press(link); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ fields: { title: 'Investigate reconnect', body: 'Explicit notes' }, linkSession: 'session-a' });
  expect(document.body.textContent).toContain('The task was created, but this Session could not be linked.');
  expect(document.querySelector('[aria-label="Title"]')).toBeNull();
  await act(async () => { confirmLink(['session-a']); });
  expect(document.body.textContent).not.toContain('The task was created, but this Session could not be linked.');
  expect(saved).toHaveLength(1);
});

it.each([
  { unapplied: { unappliedNotes: 'Details to keep from the draft' }, warning: 'The existing task kept its notes. The notes in this draft were not added.' },
  { unapplied: { unappliedFields: ['dueDate', 'labelIds'] }, warning: 'The existing task kept these fields: Due date, Labels.' },
])('keeps the draft in view when an existing Task keeps its values', async ({ unapplied, warning }) => {
  const source = createTriageSourceV1Fixture();
  const onCreated = vi.fn();
  const notes = 'Details to keep from the draft';
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'draft-issue-reuse', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{
      configured: source.configuredInstance, sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
      displayLabel: 'Engineering',
    }]} sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Follow up', body: notes }}
      onApplied={async () => undefined} onClose={() => undefined} onCreated={onCreated} />),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create', false, ['title', 'body']),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: ({ action, input }) => {
      expect(action).toBe('tasks/create-v1');
      expect(TriageCreateTaskActionInputV1Schema.parse(input).fields.body).toBe(notes);
      return { kind: 'applied', observation: source.getResult, ...unapplied };
    } },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(onCreated).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(warning);
  expect((await fixture.getByRole('button', { name: 'Create task' })).state?.disabled).toBe(true);
});

it('lets a person leave out and put back Discussion quotes before saving them with their own notes', async () => {
  const source = createTriageSourceV1Fixture();
  const originDiscussion = { serverId: 'home-a', discussionId: 'discussion-a', title: 'Release checklist', quotes: [
    { messageId: 'one', author: 'Alice', authorAccountId: 'my-account', text: 'First line\n> **quoted Markdown**' },
    { messageId: 'three', author: 'Bob', text: 'Second quote' },
  ] };
  const writes: ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'discussion-create', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{
      configured: source.configuredInstance, sourceInstanceId: source.configuredInstance.instance.sourceInstanceId,
      displayLabel: 'Engineering',
    }]} sourcesLoaded sourcesUnavailableReason={null}
      draft={TriageTaskDraftV1Schema.parse({ title: 'Editable title', body: 'Own notes', originDiscussion })}
      onApplied={async () => undefined} onClose={() => undefined} />),
    surfaceContext: createSurfaceContextFixture({
      accountScope: { serverId: 'home-a', accountId: 'my-account' },
      targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create', false,
        ['title', 'body', 'discussion']),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: ({ input }) => {
      writes.push(TriageCreateTaskActionInputV1Schema.parse(input));
      return { kind: 'applied', observation: source.getResult };
    } },
  });
  mounted.push(fixture);
  expect(document.body.textContent).toContain('You');
  expect(document.body.textContent).not.toContain('Alice');
  expect(document.body.textContent).toContain('Second quote');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Leave out what Bob said' })); });
  expect(document.body.textContent).not.toContain('Second quote');
  expect(document.body.textContent).toContain('1 message left out');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Put back' })); });
  expect(document.body.textContent).toContain('Second quote');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Leave out what Bob said' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Issue' })); });
  // A tracker's own readers get the kept words with the task.
  expect(document.body.textContent).toContain('Visible to everyone who can read');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(writes.map(write => write.fields)).toEqual([{
    title: 'Editable title', body: '> **Alice**\n>\n> First line\n> > **quoted Markdown**\n\nOwn notes',
    discussion: { serverId: 'home-a', discussionId: 'discussion-a' },
  }]);
});

function Origin({ discussion }: Readonly<{ discussion: TriageLinkedTaskDiscussion }>) {
  return <TriageTaskOriginText origin={useTriageTaskDiscussionOrigin(discussion)} />;
}

it.each(['readable', 'ambiguous', 'denied'] as const)('shows saved quote faces using the same linked Discussion read (%s)', async (access) => {
  const instance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const entryRef = testkitEntryRef({ source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: 'personal' });
  const observation = testkitObservation({ sourceInstanceId: instance.instance.sourceInstanceId });
  const row = foldTriageListWindow({ observations: [{ ...observation, entryRef }], lanes: [],
    configuredSourcesStatus: 'complete', activeSourceInstanceIds: [observation.sourceInstanceId],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_000 }).rows[0]!;
  const discussion = { serverId: 'home-a', discussionId: 'thread-1' };
  const notes = '> **Alice**\n>\n> One\n\n> **Bob**\n>\n> Two\n\n> **bob**\n>\n> Three';
  const exact = createTriageSourceV1Fixture().detailInput;
  const launchInput = TriageDetailSurfaceInputV1Schema.parse({ ...exact, instance,
    observation: { ...exact.observation, entryRef }, detailData: { state: 'unstarted', notes } });
  const actions: string[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'saved-discussion-quotes', mountNonce: access },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(context => <AccountFaces>
      <TriageEditTaskScope row={row} instance={instance} disabled={false}
        taskFields={{ discussion }} onApplied={async () => undefined}>
        {({ linkedDiscussion }) => <>
          {linkedDiscussion && <Origin discussion={linkedDiscussion} />}
          <InternalTaskDetail {...context}
            launchInput={withInternalTaskDiscussionQuoteAuthors(launchInput, linkedDiscussion?.read?.quoteAuthorAccounts)} />
        </>}
      </TriageEditTaskScope>
    </AccountFaces>),
    surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: discussion.serverId, accountId: 'alice-id' },
      targetedContributions: targetedTaskSource(INTERNAL_TASK_SOURCE_V1, 'task', 'edit', false, ['discussion']) }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
      ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: ({ action }) => {
      if (typeof action === 'string') actions.push(action);
      if (action === 'discussion.get') {
        if (access === 'denied') throw new Error('Discussion unavailable to this viewer');
        return { discussion: { title: 'Release checklist', capabilities: { postMessages: true }, participantAccounts: [
          { v: 1, accountId: 'alice-id', profile: { name: 'Alice' } },
          { v: 1, accountId: 'bob-id', profile: { name: 'Bob' } },
          ...(access === 'ambiguous' ? [{ v: 1, accountId: 'other-alice', profile: { name: 'Alice' } }] : []),
        ] } };
      }
      throw new Error(`Unexpected action ${action}`);
    } },
  });
  mounted.push(fixture);
  await fixture.findByRole('link', { name: access === 'denied' ? 'A Discussion' : 'Release checklist' });
  await expect(fixture.getByText(access === 'readable' ? 'You' : 'Alice')).resolves.toBeDefined();
  await expect(fixture.getByText(access === 'readable' ? 'Face: alice-id' : 'Face: Alice')).resolves.toBeDefined();
  await expect(fixture.getByText(access === 'denied' ? 'Face: Bob' : 'Face: bob-id')).resolves.toBeDefined();
  await expect(fixture.getByText('Face: bob')).resolves.toBeDefined();
  expect(actions).toEqual(['discussion.get']);
});

type NativeTaskTest = Readonly<{
  entryRef: TriageEntryRefV1;
  instance: typeof jiraInstance;
  opening: Extract<Awaited<ReturnType<typeof getJiraEntry>>, { kind: 'present' }>;
  read: () => ReturnType<typeof getJiraEntry>;
  transition?: (input: unknown) => ReturnType<typeof transitionJiraIssue>;
}>;

function withTaskEditorData(dataClient: PluginUiDataClient | undefined, surface: ReturnType<typeof defineUiSurface>): typeof surface {
  if (dataClient === undefined) return surface;
  return context => React.cloneElement(surface(context) as React.ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient });
}

async function mountEditor(options: Readonly<{ readOnly?: boolean; uncertain?: boolean; truncated?: boolean; readFailed?: boolean;
  fields?: readonly TriageTaskFieldV1[]; values?: TriageTaskFieldsV1; transitions?: NonNullable<TriageTaskCapabilitiesV1['transitions']>;
  nativeLabel?: string; done?: boolean; accountData?: boolean; relationRows?: readonly ReturnType<typeof foldTriageListWindow>['rows'][number][];
  relationRowsLoading?: boolean;
  refuse?: boolean | string; viewerAccountId?: string; assigneeLabel?: string | null;
  peopleDirectory?: (request: HostPeopleDirectoryRequest) => HostPeopleDirectory | null;
  internal?: true;
  recordedAsk?: Readonly<{ by: string; to: string; at: number; accessBefore: 'none' | 'view' }>;
  entryRef?: TriageEntryRefV1;
  dataClient?: PluginUiDataClient;
  jobStory?: true;
  childrenRelations?: Readonly<{ total: number; entries: readonly TriageEntryRefV1[] }>;
  readRelations?: (input: unknown) => Promise<PluginActionResultById['tasks.internal.list']>;
  openRelation?: (selection: TriageEntryRefV1 | null) => void;
  native?: NativeTaskTest;
  labelOutcome?: 'refused' | 'uncertain';
  transitionOffline?: true;
  setUnsavedChanges?: (isDirty: boolean) => void;
  taskFieldChoices?: TriageTaskFieldChoicesV1;
  rereadFails?: boolean;
  holdNotesReread?: Promise<void>;
  recoveryValues?: TriageTaskFieldsV1;
  exposeConflictDismissal?: true;
  writeTask?: (edit: ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>) => Promise<Readonly<{ values: TriageTaskFieldsV1; version: number }>>;
  readPersonDetail?: () => Readonly<{ ask?: Readonly<{ to: string; by: string; at: number }> }>;
  personAction?: (action: string, input: unknown) => Promise<Readonly<{
    value: unknown; values?: TriageTaskFieldsV1; version?: number;
  }>>;
  version?: number;
  snapshotCapabilities?: TriageTaskCapabilitiesV1;
  /** Mount the detail as the PRs & Issues page does: a tabbed source's report story and the action row's ⋯. */
  storyPlacement?: true;
  /** The detail's read is still out: its story has not mounted (the tabs stand over reading lines). */
  reading?: true;
  /** The kind is not a task (a pull request): the source declares no task fields for it. */
  notTask?: true;
  labelColors?: readonly Readonly<{ name: string; colorToken: string }>[] }> = {}) {
  const sourceFixture = createTriageSourceV1Fixture();
  const configuredInstance = options.native?.instance ?? (options.internal ? INTERNAL_TASK_SOURCE_RECORD_V1.value.configured : {
    ...sourceFixture.configuredInstance,
    binding: options.accountData ? { purpose: sourceFixture.descriptor.purpose, source: 'accountData' as const } : sourceFixture.configuredInstance.binding,
  });
  const entryRef = options.native?.entryRef ?? options.entryRef ?? testkitEntryRef(options.internal ? { source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: 'personal' } : {});
  const base = testkitObservation({ sourceInstanceId: configuredInstance.instance.sourceInstanceId });
  const opening = options.native?.opening;
  if (base.outcome.kind !== 'present') throw new Error('Expected a present fixture');
  const observation = { ...base, outcome: { ...base.outcome, ...(opening ? {
    locator: opening.locator, viewer: opening.viewer,
  } : {}), snapshot: { ...(opening?.snapshot ?? base.outcome.snapshot),
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.truncated ? { projectionTruncated: true as const } : {}),
    ...(options.assigneeLabel === undefined ? {} : { assigneeLabel: options.assigneeLabel }),
    ...(options.snapshotCapabilities === undefined ? {} : { taskCapabilities: options.snapshotCapabilities }),
    ...(options.labelColors === undefined ? {} : { labelColors: options.labelColors }),
    ...(options.readRelations === undefined ? {} : { relations: {
      blockedBy: options.values?.blockedBy ?? [],
      ...(options.values?.parent == null ? {} : { parent: options.values.parent }),
      ...(options.childrenRelations === undefined ? {} : { children: options.childrenRelations }),
    } }),
    ...(options.nativeLabel === undefined ? {} : { state: { presentation: 'active' as const, nativeLabel: options.nativeLabel } }),
    ...(options.done === true ? { state: internalTaskStateV1('completed') } : {}) } } };
  const row = foldTriageListWindow({ observations: [{ ...observation, entryRef }], lanes: [],
    configuredSourcesStatus: 'complete', activeSourceInstanceIds: [observation.sourceInstanceId],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_000 }).rows[0]!;
  const targeted = targetedTaskSource(entryRef.source, entryRef.kindId, 'edit', options.readOnly, options.fields, options.transitions,
    undefined, undefined, options.storyPlacement, options.notTask);
  const saved: ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>[] = [];
  const transitioned: unknown[] = [];
  const opened: string[] = [];
  const notifications: string[] = [];
  const colored: Readonly<{ action: string; input: unknown }>[] = [];
  let rereads = 0;
  let reads = 0;
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  let setRelationWindow!: React.Dispatch<React.SetStateAction<Readonly<{ rows: readonly ReturnType<typeof foldTriageListWindow>['rows'][number][]; loading: boolean }>>>;
  const scope = createTriageEphemeralSharedScopeFixture();
  const lanes = Object.freeze([]);
  const initialValues = options.values ?? { title: row.content!.outcome.snapshot.title, body: 'Full body\n\nOriginal Markdown.  \n' };
  let sourceValues = initialValues;
  let sourceVersion = options.version;
  let refresh!: () => Promise<void>;
  let dismissConflict!: () => void;
  let setEditorVisible!: React.Dispatch<React.SetStateAction<boolean>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-edit', mountNonce: `edit-${mounted.length}` },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: withTaskEditorData(options.dataClient, defineUiSurface(() => {
        const [editorVisible, setVisible] = React.useState(true);
        setEditorVisible = setVisible;
        const detail = useTriagePostMutationRow(row, lanes, undefined, undefined, undefined,
          { observeTaskInventory: options.readRelations !== undefined });
        const jobRead = useTriageJob({ entryRef: options.jobStory ? entryRef : null, inventory: detail.taskInventory });
        refresh = detail.completePostMutation;
        dismissConflict = useTriageTaskCommit(detail.completePostMutation, options.exposeConflictDismissal
          ? { entryRef, sourceInstanceId: observation.sourceInstanceId } : undefined).dismissConflict;
        const [relationWindow, setWindow] = React.useState<Readonly<{ rows: readonly ReturnType<typeof foldTriageListWindow>['rows'][number][]; loading: boolean }>>({
          rows: [row, ...(options.relationRows ?? [])],
          loading: options.relationRowsLoading === true,
        });
        setRelationWindow = setWindow;
        if (!editorVisible) return options.native === undefined ? null : <TriageTaskRowStatusControl
          address={{ entryRef, sourceInstanceId: observation.sourceInstanceId, lastKnownLocator: observation.outcome.locator }}
          task={{ category: 'started', statusLabel: 'In progress', relations: null,
            transitions: options.transitions ?? [] }} sourceName="Jira" onApplied={async () => undefined} />;
        const scoped = <TriageEditTaskScope row={detail.row ?? row} instance={configuredInstance} disabled={false}
          {...(options.reading ? { reading: true } : {})}
          taskFields={detail.exactRead?.taskFields} taskVersion={detail.exactRead?.taskVersion} taskFieldChoices={detail.exactRead?.taskFieldChoices} onApplied={async (refreshOptions) => {
            rereads++;
            if (options.rereadFails) throw new Error('Refresh unavailable');
            await detail.completePostMutation(refreshOptions);
          }}
          {...(options.recordedAsk === undefined ? {} : { reportDetail: { ask: options.recordedAsk } })}
          taskInventory={options.readRelations === undefined ? undefined : detail.taskInventory}
          relationRows={relationWindow.rows}
          {...(relationWindow.loading ? { relationRowsLoading: true } : {})}>
          {(task) => options.storyPlacement ? <>
            {task.controls}
            <TriageEntryActionControls target={{ kind: 'entry', sectionId: 'open', entryRef,
              sourceInstanceId: observation.sourceInstanceId }} actions={[]} workflowSubject="issue" viewerIsAuthor={false}
              reviewPreparation="unsupported" leading={(verbs) => task.lead?.(verbs) ?? verbs} onAction={() => undefined} />
            {options.reading ? null : <TriageDetailStory kind="report"><Text value="The checkout stays disabled." /></TriageDetailStory>}
          </> : <>{task.lead?.()}{task.controls}<TaskStoryPage task={task}
            {...(options.jobStory ? { entryRef, sourceInstanceId: observation.sourceInstanceId, jobRead } : {})}
            notes={typeof detail.exactRead?.taskFields?.body === 'string' ? <Text value={detail.exactRead.taskFields.body} /> : null}
            renderAgentStep={() => null} /></>}
        </TriageEditTaskScope>;
        return options.storyPlacement
          ? <TriageTaskControlsPlacementContext.Provider value="story">{scoped}</TriageTaskControlsPlacementContext.Provider>
          : scoped;
      })),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targeted,
        ...(options.viewerAccountId === undefined ? {} : { accountScope: { serverId: 'fixture-home', accountId: options.viewerAccountId } }) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: scope,
        ...(options.peopleDirectory === undefined ? {} : { peopleDirectory: options.peopleDirectory }) }),
      // Host Action transport is the genuine boundary; field drafts and capability decisions stay real.
      handlers: { openExternalLink: async ({ url }) => { opened.push(url); }, presentActionFailure: presentTestHomeFailure,
        openSurface: ({ subPath }) => { options.openRelation?.(parseTriageRouteSubPathV1(subPath).selection ?? null); },
        ...(options.setUnsavedChanges === undefined ? {} : {
          setUnsavedChanges: ({ isDirty }) => options.setUnsavedChanges?.(isDirty),
        }),
        notify: async ({ message }) => { notifications.push(message); }, executeAction: async ({ action, input }) => {
        if (typeof action === 'string') {
          if ((action === 'tasks.internal.share' || action === 'tasks.internal.edit') && options.personAction) {
            const answer = await options.personAction(action, input);
            if (answer.values !== undefined) sourceValues = { ...sourceValues, ...answer.values };
            if (answer.version !== undefined) sourceVersion = answer.version;
            return answer.value;
          }
          if (action === 'tasks.internal.list' && options.readRelations) return options.readRelations(input);
          if (action === 'tasks/check-write-v1') return checkTriageTaskWrite(scope, entryRef, fixture.context.hostApi,
            new AbortController().signal).then(resolved => ({ status: resolved ? 'applied' : 'unavailable' }));
          if (action === 'entries/reobserve-v1') {
            reads++;
            if (reads > 1 && options.holdNotesReread !== undefined) await options.holdNotesReread;
            if (options.readFailed) throw new Error('Source unavailable');
            const { entryRef: _entryRef, ...projected } = observation;
            if (options.native) {
              const current = await options.native.read();
              if (current.kind !== 'present') return { kind: 'unavailable' };
              return { kind: 'observed', entryRef, observation: toTriageWireObservation({ ...projected,
                outcome: { ...projected.outcome, snapshot: current.snapshot, locator: current.locator, viewer: current.viewer } }),
                taskFields: current.taskFields };
            }
            return { kind: 'observed', entryRef, observation: toTriageWireObservation({ ...projected,
              outcome: { ...projected.outcome, snapshot: { ...projected.outcome.snapshot,
                ...(sourceVersion === undefined ? {} : { version: sourceVersion }) } } }),
              taskFields: reads > 1 ? options.recoveryValues ?? sourceValues : sourceValues,
              ...(options.readPersonDetail === undefined ? {} : { detailData: options.readPersonDetail() }),
              ...((input as { includeTaskFieldChoices?: true }).includeTaskFieldChoices === true && options.taskFieldChoices !== undefined
                ? { taskFieldChoices: options.taskFieldChoices } : {}) };
          }
          if (action === 'tasks.internal.labels.setColor' || action === 'tasks.internal.labels.clearColor') {
            colored.push({ action, input });
            if (options.labelOutcome) return { status: options.labelOutcome, reason: 'task_conflict' };
            return { status: 'applied', scope: (input as { scope: unknown }).scope, labelCatalog: [] };
          }
          if (action === 'tasks/transition-v1') {
            transitioned.push(input);
            if (options.native?.transition !== undefined) return options.native.transition(input);
            if (options.transitionOffline) return FAILED_HOME_TRANSITION;
          }
          else {
            expect(action).toBe('tasks/edit-v1');
            const edit = TriageEditTaskActionInputV1Schema.parse(input);
            saved.push(edit);
            if (edit.expectedVersion !== undefined && edit.expectedVersion !== sourceVersion) {
              return { kind: 'refused', reason: 'task_version_conflict' };
            }
            if (options.writeTask) {
              const updated = await options.writeTask(edit);
              sourceValues = updated.values;
              sourceVersion = updated.version;
            } else if (sourceVersion !== undefined) {
              sourceValues = { ...sourceValues, ...edit.fields };
              sourceVersion++;
            }
          }
          if (options.refuse) return { kind: 'refused',
            reason: typeof options.refuse === 'string' ? options.refuse : 'unsupportedField' };
          return options.uncertain ? { kind: 'uncertain' } : { kind: 'applied', observation: {
            ...sourceFixture.getResult, kind: 'present', localRef: { kindId: entryRef.kindId, collisionScope: entryRef.collisionScope, entryId: entryRef.entryId },
            locator: row.content!.outcome.locator, snapshot: row.content!.outcome.snapshot,
            viewer: { involvement: [] },
          } };
        }
        throw new Error(`Task fields must consume the opening read, received ${action.localId}`);
      } },
    });
  });
  mounted.push(fixture);
  const settleRelationRows = async (rows: readonly ReturnType<typeof foldTriageListWindow>['rows'][number][], loading = false) => {
    await act(async () => { setRelationWindow({ rows: [row, ...rows], loading }); });
  };
  return { fixture, saved, transitioned, colored, opened, notifications, sourceUrl: observation.outcome.locator.webUrl,
    rereads: () => rereads, reads: () => reads, entryRef, settleRelationRows, sourceValues: () => sourceValues,
    dismissConflict: () => act(async () => { dismissConflict(); }),
    showRow: () => act(async () => { setEditorVisible(false); }),
    async reopen() {
      await act(async () => { setEditorVisible(false); });
      await act(async () => { setEditorVisible(true); });
    },
    async changeNotesOnOtherDevice(body: string, refreshDetail = true) {
      sourceValues = { ...sourceValues, body };
      sourceVersion = (sourceVersion ?? 0) + 1;
      if (refreshDetail) await act(async () => { await refresh(); });
    } };
}

// N17 stays true with delta check 29: a tabbed story's properties are its action row's pills, from first paint and
// while the detail still reads, never a block inserted above the tabs when the read lands.
it('keeps a tabbed story\'s properties on its action row while the detail still reads, so the tabs never move (N17)', async () => {
  const properties = () => [...document.querySelectorAll<HTMLElement>(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}"]`)];
  const reading = await mountEditor({ fields: ['assigneeIds'], values: { assigneeIds: ['ada'] }, storyPlacement: true, reading: true });
  await vi.waitFor(() => expect(reading.reads()).toBeGreaterThan(0));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(properties()).toHaveLength(1);
  // On the row with the verbs (they end the pills' first line), not above the story.
  const verbs = document.querySelector('[data-testid="triage-action-row-verbs"]');
  expect(verbs !== null && properties()[0]!.contains(verbs)).toBe(true);
});

it.each([
  { chosen: 'someone else', row: 'Grace', applied: true },
  { chosen: 'nobody', row: 'Unassigned', applied: true },
  { chosen: 'someone else, which the Home refuses', row: 'Grace', applied: false },
])('ends the earlier recorded offer after choosing $chosen, and names access kept', async ({ row, applied }) => {
  const calls: unknown[] = [];
  const kept = 'Sam can still open it.';
  const scope = { serverId: 'fixture-home', accountId: 'viewer-account' };
  const recordedAsk = { by: scope.accountId, to: 'sam-account', at: 1, accessBefore: 'view' as const };
  const { fixture } = await mountEditor({ internal: true, viewerAccountId: scope.accountId,
    fields: ['assigneeIds'], values: { assigneeIds: ['sam-account'] }, version: 1, recordedAsk,
    writeTask: async edit => {
      calls.push('edit');
      return { values: edit.fields, version: 2 };
    },
    personAction: async action => {
      calls.push(action);
      if (!applied) return { value: { status: 'refused', reason: 'task_share_required' } };
      return { value: { status: 'applied', scope, todo: { id: '17', title: 'The Task', state: 'unstarted', done: false,
        createdAt: 1, updatedAt: 2, version: 2, owner: 'grace-account', ask: { to: 'grace-account', by: scope.accountId, at: 2 } } },
      values: { assigneeIds: ['grace-account'] }, version: 2 };
    },
    peopleDirectory: () => ({ status: 'ready' as const, retry: () => undefined, people: [
      { accountId: 'sam-account', name: 'Sam' }, { accountId: 'grace-account', name: 'Grace' },
    ], async endTaskOfferAccess(record: { accountId: string; accessBefore: 'none' | 'view' }) {
      calls.push(record);
      return kept;
    } }),
  });
  const press = async (role: 'button' | 'menuitemradio' | 'menuitem', name: string) =>
    act(async () => { await fixture.press(await fixture.getByRole(role, { name })); });
  await press('button', 'Assignees, Sam');
  await press(row === 'Unassigned' ? 'menuitem' : 'menuitemradio', row);
  const change = row === 'Unassigned' ? 'edit' : 'tasks.internal.edit';
  const warning = () => document.querySelector('[data-testid="triage-task-access-refused"]')?.textContent;
  if (applied) {
    await vi.waitFor(() => expect(warning()).toBe(kept));
    expect(calls).toEqual([change, { accountId: 'sam-account', accessBefore: 'view' }]);
  } else {
    await vi.waitFor(() => expect(document.body.textContent).toContain("Grace wasn't put on this task."));
    expect(calls).toEqual([change]);
    expect(warning()).toBeUndefined();
  }
});

it.each([
  { name: 'a person who can’t open an unassigned Task', old: undefined, grants: false, allowed: false },
  { name: 'a person who can’t open a Task already given to Grace', old: 'grace-account', grants: false, allowed: false },
  { name: 'a Home refusal to share', old: 'grace-account', grants: true, allowed: false },
  ...(['pick again', 'dismiss', 'cancel title edit'] as const).map(conflict => ({
    name: `a grant followed by a Home version conflict, then ${conflict}`, old: 'grace-account', grants: true, allowed: false, conflict,
  })),
  { name: 'a successful grant to an account that still cannot open it', old: 'grace-account', grants: true, allowed: false, granted: true },
  { name: 'a grant followed by one assignment', old: undefined, grants: true, allowed: true },
  { name: 'one assignment with existing access', old: 'grace-account', grants: false, allowed: true },
])('gives an existing Task to $name', async ({ old, grants, allowed, ...scenario }) => {
  const calls: string[] = [];
  const scope = { serverId: 'fixture-home', accountId: 'viewer-account' };
  const address = { taskId: '17', ownerAccountId: scope.accountId };
  const locked = 'Can’t open it: uses Home-managed storage';
  const label = grants ? 'Gets the Task, with “Can edit”' : allowed ? undefined : locked;
  const retryStarted = Promise.withResolvers<void>();
  const finishRetry = Promise.withResolvers<void>();
  let owner = old;
  let ask = old;
  let version = 1;
  const todo = () => ({ id: '17', title: 'The Task', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version,
    ...(owner === undefined ? {} : { owner }), ...(ask === undefined ? {} : { ask: { to: ask, by: scope.accountId, at: 2 } }) });
  const { fixture, sourceValues, saved, dismissConflict } = await mountEditor({ internal: true, viewerAccountId: scope.accountId,
    fields: ['assigneeIds', 'title'], values: { title: 'The Task', assigneeIds: old ? [old] : [] }, version,
    ...('conflict' in scenario && scenario.conflict === 'dismiss' ? { exposeConflictDismissal: true } : {}),
    // Home applies an ordinary owner edit even when the recipient cannot receive an Ask.
    writeTask: async edit => {
      calls.push('ordinary edit');
      if ('conflict' in scenario) {
        retryStarted.resolve();
        await finishRetry.promise;
      }
      owner = edit.fields.assigneeIds?.[0];
      if (allowed) ask = owner;
      return { values: edit.fields, version: ++version };
    },
    personAction: async (action, input) => {
      calls.push(action);
      if (action === 'tasks.internal.share') {
        expect(input).toEqual({ scope, ...address, principal: { kind: 'account', accountId: 'mira-account' }, accessLevel: 'edit' });
        if (!allowed && !('granted' in scenario) && !('conflict' in scenario)) return { value: { status: 'refused', reason: 'task_access_forbidden' } };
        return { value: { status: 'applied', scope, todo: todo() } };
      }
      expect(InternalTaskEditInputSchema.parse(input)).toMatchObject({
        ...address, expectedVersion: version, fields: { owner: 'mira-account' }, ask: { ask: 'mira-account' },
      });
      // A separate edit lands after Home returned the post-share task. The plain share did not change its version.
      if ('conflict' in scenario) version++;
      if (InternalTaskEditInputSchema.parse(input).expectedVersion !== version) {
        return { value: { status: 'refused', reason: 'task_version_conflict' }, version };
      }
      if (!allowed) return { value: { status: 'refused', reason: 'task_share_required' } };
      owner = 'mira-account';
      ask = owner;
      version++;
      return { value: { status: 'applied', scope, todo: todo() }, values: { assigneeIds: [owner] }, version };
    },
    peopleDirectory: () => ({ status: 'ready', retry: () => undefined, people: [
      { accountId: 'grace-account', name: 'Grace' },
      { accountId: 'mira-account', name: 'Mira', ...(label === undefined ? {} : { note: label }), ...(grants ? { gainsAccess: true } : {}) },
    ], async readTaskAccessNote() { return !allowed && (!grants || 'granted' in scenario) ? locked : undefined; },
      async giveTask() { calls.push('offer access'); return null; } }),
  });
  const press = async (role: 'button' | 'menuitemradio' | 'menuitem', name: string) =>
    act(async () => { await fixture.press(await fixture.getByRole(role, { name })); });
  await press('button', old ? 'Assignees, Grace' : 'Assignees, Unassigned');
  await press('menuitemradio', label === undefined ? 'Mira' : `Mira · ${label}`);
  await vi.waitFor(() => expect(owner).toBe(allowed ? 'mira-account' : old));
  expect(ask).toBe(allowed ? 'mira-account' : old);
  expect(sourceValues().assigneeIds).toEqual(allowed ? ['mira-account'] : old ? [old] : []);
  expect(calls).toEqual([...(grants ? ['tasks.internal.share'] : []), 'tasks.internal.edit']);
  const grantedHeadline = "Mira can now edit this task, but isn't on it yet.";
  const refusedHeadline = "Mira wasn't put on this task.";
  const newTaskHeadline = 'The task is saved, but Mira';
  if ('conflict' in scenario) {
    await vi.waitFor(() => expect(document.body.textContent).toContain('This task changed while you were editing.'));
    expect.soft(document.body.textContent).toContain(grantedHeadline);
    if (scenario.conflict === 'pick again') {
      await press('button', 'Check again');
      await press('button', 'Assignees, Grace');
      await press('menuitem', 'Unassigned');
      await retryStarted.promise;
      try {
        expect(document.body.textContent).not.toContain(grantedHeadline);
        expect(document.body.textContent).not.toContain(newTaskHeadline);
      } finally {
        await act(async () => { finishRetry.resolve(); });
      }
      await vi.waitFor(() => expect(sourceValues().assigneeIds).toEqual([]));
    } else {
      if (scenario.conflict === 'dismiss') await dismissConflict();
      else {
        await press('button', 'Edit title');
        await press('button', 'Cancel');
      }
      expect(document.body.textContent).not.toContain(grantedHeadline);
      expect(document.body.textContent).not.toContain(newTaskHeadline);
      expect(document.body.textContent).not.toContain('This task changed while you were editing.');
    }
  } else if (!allowed) {
    await vi.waitFor(() => expect(document.body.textContent).toContain('granted' in scenario ? grantedHeadline : refusedHeadline));
    expect(document.body.textContent).not.toContain(newTaskHeadline);
    if (!grants || 'granted' in scenario) {
      await vi.waitFor(() => expect(document.body.textContent).toContain(locked));
    } else {
      await vi.waitFor(() => expect(document.body.textContent).toContain(HOME_SHARE_FORBIDDEN));
    }
  } else {
    await vi.waitFor(async () => expect((await fixture.getByRole('button', { name: 'Assignees, Mira' })).state?.disabled).not.toBe(true));
    await press('button', 'Assignees, Mira');
    await press('menuitem', 'Unassigned');
    await vi.waitFor(() => expect(saved.map(edit => edit.fields)).toEqual([{ assigneeIds: [] }]));
  }
});

it.each([
  { name: 'access offered', offer: true, warning: null },
  { name: 'access refused', offer: true, warning: 'Only the owner can share this Task.' },
  { name: 'no access offer', offer: false, warning: null },
])('presses the current Responsible in the picker: $name', async ({ offer, warning }) => {
  const given: string[] = [];
  const note = 'Gets the Task, with “Can edit”';
  const { fixture, saved } = await mountEditor({ internal: true, viewerAccountId: 'viewer-account',
    fields: ['assigneeIds'], values: { assigneeIds: ['sam-account'] }, version: 1,
    peopleDirectory: () => ({ status: 'ready', retry: () => undefined, people: [
      { accountId: 'sam-account', name: 'Sam', ...(offer ? { gainsAccess: true as const, note } : {}) },
    ], async giveTask(accountId) { given.push(accountId); return warning; } }),
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Sam' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: offer ? `Sam · ${note}` : 'Sam' })); });
  expect(saved).toEqual([]);
  expect(given).toEqual(offer ? ['sam-account'] : []);
  const banners = [...document.querySelectorAll('[data-testid="triage-task-access-refused"]')];
  expect(banners.map(banner => banner.textContent)).toEqual(warning === null ? [] : [warning]);
});

it('holds another assignment while the grant is pending and reads the exact Ask after a lost edit answer', async () => {
  const grantStarted = Promise.withResolvers<void>();
  const finishGrant = Promise.withResolvers<void>();
  const scope = { serverId: 'fixture-home', accountId: 'viewer-account' };
  const actions: string[] = [];
  let ask: { to: string; by: string; at: number } | undefined;
  const { fixture, saved } = await mountEditor({ internal: true, viewerAccountId: scope.accountId,
    fields: ['assigneeIds'], values: { assigneeIds: [] }, version: 1,
    readPersonDetail: () => { actions.push('read'); return ask === undefined ? {} : { ask }; },
    peopleDirectory: () => ({ status: 'ready', retry: () => undefined, people: [
      { accountId: 'grace-account', name: 'Grace', gainsAccess: true },
      { accountId: 'lee-account', name: 'Lee', gainsAccess: true },
    ] }),
    personAction: async (action, input) => {
      actions.push(action);
      if (action === 'tasks.internal.share') {
        grantStarted.resolve();
        await finishGrant.promise;
        return { value: { status: 'applied', scope, todo: { id: '17', title: 'The Task', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1 } } };
      }
      const edit = InternalTaskEditInputSchema.parse(input);
      expect(edit).toMatchObject({ fields: { owner: 'grace-account' }, ask: { ask: 'grace-account' }, expectedVersion: 1 });
      ask = { to: 'grace-account', by: scope.accountId, at: 2 };
      return { value: { status: 'uncertain', reason: 'server_unreachable' }, values: { assigneeIds: ['grace-account'] }, version: 2 };
    },
  });
  const press = async (role: 'button' | 'menuitemradio', name: string) =>
    act(async () => { await fixture.press(await fixture.getByRole(role, { name })); });
  await press('button', 'Assignees, Unassigned');
  const lee = await fixture.getByRole('menuitemradio', { name: 'Lee' });
  await press('menuitemradio', 'Grace');
  await grantStarted.promise;
  try {
    await act(async () => { await expect(fixture.press(lee)).rejects.toMatchObject({ code: 'stale_surface' }); });
    expect(actions.filter(action => action !== 'read')).toEqual(['tasks.internal.share']);
  } finally {
    await act(async () => { finishGrant.resolve(); });
  }
  await vi.waitFor(async () => expect(await fixture.getByRole('button', { name: 'Check again' })).toBeDefined());
  expect(document.body.textContent).toContain('Grace can now edit this task.');
  expect(document.body.textContent).not.toContain("isn't on it yet");
  const before = actions.length;
  await press('button', 'Check again');
  expect(actions.slice(before)).toEqual(expect.arrayContaining(['read']));
  expect(actions.filter(action => action !== 'read')).toEqual(['tasks.internal.share', 'tasks.internal.edit']);
  expect(saved).toEqual([]);
  await vi.waitFor(async () => expect(await fixture.queryByRole('button', { name: 'Check again' })).toBeUndefined());
});

it('keeps the existing assignment while Home holds approval to clear it', async () => {
  const started = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  const { fixture, saved, sourceValues } = await mountEditor({ internal: true, viewerAccountId: 'viewer-account',
    fields: ['assigneeIds'], values: { assigneeIds: ['grace-account'] }, version: 1,
    peopleDirectory: () => ({ status: 'ready', retry: () => undefined, people: [
      { accountId: 'grace-account', name: 'Grace' },
    ] }),
    writeTask: async edit => {
      started.resolve();
      await approved.promise;
      return { values: edit.fields, version: 2 };
    },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Grace' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'Unassigned' })); });
  await started.promise;
  try {
    expect(sourceValues().assigneeIds).toEqual(['grace-account']);
    expect(saved.map(edit => edit.fields)).toEqual([{ assigneeIds: [] }]);
  } finally {
    await act(async () => { approved.resolve(); });
  }
  await vi.waitFor(async () => expect(await fixture.getByRole('button', { name: 'Assignees, Unassigned' })).toBeDefined());
  expect(sourceValues().assigneeIds).toEqual([]);
  expect(saved).toHaveLength(1);
});

it('treats a source assignee with an Account-shaped id as an external assignee', async () => {
  const given: string[] = [];
  const { fixture, saved } = await mountEditor({ fields: ['assigneeIds'], values: { assigneeIds: [] },
    snapshotCapabilities: { editFields: ['assigneeIds'], fieldChoices: true },
    taskFieldChoices: { assigneeIds: [{ id: 'grace-account', label: 'Grace' }] },
    peopleDirectory: () => ({ status: 'ready', retry: () => undefined,
      people: [{ accountId: 'grace-account', name: 'Grace', gainsAccess: true }],
      async giveTask(accountId) { given.push(accountId); return null; } }),
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, Unassigned' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemcheckbox', { name: 'Grace' })); });
  expect(saved.map(write => write.fields)).toEqual([{ assigneeIds: ['grace-account'] }]);
  expect(given).toEqual([]);
});

it('picks assignees from the source directory once the source declares one, committing the chosen set', async () => {
  const { fixture, saved } = await mountEditor({ fields: ['assigneeIds'], values: { assigneeIds: ['ada'] },
    snapshotCapabilities: { editFields: ['assigneeIds'], fieldChoices: true },
    taskFieldChoices: { assigneeIds: [{ id: 'ada', label: 'ada' }, { id: 'grace', label: 'grace' }] } });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, ada' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemcheckbox', { name: 'grace' })); });
  expect(saved.map(write => write.fields)).toEqual([{ assigneeIds: ['ada', 'grace'] }]);
});

it('never types assignees and reads once when the source declares no directory, keeping the current one removable', async () => {
  const { fixture, reads, saved } = await mountEditor({ fields: ['assigneeIds'], values: { assigneeIds: ['ada'] } });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Assignees, ada' })); });
  expect(reads()).toBe(1);
  expect(document.querySelector('[placeholder="Separate names with commas"]')).toBeNull();
  await expect(fixture.getByRole('menuitem', { name: 'This source\u2019s people can\u2019t be listed here' })).resolves.toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemcheckbox', { name: 'ada' })); });
  expect(saved.map(write => write.fields)).toEqual([{ assigneeIds: [] }]);
});

it('names the viewing Account in Assignees through the Account display owner and preserves native edit ids', async () => {
  const accountId = '5e3a0581-0000-4000-8000-000000000001';
  const { fixture, saved, reads } = await mountEditor({ accountData: true, viewerAccountId: accountId,
    fields: ['assigneeIds'], values: { assigneeIds: [accountId, 'octocat'] } });
  const assignees = await fixture.getByRole('button', { name: 'Assignees, You, octocat' });
  expect(document.querySelector('[data-testid="triage-task-properties.assigneeIds.value"]')?.textContent).not.toContain(accountId);
  expect(reads()).toBe(1);
  await act(async () => { await fixture.press(assignees); });
  expect(document.querySelector('[placeholder="Separate names with commas"]')).toBeNull();
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemcheckbox', { name: 'octocat' })); });
  expect(saved.map(write => write.fields)).toEqual([{ assigneeIds: [accountId] }]);
});

it('keeps names of multiple existing assignees visible while a new search loads', async () => {
  const requests: HostPeopleDirectoryRequest[] = [];
  let finishSearch!: React.Dispatch<React.SetStateAction<boolean>>;
  const { fixture } = await mountEditor({
    internal: true, viewerAccountId: 'viewer-account', fields: ['assigneeIds'],
    values: { assigneeIds: ['bob-account', 'grace-account'] },
    peopleDirectory: (request) => {
      requests.push(request);
      const [settled, setSettled] = React.useState(false);
      finishSearch = setSettled;
      return {
        status: !request.enabled ? 'idle' : request.query && !settled ? 'loading' : 'ready',
        retry: () => undefined,
        searchable: true,
        people: !request.enabled ? [] : request.query
          ? (settled ? [{ accountId: 'ann-account', name: 'Ann Lee' }] : [])
          : [{ accountId: 'bob-account', name: 'Bob Jones' }, { accountId: 'grace-account', name: 'Grace Hopper' }],
      };
    },
  });
  const unopened = await fixture.getByRole('button', { name: 'Assignees, Bob Jones, Grace Hopper' });
  expect(requests.at(-1)).toMatchObject({ enabled: true });
  await act(async () => { await fixture.press(unopened); });
  await typeAssigneeQuery('ann');
  await expect(fixture.queryByRole('menuitemradio', { name: 'Ann Lee' })).resolves.toBeUndefined();
  await expect(fixture.queryByRole('button', { name: 'Assignees, Bob Jones, Grace Hopper' })).resolves.toBeDefined();
  await act(async () => { finishSearch(true); });
  await expect(fixture.getByRole('menuitemradio', { name: 'Ann Lee' })).resolves.toBeDefined();
  await expect(fixture.getByRole('button', { name: 'Assignees, Bob Jones, Grace Hopper' })).resolves.toBeDefined();
});

it.each(['Mara', null])('uses the shared task assignee display without exposing its Account id (name: %s)', async assigneeLabel => {
  const ownerId = '5e3a0581-0000-4000-8000-000000000001';
  const { reads } = await mountEditor({ accountData: true, viewerAccountId: 'recipient', assigneeLabel,
    fields: ['assigneeIds'], values: { assigneeIds: [ownerId] } });
  const property = document.querySelector('[data-testid="triage-task-properties.assigneeIds.value"]');
  expect(property).not.toBeNull();
  expect(property?.textContent).not.toContain(ownerId);
  if (assigneeLabel !== null) expect(property?.textContent).toContain(assigneeLabel);
  expect(reads()).toBe(1);
});

it('shows the projected owner to a view-only recipient without an editor or an additional read', async () => {
  const { reads, saved } = await mountEditor({ accountData: true, viewerAccountId: 'recipient', assigneeLabel: 'Mara',
    fields: ['assigneeIds'], snapshotCapabilities: { editFields: [], transitions: [] } });
  const property = document.querySelector('[data-testid="triage-task-properties.assigneeIds.value"]');
  expect(property).not.toBeNull();
  expect(property?.textContent).toContain('Mara');
  expect(property?.getAttribute('role')).not.toBe('button');
  expect(property?.querySelector('button, [role="button"], input')).toBeNull();
  expect(reads()).toBe(1);
  expect(saved).toEqual([]);
});

it('protects unsaved task title and notes until Cancel', async () => {
  let shouldWarn = false;
  const { fixture, saved } = await mountEditor({ internal: true, fields: ['title', 'body'],
    values: { title: 'SAVE29 Part 2 Task', body: '' },
    setUnsavedChanges: (isDirty) => { shouldWarn = isDirty; } });
  const press = async (name: string) => {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
  };
  await press('Edit title and notes');
  expect(shouldWarn).toBe(false);
  const title = document.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'task-online-reload-title');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(shouldWarn).toBe(true);

  const notes = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'SAVE29 Part 2 Task');
    title.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'task-online-reload-notes');
    notes.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(shouldWarn).toBe(true);
  expect(saved).toEqual([]);
  await press('Cancel');
  expect(shouldWarn).toBe(false);
});

it('keeps typing local, commits one edit, and does not replay an uncertain edit', async () => {
  const { fixture, saved, rereads } = await mountEditor({ uncertain: true });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Title"]');
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Fix reconnect handling');
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(saved).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); });
  expect(saved).toHaveLength(1);
  expect(saved[0]?.fields).toEqual({ title: 'Fix reconnect handling' });
  expect(rereads()).toBe(1);
  expect(await fixture.getByRole('button', { name: `Open in ${createTriageSourceV1Fixture().descriptor.displayName}` })).toBeDefined();
  await act(async () => { await expect(fixture.press(await fixture.getByRole('button', { name: 'Save changes' }))).rejects.toMatchObject({ code: 'stale_surface' }); });
  expect(saved).toHaveLength(1);
});

it('names the source and attempted move target in recovery and opens only its known locator', async () => {
  const transitions = [
    { id: 'review', label: 'Review queue', state: { presentation: 'active', nativeLabel: 'Review queue' } },
  ] satisfies NonNullable<TriageTaskCapabilitiesV1['transitions']>;
  const { fixture, transitioned, opened, notifications, sourceUrl } = await mountEditor({ uncertain: true, transitions });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Open' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Review queue' })); });
  expect(transitioned).toHaveLength(1);
  expect(document.body.textContent).toContain('Review queue');
  const sourceName = createTriageSourceV1Fixture().descriptor.displayName;
  expect(notifications).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: `Open in ${sourceName}` })); });
  expect(opened).toEqual([sourceUrl]);
});

it('does not call a status confirmed when a check finds the Task where it was', async () => {
  const { fixture, transitioned } = await mountEditor({ uncertain: true, transitions: [
    { id: 'review', label: 'Review queue', state: { presentation: 'active', nativeLabel: 'Review queue' } },
  ] });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Open' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Review queue' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Check again' })); });
  await vi.waitFor(async () => expect((await fixture.getByRole('button', { name: 'Change status, Open' })).state?.disabled).toBeFalsy());
  expect(document.body.textContent).toContain('may have moved this task to Review queue');
  expect(document.body.textContent).not.toContain('The status is confirmed.');
  expect(transitioned).toHaveLength(1);
});

it('rebases a deliberate title and due-date edit on fresh values while retaining the unknown-write notice', async () => {
  const { fixture, saved } = await mountEditor({ uncertain: true, fields: ['title', 'body', 'dueDate'],
    values: { title: 'Original title', body: 'Original notes', dueDate: null },
    recoveryValues: { title: 'Peer title', body: 'Peer notes', dueDate: null } });
  const changeTitle = async (title: string) => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, title);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); });
  };
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  await changeTitle('Lost intent');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Check again' })); });
  expect(saved).toHaveLength(1);
  expect(document.body.textContent).toContain(`${createTriageSourceV1Fixture().descriptor.displayName} may have saved`);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  expect(document.querySelector<HTMLInputElement>('input[aria-label="Title"]')!.value).toBe('Peer title');
  await changeTitle('New title');
  expect(saved.at(-1)?.fields).toEqual({ title: 'New title' });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Check again' })); });
  await typeAndSave(fixture, 'Due date, None', '2026-11-03');
  expect(saved.map(write => write.fields)).toEqual([{ title: 'Lost intent' }, { title: 'New title' }, { dueDate: '2026-11-03' }]);
});

it('offers no Edit task when the admitted source has no edit role', async () => {
  const { fixture, saved } = await mountEditor({ readOnly: true });
  // A control that can never succeed is not drawn (a greyed "Edit task" on every read-only source's entry).
  await expect(fixture.queryByRole('button', { name: 'Edit title and notes' })).resolves.toBeUndefined();
  expect(document.querySelector('input[aria-label="Title"]')).toBeNull();
  expect(saved).toEqual([]);
});

it.each([true, false])('refuses an editor when the admitted source cannot supply its current fields (Machine pending: %s)', async (pending) => {
  const { fixture, saved } = await mountEditor({ readFailed: true });
  const source = createTriageSourceV1Fixture();
  const entry = testkitEntryRef();
  await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({
    targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, entry.kindId, 'edit'),
    machineConnectionPending: pending, machineExecutionReady: false,
  })); });
  await expect(fixture.queryByRole('button', { name: 'Edit title and notes' })).resolves.toBeUndefined();
  expect(document.querySelector('[aria-label="Notes"]')).toBeNull();
  expect(saved).toEqual([]);
});

it('edits an Account task while no Machine is reachable', async () => {
  const { fixture, saved, rereads } = await mountEditor({ accountData: true });
  const source = createTriageSourceV1Fixture();
  const entry = testkitEntryRef();
  await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({
    targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, entry.kindId, 'edit'),
    machineConnectionPending: true, machineExecutionReady: false,
  })); });
  expect((await fixture.getByRole('button', { name: 'Edit title and notes' })).state?.disabled).not.toBe(true);
  expect(saved).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]');
  expect(input?.value).toContain('Original Markdown.');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Account notes');
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); });
  expect(saved.map(input => input.fields)).toEqual([{ body: 'Account notes' }]);
  expect(rereads()).toBe(1);
});

it.each(['title', 'body'] as const)('protects a stale %s draft after another device saves notes', async (field) => {
  const { fixture, saved, sourceValues, changeNotesOnOtherDevice } = await mountEditor({ version: 0,
    values: { title: 'Original title', body: 'Original notes' } });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  const selector = field === 'title' ? 'input[aria-label="Title"]' : 'textarea[aria-label="Notes"]';
  const edit = () => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const draft = field === 'title' ? 'Phone title' : 'Phone notes';
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(edit()), 'value')!.set!.call(edit(), draft);
    edit().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await changeNotesOnOtherDevice('Laptop notes');
  const save = async () => { await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); }); };
  await save();
  expect(saved.map(({ expectedVersion, fields }) => ({ expectedVersion, fields })))
    .toEqual([{ expectedVersion: 0, fields: { [field]: draft } }]);
  expect(sourceValues()).toEqual({ title: 'Original title', body: 'Laptop notes' });
  expect(edit().value).toBe(draft);
  expect(document.body.textContent).toContain('This task changed while you were editing');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Check again' })); });
  expect(saved).toHaveLength(1);
  expect(edit().value).toBe(draft);
  if (field === 'title') expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')?.value).toBe('Laptop notes');
  else expect(document.body.textContent).toContain('Laptop notes');
  await save();
  expect(saved.at(-1)).toMatchObject({ expectedVersion: 1, fields: { [field]: draft } });
  expect(sourceValues()).toEqual({ title: 'Original title', body: 'Laptop notes', [field]: draft });
});

it.each([false, true])('cancels a conflicting notes draft and shows stored notes (checked again: %s)', async (check) => {
  const { fixture, changeNotesOnOtherDevice } = await mountEditor({ version: 0,
    values: { title: 'Original title', body: 'Original notes' } });
  const press = async (name: string) => {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
  };
  await press('Edit title and notes');
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Phone draft');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await changeNotesOnOtherDevice('Laptop notes', false);
  await press('Save changes');
  expect(document.body.textContent).toContain('This task changed while you were editing');
  expect.soft(document.body.textContent).not.toContain('Request failed.');
  expect.soft(await fixture.queryByRole('button', { name: 'Details' })).toBeUndefined();
  expect(await fixture.queryByRole('button', { name: 'Open in Example forge' })).toBeUndefined();
  if (check) {
    await press('Check again');
    expect(input.value).toBe('Phone draft');
    expect(document.body.textContent).toContain('Laptop notes');
    await changeNotesOnOtherDevice('Newer laptop notes', false);
  }
  await press('Cancel');
  expect(document.querySelector('textarea[aria-label="Notes"]')).toBeNull();
  expect.soft(document.body.textContent).toContain(check ? 'Newer laptop notes' : 'Laptop notes');
  expect.soft(document.body.textContent).not.toContain('This task changed while you were editing');
});

it('edits the full body independently of truncated display facts and sends only the changed field', async () => {
  const { fixture, saved } = await mountEditor({ truncated: true });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]');
  expect(input?.value).toBe('Full body\n\nOriginal Markdown.  \n');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Updated body\n\nKeep whitespace.  \n');
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(saved).toEqual([]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); });
  expect(saved[0]?.fields).toEqual({ body: 'Updated body\n\nKeep whitespace.  \n' });
  expect(saved[0]).not.toHaveProperty('expectedVersion');
});

it.each([[false], [true]])('adds how a Task is tested from the ⋯, shows it under the notes, changes it there and removes it again (done: %s)', async done => {
  const { fixture, saved } = await mountEditor({ done, internal: true, version: 1, fields: ['title', 'body', 'howTested'],
    transitions: [{ id: 'started', label: 'In progress', state: { presentation: 'active', stage: 'started' } }],
    values: { title: 'Pay by card', body: 'Use their page', howTested: '' } });
  const press = async (name: string) => {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
  };
  const write = async (words: string) => {
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="How it is tested"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Save changes');
  };
  const story = () => document.querySelector<HTMLElement>('[data-testid="triage-task-story"]')!.textContent;
  // An empty line is a full answer from the source: nothing is said about it, and nothing warns.
  expect(story()).not.toContain('How it is tested');
  expect(document.body.textContent).not.toContain('could not be loaded');

  await press('More properties');
  await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'How it is tested' })); });
  expect(story()).toContain('Use their page');
  await write('Pay €1 with a test card.');
  expect(story()).toMatch(/Use their page.*How it is tested.*Pay €1 with a test card\./s);
  await expect(fixture.queryByRole('button', { name: 'More properties' })).resolves.toBeUndefined();

  await press('Edit how it is tested');
  await write('');
  expect(story()).not.toContain('How it is tested');
  expect(saved.map(({ fields }) => fields)).toEqual([{ howTested: 'Pay €1 with a test card.' }, { howTested: '' }]);
  await expect(fixture.queryByRole('button', { name: 'More properties' })).resolves.toBeDefined();
});

it('shows how a Task is tested to somebody who may only read it', async () => {
  const { fixture } = await mountEditor({ internal: true, readOnly: true, fields: ['title', 'body', 'howTested'],
    values: { title: 'Pay by card', body: 'Use their page', howTested: 'Pay €1 with a test card.' } });
  expect(document.body.textContent).toContain('Pay €1 with a test card.');
  await expect(fixture.queryByRole('button', { name: 'Edit how it is tested' })).resolves.toBeUndefined();
});

it('retires old Notes while the confirmed edit is being reread', async () => {
  const reread = Promise.withResolvers<void>();
  const { fixture, saved, reads } = await mountEditor({
    version: 1, values: { title: 'Current title', body: 'Original notes' }, holdNotesReread: reread.promise,
  });
  const press = async (name: string) => {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
  };
  expect(document.body.textContent).toContain('Original notes');
  await press('Edit title and notes');
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Saved notes');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await press('Save changes');
    expect(saved).toMatchObject([{ fields: { body: 'Saved notes' } }]);
    expect(reads()).toBe(2);
    expect(document.body.textContent).not.toContain('Original notes');
  } finally {
    await act(async () => { reread.resolve(); });
  }
  expect(document.body.textContent).toContain('Saved notes');
  expect(document.body.textContent).not.toContain('Original notes');
});

it('keeps Notes readable while the exact issue exposes only title editing', async () => {
  const { fixture } = await mountEditor({ values: { title: 'Current title', body: 'Runbook' },
    snapshotCapabilities: { editFields: ['title'] } });
  expect(document.body.textContent).toContain('Runbook');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title' })); });
  expect(document.querySelector('input[aria-label="Title"]')).not.toBeNull();
  expect(document.querySelector('textarea[aria-label="Notes"]')).toBeNull();
});

it('keeps a refused Notes draft open and directs the person to edit in Jira', async () => {
  const { fixture, saved } = await mountEditor({ refuse: 'jira/descriptionRequiresJira', version: 5 });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit title and notes' })); });
  const input = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'My Notes draft');
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); });
  expect(saved).toMatchObject([{ expectedVersion: 5, fields: { body: 'My Notes draft' } }]);
  expect(document.body.textContent).toContain('Edit these Notes in Jira');
  expect(input?.isConnected).toBe(true);
  expect(input?.value).toBe('My Notes draft');
});

it('does not open an edit form with fabricated values when the full read fails', async () => {
  const { fixture, saved } = await mountEditor({ readFailed: true });
  await expect(fixture.queryByRole('button', { name: 'Edit title and notes' })).resolves.toBeUndefined();
  expect(document.querySelector('[role="form"]')).toBeNull();
  expect(saved).toEqual([]);
});

it('supports body-only sources and does not offer a field whose current value is unavailable', async () => {
  const { fixture, saved } = await mountEditor({ fields: ['body', 'labelIds'], values: { body: 'Current notes' } });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Edit notes' })); });
  expect(document.querySelector('input[aria-label="Title"]')).toBeNull();
  expect(document.querySelector('textarea[aria-label="Labels"]')).toBeNull();
  expect(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')?.value).toBe('Current notes');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save changes' })); });
  expect(saved).toEqual([]);
});

function otherTaskRow(entryId: string, title: string, sourceUpdatedAtMs?: number, entryRef = testkitEntryRef({ entryId })) {
  const base = testkitObservation();
  if (base.outcome.kind !== 'present') throw new Error('Expected a present fixture');
  return foldTriageListWindow({ observations: [{ ...base, entryRef, outcome: { ...base.outcome, sourceUpdatedAtMs,
    localRef: { kindId: entryRef.kindId, collisionScope: entryRef.collisionScope, entryId },
    snapshot: { ...base.outcome.snapshot, title, designation: `#${entryId}` } } }], lanes: [], configuredSourcesStatus: 'complete',
    activeSourceInstanceIds: [base.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_000 }).rows[0]!;
}

async function typePropertyValue(fixture: PluginUiTestkit, control: string, value: string) {
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: control })); });
  const input = [...document.querySelectorAll<HTMLInputElement>('input')].at(-1)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

async function typeAndSave(fixture: PluginUiTestkit, control: string, value: string) {
  await typePropertyValue(fixture, control, value);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save' })); });
}

it('shows each declared field as its own typed property and commits only that field per change', async () => {
  const blocker = otherTaskRow('41', 'Add the webhook replay tool', 100);
  const parentRow = otherTaskRow('42', 'Server-side rounding', 200);
  const oldParent = otherTaskRow('40', 'Old parent');
  const values: TriageTaskFieldsV1 = { title: 'Exact title', body: 'Exact notes\n', labelIds: ['docs'], assigneeIds: [],
    dueDate: null, estimate: 2, parent: oldParent.entryRef, blockedBy: [] };
  const fields = Object.keys(values) as TriageTaskFieldV1[];
  const { fixture, saved, reads } = await mountEditor({ fields, values, relationRows: [blocker, parentRow, oldParent] });
  // The exact values are read once when the task opens: no Edit press, no JSON document.
  expect(reads()).toBe(1);
  expect(document.querySelector('[role="form"]')).toBeNull();
  expect(document.querySelector('textarea[aria-label="Due date"], textarea[aria-label="Parent task"]')).toBeNull();
  await expect(fixture.getByRole('button', { name: 'Labels, docs' })).resolves.toBeDefined();

  // Numeric inputs normalize 2.0 to 2; PropertyList disables Save while the value is unchanged.
  await typePropertyValue(fixture, 'Estimate, 2', '2.0');
  expect((await fixture.getByRole('button', { name: 'Save' })).state?.disabled).toBe(true);
  expect(saved).toEqual([]);
  expect(reads()).toBe(1);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Cancel' })); });

  // A typed number: one write carrying only the estimate, then the authoritative values are read again.
  const estimate = await typePropertyValue(fixture, 'Estimate, 2', '');
  for (const key of '1.05') {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(estimate, estimate.value + key);
      estimate.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  expect(estimate.value).toBe('1.05');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save' })); });
  expect(saved.map(input => input.fields)).toEqual([{ estimate: 1.05 }]);
  expect(reads()).toBe(2);
  // A malformed day never reaches the source.
  await typeAndSave(fixture, 'Due date, None', '2026-13-01');
  expect(saved).toHaveLength(1);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Cancel' })); });
  await typeAndSave(fixture, 'Due date, None', '2026-11-03');
  expect(saved.at(-1)?.fields).toEqual({ dueDate: '2026-11-03' });

  // The parent is chosen from the entries the window holds and written as their complete reference.
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Parent, #40 Old parent' })); });
  const parentChoices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]')];
  expect(parentChoices.filter(node => /Server-side rounding|Add the webhook replay tool/.test(node.textContent ?? ''))
    .map(node => node.textContent)).toEqual([
      expect.stringContaining('Server-side rounding'), expect.stringContaining('Add the webhook replay tool'),
    ]);
  const parentChoice = parentChoices.find(node => node.textContent?.includes('Server-side rounding'));
  await act(async () => { parentChoice!.click(); });
  expect(saved.at(-1)?.fields).toEqual({ parent: parentRow.entryRef });

  // A blocker is added the same way, and removing it writes the remaining list.
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Add a blocker' })); });
  const blockerChoice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.includes('Add the webhook replay tool'));
  await act(async () => { blockerChoice!.click(); });
  expect(saved.at(-1)?.fields).toEqual({ blockedBy: [blocker.entryRef] });
  expect(saved.every(input => Object.keys(input.fields).length === 1)).toBe(true);
  expect(fixture.rawTaskWrites).toEqual([]);
});

it('says a refused blocker once, in its own words, where it was added', async () => {
  const { fixture } = await mountEditor({ fields: ['blockedBy'], values: { blockedBy: [] },
    refuse: 'task_blocker_added_after_start', relationRows: [otherTaskRow('41', 'Add the webhook replay tool')] });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Add a blocker' })); });
  const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.includes('Add the webhook replay tool'));
  await act(async () => { choice!.click(); });
  const shown = document.body.textContent ?? '';
  const sentence = 'Work on it has begun, and it goes on.';
  expect(shown.split(sentence)).toHaveLength(2);
  expect(shown.indexOf(sentence)).toBeGreaterThan(shown.indexOf('Add a blocker'));
  expect(shown).not.toContain('Change not applied');
  expect(shown).not.toContain('Request failed.');
  expect(await fixture.queryByRole('button', { name: 'Details' })).toBeDefined();
});

it.each(['finished', 'unreadable', 'mixed', 'failed'] as const)(
  'settles a %s off-list blocker read on the Task page',
  async kind => {
    const scope = { serverId: 'fixture-home', accountId: 'reader' };
    const finished = internalTaskRef('finished', scope.accountId, scope.accountId);
    const hidden = internalTaskRef('hidden', 'another-account', scope.accountId);
    const blockedBy = kind === 'mixed' ? [finished, hidden] : [kind === 'unreadable' ? hidden : finished];
    const answer = Promise.withResolvers<PluginActionResultById['tasks.internal.list']>();
    const readRelations = vi.fn((_input: unknown) => answer.promise);
    const child = internalTaskRef('child', scope.accountId, scope.accountId);
    const parent = internalTaskRef('parent', scope.accountId, scope.accountId);
    let watchTasks: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
    const dataClient: PluginUiDataClient = {
      accountKv: createTestkitAccountKv().kv,
      collection() { throw new Error('Unexpected collection'); },
      async openCollectionQuery() { throw new Error('Unexpected collection query'); },
      async watchAccountData(selection, listener) {
        expect(selection).toEqual({ kind: 'internalTasks' });
        watchTasks = listener;
        return { dispose() { watchTasks = undefined; } };
      },
    };
    const openRelation = vi.fn();
    const { fixture, saved } = await mountEditor({ internal: true, viewerAccountId: scope.accountId, version: 1,
      entryRef: internalTaskRef('dependent', scope.accountId, scope.accountId),
      readRelations, openRelation, dataClient,
      ...(kind === 'finished'
        ? { fields: ['blockedBy', 'parent'], values: { blockedBy, parent }, childrenRelations: { entries: [child], total: 1 } }
        : { fields: ['blockedBy'], values: { blockedBy } }) });
    const story = () => document.querySelector('[data-testid="triage-task-story"]')?.textContent ?? '';
    expect(story()).toContain('Blocked by');
    expect(story()).not.toContain('open');
    expect(story()).not.toContain('blocker you can’t see here');
    const selected = {};
    expect(readRelations.mock.calls).toEqual([[selected]]);
    const todo = { id: finished.entryId, title: 'Shipped webhook replay', done: true, state: 'completed' as const,
      createdAt: 1, updatedAt: 2 };
    const childTodo = { ...todo, id: child.entryId, title: 'Follow-up email' };
    const parentTodo = { ...todo, id: parent.entryId, title: 'Customer follow-up' };
    const ok = { status: 'ok' as const, scope, todos: kind === 'unreadable' ? [] : kind === 'finished' ? [todo, childTodo, parentTodo] : [todo],
      undoneOrder: [], completedOrder: [] };
    await act(async () => { answer.resolve(kind === 'failed' ? { status: 'failed', reason: 'task_storage_unavailable' } : ok); });
    if (kind === 'failed') {
      expect(story()).toContain('This task could not be read');
      expect(story()).not.toContain('blocker you can’t see here');
      expect(story()).not.toContain('open');
      readRelations.mockResolvedValueOnce(ok);
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Retry' })); });
      expect(story()).toContain(todo.title);
      expect(readRelations.mock.calls).toEqual([[selected], [selected]]);
      return;
    }
    if (kind === 'finished' || kind === 'mixed') {
      expect(story()).toContain(kind === 'mixed' ? '1 open' : '0 open');
      const blocker = await fixture.getByRole('button', { name: todo.title });
      await act(async () => { await fixture.press(blocker); });
      expect(openRelation).toHaveBeenCalledWith(finished);
    }
    if (kind === 'unreadable' || kind === 'mixed') {
      expect(story()).toContain('1 open');
      expect(story()).toContain('1 blocker you can’t see here');
      await expect(fixture.queryByRole('button', { name: '1 blocker you can’t see here' })).resolves.toBeUndefined();
    } else {
      expect(story()).not.toContain('blocker you can’t see here');
    }
    if (kind === 'finished') {
      expect(story()).toContain(childTodo.title);
      expect(document.body.textContent).toContain(parentTodo.title);
      const event = (taskId: string) => watchTasks?.({ kind: 'internalTasks', accountId: scope.accountId,
        tasks: [{ taskId, ownerAccountId: scope.accountId }] });
      const refreshing = Promise.withResolvers<PluginActionResultById['tasks.internal.list']>();
      readRelations.mockReturnValueOnce(refreshing.promise);
      await act(async () => event(finished.entryId));
      expect(readRelations.mock.calls).toEqual([[selected], [selected]]);
      expect(story()).toContain(todo.title);
      expect(story()).toContain('0 open');
      await act(async () => { refreshing.resolve({ status: 'failed', reason: 'task_storage_unavailable' }); });
      expect(story()).toContain(todo.title);
      await vi.waitFor(() => expect(story()).toContain('This task could not be read'));
      readRelations.mockResolvedValueOnce({ ...ok, todos: [
        { ...todo, title: 'Reopened webhook replay', done: false, state: 'unstarted' }, childTodo, parentTodo,
      ] });
      await act(async () => event(finished.entryId));
      expect(story()).toContain('1 open');
      expect(story()).toContain('Reopened webhook replay');
      expect(story()).not.toContain(todo.title);
      expect(story()).not.toContain('This task could not be read');
      expect(readRelations.mock.calls).toEqual([[selected], [selected], [selected]]);
    }
    if (kind === 'mixed') {
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: `Remove, ${todo.title}` })); });
      expect(saved.map(edit => edit.fields)).toEqual([{ blockedBy: [hidden] }]);
    }
    // A person can always free their own Task, also from a blocker nobody can name.
    if (kind === 'mixed' || kind === 'unreadable') {
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Remove, 1 blocker you can’t see here' })); });
      expect(saved.at(-1)?.fields).toEqual({ blockedBy: [] });
    }
  },
);

it.each([{ name: 'job', size: 140 }, { name: 'phase', size: 48 }])(
  'reads the $name inventory once without an exact read of its $size children',
  async ({ name, size }) => {
    const scope = { serverId: 'fixture-home', accountId: 'reader' };
    const ref = (id: string) => internalTaskRef(id, scope.accountId, scope.accountId);
    const entryRef = ref(name);
    const parent = name === 'phase' ? ref('outer-job') : undefined;
    const children = Array.from({ length: size }, (_, i) => ref(`piece-${i}`));
    const todo = (id: string, title: string) => ({ id, title, done: false, state: 'unstarted' as const, createdAt: 1, updatedAt: 2 });
    const answer = Promise.withResolvers<PluginActionResultById['tasks.internal.list']>();
    const readRelations = vi.fn((_input: unknown) => answer.promise);
    await mountEditor({ internal: true, jobStory: true, viewerAccountId: scope.accountId, entryRef, version: 1,
      fields: ['blockedBy'], values: { blockedBy: [], ...(parent === undefined ? {} : { parent }) },
      readRelations, childrenRelations: { entries: children, total: size } });
    const top = { ...todo(entryRef.entryId, 'Delivery scope'), group: true };
    await act(async () => { answer.resolve({
      status: 'ok', scope, undoneOrder: [], completedOrder: [],
      todos: [
        ...(parent === undefined ? [] : [{ ...todo(parent.entryId, 'Release'), group: true }]),
        { ...top, ...(parent === undefined ? {} : { parentId: parent.entryId }) },
        ...children.map((child, i) => ({ ...todo(child.entryId, `Delivery piece ${i}`), parentId: entryRef.entryId })),
      ],
    }); });
    expect(document.querySelector('[data-testid="triage-job-sub-tasks"]')?.textContent).toContain('Delivery piece 0');
    expect(readRelations.mock.calls).toEqual([[{}]]);
  },
);

it.each([{ state: 'unstarted' as const }, { state: 'ready_for_review' as const }, { state: 'completed' as const }])(
  'offers what a $state Task of a job may still need, its own phase first', async ({ state }) => {
    const scope = { serverId: 'fixture-home', accountId: 'reader' };
    const ref = (id: string) => internalTaskRef(id, scope.accountId, scope.accountId);
    const todo = (id: string, title: string, parentId?: string, more: object = {}) => ({ id, title, done: false, state: 'unstarted' as const,
      createdAt: 1, updatedAt: 2, ...(parentId === undefined ? {} : { parentId }), ...more });
    const held = { blockedBy: [ref('logo')] };
    const { fixture, saved } = await mountEditor({ internal: true, jobStory: true, viewerAccountId: scope.accountId, entryRef: ref('flyers'), version: 1,
      fields: ['blockedBy'], values: { ...held, parent: ref('print') }, readRelations: async () => ({
        status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
          todo('shop', 'New shop', undefined, { group: true }), todo('print', 'Printing', 'shop', { group: true }), todo('words', 'Writing', 'shop', { group: true }),
          todo('flyers', 'Print the flyers', 'print', { state, done: state === 'completed', ...held }), todo('logo', 'Check the logo', 'print'),
          todo('paper', 'Order the paper', 'print'), todo('ink', 'Buy the ink', 'print', { state: 'completed', done: true }),
          todo('post', 'Post the flyers', 'print', { blockedBy: [ref('flyers')] }), todo('banner', 'Write the banner words', 'words'),
          todo('spring', 'Spring sale', undefined, { group: true }), ...Array.from({ length: 9 }, (_, i) => todo(`old-${i}`, 'Write the banner words', 'spring')),
        ] }) });
    const remove = () => fixture.queryByRole('button', { name: 'Remove, Check the logo' });
    if (state !== 'unstarted') {
      expect(await fixture.queryByRole('button', { name: 'Add what it needs' })).toBeUndefined();
      expect(await remove()).toBeUndefined();
      return;
    }
    expect(await remove()).toBeDefined();
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Add what it needs' })); });
    const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    // Only its own phase; neither what waits for it, nor what it needs already, nor what is done.
    expect(rows().map(row => row.textContent)).toEqual(['Order the paper']);
    const field = document.querySelector<HTMLInputElement>('[data-testid="triage-task-blockers.add.search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'banner');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rows()).toHaveLength(7);
    expect(new Set(rows().map(row => row.textContent))).toEqual(new Set(['Write the banner wordsWriting', 'Write the banner wordsSpring sale']));
    await act(async () => { rows().find(row => row.textContent?.endsWith('Writing'))!.click(); });
    expect(saved.at(-1)?.fields).toEqual({ blockedBy: [ref('logo'), ref('banner')] });
  });

// Delta check 35: when a task detail is ready before the list window finishes loading other tasks,
// pressing "Add a blocker" immediately opens with Loading… and fills in place once rows arrive.
it('opens Add a blocker with Loading… while the relation window is still loading, then fills in place', async () => {
  const blocker = otherTaskRow('41', 'Add the webhook replay tool');
  const { fixture, saved, settleRelationRows } = await mountEditor({
    fields: ['blockedBy'],
    values: { blockedBy: [] },
    relationRows: [],
    relationRowsLoading: true,
  });
  const addButton = await fixture.getByRole('button', { name: 'Add a blocker' });
  const trigger = document.querySelector<HTMLElement>('[data-testid="triage-task-blockers.add"]')!;
  expect(trigger.getAttribute('aria-disabled')).not.toBe('true');
  await act(async () => { await fixture.press(addButton); });
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some(node => node.textContent?.includes('Loading…'))).toBe(true);
  await settleRelationRows([blocker], false);
  const blockerChoice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.includes('Add the webhook replay tool'));
  expect(blockerChoice).toBeDefined();
  await act(async () => { blockerChoice!.click(); });
  expect(saved.at(-1)?.fields).toEqual({ blockedBy: [blocker.entryRef] });
});

// Delta check 30 R2a: an unset Parent waits behind the pills' ⋯ in the detail as in the draft (polish-1130 follow-up c),
// so the row keeps the lab's few pills beside the verbs.
it('keeps an unset Parent behind the detail\'s pill ⋯ and draws it as a pill once set', async () => {
  const { fixture } = await mountEditor({ fields: ['labelIds', 'parent'], values: { labelIds: [], parent: null } });
  await expect(fixture.getByRole('button', { name: 'Labels, None' })).resolves.toBeDefined();
  await expect(fixture.queryByRole('button', { name: 'Parent, None' })).resolves.toBeUndefined();
  await expect(fixture.getByRole('button', { name: 'More properties' })).resolves.toBeDefined();
});

it('removes an existing blocker through its host control', async () => {
  const blocker = otherTaskRow('41', 'Add the webhook replay tool');
  const { fixture, saved } = await mountEditor({ fields: ['blockedBy'],
    values: { blockedBy: [blocker.entryRef] }, relationRows: [blocker] });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Remove, Add the webhook replay tool' })); });
  expect(saved.map(input => input.fields)).toEqual([{ blockedBy: [] }]);
  expect(fixture.rawTaskWrites).toEqual([]);
});

it('tells a task as calm sections, Notes then Blocked by, with no counted wizard markers (work-loop R3 detail:A)', async () => {
  const blocker = otherTaskRow('41', 'Add the webhook replay tool');
  await mountEditor({ fields: ['blockedBy'], values: { blockedBy: [blocker.entryRef] }, relationRows: [blocker] });
  const story = document.querySelector<HTMLElement>('[data-testid="triage-task-story"]');
  expect(story).not.toBeNull();
  // A counted marker reads before its title ("1Notes", "2Blocked by"); a section starts with its own name.
  expect(story!.textContent).toMatch(/^Notes/);
  expect(story!.textContent).toContain('Blocked by');
  expect(story!.textContent).not.toMatch(/\dBlocked by/);
});

it('keeps a personal label containing a comma when adding and reopening task labels', async () => {
  const scope = { serverId: 'fixture-home', accountId: 'account-me' };
  const rows = new Map<string, { value: unknown; version: number }>();
  const port: AccountJsonKvCollectionPort = {
    read: async key => rows.get(key) ?? { value: null, version: -1 },
    list: async prefix => [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, row]) => ({ key, ...row })),
    mutate: async mutations => {
      const current = await Promise.all(mutations.map(async ({ key, version }) => ({ key, version, row: await port.read(key) })));
      const errors = current.filter(({ version, row }) => row.version !== version).map(({ key, row }) => ({ key, ...row }));
      if (errors.length > 0) return { success: false, errors };
      return { success: true, results: mutations.map(({ key, value, version }) => {
        rows.set(key, { value, version: version + 1 });
        return { key, version: version + 1 };
      }) };
    },
  };
  const run = (actionId: 'tasks.internal.create' | 'tasks.internal.edit' | 'tasks.internal.read', input: unknown) =>
    executeInternalTaskAction({ actionId, input, scope, port, requireCurrent: () => {}, createId: () => '17' });
  const created = await run('tasks.internal.create', { fields: { title: 'Update the guide', labels: ['release, blocker'] } });
  if (created.status !== 'applied' || !('todo' in created)) throw new Error('Expected the task to be created');
  const { fixture, sourceValues } = await mountEditor({
    internal: true, fields: ['labelIds'],
    values: { labelIds: created.todo.labels ?? [] }, version: created.todo.version,
    writeTask: async edit => {
      const taskId = edit.entryRef.entryId;
      const result = await run('tasks.internal.edit', { taskId, expectedVersion: edit.expectedVersion, fields: { labels: edit.fields.labelIds } });
      if (result.status !== 'applied') throw new Error('Expected the labels to be saved');
      const read = await run('tasks.internal.read', { taskId });
      if (read.status !== 'applied' || !('todo' in read)) throw new Error('Expected to read the saved task');
      return { values: { labelIds: read.todo.labels ?? [] }, version: read.todo.version };
    },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, release, blocker' })); });
  const input = [...document.querySelectorAll<HTMLInputElement>('input')].at(-1)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, [input.value, 'docs'].filter(Boolean).join(', '));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save' })); });
  expect(sourceValues().labelIds).toEqual(['release, blocker', 'docs']);

  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, release, blocker, docs' })); });
  await expect(fixture.getByRole('button', { name: 'Remove, docs' })).resolves.toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Remove, release, blocker' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Save' })); });
  expect(sourceValues().labelIds).toEqual(['docs']);
});

it.each(['refused', 'uncertain'] as const)('shows a %s label colour outcome without reporting it applied', async labelOutcome => {
  const { fixture, colored, notifications, rereads } = await mountEditor({ fields: ['labelIds'], values: { labelIds: ['bug'] },
    labelColors: [], viewerAccountId: 'account-me', labelOutcome });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, bug' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Colour of bug, No colour' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Green' })); });
  const message = labelOutcome === 'refused' ? 'Change not applied' : 'Change not confirmed';
  expect(notifications).toEqual([expect.stringContaining(message)]);
  expect(document.body.textContent).not.toContain(message);
  expect(colored).toHaveLength(1);
  expect(rereads()).toBe(0);
});

it('shows a personal label in its colour and changes the colour from the label editor, Account-wide', async () => {
  const { fixture, saved, colored, rereads } = await mountEditor({ fields: ['labelIds'], values: { labelIds: ['bug', 'docs'] },
    labelColors: [{ name: 'bug', colorToken: 'danger' }], viewerAccountId: 'account-me' });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, bug, docs' })); });
  // Set and clear keep their own declared Actions and input schemas.
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Colour of bug, Red' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'No colour' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Colour of bug, Red' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Green' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Colour of docs, No colour' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Blue' })); });

  expect(colored).toEqual([
    { action: 'tasks.internal.labels.clearColor', input: { scope: { serverId: 'fixture-home', accountId: 'account-me' }, name: 'bug' } },
    { action: 'tasks.internal.labels.setColor', input: { scope: { serverId: 'fixture-home', accountId: 'account-me' }, name: 'bug', colorToken: 'success' } },
    { action: 'tasks.internal.labels.setColor', input: { scope: { serverId: 'fixture-home', accountId: 'account-me' }, name: 'docs', colorToken: 'accent' } },
  ]);
  // A colour is the Account's label catalog, not a task edit; the window re-reads to show it.
  expect(saved).toEqual([]);
  expect(rereads()).toBe(3);
  expect(fixture.rawTaskWrites).toEqual([]);
});

it('preserves an applied label colour settlement when the aggregate refresh fails', async () => {
  const { fixture, colored, rereads } = await mountEditor({ fields: ['labelIds'], values: { labelIds: ['bug'] },
    labelColors: [], viewerAccountId: 'account-me', rereadFails: true });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, bug' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Colour of bug, No colour' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Green' })); });
  expect(colored).toHaveLength(1);
  expect(rereads()).toBe(1);
  expect(document.body.textContent).not.toContain('Change not confirmed');
  expect(document.body.textContent).not.toContain('Change not applied');
});

it('draws Blue and Purple labels in the theme\'s own hues, not its accent or info tone', async () => {
  const { fixture } = await mountEditor({ fields: ['labelIds'], values: { labelIds: ['docs', 'ui'] },
    labelColors: [{ name: 'docs', colorToken: 'accent' }, { name: 'ui', colorToken: 'info' }], viewerAccountId: 'account-me' });
  const { theme } = createSurfaceContextFixture();
  const paint = (color: string) => { const probe = document.createElement('span'); probe.style.backgroundColor = color; return probe.style.backgroundColor; };
  const dots = () => [...document.querySelectorAll<HTMLElement>('[style*="background-color"]')].map(node => node.style.backgroundColor);
  // The chip on the closed trigger, then the swatch in the colour menu.
  expect(dots()).toContain(paint(theme.colors.blue!));
  expect(dots()).toContain(paint(theme.colors.purple!));
  expect(dots()).not.toContain(paint(theme.colors.accent));
  expect(dots()).not.toContain(paint(theme.colors.info));
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, docs, ui' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Colour of docs, Blue' })); });
  const blue = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.includes('Blue'))!;
  expect([...blue.querySelectorAll<HTMLElement>('[style*="background-color"]')].map(node => node.style.backgroundColor))
    .toContain(paint(theme.colors.blue!));
  const purple = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.includes('Purple'))!;
  expect([...purple.querySelectorAll<HTMLElement>('[style*="background-color"]')].map(node => node.style.backgroundColor))
    .toContain(paint(theme.colors.purple!));
});

it('keeps labels read-only when the source omits the edit and writes directory IDs when offered', async () => {
  const values = { labelIds: ['label-0'] };
  const withoutDirectory = await mountEditor({ fields: ['labelIds'], values, snapshotCapabilities: { editFields: [] } });
  await expect(withoutDirectory.fixture.queryByRole('button', { name: 'Labels, label-0' })).resolves.toBeUndefined();
  expect(document.querySelector('[data-testid="triage-task-properties.labelIds.value"]')?.textContent).toContain('label-0');
  expect(withoutDirectory.saved).toEqual([]);

  const withDirectory = await mountEditor({ fields: ['labelIds'], values,
    snapshotCapabilities: { editFields: ['labelIds'], fieldChoices: true },
    taskFieldChoices: { labelIds: [{ id: 'label-0', label: 'Docs' }, { id: 'label-1', label: 'Fix' }] } });
  const { fixture, saved } = withDirectory;
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Labels, Docs' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemcheckbox', { name: 'Fix' })); });
  expect(saved.map(write => write.fields)).toEqual([{ labelIds: ['label-0', 'label-1'] }]);
});

it.each(['refused', 'uncertain'] as const)('says a %s typed field change and leaves the read values in place', async outcome => {
  const { fixture, saved, reads } = await mountEditor({ fields: ['labelIds'], values: { labelIds: ['bug'] },
    refuse: outcome === 'refused', uncertain: outcome === 'uncertain' });
  await typeAndSave(fixture, 'Labels, bug', 'ui, docs');
  expect(saved.map(input => input.fields)).toEqual([{ labelIds: ['bug', 'ui', 'docs'] }]);
  expect(document.body.textContent).toContain(outcome === 'refused' ? 'This change is not available for this task.'
    : `${createTriageSourceV1Fixture().descriptor.displayName} may have saved`);
  expect(reads()).toBe(outcome === 'uncertain' ? 2 : 1);
  const control = await fixture.getByRole('button', { name: 'Labels, bug' });
  if (outcome === 'uncertain') expect(control.state?.disabled).toBe(true);
});

it('offers the source transitions without a Machine and commits the chosen one through the Account aggregate', async () => {
  const transitions = [
    { id: 'close', label: 'Closed', state: { presentation: 'resolved', nativeLabel: 'Closed', completionReason: 'completed' } },
    { id: 'reopen', label: 'Open', state: { presentation: 'active', nativeLabel: 'Open' } },
  ] satisfies NonNullable<TriageTaskCapabilitiesV1['transitions']>;
  const { fixture, saved, transitioned } = await mountEditor({ transitions });
  const source = createTriageSourceV1Fixture();
  const entry = testkitEntryRef();
  await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({
    targetedContributions: targetedTaskSource(source.configuredInstance.instance.source, entry.kindId, 'edit', false, ['title', 'body'], transitions),
    machineConnectionPending: true, machineExecutionReady: false,
  })); });
  // An operation, not a field: no unlabelled "Choose…" select waiting for a value.
  expect(document.querySelector('[aria-label="Change status"][role="combobox"]')).toBeNull();
  // The fixture task is Open: the control says so, and its name keeps the operation.
  const trigger = await fixture.getByRole('button', { name: 'Change status, Open' });
  await act(async () => { await fixture.press(trigger); });
  const closed = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent?.includes('Closed'));
  expect(closed).toBeDefined();
  await act(async () => { closed!.click(); });
  expect(transitioned).toHaveLength(1);
  expect(transitioned[0]).toMatchObject({ transitionId: 'close' });
  expect(fixture.rawTaskWrites).toEqual([]);
  expect(saved).toEqual([]);
});

it('checks the task\'s current status in its workflow menu, and choosing it again writes nothing', async () => {
  const transitions = [
    { id: 'reopen', label: 'Open', state: { presentation: 'active', nativeLabel: 'Open' } },
    { id: 'close', label: 'Closed', state: { presentation: 'resolved', nativeLabel: 'Closed', completionReason: 'completed' } },
  ] satisfies NonNullable<TriageTaskCapabilitiesV1['transitions']>;
  const { fixture, transitioned } = await mountEditor({ nativeLabel: 'Open', transitions });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Open' })); });
  const choice = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(node => node.textContent?.includes(label));
  expect(choice('Open')?.getAttribute('aria-checked')).toBe('true');
  expect(choice('Closed')?.getAttribute('aria-checked')).toBe('false');
  await act(async () => { choice('Open')!.click(); });
  expect(transitioned).toHaveLength(0);
});

// Delta check 30 (cut 69c), lab polish-1130 §2 (owner-approved 11-30, (5)): a PRs & Issues issue wears the same row as a
// Task: its state leads the pills, then its properties, the verbs at the far end. The state is said once, never also in ⋯.
it('leads a PRs & Issues issue\'s action row with its state, then its properties as pills, and keeps the change out of ⋯', async () => {
  const transitions = [
    { id: 'reopen', label: 'Open', state: { presentation: 'active', nativeLabel: 'Open' } },
    { id: 'close', label: 'Closed', state: { presentation: 'resolved', nativeLabel: 'Closed', completionReason: 'completed' } },
  ] satisfies NonNullable<TriageTaskCapabilitiesV1['transitions']>;
  const { fixture, transitioned, saved } = await mountEditor({ storyPlacement: true, nativeLabel: 'Open', transitions,
    fields: ['assigneeIds', 'labelIds'], values: { assigneeIds: [], labelIds: ['docs'] } });
  const status = await fixture.getByRole('button', { name: 'Change status, Open' });
  // The properties are the action row's pills, drawn once, before the work, and still edited in place.
  const properties = document.querySelectorAll('[data-testid="triage-task-properties"]');
  expect(properties).toHaveLength(1);
  const report = [...document.querySelectorAll<HTMLElement>('*')].find(node => node.childElementCount === 0 && node.textContent === 'The report');
  expect(report!.compareDocumentPosition(properties[0]!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(document.querySelector('[data-testid="triage-task-properties.labelIds"]'), 'pills, not label rows').toBeNull();
  await expect(fixture.getByRole('button', { name: 'Labels, docs' })).resolves.toBeDefined();
  // The state is the row's first control, leading the pills, and the verbs end that same flow's first line.
  const statusNode = document.querySelector<HTMLElement>('[aria-label="Change status, Open"]')!;
  const screenLabelsPill = () => document.querySelector<HTMLElement>('[aria-label="Labels, docs"]')!;
  expect(properties[0]!.contains(statusNode)).toBe(true);
  expect(statusNode.compareDocumentPosition(screenLabelsPill()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const verbs = document.querySelector('[data-testid="triage-action-row-verbs"]');
  expect(verbs !== null && properties[0]!.contains(verbs)).toBe(true);
  // ⋯ no longer repeats the status change.
  const more = await fixture.queryByRole('button', { name: 'More actions' });
  if (more !== undefined) await act(async () => { await fixture.press(more); });
  expect([...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].some(node => node.textContent?.includes('Closed'))).toBe(false);
  await act(async () => { await fixture.press(status); });
  const closed = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.includes('Closed'));
  await act(async () => { closed!.click(); });
  expect(transitioned).toEqual([expect.objectContaining({ transitionId: 'close' })]);
  expect(saved).toEqual([]);
});

// Delta check 30 R2a: a pull request is not a task, yet its detail leads with the same pills (lab polish-1130 §2 frame
// `detail:reason`: Open · You · bug). They come from the one property owner, read-only where the source offers no edit.
it('leads a pull request\'s action row with its state, assignee and labels from the same owner, read-only', async () => {
  const { fixture, saved } = await mountEditor({ storyPlacement: true, notTask: true, nativeLabel: 'Open', assigneeLabel: null,
    values: { labelIds: ['bug', 'mentions'] } });
  const properties = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}"]`);
    expect(found).not.toBeNull();
    return found!;
  });
  const words = properties.textContent ?? '';
  expect(words.indexOf('Open')).toBeGreaterThanOrEqual(0);
  expect(words.indexOf('Unassigned')).toBeGreaterThan(words.indexOf('Open'));
  expect(words.indexOf('bug')).toBeGreaterThan(words.indexOf('Unassigned'));
  // The state leads with the entry's own lifecycle glyph, from the one glyph owner the row and header marks use
  // (an open pull request: change-open), inside the state pill (delta check 31).
  const statePill = properties.querySelector(`[data-testid="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}.state.value"]`);
  expect(statePill?.querySelector('[data-testid="triage-entry-state-glyph:change-open"]')).not.toBeNull();
  // On the row with the verbs: they end the pills' first line.
  const verbs = document.querySelector<HTMLElement>('[data-testid="triage-action-row-verbs"]');
  expect(verbs !== null && properties.contains(verbs)).toBe(true);
  // Read-only: nothing among the pills opens a picker or writes.
  const pills = [...properties.querySelectorAll<HTMLElement>(`[data-testid^="${TRIAGE_TASK_PROPERTIES_TEST_ID_V1}."]`)];
  expect(pills.length).toBeGreaterThan(0);
  for (const pill of pills) expect(pill.querySelector('[role="button"], button, [role="combobox"]')).toBeNull();
  await expect(fixture.queryByRole('button', { name: 'Change status, Open' })).resolves.toBeUndefined();
  expect(saved).toEqual([]);
});

it('does no relationship-candidate work on opening or switching between read-only pull requests', async () => {
  const rows = Array.from({ length: 20 }, (_, index) => otherTaskRow(String(30 + index), `Pull request ${index}`));
  let candidatePasses = 0;
  const relationRows = new Proxy(rows, {
    get(target, key, receiver) {
      if (key === Symbol.iterator) candidatePasses += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  const first = rows[0]!;
  const second = rows[1]!;
  const source = createTriageSourceV1Fixture();
  const scope = createTriageEphemeralSharedScopeFixture();
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'pr-relationship-cost', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => {
      const [row, setRow] = React.useState(first);
      return <>
        <Button title="Switch pull request" onPress={() => setRow(second)} />
        <TriageEditTaskScope key={row.entryRef.entryId} row={row} instance={source.configuredInstance} disabled={false}
          relationRows={relationRows} onApplied={async () => {}}>
          {({ properties }) => <>{properties}<Text value={row.entryRef.entryId} /></>}
        </TriageEditTaskScope>
      </>;
    }),
    surfaceContext: createSurfaceContextFixture({
      targetedContributions: targetedTaskSource(first.entryRef.source, first.entryRef.kindId, 'edit', true,
        [], [], undefined, undefined, undefined, true),
    }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: scope }),
  });
  mounted.push(fixture);
  await expect(fixture.getByText(first.entryRef.entryId)).resolves.toBeDefined();
  const passesOnOpen = candidatePasses;
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Switch pull request' })); });
  await expect(fixture.getByText(second.entryRef.entryId)).resolves.toBeDefined();
  expect({ open: passesOnOpen, switch: candidatePasses - passesOnOpen }).toEqual({ open: 0, switch: 0 });
});

it('names the status control by the task\'s current status in the source\'s own word', async () => {
  const { fixture } = await mountEditor({ nativeLabel: 'In Review', transitions: [
    { id: 'done', label: 'Done', state: { presentation: 'resolved', nativeLabel: 'Done', completionReason: 'completed' } },
  ] });
  const trigger = await fixture.getByRole('button', { name: 'Change status, In Review' });
  expect(trigger).toBeDefined();
  await expect(fixture.getByText('In Review')).resolves.toBeDefined();
});

it('gathers a native transition’s required input before one write, and Cancel writes nothing', async () => {
  const { fixture, transitioned } = await mountEditor({ nativeLabel: 'In Review', transitions: [
    { id: 'finish', label: 'Finish review', state: { presentation: 'resolved', nativeLabel: 'Done' },
      requiredFields: [{ id: 'resolution', label: 'Resolution note', kind: 'text' }] },
  ] });
  const open = async () => {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, In Review' })); });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.includes('Finish review'));
    await act(async () => { item!.click(); });
  };
  await open();
  expect(transitioned).toHaveLength(0);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Cancel' })); });
  expect(transitioned).toHaveLength(0);
  await open();
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Resolution note"]');
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Verified with the reporter');
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = [...document.querySelectorAll<HTMLElement>('[role="form"] [role="button"], [role="form"] button')]
    .find(node => node.textContent === 'Finish review');
  expect(submit).toBeDefined();
  await act(async () => { submit!.click(); });
  expect(transitioned).toHaveLength(1);
  expect(transitioned[0]).toMatchObject({ transitionId: 'finish',
    fieldValues: [{ fieldId: 'resolution', value: 'Verified with the reporter' }] });
  expect(fixture.rawTaskWrites).toEqual([]);
});

it.each([['Highest', 'Highest'], [undefined, 'None']] as const)('presents the Jira priority name (%s) in the issue header', async (name, shown) => {
  const h = jiraHost(url => {
    if (url.pathname.endsWith('/myself')) return { body: { accountId: 'person-1' } };
    if (url.pathname.endsWith('/editmeta')) return { body: { fields: { priority: { operations: ['set'] } } } };
    if (url.pathname.endsWith('/transitions')) return { body: { transitions: [] } };
    return { body: { ...jiraIssue, fields: { ...jiraIssue.fields, priority: { id: '1', name } } } };
  });
  const entryRef = { source: jiraInstance.instance.source, ...jiraRef };
  const read = () => getJiraEntry({ v: 1, instance: jiraInstance, localRef: jiraRef }, h.context);
  const opening = await read();
  if (opening.kind !== 'present') throw new Error(JSON.stringify(opening));
  await mountEditor({ fields: ['priority'], native: { entryRef, instance: jiraInstance, opening, read } });
  expect(document.querySelector('[aria-label^="Priority,"]')?.getAttribute('aria-label')).toBe(`Priority, ${shown}`);
});

it('presents the Linear project and label names in the issue header', async () => {
  const h = linearHost(({ operationName, query }) => {
    if (operationName === 'LinearViewer') return { viewer: { id: 'viewer-1' } };
    if (operationName === 'LinearIssue') return { issue: { ...linearIssue, description: '' } };
    if (query.includes('labels(')) return {
      issue: { ...linearIssue, labels: linearPage([{ id: 'label-1', name: 'Fix' }, { id: 'unnamed-label', name: '' }]) },
    };
    return { issue: linearIssue };
  });
  const entryRef = { source: linearInstance.instance.source, ...linearRef };
  const read = () => getLinearEntry({ v: 1, instance: linearInstance, localRef: linearRef }, h.context);
  const opening = await read();
  if (opening.kind !== 'present') throw new Error(JSON.stringify(opening));
  await mountEditor({ fields: ['projectId'], native: { entryRef, instance: linearInstance, opening, read } });
  expect.soft(document.querySelector('[data-testid="triage-task-properties.labelIds.value"]')?.textContent).toBe('Fix');
  expect(document.querySelector('[aria-label^="Project,"]')?.getAttribute('aria-label')).toBe('Project, Autumn');
});

it('reopens Jira status controls after observing the move with unresolved required input', async () => {
  const posts: unknown[] = [];
  let moved = false;
  const h = jiraHost((url, body) => {
    if (url.pathname.endsWith('/myself')) return { body: { accountId: 'person-1' } };
    if (url.pathname.endsWith('/editmeta')) return { body: { fields: {} } };
    if (url.pathname.endsWith('/transitions')) {
      if (body !== undefined) { posts.push(body); return { status: 503, body: null }; }
      return { body: { transitions: moved
        ? [{ id: '32', name: 'Reopen issue', to: jiraIssue.fields.status }]
        : [{ id: '31', name: 'Complete issue', to: { id: '5', name: 'Done', statusCategory: { key: 'done' } },
          fields: { resolution: { name: 'Resolution', required: true, operations: ['set'],
            schema: { type: 'resolution' }, allowedValues: [{ id: '1', name: 'Fixed' }] } } }] } };
    }
    return { body: { ...jiraIssue, fields: { ...jiraIssue.fields, ...(moved
      ? { status: { id: '5', name: 'Done', statusCategory: { key: 'done' } } } : {}) } } };
  });
  const entryRef = { source: jiraInstance.instance.source, ...jiraRef };
  const read = () => getJiraEntry({ v: 1, instance: jiraInstance, localRef: jiraRef }, h.context);
  const opening = await read();
  if (opening.kind !== 'present') throw new Error(JSON.stringify(opening));
  const { fixture, reopen, showRow } = await mountEditor({ transitions: opening.snapshot.taskCapabilities?.transitions,
    native: { entryRef, instance: jiraInstance, opening, read,
      transition: (input) => {
        const { transitionId, fieldValues } = TriageTransitionTaskActionInputV1Schema.parse(input);
        return transitionJiraIssue({ v: 1, instance: jiraInstance, localRef: jiraRef, transitionId, fieldValues }, h.context);
      } } });
  const press = async (name: string) => {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
  };
  await press('Change status, In progress');
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(node => node.textContent === 'Complete issue')!.click(); });
  const resolution = document.querySelector<HTMLElement>('[aria-label^="Resolution"]');
  expect(resolution, (document.body.textContent ?? '')).not.toBeNull();
  await act(async () => { resolution!.click(); });
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="radio"]')]
    .find(node => node.textContent === 'Fixed')!.click(); });
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="form"] button')]
    .find(node => node.textContent === 'Complete issue')!.click(); });
  expect(posts).toEqual([{ transition: { id: '31' }, fields: { resolution: { id: '1' } } }]);

  await reopen();
  await press('Check again');
  expect((await fixture.getByRole('button', { name: 'Change status, In progress' })).state?.disabled).toBe(true);
  moved = true;
  await press('Check again');
  expect((await fixture.getByRole('button', { name: 'Change status, Done' })).state?.disabled).toBeFalsy();
  expect(document.body.textContent).toContain('The status is confirmed. The submitted fields are unconfirmed.');
  await press('Change status, Done');
  expect(document.querySelector('[role="menuitemradio"]')?.textContent).toBe('Reopen issue');
  await showRow();
  await press('Change status, Done. The status is confirmed. The submitted fields are unconfirmed.');
  expect(document.querySelector('[role="menuitemradio"]')?.textContent).toBe('Reopen issue');
  expect(posts).toHaveLength(1);
});

it('does not report an unsettled commit when its authoritative reread fails', async () => {
  let write: ReturnType<typeof useTriageTaskCommit> | undefined;
  let calls = 0;
  await act(async () => {
    mounted.push(await createPluginUiTestkit({ identity: { instanceId: 'reread', mountNonce: 'reread' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        write = useTriageTaskCommit(async () => { throw new Error('Read transport unavailable'); });
        return null;
      }), surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { executeAction: () => { calls++; return { kind: 'uncertain' }; } },
    }));
  });
  await act(async () => {
    const currentWrite = write!;
    const commit = (...args: Parameters<typeof currentWrite.prepare>) => commitTaskWriteForTest(mounted.at(-1)!.context.hostApi, currentWrite, ...args);
    await expect(commit('tasks/edit-v1', {})).resolves.toMatchObject({ kind: 'uncertain' });
    // A second activation can still hold the preceding render's callback.
    await commit('tasks/edit-v1', {});
  });
  expect(write!.result).toEqual({ kind: 'uncertain' });
  expect(write!.busy).toBe(false);
  await act(async () => { await commitTaskWriteForTest(mounted.at(-1)!.context.hostApi, write!, 'tasks/edit-v1', {}); });
  expect(calls).toBe(1);
});

const HOME_UNREACHABLE = 'Can’t reach this Home';
const FAILED_HOME_TRANSITION = { kind: 'failed', failure: { class: 'transient', code: 'server_unreachable' } } as const;

const HOME_SHARE_FORBIDDEN = 'Only the owner can share this Task.';

async function presentTestHomeFailure({ failure }: { failure: { errorCode: string } }) {
  return { reason: failure.errorCode === 'server_unreachable' ? HOME_UNREACHABLE
    : failure.errorCode === 'task_access_forbidden' ? HOME_SHARE_FORBIDDEN : null, nextStep: null, technicalDetails: [] };
}

async function mountRowStatus(task: React.ComponentProps<typeof TriageTaskRowStatusControl>['task'], transitions: NonNullable<TriageTaskCapabilitiesV1['transitions']>, offline = false) {
  const entryRef = testkitEntryRef(offline ? { source: INTERNAL_TASK_SOURCE_V1, kindId: 'task' } : {});
  const notifications: string[] = [];
  const observation = testkitObservation();
  const row = foldTriageListWindow({ observations: [{ ...observation, entryRef }], lanes: [],
    configuredSourcesStatus: 'complete', activeSourceInstanceIds: [observation.sourceInstanceId],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 1_000 }).rows[0]!;
  const selected = readTriageSelectedObservationV1(row)!;
  const transitioned: unknown[] = [];
  let rereads = 0;
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-row', mountNonce: `row-${mounted.length}` },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageTaskRowStatusControl task={task} sourceName={undefined} onApplied={async () => { rereads++; }}
        address={{ entryRef, sourceInstanceId: selected.sourceInstanceId, lastKnownLocator: selected.observation.locator }} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(entryRef.source, entryRef.kindId, 'edit', false, ['title'], transitions) }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      // Host Action transport is the genuine boundary.
      handlers: { presentActionFailure: presentTestHomeFailure, notify: ({ message }) => { notifications.push(message); },
        executeAction: ({ input }) => { transitioned.push(input); return offline ? FAILED_HOME_TRANSITION : { kind: 'refused', reason: 'unavailable' }; } },
    });
  });
  mounted.push(fixture);
  return { fixture, transitioned, entryRef, notifications, rereads: () => rereads };
}

const ROW_TRANSITIONS = [
  { id: 'start', label: 'In Progress', state: { presentation: 'active', stage: 'started', nativeLabel: 'In Progress' } },
  { id: 'done', label: 'Done', state: { presentation: 'resolved', nativeLabel: 'Done', completionReason: 'completed' } },
] as const satisfies NonNullable<TriageTaskCapabilitiesV1['transitions']>;

it('completes a task directly when completion is the source’s only offered transition', async () => {
  const { fixture, transitioned, entryRef } = await mountRowStatus({ category: 'unstarted', statusLabel: 'Todo', relations: null,
    completingTransitionId: 'done', transitions: [{ id: 'done', label: 'Done', category: 'completed' }] }, [ROW_TRANSITIONS[1]]);
  const glyph = await fixture.getByRole('button', { name: 'Mark as done, Todo' });
  await act(async () => { await fixture.press(glyph); });
  // One press, one write of the declared completing transition; no menu in between.
  expect(document.querySelector('[role="menuitem"]')).toBeNull();
  expect(transitioned).toHaveLength(1);
  expect(transitioned[0]).toMatchObject({ entryRef, transitionId: 'done' });
  expect(fixture.rawTaskWrites).toEqual([]);
});

it('opens the source workflow from the row glyph when no single completing transition exists', async () => {
  const { fixture, transitioned } = await mountRowStatus({ category: 'started', statusLabel: 'In Review', relations: null,
    transitions: [{ id: 'start', label: 'In Progress', category: 'started' }, { id: 'done', label: 'Done', category: 'completed' }] }, ROW_TRANSITIONS);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, In Review' })); });
  expect(transitioned).toEqual([]);
  const done = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent?.includes('Done'));
  await act(async () => { done!.click(); });
  expect(transitioned).toHaveLength(1);
  expect(transitioned[0]).toMatchObject({ transitionId: 'done' });
});

it('keeps the row glyph and says the Home failure once after a failed status choice', async () => {
  const { fixture, transitioned, notifications } = await mountRowStatus({ category: 'started', statusLabel: 'In Review', relations: null,
    transitions: [{ id: 'start', label: 'In Progress', category: 'started' }, { id: 'done', label: 'Done', category: 'completed' }] }, ROW_TRANSITIONS, true);
  const triggerSelector = '[aria-label="Change status, In Review"]';
  const trigger = document.querySelector<HTMLElement>(triggerSelector)!;
  const glyph = trigger.querySelector('svg');
  expect(glyph).not.toBeNull();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, In Review' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Done' })); });
  expect(transitioned).toHaveLength(1);
  expect.soft(notifications).toEqual([HOME_UNREACHABLE]);
  expect.soft(document.body.textContent).not.toContain('Change not applied');
  expect(document.querySelector(triggerSelector)?.querySelector('svg')).toBe(glyph);
});

it('says the failed status choice in the page banner alone and clears it after reading the Task', async () => {
  const { fixture, transitioned, notifications, reads, changeNotesOnOtherDevice } = await mountEditor({
    internal: true, transitionOffline: true, nativeLabel: 'Open', transitions: ROW_TRANSITIONS,
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Open' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Done' })); });
  expect(transitioned).toHaveLength(1);
  expect.soft(notifications).toEqual([]);
  expect.soft(document.body.textContent).not.toContain('Change not applied');
  expect(document.body.textContent).toContain(HOME_UNREACHABLE);
  const before = reads();
  await changeNotesOnOtherDevice('The Home is back');
  expect(reads()).toBe(before + 1);
  expect(document.body.textContent).toContain('The Home is back');
  expect(document.body.textContent).not.toContain(HOME_UNREACHABLE);
});

async function mountPlaceGapDraft(mode: 'search' | 'type', match = 'Engineering') {
  const source = createTriageSourceV1Fixture();
  const internal = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const external = withCreationPlaces(targetedTaskSource(source.configuredInstance.instance.source, 'issue', 'create', false, ['title', 'scopeId']));
  const own = targetedTaskSource(INTERNAL_TASK_SOURCE_V1, 'task', 'create');
  const protocol = external.points[0]!.protocols[0]!;
  const targetedContributions = mode === 'type' ? external : { ...external, points: [{ ...external.points[0]!, protocols: [{ ...protocol,
    contributions: [...protocol.contributions, ...own.points[0]!.protocols[0]!.contributions] }] }] };
  const requests: unknown[] = [];
  const saved: unknown[] = [];
  let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: `place-gap-${mode}`, mountNonce: 'one' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageCreateTaskFields sources={[{ configured: source.configuredInstance,
        sourceInstanceId: source.configuredInstance.instance.sourceInstanceId, displayLabel: 'Engineering' },
        ...(mode === 'search' ? [{ configured: internal, sourceInstanceId: internal.instance.sourceInstanceId, displayLabel: 'Personal' }] : [])]}
        sourcesLoaded sourcesUnavailableReason={null} draft={{ title: 'Fix it' }} onApplied={async () => undefined} onClose={() => undefined} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true,
        ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ action, input }) => {
        if (action === 'tasks/create-v1') { saved.push(input); return { kind: 'refused', reason: 'unavailable' }; }
        requests.push(input);
        const request = input as { query?: string; scopeId?: string; cursor?: { token: string } };
        if (mode === 'search' && request.query && request.cursor === undefined) return { kind: 'page', status: 'partial',
          places: [{ id: 'elsewhere', label: 'Other project', kindId: 'issue', fields: {} }], nextCursor: { v: 1, token: 'search-next' } };
        const places = request.scopeId !== undefined
          ? [{ id: '100/bug', placeId: '100/bug', label: 'Bug', kindId: 'issue', fields: {} }, { id: '100/story', placeId: '100/story', label: 'Story', kindId: 'issue', fields: {} }]
          : [{ id: request.query ? 'match' : '100', label: request.query ? match : 'Checkout', kindId: 'issue', fields: mode === 'search' ? { scopeId: request.query ? 'match' : '100' } : {},
            ...(mode === 'type' ? { childScopeId: '100', placeId: '100/bug' } : {}) }];
        return { kind: 'page', status: 'complete', places };
      } },
    });
  });
  mounted.push(fixture);
  return { fixture, requests, saved };
}
it.each([
  ['PLAT', 'Engineering'],
  ['docs in:name', 'example/docs'],
])('keeps provider matches for %s in both destination views', async (query, label) => {
  const { fixture, requests, saved } = await mountPlaceGapDraft('search', label);
  const search = async (accessibleName: string) => {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${accessibleName}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await search('Search places');
  expect(requests[2]).toMatchObject({ query, cursor: { token: 'search-next' } });
  expect(document.querySelector('[aria-label="Issue"]')).toBeNull();
  const place = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(row => row.getAttribute('aria-label')?.startsWith(label));
  expect(place?.textContent, document.body.textContent ?? '').toContain(label);
  await act(async () => { place!.click(); });
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  await act(async () => { document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label^="Checkout"]')!.click(); });
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  await search('Search');
  expect(document.querySelector('[role="menuitemradio"][aria-label="Issue"]')).toBeNull();
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(row => row.getAttribute('aria-label')?.startsWith(label))!.click(); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved).toEqual([expect.objectContaining({ fields: { title: 'Fix it', scopeId: 'match' } })]);
});
it('starts with the configured issue type and permits switching it before create', async () => {
  const { fixture, saved } = await mountPlaceGapDraft('type');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Checkout' })); });
  expect(document.querySelector<HTMLElement>('[aria-label^="Where: "]')?.textContent).toContain('Bug');
  await act(async () => { document.querySelector<HTMLElement>('[aria-label^="Where: "]')!.click(); });
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Story' })); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Create task' })); });
  expect(saved).toEqual([expect.objectContaining({ placeId: '100/story', fields: { title: 'Fix it' } })]);
});

it('withholds Parent choices when only a partial window is available', async () => {
  const scope = { serverId: 'fixture-home', accountId: 'reader' };
  const entry = (id: string) => internalTaskRef(id, scope.accountId, scope.accountId);
  const oldParent = otherTaskRow('40', 'Old parent', 1, entry('40'));
  const child = otherTaskRow('41', 'Sort the photos', 2, entry('41'));
  const grandchild = otherTaskRow('42', 'Take the photos', 3, entry('42'));
  const { fixture } = await mountEditor({
    internal: true, viewerAccountId: scope.accountId, version: 1, entryRef: entry('phase'),
    readRelations: async () => ({ status: 'failed', reason: 'task_storage_unavailable' }),
    fields: ['parent'], values: { parent: oldParent.entryRef }, childrenRelations: { entries: [child.entryRef], total: 1 },
    relationRows: [oldParent, child, grandchild],
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Parent, #40 Old parent' })); });
  const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]')].map(node => node.textContent);
  expect(menu).toEqual(expect.arrayContaining([expect.stringContaining('Clear')]));
  expect(menu.join(' ')).not.toMatch(/Sort the photos|Take the photos/);
});


it('builds a finished Task change-request control for a person in the real edit scope', async () => {
  const configured = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const { getResult } = createTriageSourceV1Fixture();
  const localRef = { kindId: 'task', collisionScope: 'personal', entryId: 'finished-task' };
  const observation = { ...getResult, localRef, snapshot: { ...getResult.snapshot, version: 12, state: 'completed' as const } };
  const row = foldTriageListWindow({ observations: [{ entryRef: { source: configured.instance.source, ...localRef },
    sourceInstanceId: configured.instance.sourceInstanceId, observedAtMs: 1_000, outcome: observation }], lanes: [],
    configuredSourcesStatus: 'complete', activeSourceInstanceIds: [configured.instance.sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1,
    assembledAtMs: 1_000 }).rows[0]!;
  let rendered = '';
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'task-change-request-control', mountNonce: 'finished-person' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageEditTaskScope row={row} instance={configured} disabled={false} taskVersion={12}
      reportDetail={{ notes: undefined, state: 'completed', claim: undefined, earlierResult: undefined, acceptance: undefined }}
      changeRequest={{ entry: { entryRef: row.entryRef, display: { locator: testkitObservation().locator, scopeLabel: 'Tasks' },
        presentation: { label: 'Finished task' }, sourceInstance: { source: configured.instance.source, sourceInstanceId: configured.instance.sourceInstanceId } }, anchorTask: row.entryRef,
        task: { taskId: 'finished-task', completedAt: 11 } }}
      onApplied={async () => undefined}>{placement => { rendered = placement.askForChange?.offered ? `${placement.askForChange.kind}:${placement.askForChange.recipient}` : 'missing'; return <Text value={rendered} />; }}</TriageEditTaskScope>),
    surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(configured.instance.source, 'task', 'edit') }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true,
      ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { executeAction: () => ({ status: 'refused', reason: 'task_not_ready' }) },
  });
  mounted.push(fixture);
  expect(rendered).toBe('finished:person');
  expect(await fixture.getByText('finished:person')).toBeTruthy();
});

it('keeps the page usable when the open Task’s reading goes away and comes back', async () => {
  const { configuredInstance: configured } = createTriageSourceV1Fixture();
  const { sourceInstanceId, source } = configured.instance;
  const row = foldTriageListWindow({ observations: [testkitObservation({ sourceInstanceId, entryRef: testkitEntryRef({ source, kindId: 'task' }) })],
    lanes: [], configuredSourcesStatus: 'complete', activeSourceInstanceIds: [sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1,
    assembledAtMs: 1_760_000_100_000 }).rows[0]!;
  function Page() {
    const [read, setRead] = React.useState(true);
    return <>
      <Button title={read ? 'Leave' : 'Return'} onPress={() => setRead(!read)} />
      <TriageEditTaskScope row={read ? row : { ...row, observations: [] }} instance={configured} disabled={false}
        onApplied={async () => undefined}>{() => <Text value="Task page" />}</TriageEditTaskScope>
    </>;
  }
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'task-reading-gone', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <Page />),
    surfaceContext: createSurfaceContextFixture({ targetedContributions: targetedTaskSource(source, 'task', 'edit') }),
    adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit }, overlays: true,
      ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Leave' })); });
  expect(await fixture.getByText('Task page')).toBeTruthy();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Return' })); });
  expect(await fixture.getByText('Task page')).toBeTruthy();
});
