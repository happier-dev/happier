// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, type TriageSourceDescriptorV1 } from '@happier-dev/triage-protocol/v1';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../scm-github/src/triage/contribution.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../internalTasks/contribution.js';
import { testkitEntryRef, testkitObservation } from '../../corpus/testkit/observations.test-support.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { TriageTransitionTaskActionInputV1Schema } from '../../actions/tasksProtocol.js';
import { planTriageListItemsV1 } from '../list/sections.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../../internalTasks/identity.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { graphFixture } from '../../internalTasks/taskGraph.test-support.js';
import type { TriageDataActionContext } from '../../actions/dataContext.js';
import { getInternalTask, transitionInternalTask } from '../../internalTasks/source.js';
import { TriageEditTaskScope, TriageTaskRowStatusControl } from './taskFields.js';
import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); });

async function mountSourceRow(descriptor: TriageSourceDescriptorV1, kindId: string, surface?: 'List' | 'job page') {
  const graph = surface === undefined ? undefined : await graphFixture({});
  if (graph !== undefined) {
    graph.rows.set('todo.other', { value: { ...graph.readStored('other'), group: true, state: 'unstarted' }, version: 7 });
    graph.rows.set('todo.old', { value: { ...graph.readStored('old'), state: 'completed', done: true }, version: 2 });
  }
  const configured = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const entryRef = testkitEntryRef(graph === undefined ? { kindId }
    : { kindId, source: INTERNAL_TASK_SOURCE_V1, collisionScope: 'personal', entryId: 'other' });
  const { source: _source, ...localRef } = entryRef;
  const dataContext = graph === undefined ? undefined : { accountScope: graph.viewer, signal: new AbortController().signal,
    services: { actions: { execute: graph.invoke } } } as unknown as TriageDataActionContext;
  const read = dataContext === undefined ? undefined : await getInternalTask({ v: 1, instance: configured, localRef }, dataContext);
  if (read !== undefined && read.kind !== 'present') throw new Error('Expected to read the job');
  // The exact state can arrive while the separate children read is unavailable on the page.
  const snapshot = surface === 'job page' && read?.snapshot.relations !== undefined
    ? { ...read.snapshot, relations: { ...read.snapshot.relations, children: undefined } } : read?.snapshot;
  const observation = testkitObservation(read === undefined || snapshot === undefined ? {}
    : { sourceInstanceId: configured.instance.sourceInstanceId, outcome: { ...read, snapshot } });
  const row = foldTriageListWindow({ observations: [{ ...observation, entryRef }], lanes: [],
    configuredSourcesStatus: 'complete', activeSourceInstanceIds: [observation.sourceInstanceId],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: observation.observedAtMs }).rows[0]!;
  const kind = descriptor.kinds.find(candidate => candidate.id === kindId)!;
  const item = planTriageListItemsV1({ rows: [row], pins: [], workflowSubjectOf: () => kind.workflowSubject ?? null,
    tasks: { audience: 'everyone', isTask: () => kind.task === true, hasSessions: () => false,
      capabilitiesOf: () => kind.taskCapabilities } })[0]!;
  const selected = readTriageSelectedObservationV1(row)!;
  const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
  const contributor = { pluginId: entryRef.source.pluginId, contributionId: entryRef.source.localId,
    occurrenceId: 'source-one', sourceCustody: { kind: 'development' as const, registeredRootId: 'task-source' } };
  // Targeted contributions and Action execution cross the genuine SDK host boundary.
  // The descriptor is the real source producer; list projection and rendered control stay real.
  const targeted: PluginUiTargetedContributionsV1 = {
    target: { pluginId: 'happier.triage', occurrenceId: 'triage-one',
      sourceCustody: { kind: 'development', registeredRootId: 'triage-source' } },
    points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{ protocol, contributions: [{
      contributor, protocol, descriptor,
      operations: [{ point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol },
        contributor, role: 'transition', action: { pluginId: entryRef.source.pluginId, localId: 'transition' } }], surfaces: [],
    }] }] }],
  };
  const writes: ReturnType<typeof TriageTransitionTaskActionInputV1Schema.parse>[] = [];
  let fixture!: Awaited<ReturnType<typeof createTaskActionControlTestkit>>;
  await act(async () => {
    fixture = await createTaskActionControlTestkit({ identity: { instanceId: 'source-task-row', mountNonce: `row-${mounted.length}` },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => surface === 'job page'
        ? <TriageEditTaskScope row={row} instance={configured} disabled={false} onApplied={async () => undefined}>
          {({ lead }) => <>{lead?.()}</>}
        </TriageEditTaskScope>
        : <TriageTaskRowStatusControl task={item.task!} sourceName={descriptor.displayName} onApplied={async () => undefined}
          address={{ entryRef, sourceInstanceId: selected.sourceInstanceId, lastKnownLocator: selected.observation.locator }} />),
      surfaceContext: createSurfaceContextFixture({ targetedContributions: targeted }),
      adapter: controls => createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: controls.commit },
        overlays: true, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      handlers: { executeAction: ({ action, input }) => {
        expect(action).toBe('tasks/transition-v1');
        const request = TriageTransitionTaskActionInputV1Schema.parse(input);
        writes.push(request);
        if (dataContext === undefined) return { kind: 'refused', reason: 'unavailable' };
        const { source: _source, ...localRef } = request.entryRef;
        return transitionInternalTask({ v: 1, instance: configured, localRef,
          transitionId: request.transitionId, expectedVersion: request.expectedVersion }, dataContext);
      } },
    });
  });
  mounted.push(fixture);
  return { fixture, writes, entryRef, graph };
}

it('opens GitHub’s native status menu from its source-derived row glyph before any write', async () => {
  const { fixture, writes, entryRef } = await mountSourceRow(GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, 'issue');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Open' })); });
  expect(writes).toEqual([]);
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(choices.map(choice => choice.textContent)).toEqual(['Open', 'Completed', 'Not planned']);
  await act(async () => { choices.find(choice => choice.textContent === 'Not planned')!.click(); });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ entryRef, transitionId: 'not_planned' });
  expect(fixture.rawTaskWrites).toEqual([]);
});

it('offers the personal task’s declared transitions from its status glyph', async () => {
  const { fixture, writes, entryRef } = await mountSourceRow(INTERNAL_TASK_DESCRIPTOR_V1, 'task');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Open' })); });
  expect(writes).toEqual([]);
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(choices).toHaveLength(INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities!.transitions!.length);
  const completed = INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities!.transitions!.find(transition => transition.id === 'completed')!;
  await act(async () => { choices.find(choice => choice.textContent === completed.label)!.click(); });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ entryRef, transitionId: 'completed' });
  expect(fixture.rawTaskWrites).toEqual([]);
});

it.each(['List', 'job page'] as const)('saves an explicit Done from the %s status menu even when a job already reads Done', async surface => {
  const { fixture, writes, entryRef, graph } = await mountSourceRow(INTERNAL_TASK_DESCRIPTOR_V1, 'task', surface);
  expect(graph!.readStored('other').state).toBe('unstarted');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Change status, Done' })); });
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  await act(async () => { choices.find(choice => choice.textContent === 'Done')!.click(); });
  expect(writes).toMatchObject([{ entryRef, transitionId: 'completed', expectedVersion: 7 }]);
  expect(graph!.readStored('other').state).toBe('completed');
});
