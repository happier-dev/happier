import { describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_PLUGIN } from '../manifest.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { REVIEW_ACCOUNT_DATA_INSTANCE_V1 } from '../reviews/source.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../internalTasks/identity.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

type Notice = Parameters<PluginInvocationContext['services']['notifications']['send']>[0];

describe('registered Triage attention producer', () => {
  it.each([false, true])('publishes the viewer queue (partial: %s) with stable notice identity, provider cadence and exact detail', async (partial) => {
    vi.useFakeTimers();
    const fixture = createTriageSourceV1Fixture();
    const { control, watchableCollections } = createTestkitCorpusCollections();
    control.sourceInstances.seed(toCorpusStoredValue({
      instanceTag: `a${'0'.repeat(42)}`, sourceQualifiedId: 'happier.example.source/example-forge',
      lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: fixture.configuredInstance,
    }));
    const entry = fixture.getResult;
    if (entry.kind !== 'present') throw new Error('Expected a present fixture');
    const scanEntry = (entryId: string, title: string, createdAtMs: number,
      involvement: typeof entry.viewer.involvement = ['assignee'],
      presentation: typeof entry.snapshot.state.presentation = 'active',
      kindId = 'issue') => ({
      ...entry, localRef: { ...entry.localRef, kindId, entryId },
      viewer: { involvement }, snapshot: { ...entry.snapshot, title, createdAtMs, state: { presentation, nativeLabel: presentation } },
    });
    const observations = [
      scanEntry('11', 'First task', 6), scanEntry('12', 'Second task', 5),
      scanEntry('13', 'Third task', 4), scanEntry('14', 'Fourth task', 3),
      scanEntry('15', 'Authored only', 7, ['author']),
      scanEntry('16', 'Already done', 8, ['assignee'], 'resolved'),
      scanEntry('17', 'Not a task', 9, ['assignee'], 'active', 'pull-request'),
    ];
    const notices: Notice[] = [];
    let reads = 0;
    let terminal = false;
    let failed = false;
    const kit = await createPluginTestkit({ manifest: TRIAGE_PLUGIN.manifest, module: TRIAGE_PLUGIN });
    const run = async () => {
      const controller = new AbortController();
      // Host admission/transport and persistent storage are the substituted boundaries.
      const context = { signal: controller.signal, surface: 'background',
        plugin: { id: 'happier.triage', version: '0.0.0' },
        services: {
          events: { host: { subscribe: () => ({ dispose() {} }) } },
          storage: { account: { collection: () => watchableCollections.sourceInstances } },
          targetedContributions: { observeForSelf: () => ({
            readCurrent: async () => ({ contributions: [{
              descriptor: { ...fixture.descriptor,
                kinds: fixture.descriptor.kinds.map(kind => kind.id === 'issue' ? { ...kind, task: true } : kind) },
              contributor: { pluginId: fixture.configuredInstance.instance.source.pluginId,
                contributionId: fixture.configuredInstance.instance.source.localId },
              operations: { readAttention: { role: 'readAttention' }, scan: { role: 'scan' } },
            }, {
              descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
              contributor: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, contributionId: INTERNAL_TASK_SOURCE_V1.localId },
              operations: {},
            }] }), dispose() {},
          }) },
          actions: {
            execute: async () => ({ status: 'ok', scope: { serverId: 'home', accountId: 'account' },
              todos: [], undoneOrder: [], completedOrder: [] }),
            executeAdmittedTargetedOperation: async (operation: { role: string }) => {
              if (operation.role === 'scan') return { kind: 'complete', observations,
                evidence: partial ? { kind: 'partial', reason: 'provider_truncated' } : { kind: 'walkFinished' } };
              reads += 1;
              return failed ? { kind: 'failed', failure: { class: 'transient', code: 'source_offline' } }
                : { kind: 'page', items: [{ localRef: fixture.getInput.localRef, reason: 'reviewRequested',
                  type: 'decision', title: 'Review this pull request', resolved: terminal }], nextPage: false, pollIntervalMs: 90_000 };
            },
          },
          notifications: { send: async (notice: Notice) => { notices.push(notice); return { deliveries: [], replayed: false }; } },
          logger: { warn() {} },
        },
      } as unknown as BackgroundServiceContext;
      const runner = kit.registration('backgroundServices', 'attention');
      expect(runner).toBeTypeOf('function');
      if (!runner) throw new Error('Attention producer must be registered');
      const running = runner(context);
      await vi.advanceTimersByTimeAsync(0);
      return { controller, running };
    };
    let active: Awaited<ReturnType<typeof run>> | undefined;
    try {
      active = await run();
      expect(reads).toBe(1);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ type: 'decision', resolved: false,
        page: { pageId: 'triage', subPath: buildTriageEntryRouteSegmentV1(fixture.detailInput.observation.entryRef) } });
      expect(notices[0]?.noticeActivity).toMatchObject({ kind: 'triage', outstanding: 4,
        headTitle: 'First task', tailTitles: ['Second task', 'Third task'] });
      expect(notices[0]?.noticeActivity).not.toHaveProperty('blockingCount');
      if (partial) expect(notices[0]?.noticeActivity).toHaveProperty('partial', true);
      else expect(notices[0]?.noticeActivity).not.toHaveProperty('partial');
      await vi.advanceTimersByTimeAsync(89_999);
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(2);
      active.controller.abort(); await active.running;
      active = await run();
      expect(notices.at(-1)?.itemId).toBe(notices[0]?.itemId);
      expect(notices.at(-1)?.clientRequestId).not.toBe(notices[0]?.clientRequestId);
      failed = true;
      await vi.advanceTimersByTimeAsync(90_000);
      const before = notices.length;
      await vi.advanceTimersByTimeAsync(180_000);
      expect(notices).toHaveLength(before);
      expect(notices.every(notice => notice.resolved === false)).toBe(true);
      active.controller.abort(); await active.running;
      failed = false; terminal = true;
      active = await run();
      expect(notices.at(-1)).toMatchObject({ itemId: notices[0]?.itemId, resolved: true });
      active.controller.abort(); await active.running;
      const stoppedReads = reads;
      await vi.advanceTimersByTimeAsync(180_000);
      expect(reads).toBe(stoppedReads);
    } finally {
      active?.controller.abort(); await active?.running;
      await kit.dispose(); vi.useRealTimers();
    }
  });
});

