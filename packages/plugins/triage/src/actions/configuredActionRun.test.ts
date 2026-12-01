import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginClientActionUi } from '@happier-dev/plugin-sdk/actions';
import { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import { testkitConfiguredInstance } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from './reobserveEntryProtocol.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from './entryDetailProtocol.js';
import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from './actionsCatalogProtocol.js';
import { createTriageRunConfiguredActionHandler } from './configuredActionRun.js';
import { TriageRunConfiguredActionInputV1Schema } from './configuredActionRunProtocol.js';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function presentObservation(entryRef: ReturnType<typeof testkitEntryRef>, sourceInstanceId: string, title: string) {
    return {
        kind: 'observed',
        entryRef,
        observation: {
            sourceInstanceId,
            observedAtMs: 1_000,
            outcome: {
                kind: 'present',
                locator: testkitLocator(),
                snapshot: testkitSnapshot({ title }),
                viewer: testkitViewer(),
            },
        },
    } as const;
}

function readDetailResponse(sourceInstanceId: string) {
    return {
        kind: 'read',
        instance: testkitConfiguredInstance({ sourceInstanceId }),
        linkedSessions: [],
    } as const;
}

function actionLocalId(action: string | PluginContributionRef): string {
    return typeof action === 'string' ? action : action.localId;
}

describe('createTriageRunConfiguredActionHandler concurrent entry fact reads', () => {
    const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
    const entryA = { entryRef: testkitEntryRef({ entryId: 'entry-a' }), sourceInstanceId };
    const entryB = { entryRef: testkitEntryRef({ entryId: 'entry-b' }), sourceInstanceId };

    it('reads selected entry facts concurrently on non-entries handoffs before any settles', async () => {
        const gates = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
        const startedEntryIds: string[] = [];

        const executeAction = vi.fn(async (action: string | PluginContributionRef, input: JsonValue) => {
            const id = actionLocalId(action);
            if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                const entryId = (input as { entryRef: { entryId: string } }).entryRef.entryId;
                startedEntryIds.push(entryId);
                const gate = createDeferred<unknown>();
                gates.set(entryId, gate);
                return await gate.promise;
            }
            if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                return readDetailResponse(sourceInstanceId);
            }
            if (id === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
                return { v: 1, availability: 'parsed', revision: '1', actions: [] };
            }
            throw new Error(`Unexpected action ${id}`);
        });

        const ui = {
            version: () => ({ methods: [] }),
            context: async () => ({ targetedContributions: { points: [] } }),
            executeAction,
        } as unknown as PluginClientActionUi;

        const context = {
            ui,
            signal: new AbortController().signal,
        } as unknown as PluginAccountActionContext;

        const handoffInput = TriageRunConfiguredActionInputV1Schema.parse({
            v: 1,
            handoff: {
                task: 'fix',
                configuredActionId: 'missing-action',
                context: { kind: 'entry', entry: entryA },
                evidence: [{ kind: 'entry', entry: entryB }],
                sessionChoice: { kind: 'new' },
                agentChoice: { kind: 'configured' },
                delivery: 'configured',
            },
        });

        const running = createTriageRunConfiguredActionHandler()(handoffInput, context);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        // Both selected entries must be in flight concurrently before either resolves.
        expect(startedEntryIds).toEqual(['entry-a', 'entry-b']);

        // Resolve out of order: B first, then A.
        gates.get('entry-b')!.resolve(presentObservation(entryB.entryRef, sourceInstanceId, 'Entry B'));
        gates.get('entry-a')!.resolve(presentObservation(entryA.entryRef, sourceInstanceId, 'Entry A'));

        const result = await running;
        expect(result.handoff).toMatchObject({ kind: 'unavailable' });
    });

    it('reads selected entry facts concurrently on bulk entries handoffs and preserves unavailableKeys order', async () => {
        const gates = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
        const startedEntryIds: string[] = [];

        const executeAction = vi.fn(async (action: string | PluginContributionRef, input: JsonValue) => {
            const id = actionLocalId(action);
            if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                const entryId = (input as { entryRef: { entryId: string } }).entryRef.entryId;
                startedEntryIds.push(entryId);
                const gate = createDeferred<unknown>();
                gates.set(entryId, gate);
                return await gate.promise;
            }
            if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                return readDetailResponse(sourceInstanceId);
            }
            throw new Error(`Unexpected action ${id}`);
        });

        const ui = {
            version: () => ({ methods: [] }),
            context: async () => ({ targetedContributions: { points: [] } }),
            executeAction,
        } as unknown as PluginClientActionUi;

        const context = {
            ui,
            signal: new AbortController().signal,
        } as unknown as PluginAccountActionContext;

        const handoffInput = TriageRunConfiguredActionInputV1Schema.parse({
            v: 1,
            handoff: {
                task: 'fix',
                configuredActionId: 'custom-fix',
                context: { kind: 'entries', entries: [entryA, entryB], destination: 'oneSessionForAllEntries' },
                evidence: [{ kind: 'entry', entry: entryA }, { kind: 'entry', entry: entryB }],
                sessionChoice: { kind: 'configured' },
                agentChoice: { kind: 'configured' },
                delivery: 'configured',
            },
        });

        const running = createTriageRunConfiguredActionHandler()(handoffInput, context);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        // Both entries must be in flight concurrently before either resolves.
        expect(startedEntryIds).toEqual(['entry-a', 'entry-b']);

        // Resolve both as missing out of order (B first, then A) and verify unavailableKeys stays in [A, B] order.
        gates.get('entry-b')!.resolve({ kind: 'unavailable' });
        gates.get('entry-a')!.resolve({ kind: 'unavailable' });

        const result = await running;
        expect(result).toMatchObject({
            status: 'unavailable',
            reason: 'noEntriesAvailable',
            unavailableKeys: [
                expect.stringContaining('entry-a'),
                expect.stringContaining('entry-b'),
            ],
        });
    });
});
