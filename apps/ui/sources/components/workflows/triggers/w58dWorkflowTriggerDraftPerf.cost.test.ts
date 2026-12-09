import { describe, expect, it } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import {
    captureWorkflowTriggerSnapshot,
    projectWorkflowTriggerRows,
    restoreWorkflowTriggerSnapshot,
    type WorkflowTriggerDraft,
} from './workflowTriggerDraft';

const PROJECT = { machineId: 'machine-1', directory: '/src/happier' } as unknown as NonNullable<WorkflowTriggerSetV1['project']>;

function makeSavedTrigger(index: number) {
    return {
        id: AutomationTriggerIdSchema.parse(`trig-${index}`),
        revision: 1,
        enabled: true,
        createdAt: index + 1,
        updatedAt: index + 1,
        nextRunAt: null,
        triggerDefinitionEnvelope: null,
        kind: 'schedule' as const,
        schedule: { kind: 'cron' as const, scheduleExpr: '0 2 * * *', everyMs: null, timezone: 'Europe/Zurich' },
    };
}

function countIndexReads<T>(items: readonly T[]): Readonly<{ proxy: readonly T[]; getReads: () => number; reset: () => void }> {
    let reads = 0;
    const proxy = new Proxy(items, {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                reads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    return {
        proxy,
        getReads: () => reads,
        reset: () => {
            reads = 0;
        },
    };
}

describe('W58-D workflowTriggerDraft O(N) cost contract', () => {
    it('avoids O(N^2) removes.includes and triggers.find scans during snapshot capture, row projection, and restore', () => {
        const N = 200;
        const rawTriggers = Array.from({ length: N }, (_, i) => makeSavedTrigger(i));
        const rawRemoves = Array.from({ length: N / 2 }, (_, i) => AutomationTriggerIdSchema.parse(`trig-${i * 2}`));

        const triggersCounter = countIndexReads(rawTriggers);
        const removesCounter = countIndexReads(rawRemoves);

        const set = {
            automationId: 'set-w58d',
            revision: 1,
            enabled: true,
            health: 'available',
            project: PROJECT,
            triggers: triggersCounter.proxy,
        } as unknown as WorkflowTriggerSetV1;

        const draft: WorkflowTriggerDraft = {
            adds: [],
            updates: {},
            removes: removesCounter.proxy,
        };

        // 1. captureWorkflowTriggerSnapshot: before O(N * R) ~ 15,000+ reads on removes; after O(N + R) = 100 reads.
        removesCounter.reset();
        const snapshot = captureWorkflowTriggerSnapshot(set, draft, (clientId, triggerId) => ({ clientId, triggerId }));
        expect(snapshot.rows).toHaveLength(N / 2);
        expect(removesCounter.getReads()).toBeLessThanOrEqual(rawRemoves.length * 2);

        // 2. projectWorkflowTriggerRows: before O(N * R) ~ 15,000+ reads on removes; after O(N + R) = 100 reads.
        removesCounter.reset();
        const rows = projectWorkflowTriggerRows(set, draft);
        expect(rows).toHaveLength(N / 2);
        expect(removesCounter.getReads()).toBeLessThanOrEqual(rawRemoves.length * 2);

        // 3. restoreWorkflowTriggerSnapshot: before O(S * N) ~ 10,000+ reads on triggers; after O(S + N) <= 400 reads.
        triggersCounter.reset();
        const restored = restoreWorkflowTriggerSnapshot(set, snapshot);
        expect(restored.removes).toHaveLength(N / 2);
        expect(restored.adds).toEqual([]);
        expect(restored.updates).toEqual({});
        expect(triggersCounter.getReads()).toBeLessThanOrEqual(N * 3);
    });
});