describe('attention feed recovery', () => {
  it('restarts a transiently stopped feed on an ordinary same-revision invalidation', async () => {
    vi.useFakeTimers();
    const fixture = createTriageSourceV1Fixture();
    const { control, watchableCollections } = createTestkitCorpusCollections();
    control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: `a${'0'.repeat(42)}`,
      sourceQualifiedId: 'happier.example.source/example-forge', lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1,
      configured: fixture.configuredInstance }));
    const controller = new AbortController();
    let invalidate = () => {};
    let reads = 0;
    let failed = false;
    const inputs: unknown[] = [];
    const notices: Notice[] = [];
    const kit = await createPluginTestkit({ manifest: TRIAGE_PLUGIN.manifest, module: TRIAGE_PLUGIN });
    // Substituted boundaries: host contribution transport, persistent collections and notification sink.
    const context = { signal: controller.signal, surface: 'background', plugin: { id: 'happier.triage', version: '0.0.0' },
      services: {
        events: { host: { subscribe: () => ({ dispose() {} }) } },
        storage: { account: { collection: () => watchableCollections.sourceInstances } },
        targetedContributions: { observeForSelf: (_point: unknown, options: { onInvalidated: () => void }) => {
          invalidate = options.onInvalidated;
          return { readCurrent: async () => ({ contributions: [{ descriptor: fixture.descriptor,
            contributor: { pluginId: fixture.configuredInstance.instance.source.pluginId,
              contributionId: fixture.configuredInstance.instance.source.localId, occurrenceId: 'unchanged-occurrence' },
            operations: { readAttention: { role: 'readAttention' } } }] }), dispose() {} };
        } },
        actions: { executeAdmittedTargetedOperation: async (_operation: unknown, input: unknown) => {
          inputs.push(input);
          reads += 1;
          return failed ? { kind: 'failed', failure: { class: 'transient', code: 'http_503' } }
            : { kind: 'page', items: [{ localRef: fixture.getInput.localRef, reason: 'reviewRequested',
              type: 'decision', title: 'Review this pull request', resolved: false }],
              cursor: { v: 1, token: 'source-watermark' }, nextPage: false, pollIntervalMs: 90_000 };
        } }, notifications: { send: async (notice: Notice) => {
          notices.push(notice); return { deliveries: [], replayed: false };
        } }, logger: { warn() {} },
      } } as unknown as BackgroundServiceContext;
    const runner = kit.registration('backgroundServices', 'attention');
    if (!runner) throw new Error('Missing real attention registration');
    const running = runner(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      failed = true;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(reads).toBe(2);
      await vi.advanceTimersByTimeAsync(180_000);
      expect(reads).toBe(2);
      expect(notices).toHaveLength(1);
      failed = false;
      invalidate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(3);
      expect(inputs[2]).toMatchObject({ cursor: { v: 1, token: 'source-watermark' } });
      expect(notices).toHaveLength(2);
      expect(notices[1]?.itemId).toBe(notices[0]?.itemId);
      invalidate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(3);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(reads).toBe(4);
    } finally {
      controller.abort(); await running; await kit.dispose(); vi.useRealTimers();
    }
  });
});

