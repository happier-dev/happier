// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit, type PluginUiSemanticSurfaceMount } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
  TriageDetailSurfaceInputV1Schema,
  type TriageDetailSurfaceInputV1,
} from '@happier-dev/triage-protocol/v1';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../actions/entryDetailProtocol.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 } from '../actions/resolveResourceProtocol.js';
import {
  getInternalTask,
  INTERNAL_TASK_DRAFT_V1,
  INTERNAL_TASK_SOURCE_V1,
  internalTaskLocalRefV1,
} from './source.js';
import { renderSurface as renderInternalTaskDetail } from './detail.js';
import { useTriageEntryDetail, type TriageEntryDetailInputSourceV1 } from '../ui/detail/useTriageEntryDetail.js';
import type { TriageDataActionContext } from '../actions/dataContext.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) {
    await act(async () => { await fixture.dispose(); });
  }
});

const INSTANCE = {
  v: 1 as const,
  instance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: '6a741117-c35d-47ee-9060-efb56c6ea275' },
  binding: INTERNAL_TASK_DRAFT_V1.binding,
  localInstanceKey: INTERNAL_TASK_DRAFT_V1.localInstanceKey,
  configuration: INTERNAL_TASK_DRAFT_V1.configuration,
};

const SCOPE = { serverId: 'home-a', accountId: 'account-a' };

function makeDetailInput(overrides: Readonly<{
  taskId?: string;
  observedAtMs?: number;
  sourceUpdatedAtMs?: number;
  version?: number;
  detailData?: TriageDetailSurfaceInputV1['detailData'];
}> = {}): TriageDetailSurfaceInputV1 {
  const basis = createTriageSourceV1Fixture().detailInput;
  const taskId = overrides.taskId ?? 'task-a';
  return TriageDetailSurfaceInputV1Schema.parse({
    ...basis,
    instance: {
      ...basis.instance,
      binding: INTERNAL_TASK_DRAFT_V1.binding,
      localInstanceKey: INTERNAL_TASK_DRAFT_V1.localInstanceKey,
      configuration: INTERNAL_TASK_DRAFT_V1.configuration,
      instance: { ...basis.instance.instance, source: INTERNAL_TASK_SOURCE_V1 },
    },
    observation: {
      ...basis.observation,
      observedAtMs: overrides.observedAtMs ?? 1_000,
      sourceUpdatedAtMs: overrides.sourceUpdatedAtMs ?? 500,
      entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId) },
      snapshot: {
        ...basis.observation.snapshot,
        ...(overrides.version === undefined ? {} : { version: overrides.version }),
      },
    },
    ...(overrides.detailData === undefined ? {} : { detailData: overrides.detailData }),
  });
}

