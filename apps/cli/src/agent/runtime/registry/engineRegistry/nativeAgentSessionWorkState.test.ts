import { describe, expect, it } from 'vitest';

import {
    SessionWorkStateItemV1Schema,
    SessionWorkStateV1Schema,
    buildDeterministicSessionWorkStateItemId,
} from '@happier-dev/protocol';

import type { Metadata } from '@/api/types';
import type { HostRuntimeLimitMeasurementSample } from '@/agent/runtime/state/runtimeLimitMeasurement';
import { deterministicStringify } from '@/utils/deterministicJson';

import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { completeSessionGoalByPersonV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { createSessionTaskSnapshotPublisher } from '@happier-dev/plugin-sdk/sessions/work-state';

import { bindHappierSessionTasks, createNativeAgentSessionWorkStateService } from './nativeAgentSessionWorkState';

const MAX_SOURCE_JSON_BYTES = 256 * 1024;
const SOURCE_FAMILY = 'plugin-agent/acme.agent/runtime/tasks';

function buildRequest(totalSummaryCharacters: number) {
    let remaining = totalSummaryCharacters;
    const items = Array.from({ length: 100 }, (_, index) => {
        const summaryLength = Math.min(8_000, remaining);
        remaining -= summaryLength;
        return {
            localId: `task-${index}`,
            kind: 'task' as const,
            origin: 'vendor' as const,
            status: 'active' as const,
            title: `Task ${index}`,
            summary: 'x'.repeat(summaryLength),
            updatedAtMs: 1,
        };
    });
    if (remaining !== 0) throw new Error('summary fixture exceeded source capacity');
    return {
        sourceSequence: 1,
        observedAtMs: 1,
        items,
        primaryLocalId: 'task-0',
    };
}

function normalizedBytes(totalSummaryCharacters: number): number {
    const request = buildRequest(totalSummaryCharacters);
    const items = request.items.map((item) => SessionWorkStateItemV1Schema.parse({
        id: buildDeterministicSessionWorkStateItemId({
            kind: item.kind,
            sourceFamily: SOURCE_FAMILY,
            stableParts: [item.localId],
        }),
        kind: item.kind,
        origin: item.origin,
        status: item.status,
        title: item.title,
        summary: item.summary,
        agentId: 'runtime',
        updatedAt: item.updatedAtMs,
    }));
    return Buffer.byteLength(deterministicStringify({
        sourceSequence: request.sourceSequence,
        observedAtMs: request.observedAtMs,
        items,
        primaryItemId: items[0]?.id ?? null,
    }), 'utf8');
}

function findSummaryCharactersForBytes(targetBytes: number): number {
    let low = 0;
    let high = 800_000;
    while (low <= high) {
        const midpoint = Math.floor((low + high) / 2);
        const bytes = normalizedBytes(midpoint);
        if (bytes === targetBytes) return midpoint;
        if (bytes < targetBytes) low = midpoint + 1;
        else high = midpoint - 1;
    }
    throw new Error(`could not construct ${targetBytes} byte source fixture`);
}

function createHarness(
    samples: HostRuntimeLimitMeasurementSample[],
    declarations: Parameters<typeof createNativeAgentSessionWorkStateService>[0]['declarations'] = [{ id: 'tasks', itemKinds: ['task'] }],
) {
    let metadata: Metadata = {
        path: '/repo',
        host: 'test-host',
        homeDir: '/home/test',
        happyHomeDir: '/home/test/.happier',
        happyLibDir: '/home/test/.happier/lib',
        happyToolsDir: '/home/test/.happier/tools',
    };
    const service = createNativeAgentSessionWorkStateService({
        session: {
            sessionId: 'session-work-state',
            async updateMetadata(updater) {
                metadata = updater(metadata);
            },
        },
        pluginId: 'acme.agent',
        contributionId: 'runtime',
        agentId: 'runtime',
        occurrenceId: 'occurrence-1',
        declarations,
        isCurrent: () => true,
        recordRuntimeLimitMeasurement: (sample) => samples.push(sample),
    });
    return {
        publisher: service.publisher('tasks'),
        publisherFor: (sourceId: string) => service.publisher(sourceId),
        readMetadata: () => metadata,
        writeMetadata: (next: Metadata) => { metadata = next; },
    };
}

describe('native Agent work-state measurement boundary', () => {
    it('measures valid source publications beyond the former host byte cutoff', async () => {
        const exactSummaryCharacters = findSummaryCharactersForBytes(MAX_SOURCE_JSON_BYTES);
        expect(normalizedBytes(exactSummaryCharacters)).toBe(MAX_SOURCE_JSON_BYTES);
        expect(normalizedBytes(exactSummaryCharacters + 1)).toBe(MAX_SOURCE_JSON_BYTES + 1);

        const exactSamples: HostRuntimeLimitMeasurementSample[] = [];
        const exact = createHarness(exactSamples);
        await expect(exact.publisher.publish(buildRequest(exactSummaryCharacters)))
            .resolves.toMatchObject({ status: 'applied' });
        expect(exactSamples[0]).toEqual({
            family: 'native-work-state-source',
            decodedBytes: MAX_SOURCE_JSON_BYTES,
            itemCount: 100,
        });
        const aggregate = Reflect.get(exact.readMetadata(), 'sessionWorkStateV1') as Record<string, unknown>;
        expect(exactSamples[1]).toEqual({
            family: 'native-work-state-aggregate',
            decodedBytes: Buffer.byteLength(JSON.stringify(aggregate), 'utf8'),
            itemCount: 100,
        });

        const oversizeSamples: HostRuntimeLimitMeasurementSample[] = [];
        const oversize = createHarness(oversizeSamples);
        await expect(oversize.publisher.publish(buildRequest(exactSummaryCharacters + 1)))
            .resolves.toMatchObject({ status: 'applied' });
        expect(oversizeSamples[0]).toMatchObject({
            family: 'native-work-state-source',
            decodedBytes: MAX_SOURCE_JSON_BYTES + 1,
            itemCount: 100,
        });
        expect(oversize.readMetadata()).toHaveProperty('sessionWorkStateV1.items', expect.any(Array));
    });

    it('preserves all valid source items and producer-declared omissions beyond the former item cutoff', async () => {
        const harness = createHarness([]);
        const request = buildRequest(0);
        request.items.push({ ...request.items[0]!, localId: 'task-100', title: 'Task 100' });
        await expect(harness.publisher.publish({
            ...request,
            truncation: { reason: 'itemLimit', omittedCount: 2 },
        })).resolves.toMatchObject({ status: 'applied' });
        expect(harness.readMetadata()).toHaveProperty('sessionWorkStateV1.items', expect.arrayContaining([
            expect.objectContaining({ title: 'Task 100' }),
        ]));
        expect(harness.readMetadata()).toHaveProperty('sessionWorkStateV1.truncated', {
            reason: 'item_limit', omittedCount: 2,
        });
    });

    it('measures the merged aggregate across independently declared sources', async () => {
        const samples: HostRuntimeLimitMeasurementSample[] = [];
        const harness = createHarness(samples, [
            { id: 'tasks', itemKinds: ['task'] },
            { id: 'review', itemKinds: ['task'] },
        ]);
        const request = {
            sourceSequence: 1,
            observedAtMs: 1,
            items: [{
                localId: 'one',
                kind: 'task' as const,
                origin: 'vendor' as const,
                status: 'active' as const,
                title: 'One',
                updatedAtMs: 1,
            }],
        };

        await expect(harness.publisherFor('tasks').publish(request))
            .resolves.toMatchObject({ status: 'applied' });
        await expect(harness.publisherFor('review').publish({
            ...request,
            observedAtMs: 2,
            items: [{ ...request.items[0], localId: 'two', title: 'Two', updatedAtMs: 2 }],
        })).resolves.toMatchObject({ status: 'applied' });

        const aggregate = Reflect.get(harness.readMetadata(), 'sessionWorkStateV1') as {
            items: readonly unknown[];
        };
        expect(aggregate.items).toHaveLength(2);
        expect(samples.at(-1)).toEqual({
            family: 'native-work-state-aggregate',
            decodedBytes: Buffer.byteLength(JSON.stringify(aggregate), 'utf8'),
            itemCount: 2,
        });
    });
});

describe('native Agent Goal that ended before the Session opened again', () => {
    const goal = (sourceSequence: number, status: 'active' | 'cancelled') => ({
        sourceSequence, observedAtMs: sourceSequence, primaryLocalId: 'goal',
        items: [{ localId: 'goal', kind: 'goal' as const, origin: 'vendor' as const, status,
            title: 'Plan the spring sale', updatedAtMs: sourceSequence }],
    });
    const openHarness = () => createHarness([], [{ id: 'goals', itemKinds: ['goal'] }]);
    const readGoals = (harness: ReturnType<typeof openHarness>) =>
        readSessionWorkStateV1FromMetadata(harness.readMetadata())?.items.map(({ title, status }) => ({ title, status })) ?? [];

    it('does not bring back a cleared Goal', async () => {
        const harness = openHarness();
        await harness.publisherFor('goals').publish(goal(1, 'active'));
        await harness.publisherFor('goals').publish({ sourceSequence: 2, observedAtMs: 2, items: [], goalControl: 'clear' });
        await harness.publisherFor('goals').publish(goal(3, 'cancelled'));
        expect(readGoals(harness)).toEqual([]);
    });

    it('keeps the Goal a person finished', async () => {
        const harness = openHarness();
        await harness.publisherFor('goals').publish(goal(1, 'active'));
        const revision = readSessionWorkStateV1FromMetadata(harness.readMetadata())?.items[0]?.revision ?? null;
        const finished = completeSessionGoalByPersonV1(harness.readMetadata(), revision, 2);
        if (!finished.ok) throw new Error(finished.errorCode);
        harness.writeMetadata(finished.metadata as Metadata);
        await harness.publisherFor('goals').publish(goal(3, 'cancelled'));
        expect(readGoals(harness)).toEqual([{ title: 'Plan the spring sale', status: 'complete' }]);
    });

    it('ends a Goal that was still open', async () => {
        const harness = openHarness();
        await harness.publisherFor('goals').publish(goal(1, 'active'));
        await harness.publisherFor('goals').publish(goal(2, 'cancelled'));
        expect(readGoals(harness)).toEqual([{ title: 'Plan the spring sale', status: 'cancelled' }]);
    });
});

describe('native Agent work-state transcript step boundaries', () => {
    type Step = Readonly<{ title: string; status: 'pending' | 'active' | 'complete' | 'cancelled' }>;
    type StampedItem = Readonly<{ title: string; status: string; startedSeq?: number; completedSeq?: number }>;

    function createStepHarness(initialMetadata?: Record<string, unknown>) {
        let metadata: Metadata = {
            path: '/repo',
            host: 'test-host',
            homeDir: '/home/test',
            happyHomeDir: '/home/test/.happier',
            happyLibDir: '/home/test/.happier/lib',
            happyToolsDir: '/home/test/.happier/tools',
            ...initialMetadata,
        };
        let transcriptSeq = 0;
        const session = {
            sessionId: 'session-steps',
            getLastObservedMessageSeq: () => transcriptSeq,
            async updateMetadata(updater: (current: Metadata) => Metadata) {
                metadata = updater(metadata);
            },
        };
        const service = createNativeAgentSessionWorkStateService({
            session,
            pluginId: 'acme.agent',
            contributionId: 'runtime',
            agentId: 'runtime',
            occurrenceId: 'occurrence-1',
            declarations: [{ id: 'todos', itemKinds: ['todo'] }],
            isCurrent: () => true,
        });
        const publishPlan = createSessionTaskSnapshotPublisher(service.publisher('todos'), { kind: 'todo', origin: 'vendor' });
        const publishHappierTasks = bindHappierSessionTasks({
            session, agentId: 'runtime', occurrenceId: 'occurrence-1', isCurrent: () => true,
        });
        const items = (kind: 'todo' | 'task' = 'todo'): StampedItem[] =>
            (readSessionWorkStateV1FromMetadata(metadata)?.items ?? [])
                .filter((item) => item.kind === kind)
                .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
                .map((item) => {
                    const record = item as Record<string, unknown>;
                    return {
                        title: item.title,
                        status: item.status,
                        ...(typeof record.startedSeq === 'number' ? { startedSeq: record.startedSeq } : {}),
                        ...(typeof record.completedSeq === 'number' ? { completedSeq: record.completedSeq } : {}),
                    };
                });
        return {
            setTranscriptSeq: (seq: number) => { transcriptSeq = seq; },
            publishPlan: (steps: readonly Step[]) => publishPlan(steps),
            publishVendorTodo: (id: string, title: string, status: Step['status']) => service.publisher('todos').publish({
                sourceSequence: transcriptSeq,
                observedAtMs: transcriptSeq,
                items: [{
                    localId: id, providerRef: id, kind: 'todo', origin: 'vendor', title, status, updatedAtMs: transcriptSeq,
                }],
            }),
            publishHappierTasks: (steps: readonly Step[]) => publishHappierTasks(steps),
            items,
            readMetadata: () => metadata,
        };
    }

    it('stamps the transcript position when a step becomes active and when it completes', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(4);
        await harness.publishPlan([{ title: 'Reproduce', status: 'active' }, { title: 'Fix', status: 'pending' }]);
        expect(harness.items()).toEqual([
            { title: 'Reproduce', status: 'active', startedSeq: 4 },
            { title: 'Fix', status: 'pending' },
        ]);

        harness.setTranscriptSeq(9);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'active' }]);
        expect(harness.items()).toEqual([
            { title: 'Reproduce', status: 'complete', startedSeq: 4, completedSeq: 9 },
            { title: 'Fix', status: 'active', startedSeq: 9 },
        ]);
    });

    it('starts a new span for a different provider ID and retains it through a rename', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(4);
        await harness.publishVendorTodo('first', 'Build', 'active');
        harness.setTranscriptSeq(7);
        await harness.publishVendorTodo('first', 'Build', 'complete');
        harness.setTranscriptSeq(10);
        await harness.publishVendorTodo('second', 'Build', 'active');
        expect.soft(harness.items()).toEqual([{ title: 'Build', status: 'active', startedSeq: 10 }]);
        harness.setTranscriptSeq(13);
        await harness.publishVendorTodo('second', 'Build and verify', 'complete');
        expect(harness.items()).toEqual([
            { title: 'Build and verify', status: 'complete', startedSeq: 10, completedSeq: 13 },
        ]);
    });

    it('ends a cancelled task span and starts a fresh span for a renamed task in its position', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(4);
        await harness.publishHappierTasks([{ title: 'Build', status: 'active' }, { title: 'Verify', status: 'active' }]);
        harness.setTranscriptSeq(9);
        await harness.publishHappierTasks([{ title: 'Build', status: 'cancelled' }, { title: 'Verify', status: 'active' }]);
        expect.soft(harness.items('task')).toEqual([
            { title: 'Build', status: 'cancelled', startedSeq: 4, completedSeq: 9 },
            { title: 'Verify', status: 'active', startedSeq: 4 },
        ]);
        harness.setTranscriptSeq(15);
        await harness.publishHappierTasks([{ title: 'Publish', status: 'active' }, { title: 'Verify', status: 'active' }]);
        expect(harness.items('task')).toEqual([
            { title: 'Publish', status: 'active', startedSeq: 15 },
            { title: 'Verify', status: 'active', startedSeq: 4 },
        ]);
    });

    it('keeps stamps across replacement snapshots and never restamps an unchanged status', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(2);
        await harness.publishPlan([{ title: 'Reproduce', status: 'active' }, { title: 'Fix', status: 'pending' }]);
        harness.setTranscriptSeq(5);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'pending' }]);
        harness.setTranscriptSeq(11);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'active' }]);
        harness.setTranscriptSeq(20);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'active' },
            { title: 'Verify', status: 'pending' }]);
        expect(harness.items()).toEqual([
            { title: 'Reproduce', status: 'complete', startedSeq: 2, completedSeq: 5 },
            { title: 'Fix', status: 'active', startedSeq: 11 },
            { title: 'Verify', status: 'pending' },
        ]);
    });

    it('stamps several steps that change in one update with the same publication position', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(3);
        await harness.publishPlan([{ title: 'A', status: 'active' }, { title: 'B', status: 'pending' },
            { title: 'C', status: 'pending' }]);
        harness.setTranscriptSeq(8);
        await harness.publishPlan([{ title: 'A', status: 'complete' }, { title: 'B', status: 'complete' },
            { title: 'C', status: 'active' }]);
        expect(harness.items()).toEqual([
            { title: 'A', status: 'complete', startedSeq: 3, completedSeq: 8 },
            { title: 'B', status: 'complete', completedSeq: 8 },
            { title: 'C', status: 'active', startedSeq: 8 },
        ]);
    });

    it('follows a step by title when a re-plan inserts or reorders steps, and by position when it is renamed', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(1);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'active' }]);
        harness.setTranscriptSeq(6);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Write test', status: 'active' },
            { title: 'Fix', status: 'active' }]);
        expect(harness.items()).toEqual([
            { title: 'Reproduce', status: 'complete', completedSeq: 1 },
            { title: 'Write test', status: 'active', startedSeq: 6 },
            { title: 'Fix', status: 'active', startedSeq: 1 },
        ]);

        harness.setTranscriptSeq(9);
        await harness.publishPlan([{ title: 'Fix', status: 'active' }, { title: 'Reproduce', status: 'complete' },
            { title: 'Write test', status: 'active' }]);
        expect(harness.items()).toEqual([
            { title: 'Fix', status: 'active', startedSeq: 1 },
            { title: 'Reproduce', status: 'complete', completedSeq: 1 },
            { title: 'Write test', status: 'active', startedSeq: 6 },
        ]);

        harness.setTranscriptSeq(12);
        await harness.publishPlan([{ title: 'Fix', status: 'active' }, { title: 'Reproduce', status: 'complete' },
            { title: 'Write a failing test', status: 'active' }]);
        expect(harness.items()).toEqual([
            { title: 'Fix', status: 'active', startedSeq: 1 },
            { title: 'Reproduce', status: 'complete', completedSeq: 1 },
            { title: 'Write a failing test', status: 'active', startedSeq: 6 },
        ]);
    });

    // Live QA 2026-11-29 (Codex on Muse, session_tasks_set): a second turn's new two-step plan reused the finished
    // plan's positional ids, so its first step kept the old span from the previous turn and its pending second step
    // kept a start and took the new rows.
    it('starts a new plan in the finished plan\'s positions as new steps, and never lets a pending step own rows', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(5);
        await harness.publishHappierTasks([{ title: 'Review repo', status: 'active' }, { title: 'Add capitalize', status: 'pending' }]);
        harness.setTranscriptSeq(16);
        await harness.publishHappierTasks([{ title: 'Review repo', status: 'complete' }, { title: 'Add capitalize', status: 'active' }]);
        harness.setTranscriptSeq(21);
        await harness.publishHappierTasks([{ title: 'Review repo', status: 'complete' }, { title: 'Add capitalize', status: 'complete' }]);
        harness.setTranscriptSeq(31);
        await harness.publishHappierTasks([{ title: 'Read 5 files', status: 'active' }, { title: 'Add a README section', status: 'pending' }]);
        expect(harness.items('task')).toEqual([
            { title: 'Read 5 files', status: 'active', startedSeq: 31 },
            { title: 'Add a README section', status: 'pending' },
        ]);
    });

    it('keeps the first start and clears the completion when a step goes back to active', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(2);
        await harness.publishPlan([{ title: 'Fix', status: 'active' }]);
        harness.setTranscriptSeq(7);
        await harness.publishPlan([{ title: 'Fix', status: 'complete' }]);
        harness.setTranscriptSeq(12);
        await harness.publishPlan([{ title: 'Fix', status: 'active' }]);
        expect(harness.items()).toEqual([{ title: 'Fix', status: 'active', startedSeq: 2 }]);
        harness.setTranscriptSeq(15);
        await harness.publishPlan([{ title: 'Fix', status: 'complete' }]);
        expect(harness.items()).toEqual([{ title: 'Fix', status: 'complete', startedSeq: 2, completedSeq: 15 }]);
    });

    it('stamps old stored items without positions only from their next transition', async () => {
        const harness = createStepHarness();
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'active' }]);
        const legacy = SessionWorkStateV1Schema.parse(Reflect.get(harness.readMetadata(), 'sessionWorkStateV1'));
        const strippedItems = legacy.items.map(({ startedSeq: _s, completedSeq: _c, ...rest }) => rest);
        const restored = createStepHarness({ sessionWorkStateV1: { ...legacy, items: strippedItems } });
        expect(restored.items()).toEqual([
            { title: 'Reproduce', status: 'complete' },
            { title: 'Fix', status: 'active' },
        ]);
        restored.setTranscriptSeq(30);
        await restored.publishPlan([{ title: 'Reproduce', status: 'complete' }, { title: 'Fix', status: 'complete' }]);
        expect(restored.items()).toEqual([
            { title: 'Reproduce', status: 'complete' },
            { title: 'Fix', status: 'complete', completedSeq: 30 },
        ]);
    });

    it('stamps the Happier session task checklist through the same owner', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(5);
        await harness.publishHappierTasks([{ title: 'Read', status: 'active' }]);
        harness.setTranscriptSeq(13);
        await harness.publishHappierTasks([{ title: 'Read', status: 'complete' }, { title: 'Edit', status: 'active' }]);
        expect(harness.items('task')).toEqual([
            { title: 'Read', status: 'complete', startedSeq: 5, completedSeq: 13 },
            { title: 'Edit', status: 'active', startedSeq: 13 },
        ]);
    });

    it('produces stamped work state that the strict private owner envelope accepts', async () => {
        const harness = createStepHarness();
        harness.setTranscriptSeq(4);
        await harness.publishPlan([{ title: 'Reproduce', status: 'active' }]);
        harness.setTranscriptSeq(6);
        await harness.publishPlan([{ title: 'Reproduce', status: 'complete' }]);
        const created = createSessionOwnerMetadataV1({ metadata: harness.readMetadata() });
        expect(created, created.ok ? '' : created.unsupportedFields.join(', ')).toMatchObject({ ok: true });
        if (!created.ok) throw new Error('stamped work state rejected');
        expect(created.ownerMetadata.work?.sessionWorkStateV1?.items[0]).toMatchObject({ startedSeq: 4, completedSeq: 6 });
    });
});