describe('attention parallel fan-out', () => {
  it('publishes distinct feed items in parallel while preserving order for same-entry transitions', async () => {
    const fixture = createTriageSourceV1Fixture();
    const { control, watchableCollections } = createTestkitCorpusCollections();
    control.sourceInstances.seed(toCorpusStoredValue({
      instanceTag: `a${'0'.repeat(42)}`,
      sourceQualifiedId: 'happier.example.source/example-forge',
      lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: 1,
      configured: fixture.configuredInstance,
    }));
    const controller = new AbortController();
    const gates = new Map<string, ReturnType<typeof createDeferred>>();
    const startedTitles: string[] = [];
    const settledTitles: string[] = [];
    const queue = createDeferred();
    const queueStarted = createDeferred();
    const kit = await createPluginTestkit({ manifest: TRIAGE_PLUGIN.manifest, module: TRIAGE_PLUGIN });
    const refA = { ...fixture.getInput.localRef, entryId: 'entry-a' };
    const refB = { ...fixture.getInput.localRef, entryId: 'entry-b' };
    const refC = { ...fixture.getInput.localRef, entryId: 'entry-c' };
    const context = {
      signal: controller.signal,
      surface: 'background',
      plugin: { id: 'happier.triage', version: '0.0.0' },
      services: {
        events: { host: { subscribe: () => ({ dispose() {} }) } },
        storage: { account: { collection: () => watchableCollections.sourceInstances } },
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              contributions: [{
                descriptor: { ...fixture.descriptor, kinds: fixture.descriptor.kinds.map(kind => ({ ...kind, task: true })) },
                contributor: {
                  pluginId: fixture.configuredInstance.instance.source.pluginId,
                  contributionId: fixture.configuredInstance.instance.source.localId,
                },
                operations: { readAttention: { role: 'readAttention' }, scan: { role: 'scan' } },
              }],
            }),
            dispose() {},
          }),
        },
        actions: {
          executeAdmittedTargetedOperation: async (operation: { role: string }) => {
            if (operation.role === 'scan') {
              queueStarted.resolve();
              await queue.promise;
              return { kind: 'complete', observations: [], evidence: { kind: 'walkFinished' } };
            }
            return {
              kind: 'page',
              items: [
                { localRef: refA, reason: 'reviewRequested', type: 'decision', title: 'A-open', resolved: false },
                { localRef: refB, reason: 'reviewRequested', type: 'decision', title: 'B-open', resolved: false },
                { localRef: refC, reason: 'reviewRequested', type: 'decision', title: 'C-resolved', resolved: true },
                { localRef: refA, reason: 'reviewRequested', type: 'decision', title: 'A-resolved', resolved: true },
              ],
              nextPage: false,
            };
          },
        },
        notifications: {
          send: async (notice: Notice) => {
            startedTitles.push(notice.title);
            const gate = createDeferred();
            gates.set(notice.title, gate);
            await gate.promise;
            settledTitles.push(notice.title);
            return { deliveries: [], replayed: false };
          },
        },
        logger: { warn() {} },
      },
    } as unknown as BackgroundServiceContext;
    const runner = kit.registration('backgroundServices', 'attention');
    if (!runner) throw new Error('Missing real attention registration');
    const running = runner(context);
    try {
      await queueStarted.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(startedTitles).toEqual(['C-resolved']);
      queue.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      // Distinct entries A, B, C must all start concurrently before any settles,
      // while the second transition for A waits for A-open to settle.
      expect(startedTitles).toEqual(['C-resolved', 'A-open', 'B-open']);
      gates.get('C-resolved')!.resolve();
      gates.get('B-open')!.resolve();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(startedTitles).toEqual(['C-resolved', 'A-open', 'B-open']);
      gates.get('A-open')!.resolve();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(startedTitles).toEqual(['C-resolved', 'A-open', 'B-open', 'A-resolved']);
      gates.get('A-resolved')!.resolve();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(settledTitles).toEqual(['C-resolved', 'B-open', 'A-open', 'A-resolved']);
    } finally {
      controller.abort();
      queue.resolve();
      for (const gate of gates.values()) gate.resolve();
      await running;
      await kit.dispose();
    }
  });

  it('reads and publishes invalidated review attention items in parallel', async () => {
    const fixture = createTriageSourceV1Fixture();
    const { control, watchableCollections } = createTestkitCorpusCollections();
    const reviewConfigured = {
      ...fixture.configuredInstance,
      instance: {
        ...fixture.configuredInstance.instance,
        sourceInstanceId: REVIEW_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId,
      },
    };
    control.sourceInstances.seed(toCorpusStoredValue({
      instanceTag: `b${'0'.repeat(42)}`,
      sourceQualifiedId: 'happier.example.source/example-forge',
      lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
      configuredAtMs: 1,
      configured: reviewConfigured,
    }));
    const controller = new AbortController();
    let emitInvalidated: ((event: { payload: { reviewIds?: string[] } }) => void) | undefined;
    const reviewGates = new Map<string, ReturnType<typeof createDeferred>>();
    const startedReviewReads: string[] = [];
    const notices: Notice[] = [];
    const kit = await createPluginTestkit({ manifest: TRIAGE_PLUGIN.manifest, module: TRIAGE_PLUGIN });
    const context = {
      signal: controller.signal,
      surface: 'background',
      plugin: { id: 'happier.triage', version: '0.0.0' },
      services: {
        events: {
          host: {
            subscribe: (spec: { eventId: string }, handler: (event: { payload: { reviewIds?: string[] } }) => void) => {
              if (spec.eventId === '@happier/account/entities-invalidated') emitInvalidated = handler;
              return { dispose() {} };
            },
          },
        },
        storage: { account: { collection: () => watchableCollections.sourceInstances } },
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              contributions: [{
                descriptor: fixture.descriptor,
                contributor: {
                  pluginId: reviewConfigured.instance.source.pluginId,
                  contributionId: reviewConfigured.instance.source.localId,
                },
                operations: { readAttention: { role: 'readAttention' } },
              }],
            }),
            dispose() {},
          }),
        },
        actions: {
          executeAdmittedTargetedOperation: async () => ({ kind: 'page', items: [], nextPage: false }),
          execute: async (actionId: string, input: { reviewIds?: string[]; artifactIds?: string[] }) => {
            if (actionId === 'reviews.list') {
              if (controller.signal.aborted) throw new Error('aborted');
              const reviewId = input.reviewIds![0]!;
              startedReviewReads.push(reviewId);
              const gate = createDeferred();
              reviewGates.set(reviewId, gate);
              await gate.promise;
              if (controller.signal.aborted) throw new Error('aborted');
              return {
                items: [{ reviewId, subjectKind: 'plan', createdAt: 1, updatedAt: 2, currentRoundOrdinal: 1,
                  counts: { total: 0, needsDecision: 0 },
                  needsYou: { reviewId, needsYou: true, reason: 'reviewRequested', requestedVerdict: true } }],
                cursor: null,
              };
            }
            if (actionId === 'artifact.list') {
              return {
                items: (input.artifactIds ?? []).map(artifactId => ({
                  artifactId,
                  header: { title: `Review ${artifactId}` },
                })),
              };
            }
            throw new Error(`Unexpected action ${actionId}`);
          },
        },
        notifications: {
          send: async (notice: Notice) => {
            notices.push(notice);
            return { deliveries: [], replayed: false };
          },
        },
        logger: { warn() {} },
      },
    } as unknown as BackgroundServiceContext;
    const runner = kit.registration('backgroundServices', 'attention');
    if (!runner) throw new Error('Missing real attention registration');
    const running = runner(context);
    try {
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(emitInvalidated).toBeTypeOf('function');
      emitInvalidated!({ payload: { reviewIds: ['rev-1', 'rev-2', 'rev-3'] } });
      for (let i = 0; i < 10; i++) await Promise.resolve();
      // All three review reads must start concurrently before any settles.
      expect(startedReviewReads).toEqual(['rev-1', 'rev-2', 'rev-3']);
      reviewGates.get('rev-3')!.resolve();
      reviewGates.get('rev-1')!.resolve();
      reviewGates.get('rev-2')!.resolve();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(notices.map(notice => notice.title).sort()).toEqual(['Review rev-1', 'Review rev-2', 'Review rev-3']);
    } finally {
      controller.abort();
      for (const gate of reviewGates.values()) gate.resolve();
      await running;
      await kit.dispose();
    }
  });
});
