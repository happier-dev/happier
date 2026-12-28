import { describe, expect, it, vi } from 'vitest';
import { automationSubjectKeyV1 } from '@happier-dev/protocol/automations/automationSubjectV1';

import { automationPullRequestWatchDeadlineWhere } from './automationPullRequestWatch';

const txState = vi.hoisted(() => ({
    activeQueries: 0,
    maxConcurrentQueries: 0,
    triggerFindManyCalls: [] as Array<Record<string, unknown>>,
    automationFindManyCalls: [] as Array<Record<string, unknown>>,
    totalTriggerRowsReturned: 0,
    customRowsByBranch: null as null | {
        session?: Array<Record<string, unknown>>;
        broad?: Array<Record<string, unknown>>;
        lifetime?: Array<Record<string, unknown>>;
    },
}));

vi.mock('@/storage/inTx', () => {
    const runTx = async <T,>(fn: (tx: unknown) => Promise<T>) => {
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
        const applyCursorAndTake = <TRow extends Record<string, unknown> & { id: string }>(rows: readonly TRow[], args: Record<string, unknown>): TRow[] => {
            const where = args.where as {
                id?: { gt?: string };
                NOT?: { OR?: Array<Record<string, { not?: unknown }>> };
            } | undefined;
            const gt = where?.id?.gt;
            const notOr = where?.NOT?.OR ?? [];
            const filtered = rows.filter(row => {
                if (gt && !(row.id > gt)) return false;
                for (const clause of notOr) {
                    for (const [field, cond] of Object.entries(clause)) {
                        if (cond && 'not' in cond && row[field] !== cond.not) return false;
                    }
                }
                return true;
            });
            const take = typeof args.take === 'number' ? args.take : undefined;
            const result = take === undefined ? filtered : filtered.slice(0, take);
            txState.totalTriggerRowsReturned += result.length;
            return result;
        };
        const tx = {
            simpleCache: {
                findUnique: async () => track(async () => null),
            },
            automationTrigger: {
                findMany: async (args: Record<string, unknown>) => track(async () => {
                    txState.triggerFindManyCalls.push(args);
                    const where = args.where as { id?: { gt?: string }; kind?: string; subjectKind?: string | null; automationId?: unknown } | undefined;
                    if (txState.customRowsByBranch !== null) {
                        if (where?.subjectKind === 'session') {
                            return applyCursorAndTake((txState.customRowsByBranch.session ?? []) as Array<{ id: string }>, args);
                        }
                        if (where?.automationId === 'a-broad') {
                            return applyCursorAndTake((txState.customRowsByBranch.broad ?? []) as Array<{ id: string }>, args);
                        }
                        if (where?.automationId === 'a-life') {
                            return applyCursorAndTake((txState.customRowsByBranch.lifetime ?? []) as Array<{ id: string }>, args);
                        }
                        return [];
                    }
                    if (where?.subjectKind === 'session') {
                        const rows = [
                            { id: 't-1', subjectKind: 'session', subjectKey: 'session:home:s-1', reachesOthers: false,
                                automation: { id: 'a-1', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                            { id: 't-2', subjectKind: 'session', subjectKey: 'session:home:s-1', reachesOthers: false,
                                automation: { id: 'a-2', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                            { id: 't-3', subjectKind: 'session', subjectKey: 'session:home:s-1', reachesOthers: false,
                                automation: { id: 'a-3', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                        ];
                        return applyCursorAndTake(rows, args);
                    }
                    if (where?.automationId === 'a-broad') {
                        const rows = [
                            { id: 't-2', kind: 'sessionLifecycle', consentForAutomationId: null, subjectKind: null, subjectKey: null, reachesOthers: false,
                                automation: { id: 'a-broad', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null } },
                        ];
                        return applyCursorAndTake(rows, args);
                    }
                    if (where?.automationId === 'a-life') {
                        const rows = [
                            { id: 't-4', consentForAutomationId: null, subjectKind: null, subjectKey: null, reachesOthers: false,
                                automation: { id: 'a-life', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: 's-1' } },
                        ];
                        return applyCursorAndTake(rows, args);
                    }
                    return [];
                }),
            },
            automation: {
                findMany: async (args: Record<string, unknown>) => track(async () => {
                    txState.automationFindManyCalls.push(args);
                    const where = args.where as { scopeSessionId?: string | null; id?: unknown } | undefined;
                    if (where?.id !== undefined) return [];
                    if (where?.scopeSessionId === null) {
                        if (txState.customRowsByBranch && !txState.customRowsByBranch.broad) return [];
                        return [{ id: 'a-broad' }];
                    }
                    if (where?.scopeSessionId === 's-1') {
                        if (txState.customRowsByBranch && !txState.customRowsByBranch.lifetime) return [];
                        return [{ id: 'a-life' }];
                    }
                    return [];
                }),
            },
        };
        return fn(tx);
    };
    return { inTx: runTx, inReadSnapshot: runTx };
});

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
    appendBoundedPage: ({ candidates }: { candidates: unknown[] }) => ({ rows: candidates, shortened: false }),
    summarizeWorkflowRuns: async () => ({ triggerSummaries: [], remainingTriggerIds: [] }),
}));

import { listAutomationAttachedTriggers } from './automationAttachedTriggerQuery';

describe('automationAttachedTriggerQuery perf contracts (W2-15)', () => {
    it('starts subject continuation pages at params.cursor without rescanning page 1 and keeps Prisma tx queries sequential', async () => {
        txState.activeQueries = 0;
        txState.maxConcurrentQueries = 0;
        txState.triggerFindManyCalls = [];
        txState.automationFindManyCalls = [];
        txState.totalTriggerRowsReturned = 0;
        txState.customRowsByBranch = null;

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
            expect(typeof call.take).toBe('number');
            expect(call.take as number).toBeLessThanOrEqual(2);
        }
    });

    it('splits session subject, sessionLifecycle account, and lifetime triggers into sequential indexed queries without unindexed OR', async () => {
        txState.activeQueries = 0;
        txState.maxConcurrentQueries = 0;
        txState.triggerFindManyCalls = [];
        txState.automationFindManyCalls = [];
        txState.totalTriggerRowsReturned = 0;
        txState.customRowsByBranch = null;

        await listAutomationAttachedTriggers({
            accountId: 'acc-1',
            subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
        });

        expect(txState.maxConcurrentQueries).toBe(1);
        expect(txState.triggerFindManyCalls).toHaveLength(3);
        for (const call of txState.triggerFindManyCalls) {
            expect((call.where as { OR?: unknown })?.OR).toBeUndefined();
            expect(call.orderBy).toEqual({ id: 'asc' });
            expect(typeof call.take).toBe('number');
        }
        expect(txState.triggerFindManyCalls[0]?.where).toMatchObject({
            subjectKind: 'session',
            subjectKey: automationSubjectKeyV1({ kind: 'session', serverId: 'home', sessionId: 's-1' }),
        });
        expect(txState.triggerFindManyCalls[1]?.where).toMatchObject({
            automationId: 'a-broad',
            deletedAt: null,
            definitionEnvelope: { not: null },
            NOT: {
                OR: [
                    { kind: { not: 'sessionLifecycle' } },
                    { consentForAutomationId: { not: null } },
                    { subjectKind: { not: null } },
                    { subjectKey: { not: null } },
                ],
            },
        });
        expect(txState.triggerFindManyCalls[2]?.where).toMatchObject({
            automationId: 'a-life',
            deletedAt: null,
            NOT: {
                OR: [
                    automationPullRequestWatchDeadlineWhere,
                    { consentForAutomationId: { not: null } },
                    { subjectKind: { not: null } },
                    { subjectKey: { not: null } },
                ],
            },
        });
    });

    it('keeps broad and lifetime candidate queries strictly take-bounded (O(M) rows returned) across multi-page cursor walks and initial scans', async () => {
        const pageSize = 20;
        const count = 200;

        // 1. Broad multi-page walk (M = 200, pageSize = 20)
        txState.activeQueries = 0;
        txState.maxConcurrentQueries = 0;
        txState.triggerFindManyCalls = [];
        txState.automationFindManyCalls = [];
        txState.totalTriggerRowsReturned = 0;
        txState.customRowsByBranch = {
            broad: Array.from({ length: count }, (_, i) => ({
                id: `b-${String(i).padStart(4, '0')}`,
                kind: 'sessionLifecycle',
                consentForAutomationId: null,
                subjectKind: null,
                subjectKey: null,
                reachesOthers: false,
                automation: { id: 'a-broad', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null },
            })),
        };
        let cursor: string | null = null;
        let pages = 0;
        do {
            const page = await listAutomationAttachedTriggers({
                accountId: 'acc-1',
                subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
                limit: pageSize,
                ...(cursor === null ? {} : { cursor }),
            });
            cursor = page.nextCursor;
            pages += 1;
            expect(pages).toBeLessThan(20);
        } while (cursor !== null);
        expect(pages).toBe(count / pageSize);
        for (const call of txState.triggerFindManyCalls) {
            expect(typeof call.take).toBe('number');
            expect(call.take as number).toBeLessThanOrEqual(pageSize + 1);
            expect(call.orderBy).toEqual({ id: 'asc' });
        }
        expect(txState.totalTriggerRowsReturned).toBeLessThanOrEqual(count + pageSize);

        // 2. Lifetime multi-page walk (M = 200, pageSize = 20)
        txState.triggerFindManyCalls = [];
        txState.totalTriggerRowsReturned = 0;
        txState.customRowsByBranch = {
            lifetime: Array.from({ length: count }, (_, i) => ({
                id: `l-${String(i).padStart(4, '0')}`,
                consentForAutomationId: null,
                subjectKind: null,
                subjectKey: null,
                reachesOthers: false,
                automation: { id: 'a-life', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: 's-1' },
            })),
        };
        cursor = null;
        pages = 0;
        do {
            const page = await listAutomationAttachedTriggers({
                accountId: 'acc-1',
                subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
                limit: pageSize,
                ...(cursor === null ? {} : { cursor }),
            });
            cursor = page.nextCursor;
            pages += 1;
            expect(pages).toBeLessThan(20);
        } while (cursor !== null);
        expect(pages).toBe(count / pageSize);
        for (const call of txState.triggerFindManyCalls) {
            expect(typeof call.take).toBe('number');
            expect(call.take as number).toBeLessThanOrEqual(pageSize + 1);
            expect(call.orderBy).toEqual({ id: 'asc' });
        }
        expect(txState.totalTriggerRowsReturned).toBeLessThanOrEqual(count + pageSize);

        // 3. Initial scan (cursor: null, default limit = 100) on M = 500 eligible broad rows
        txState.triggerFindManyCalls = [];
        txState.totalTriggerRowsReturned = 0;
        txState.customRowsByBranch = {
            broad: Array.from({ length: 500 }, (_, i) => ({
                id: `init-${String(i).padStart(4, '0')}`,
                kind: 'sessionLifecycle',
                consentForAutomationId: null,
                subjectKind: null,
                subjectKey: null,
                reachesOthers: false,
                automation: { id: 'a-broad', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null },
            })),
        };
        const initialPage = await listAutomationAttachedTriggers({
            accountId: 'acc-1',
            subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
        });
        expect(initialPage.nextCursor).toBe('init-0099');
        expect(txState.totalTriggerRowsReturned).toBeLessThanOrEqual(101);

        // 4. Selective-empty: 500 wrong-kind/wrong-subject rows materialize 0 DB rows across 1 query per arm
        txState.triggerFindManyCalls = [];
        txState.totalTriggerRowsReturned = 0;
        txState.customRowsByBranch = {
            broad: Array.from({ length: 500 }, (_, i) => ({
                id: `wrong-${String(i).padStart(4, '0')}`,
                kind: 'pluginEvent',
                consentForAutomationId: null,
                subjectKind: 'session',
                subjectKey: `session:home:other-${i}`,
                reachesOthers: false,
                automation: { id: 'a-broad', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: null },
            })),
            lifetime: Array.from({ length: 200 }, (_, i) => ({
                id: `wrong-l-${String(i).padStart(4, '0')}`,
                kind: 'pluginEvent',
                consentForAutomationId: null,
                subjectKind: 'session',
                subjectKey: `session:home:other-l-${i}`,
                reachesOthers: false,
                automation: { id: 'a-life', accountId: 'acc-1', workflowDefinitionId: null, scopeSessionId: 's-1' },
            })),
        };
        const emptyPage = await listAutomationAttachedTriggers({
            accountId: 'acc-1',
            subject: { kind: 'session', serverId: 'home', sessionId: 's-1' },
        });
        expect(emptyPage.attached).toEqual([]);
        expect(emptyPage.nextCursor).toBeNull();
        expect(txState.totalTriggerRowsReturned).toBe(0);
        expect(txState.triggerFindManyCalls).toHaveLength(3); // 1 scalar + 1 broad + 1 lifetime
        txState.customRowsByBranch = null;
    });
});
