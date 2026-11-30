import { describe, expect, it, vi } from 'vitest';

const txState = vi.hoisted(() => ({
    activeQueries: 0,
    maxConcurrentQueries: 0,
    triggerFindManyCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/storage/inTx', () => ({
    inTx: async <T,>(fn: (tx: unknown) => Promise<T>) => {
        const track = async <R,>(work: () => Promise<R>): Promise<R> => {
            txState.activeQueries += 1;
            txState.maxConcurrentQueries = Math.max(txState.maxConcurrentQueries, txState.activeQueries);
            await Promise.resolve();
            try {
                return await work();
            } finally {
                txState.activeQueries -= 1;
            }
        };
        const tx = {
            simpleCache: {
                findUnique: async () => track(async () => null),
            },
            automationTrigger: {
                findMany: async (args: Record<string, unknown>) => track(async () => {
                    txState.triggerFindManyCalls.push(args);
                    const where = args.where as { id?: { gt?: string }; kind?: string } | undefined;
                    if (where?.kind === 'sessionLifecycle') return [];
                    const gt = where?.id?.gt;
                    const rows = [
                        { id: 't-1', subjectKind: 'session', subjectKey: 'session:home:s-1', reachesOthers: false,
                            automation: { id: 'a-1', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                        { id: 't-2', subjectKind: 'session', subjectKey: 'session:home:s-1', reachesOthers: false,
                            automation: { id: 'a-2', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                        { id: 't-3', subjectKind: 'session', subjectKey: 'session:home:s-1', reachesOthers: false,
                            automation: { id: 'a-3', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                    ];
                    return rows.filter(row => !gt || row.id > gt);
                }),
            },
            automation: {
                findMany: async () => track(async () => []),
            },
        };
        return fn(tx);
    },
}));

vi.mock('./automationSharedWorkflowSummaries', () => ({
    readWorkflowSummaryArtifactAccessInTx: async () => new Map(),
    readAutomationActorConsentReferencesInTx: async () => [],
    workflowSummaryArtifactCandidateKinds: [],
    redactSharedWorkflowTriggerSubject: (s: unknown) => s,
}));

vi.mock('./automationEventStatusProjection', () => ({
    loadAutomationEventStatusProjections: async () => {
        txState.activeQueries += 1;
        txState.maxConcurrentQueries = Math.max(txState.maxConcurrentQueries, txState.activeQueries);
        await Promise.resolve();
        txState.activeQueries -= 1;
        return new Map();
    },
}));

vi.mock('./automationSessionLifecycleStatusProjection', () => ({
    loadAutomationSessionLifecycleStatusProjections: async () => {
        txState.activeQueries += 1;
        txState.maxConcurrentQueries = Math.max(txState.maxConcurrentQueries, txState.activeQueries);
        await Promise.resolve();
        txState.activeQueries -= 1;
        return new Map();
    },
}));

vi.mock('@/app/serverIdentity/serverIdentity', () => ({
    readCurrentServerIdentityId: async () => 'home',
}));

vi.mock('@/app/workflows/workflowRunService', () => ({
    appendBoundedPage: ({ emptyPage }: { emptyPage: (cursor?: string | null) => unknown }) => emptyPage(null),
    summarizeWorkflowRuns: async () => ({ triggerSummaries: [], remainingTriggerIds: [] }),
}));

import { listAutomationAttachedTriggers } from './automationAttachedTriggerQuery';

describe('automationAttachedTriggerQuery perf contracts (W2-15)', () => {
    it('starts subject continuation pages at params.cursor without rescanning page 1 and keeps Prisma tx queries sequential', async () => {
        txState.activeQueries = 0;
        txState.maxConcurrentQueries = 0;
        txState.triggerFindManyCalls = [];

        await listAutomationAttachedTriggers({
            accountId: 'acc-1',
            subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
            limit: 1,
            cursor: 't-1',
        });

        expect(txState.maxConcurrentQueries).toBe(1);
        expect(txState.triggerFindManyCalls.length).toBeGreaterThanOrEqual(1);
        for (const call of txState.triggerFindManyCalls) {
            expect((call.where as { id?: { gt?: string } })?.id?.gt).toBe('t-1');
        }
    });

    it('merges session subject, sessionLifecycle account, and lifetime triggers into 1 sequential AutomationTrigger query', async () => {
        txState.activeQueries = 0;
        txState.maxConcurrentQueries = 0;
        txState.triggerFindManyCalls = [];

        await listAutomationAttachedTriggers({
            accountId: 'acc-1',
            subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
        });

        expect(txState.maxConcurrentQueries).toBe(1);
        expect(txState.triggerFindManyCalls).toHaveLength(1);
    });
});
