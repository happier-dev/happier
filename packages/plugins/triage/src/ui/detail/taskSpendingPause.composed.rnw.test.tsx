// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
  TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, expect, it, vi } from 'vitest';

import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../../actions/entryDetailProtocol.js';
import { qualifySourceObservation } from '../../corpus/fold/qualify.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../../internalTasks/contribution.js';
import { readInternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { graphFixture } from '../../internalTasks/taskGraph.test-support.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1 } from '../../projection/listWindow.js';
import { TRIAGE_UNREAD_ACTIONS_V1 } from '../actions/actionsCommand.js';
import { projectTriageWindowRow } from '../marks/pinnedRows.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { TriageDetailRegion } from './region.js';
import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  await act(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
  });
  vi.restoreAllMocks();
});

const jobId = 'other';
const holdAt = 1_760_000_100_000;
const now = holdAt + 23 * 60_000;

async function limitPausedJob() {
  const f = await graphFixture({ spending: {
    check: async () => ({ status: 'reached', response: 'pause', amount: 12_000_000, bound: 'exact' }),
    notice: async () => {},
  } });
  try {
    await expect(f.invoke('tasks.internal.edit', { taskId: jobId, fields: {
      workSpendingLimit: { amount: '12000000', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' },
    } })).resolves.toMatchObject({ status: 'applied' });
    vi.spyOn(Date, 'now').mockReturnValue(holdAt);
    await f.invoke('tasks.internal.list', { ready: true });
    vi.mocked(Date.now).mockReturnValue(now);
    await expect(f.invoke('tasks.internal.read', { taskId: jobId })).resolves.toMatchObject({
      status: 'applied', todo: { workSpendingLimitReachedAt: holdAt, hold: { at: holdAt } },
    });
    return f;
  } catch (error) {
    await f.kit.dispose();
    throw error;
  }
}

async function openTask(f: Awaited<ReturnType<typeof graphFixture>>, taskId: string) {
  const exact = await f.detail(taskId);
  if (exact.kind !== 'present') throw new Error('Expected present Task');
  const instance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
  const { source, sourceInstanceId } = instance.instance;
  const qualified = qualifySourceObservation({
    source, sourceInstanceId, declaredKindIds: ['task'], observation: exact, observedAtMs: Date.now(),
  });
  if (qualified.status !== 'qualified') throw new Error('Expected qualified Task');
  const { entryRef } = qualified.observation;
  const [row] = foldTriageListWindow({
    observations: [qualified.observation], lanes: [], configuredSourcesStatus: 'complete',
    activeSourceInstanceIds: [sourceInstanceId], lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: Date.now(),
  }).rows;
  if (row === undefined) throw new Error('Expected a Task row');
  const Surface = defineUiSurface(() => (
    <TriageDetailRegion
      row={row}
      rows={[row]}
      lanes={[]}
      completePostMutation={async () => {}}
      exactRead={exact}
      connectionLabel="Tasks"
      target={{ kind: 'entry', sectionId: null, entryRef, sourceInstanceId }}
      actions={{
        read: TRIAGE_UNREAD_ACTIONS_V1, revision: null, actions: [], loaded: true,
        busy: false, notice: null, unavailableReason: null, retry() {},
        resolveForExecution: async () => ({ status: 'missing' }), administer: async () => null,
      }}
      originComposer={null}
      pin={{ row: projectTriageWindowRow(row, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } }}
      tabSelection={{ value: 'overview', onChange() {} }}
      sessionSelection={{ value: null, onChange() {}, onAvailableSessionsChange() {}, onLoadMore() {} }}
    />
  ));
  const target = { pluginId: source.pluginId, occurrenceId: 'triage', sourceCustody: { kind: 'development', registeredRootId: 'triage' } } as const;
  const contributor = { ...target, contributionId: source.localId };
  const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
  const pointId = TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1;
  await act(async () => {
    mounted.push(await createTaskActionControlTestkit({
      identity: { instanceId: 'task-spending-pause', mountNonce: taskId },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: Surface,
      surfaceContext: createSurfaceContextFixture({
        accountScope: f.viewer, accountEncryptionMode: 'plain',
        targetedContributions: { target, points: [{ pointId, protocols: [{
          protocol, contributions: [{
            contributor, protocol, descriptor: INTERNAL_TASK_DESCRIPTOR_V1, operations: [],
            surfaces: [{ point: { pointId, protocol }, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content' }],
          }],
        }] }] },
      }),
      adapter: bindings => createPluginUiRnwSemanticSurfaceAdapter({
        ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(), sessions: true, overlays: true,
        hostWork: true, actionBindings: { commit: bindings.commit },
      }),
      handlers: { executeAction: async ({ action, input }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) return { kind: 'read', instance, linkedSessions: [] };
        return id.startsWith('tasks.internal.') ? f.invoke(id, input) : null;
      } },
    }));
  });
  const banner = await vi.waitFor(() => {
    const element = document.querySelector('[data-testid="triage-task-pause"]');
    expect(element, document.body.textContent ?? '').not.toBeNull();
    return element!;
  });
  return { banner, detail: readInternalTaskDetailDataV1(exact.detailData), surface: mounted.at(-1)! };
}

it.each([
  { taskId: jobId, where: 'on the job' },
  { taskId: 'old', where: 'on a child of the job' },
])('names the limit that paused new work $where', async ({ taskId }) => {
  const f = await limitPausedJob();
  try {
    const { banner, detail, surface } = await openTask(f, taskId);
    expect(banner.textContent).toContain('The limit was reached');
    expect(banner.textContent).toContain('23 minutes ago');
    expect(banner.textContent).not.toContain('You,');
    expect(banner.querySelector('[placeholder="Say why"]')).toBeNull();
    expect(await surface.getByRole('button', { name: 'Allow new work' })).toBeDefined();
    expect(detail?.pause).toMatchObject({ taskId: jobId, limitReached: true });
    if (taskId !== jobId) expect(banner.textContent).toContain('Paused with Existing job');
  } finally { await f.kit.dispose(); }
});

it('names the person who pauses after allowing new work from a limit pause', async () => {
  const f = await limitPausedJob();
  try {
    await expect(f.invoke('tasks.internal.edit', { taskId: jobId, fields: { hold: null } }))
      .resolves.toMatchObject({ status: 'applied' });
    await expect(f.invoke('tasks.internal.edit', { taskId: jobId, fields: { hold: {} } }))
      .resolves.toMatchObject({ status: 'applied' });
    const { banner, detail } = await openTask(f, jobId);
    expect(banner.textContent).toContain('New work paused');
    expect(banner.textContent).toContain('You,');
    expect(banner.querySelector('[placeholder="Say why"]')).not.toBeNull();
    expect(detail?.pause).toMatchObject({ taskId: jobId, at: now });
    expect(detail?.pause).not.toHaveProperty('limitReached');
  } finally { await f.kit.dispose(); }
});