describe('F4 + F5: triage detail read cost contracts', () => {
  it('F4a: getInternalTask starts tasks.internal.read and tasks.internal.list({ parent }) in parallel when owner is known', async () => {
    let releaseRead!: () => void;
    const readPending = new Promise<void>(resolve => { releaseRead = resolve; });
    const started: string[] = [];
    const context = {
      signal: new AbortController().signal,
      accountScope: SCOPE,
      services: {
        actions: {
          execute: async (id: string) => {
            started.push(id);
            if (id === 'tasks.internal.read') {
              await readPending;
              return {
                status: 'applied',
                scope: SCOPE,
                todo: { id: 'task-a', title: 'Parallel task', notes: 'Notes body', state: 'unstarted', done: false, createdAt: 1, updatedAt: 10 },
              };
            }
            if (id === 'tasks.internal.list') {
              return { status: 'ok', scope: SCOPE, todos: [], undoneOrder: [], completedOrder: [] };
            }
            throw new Error(`Unexpected action ${id}`);
          },
        },
      },
    } as unknown as TriageDataActionContext;

    const promise = getInternalTask({
      v: 1,
      instance: INSTANCE,
      localRef: internalTaskLocalRefV1('task-a'),
    }, context);

    // Yield one microtask: both calls must have been initiated before tasks.internal.read resolves.
    await Promise.resolve();
    expect(started).toEqual(['tasks.internal.read', 'tasks.internal.list']);

    releaseRead();
    const result = await promise;
    expect(result.kind).toBe('present');
  });

  it.each(['absent', 'empty', 'linked'] as const)('F4b: opens a Task with one exact Task read and resolves only its links (%s)', async (links) => {
    const link = { url: 'https://example.test/doc', title: 'Spec' };
    const readCalls: string[] = [];
    const resolutionInputs: unknown[] = [];
    const context = {
      signal: new AbortController().signal,
      accountScope: SCOPE,
      services: {
        actions: {
          execute: async (id: string) => {
            if (id === 'tasks.internal.read') {
              readCalls.push('getInternalTask');
              return {
                status: 'applied',
                scope: SCOPE,
                todo: {
                  id: 'task-a',
                  title: 'Single read task',
                  notes: 'Loaded once from exact read.',
                  access: 'edit',
                  ...(links === 'absent' ? {} : { links: links === 'empty' ? [] : [link] }),
                  state: 'started',
                  done: false,
                  createdAt: 1,
                  updatedAt: 500,
                },
              };
            }
            if (id === 'tasks.internal.list') {
              return { status: 'ok', scope: SCOPE, todos: [], undoneOrder: [], completedOrder: [] };
            }
            throw new Error(`Unexpected action ${id}`);
          },
        },
      },
    } as unknown as TriageDataActionContext;

    const exact = await getInternalTask({
      v: 1,
      instance: INSTANCE,
      localRef: internalTaskLocalRefV1('task-a'),
    }, context);
    expect(exact.kind).toBe('present');
    if (exact.kind !== 'present') throw new Error('Expected present task');
    expect(readCalls).toHaveLength(1);

    const launchInput = makeDetailInput({ detailData: exact.detailData });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'internal-detail-cost', mountNonce: 'f4b' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: renderInternalTaskDetail,
        surfaceContext: createSurfaceContextFixture(),
        launchInput,
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: {
          executeAction: async ({ action, input }) => {
            readCalls.push(`surface:${action}`);
            if (action !== TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) throw new Error(`Unexpected action ${action}`);
            resolutionInputs.push(input);
            return { kind: 'unavailable', code: 'sourceUnavailable', remedy: 'The link has no connected source.' };
          },
        },
      });
    });
    mounted.push(fixture);

    await expect(fixture.getByText('Loaded once from exact read.')).resolves.toBeDefined();
    await expect(fixture.getByText('Shared with you · You can edit')).resolves.toBeDefined();
    if (links === 'linked') {
      await expect(fixture.getByRole('button', { name: link.title })).resolves.toBeDefined();
      expect(resolutionInputs).toEqual([{ v: 1, kind: 'conversationAmongLinks', links: [{ url: link.url }] }]);
      expect(readCalls).toEqual(['getInternalTask', `surface:${TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1}`]);
    } else {
      await expect(fixture.queryByRole('button', { name: link.title })).resolves.toBeUndefined();
      expect(resolutionInputs).toEqual([]);
      expect(readCalls).toEqual(['getInternalTask']);
    }
  });

  it('F4c: InternalTaskDetail fallback ignores N unchanged observedAtMs ticks and refreshes once on sourceUpdatedAtMs/version change', async () => {
    let reads = 0;
    const adapter = createPluginUiRnwSemanticSurfaceAdapter();
    let mount: PluginUiSemanticSurfaceMount | undefined;
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'internal-detail-fallback', mountNonce: 'f4c' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: renderInternalTaskDetail,
        surfaceContext: createSurfaceContextFixture(),
        launchInput: makeDetailInput({ observedAtMs: 1_000, sourceUpdatedAtMs: 500, version: 1 }),
        adapter: {
          mount: async input => {
            mount = await adapter.mount(input);
            return mount;
          },
        },
        handlers: {
          executeAction: async () => {
            reads += 1;
            return {
              status: 'applied',
              scope: SCOPE,
              todo: { id: 'task-a', title: 'Fallback task', notes: `Notes v${reads}`, state: 'unstarted', done: false, createdAt: 1, updatedAt: 500 },
            };
          },
        },
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Notes v1')).resolves.toBeDefined();
    expect(reads).toBe(1);

    // 5 unchanged observedAtMs ticks -> 0 extra reads.
    for (let tick = 2; tick <= 6; tick += 1) {
      await act(async () => {
        await mount!.update({
          ...fixture.context,
          launchInput: makeDetailInput({ observedAtMs: tick * 1_000, sourceUpdatedAtMs: 500, version: 1 }),
        });
      });
    }
    expect(reads).toBe(1);

    // Real version / sourceUpdatedAtMs advance -> 1 refresh.
    await act(async () => {
      await mount!.update({
        ...fixture.context,
        launchInput: makeDetailInput({ observedAtMs: 7_000, sourceUpdatedAtMs: 600, version: 2 }),
      });
    });
    await expect(fixture.getByText('Notes v2')).resolves.toBeDefined();
    expect(reads).toBe(2);

    // SurfaceContext translations update -> 0 aborts and 0 extra reads.
    await act(async () => {
      await mount!.update({
        ...fixture.context,
        surface: {
          ...fixture.context.surface,
          translations: { ...fixture.context.surface.translations, 'plugin.dynamic.key': 'Loaded' },
        },
        launchInput: makeDetailInput({ observedAtMs: 7_000, sourceUpdatedAtMs: 600, version: 2 }),
      });
    });
    expect(reads).toBe(2);
  });

  it('F5: useTriageEntryDetail ignores N unchanged observedAtMs ticks and refreshes once on real sourceUpdatedAtMs or version advance', async () => {
    const basis = makeDetailInput({ observedAtMs: 1_000, sourceUpdatedAtMs: 500, version: 1 });
    const initial: TriageEntryDetailInputSourceV1 = {
      selection: { entryRef: basis.observation.entryRef, sourceInstanceId: basis.instance.instance.sourceInstanceId },
      observation: basis.observation,
    };
    let updateSource!: (next: TriageEntryDetailInputSourceV1) => void;
    let detailReads = 0;

    const surface = defineUiSurface(() => {
      const [source, setSource] = React.useState<TriageEntryDetailInputSourceV1>(initial);
      updateSource = setSource;
      const detail = useTriageEntryDetail(source);
      return <Text value={detail?.kind === 'ready' ? `ready:${detail.input.observation.sourceUpdatedAtMs}` : detail?.kind ?? 'none'} />;
    });

    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'entry-detail-cost', mountNonce: 'f5' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface,
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: {
          executeAction: async ({ action }) => {
            if (action !== TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
              throw new Error(`Unexpected action ${action}`);
            }
            detailReads += 1;
            return {
              v: 1,
              kind: 'read',
              instance: basis.instance,
              linkedSessions: [],
            };
          },
        },
      });
    });
    mounted.push(fixture);

    await vi.waitFor(() => expect(detailReads).toBe(1));

    // 5 unchanged observedAtMs ticks -> 0 extra triage.readEntryDetail calls.
    for (let tick = 2; tick <= 6; tick += 1) {
      await act(async () => {
        updateSource({
          ...initial,
          observation: { ...initial.observation, observedAtMs: tick * 1_000 },
        });
      });
    }
    expect(detailReads).toBe(1);

    // sourceUpdatedAtMs advance alone updates the composed observation locally without re-reading durable links.
    await act(async () => {
      updateSource({
        ...initial,
        observation: { ...initial.observation, observedAtMs: 7_000, sourceUpdatedAtMs: 600 },
      });
    });
    expect(detailReads).toBe(1);

    // Real snapshot.version advance -> 1 refresh.
    await act(async () => {
      updateSource({
        ...initial,
        observation: {
          ...initial.observation,
          observedAtMs: 8_000,
          sourceUpdatedAtMs: 600,
          snapshot: { ...initial.observation.snapshot, version: 2 },
        },
      });
    });
    await vi.waitFor(() => expect(detailReads).toBe(2));
  });
});
