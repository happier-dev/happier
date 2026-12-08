import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';

const state = vi.hoisted(() => ({
    activeDbOps: 0,
    maxConcurrentDbOps: 0,
    activeTxQueries: 0,
    maxConcurrentTxQueries: 0,
}));

const trackDbOp = async <T>(work: () => Promise<T>): Promise<T> => {
    state.activeDbOps += 1;
    state.maxConcurrentDbOps = Math.max(state.maxConcurrentDbOps, state.activeDbOps);
    await new Promise(resolve => setTimeout(resolve, 15));
    try {
        return await work();
    } finally {
        state.activeDbOps -= 1;
    }
};

vi.mock('@/storage/db', () => ({
    db: {
        automationEventSourceStatus: {
            findMany: async () => trackDbOp(async () => []),
        },
        pluginWebhookEndpoint: {
            findMany: async () => trackDbOp(async () => []),
        },
        automationEventSourceCatalogStatus: {
            findMany: async () => trackDbOp(async () => []),
        },
    },
}));

vi.mock('./automationEventPayloadSchemaProjection', () => ({
    loadAutomationEventPayloadSchemas: async () => trackDbOp(async () => new Map()),
}));

import { loadAutomationEventStatusProjections } from './automationEventStatusProjection';

const sampleAutomation = {
    id: 'auto-1',
    accountId: 'acc-1',
    triggers: [{
        id: 'trg-1',
        kind: 'pluginEvent',
        revision: 1,
        observationTransport: 'checkpointedPull',
        eventPluginId: 'com.acme.plugin',
        eventLocalId: 'repo.event',
        sourceSelectorId: 'sel-1',
        sourceContractVersion: 1,
        watcherMachineId: 'mach-1',
        watcherMachineInstallationId: 'inst-1',
        watcherPluginId: 'com.acme.plugin',
        watcherMaterializationId: 'mat-1',
        webhookEndpointId: null,
    }],
} as unknown as Parameters<typeof loadAutomationEventStatusProjections>[0]['automations'][number];

describe('loadAutomationEventStatusProjections concurrency & tx safety', () => {
    it('overlaps payload schema reads with catalog/source status reads outside tx', async () => {
        state.activeDbOps = 0;
        state.maxConcurrentDbOps = 0;

        await loadAutomationEventStatusProjections({
            automations: [sampleAutomation],
            includePayloadSchemas: true,
        });

        expect(state.maxConcurrentDbOps).toBeGreaterThanOrEqual(2);
    });

    it('keeps all Prisma queries sequential when invoked inside an interactive tx', async () => {
        state.activeTxQueries = 0;
        state.maxConcurrentTxQueries = 0;

        const trackTxQuery = async <T>(work: () => Promise<T>): Promise<T> => {
            state.activeTxQueries += 1;
            state.maxConcurrentTxQueries = Math.max(state.maxConcurrentTxQueries, state.activeTxQueries);
            await Promise.resolve();
            try {
                return await work();
            } finally {
                state.activeTxQueries -= 1;
            }
        };

        const tx = {
            automationEventSourceStatus: {
                findMany: async () => trackTxQuery(async () => []),
            },
            pluginWebhookEndpoint: {
                findMany: async () => trackTxQuery(async () => []),
            },
            automationEventSourceCatalogStatus: {
                findMany: async () => trackTxQuery(async () => []),
            },
        } as unknown as Tx;

        const durablePushAutomation = {
            ...sampleAutomation,
            triggers: [{
                ...sampleAutomation.triggers[0],
                observationTransport: 'durablePush',
                watcherMachineId: null,
                watcherMachineInstallationId: null,
                watcherPluginId: null,
                watcherMaterializationId: null,
                webhookEndpointId: 'ep-1',
            }],
        } as unknown as typeof sampleAutomation;

        await loadAutomationEventStatusProjections({
            automations: [sampleAutomation, durablePushAutomation],
            tx,
        });

        expect(state.maxConcurrentTxQueries).toBe(1);
    });
});
