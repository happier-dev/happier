import { describe, expect, it, vi } from 'vitest';
import {
    TeamCredentialUsageLimitMetricV1Schema,
    TeamCredentialUsageLimitPeriodV1Schema,
    TeamCredentialUsageLimitSubjectKindV1Schema,
} from '@happier-dev/protocol/teams';
import { preparePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';

import {
    evaluateResourcesFromDatabaseInTx,
    loadTeamCredentialUsageAdmissionRequestsInTx,
    parseUsageLimitRows,
    type TeamCredentialUsageLimitInputRow,
} from '@/app/teams/credentials/teamCredentialUsageLimitEvaluation';
import { projectTeamCredentialUsageCoverage } from '@/app/teams/credentials/resourceUsage';
import {
    TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
    TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE,
} from '@/app/usage/usageSourceClassifier';
import {
    readPluginCollectionIndexUsageTransitionInTx,
    readPluginCollectionMutationUsageInTx,
    refreshPluginCollectionIndexUsageInTx,
    type PluginCollectionUsageDelta,
} from '@/app/plugins/data/collections/usageTotals';
import { createScopedUsageEvidenceRowNormalizer, toScopedUsageEventRow } from './query/scopedUsageEventRow';

const NOW = new Date('2026-10-15T12:00:00.000Z');

function makeLimitRow(id: string, resourceId: string, idx: number): TeamCredentialUsageLimitInputRow {
    const periods = ['day', 'week', 'month'] as const;
    const metrics = ['inference_requests', 'total_tokens', 'cost_usd'] as const;
    const subjects = ['resource', 'each_member'] as const;
    return {
        id,
        resourceId,
        subjectKind: subjects[idx % subjects.length]!,
        subjectId: '',
        period: periods[idx % periods.length]!,
        metric: metrics[idx % metrics.length]!,
        maximum: '1000000',
        enabled: true,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
    };
}

function makeUsageDbRow(id: string, resourceId: string, actorAccountId: string, observedAt: Date) {
    return {
        id,
        accountId: actorAccountId,
        sessionId: null,
        observedAt,
        createdAt: observedAt,
        updatedAt: observedAt,
        agentId: 'claude',
        backendMode: 'remote',
        modelId: 'claude-sonnet',
        projectKey: null,
        workspaceId: null,
        machineId: 'machine-1',
        source: TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE,
        scope: 'turn_delta',
        isCumulative: false,
        turnId: null,
        externalKey: `ext-${id}`,
        idempotencyKey: `idem-${id}`,
        executionRunId: null,
        requestCount: 1,
        teamCredentialResourceId: resourceId,
        teamCredentialActorAccountId: actorAccountId,
        teamCredentialExternalApiKeyId: 'ext-key-1',
        teamCredentialSourceCredentialId: null,
        brokerMachineId: null,
        credentialDeliveryMode: 'external_api',
        metadata: { measurement: 'reported' },
        inputTokens: 100,
        outputTokens: 50,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 150,
        reportedCostUsd: 0.02,
        estimatedCostUsd: 0.02,
        invoiceCostUsd: null,
        billingContext: 'api_usage',
        costSource: 'provider_reported',
        currency: 'USD',
        costBreakdown: null,
        contextUsedTokens: null,
        contextWindowTokens: null,
    };
}

describe('W31-U Server Usage, Quota & Metering Cost Contracts', () => {
    it('evaluates multi-resource Team credential usage limits in O(E + sum(L_r * E_r)) with narrow SQL select and zero per-row Zod/stringify churn', async () => {
        const resourceCount = 25;
        const limitsPerResource = 4;
        const eventsPerResource = 16; // 400 total events

        const requests = Array.from({ length: resourceCount }, (_, r) => {
            const resourceId = `res-${r}`;
            return {
                resourceId,
                actorAccountId: `actor-${r % 5}`,
                limits: Array.from({ length: limitsPerResource }, (_, l) => makeLimitRow(`lim-${r}-${l}`, resourceId, l)),
            };
        });

        let observedAtReads = 0;
        const dbRows = Array.from({ length: resourceCount }, (_, r) => {
            const resourceId = `res-${r}`;
            const actorId = `actor-${r % 5}`;
            return Array.from({ length: eventsPerResource }, (_, e) => {
                const baseDate = new Date(NOW.getTime() - (e + 1) * 60_000);
                const trackedDate = new Proxy(baseDate, {
                    get(target, prop, receiver) {
                        if (prop === 'getTime') {
                            return () => {
                                observedAtReads++;
                                return target.getTime();
                            };
                        }
                        const val = Reflect.get(target, prop, receiver);
                        return typeof val === 'function' ? val.bind(target) : val;
                    },
                });
                return makeUsageDbRow(`ev-${r}-${e}`, resourceId, actorId, trackedDate);
            });
        }).flat();

        const usageEventFindManyArgs: unknown[] = [];
        const limitFindManyArgs: unknown[] = [];

        const tx = {
            usageEvent: {
                findMany: vi.fn(async (args: unknown) => {
                    usageEventFindManyArgs.push(args);
                    return dbRows;
                }),
            },
            usageEventTeamCredentialGroupAttribution: {
                findMany: vi.fn(async () => []),
            },
            sessionTurn: {
                findMany: vi.fn(async () => []),
            },
            teamCredentialResource: {
                findMany: vi.fn(async () => requests.map((r) => ({ id: r.resourceId, teamId: 'team-1', custodianAccountId: 'cust-1' }))),
            },
            teamCredentialUsageLimit: {
                findMany: vi.fn(async (args: unknown) => {
                    limitFindManyArgs.push(args);
                    return requests.flatMap((r) => r.limits);
                }),
            },
            teamMembership: {
                findMany: vi.fn(async () => []),
            },
        } as unknown as Parameters<typeof evaluateResourcesFromDatabaseInTx>[0];

        const subjectSpy = vi.spyOn(TeamCredentialUsageLimitSubjectKindV1Schema, 'safeParse');
        const periodSpy = vi.spyOn(TeamCredentialUsageLimitPeriodV1Schema, 'safeParse');
        const metricSpy = vi.spyOn(TeamCredentialUsageLimitMetricV1Schema, 'safeParse');
        let subjectCalls = 0;
        let periodCalls = 0;
        let metricCalls = 0;

        let results: Awaited<ReturnType<typeof evaluateResourcesFromDatabaseInTx>>;
        try {
            await loadTeamCredentialUsageAdmissionRequestsInTx(tx, {
                resourceIds: requests.map((r) => r.resourceId),
                actorAccountId: 'actor-0',
                now: NOW,
            });

            observedAtReads = 0;
            subjectSpy.mockClear();
            periodSpy.mockClear();
            metricSpy.mockClear();

            results = await evaluateResourcesFromDatabaseInTx(tx, { requests, now: NOW });
            subjectCalls = subjectSpy.mock.calls.length;
            periodCalls = periodSpy.mock.calls.length;
            metricCalls = metricSpy.mock.calls.length;
        } finally {
            subjectSpy.mockRestore();
            periodSpy.mockRestore();
            metricSpy.mockRestore();
        }

        expect(results.size).toBe(resourceCount);
        for (const req of requests) {
            const evalResult = results.get(req.resourceId);
            expect(evalResult?.ok).toBe(true);
            expect(evalResult && 'applied' in evalResult ? evalResult.applied.length : 0).toBe(limitsPerResource);
        }

        expect(usageEventFindManyArgs.length).toBeGreaterThan(0);
        for (const arg of usageEventFindManyArgs) {
            expect((arg as { select?: Record<string, boolean> }).select).toBeDefined();
            expect((arg as { select?: Record<string, boolean> }).select?.idempotencyKey).toBeUndefined();
            expect((arg as { select?: Record<string, boolean> }).select?.accountId).toBeUndefined();
        }
        expect(limitFindManyArgs.length).toBe(1);
        expect((limitFindManyArgs[0] as { select?: Record<string, boolean> }).select).toBeDefined();
        expect((limitFindManyArgs[0] as { select?: Record<string, boolean> }).select?.updatedAt).toBeUndefined();

        expect(subjectCalls).toBe(0);
        expect(periodCalls).toBe(0);
        expect(metricCalls).toBe(0);

        expect(() => parseUsageLimitRows([{ ...makeLimitRow('bad', 'res-0', 0), metric: 'invalid_metric' }]))
            .toThrow('invalid Team credential usage limit row: bad');

        // Old code: O(R * L * E) = 25 * 4 * 400 = 40,000+ scans inside limit measurement (~48,000 total with fold sort).
        // Fixed code: groups events by resourceId once -> ~10,245 total (~25x reduction in limit scans).
        expect(observedAtReads).toBeLessThan(15_000);
    });

    it('projects Team credential usage coverage with zero per-row JSON.stringify key allocations', () => {
        const rows = Array.from({ length: 300 }, (_, i) =>
            toScopedUsageEventRow(makeUsageDbRow(
                `cov-${i}`,
                'res-1',
                'actor-1',
                new Date(NOW.getTime() - i * 1000),
            )),
        ).map((row, i) => i % 2 === 0
            ? { ...row, source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE, externalKey: `ext-${Math.floor(i / 2)}` }
            : { ...row, source: TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE, externalKey: `ext-${Math.floor(i / 2)}` });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let stringifyCalls = 0;
        let coverage: ReturnType<typeof projectTeamCredentialUsageCoverage>;
        try {
            coverage = projectTeamCredentialUsageCoverage(rows, { directUsePossible: false });
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            stringifySpy.mockRestore();
        }

        expect(coverage.requestAdmissionCount).toBe(150);
        expect(coverage.externalTerminalObservationCount).toBe(150);
        expect(coverage.unobservedExternalRequestCount).toBe(0);
        expect(coverage.tokenCoverage).toBe('complete');
        expect(coverage.costCoverage).toBe('complete');
        expect(stringifyCalls).toBe(0);
    });

    it('batches plugin collection index usage refresh into 1 query (N -> 1), avoids O(S*P*E) transition scans, and parallelizes narrow mutation usage reads', async () => {
        const stateCount = 8;
        const { normalized } = preparePluginAccountCollectionContractV1({
            pluginId: 'plugin.test',
            contribution: {
                id: 'items',
                schemaVersion: 1,
                schema: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        kind: { type: 'string' },
                    },
                    required: ['id', 'kind'],
                    additionalProperties: false,
                },
                rowIdField: 'id',
                serverReadable: ['kind'],
                indexes: Array.from({ length: stateCount }, (_, i) => ({
                    id: `idx-${i}`,
                    fields: [{ field: 'kind', direction: 'asc' as const }],
                })),
                quota: {
                    maxRowsByIndexPrefix: Array.from({ length: stateCount }, (_, i) => ({
                        indexId: `idx-${i}`,
                        prefix: [`k-${i % 4}`],
                        maxRows: 100,
                    })),
                },
            },
        });

        const contractRow = {
            id: 'contract-1',
            pluginId: 'plugin.test',
            collectionId: 'items',
            contractDigest: normalized.contractDigest,
            schemaVersion: normalized.schemaVersion,
            normalizedSchema: normalized.schema,
            indexes: normalized.indexes,
            relations: normalized.relations,
            privacyProjection: {
                v: 1,
                rowIdField: normalized.rowIdField,
                serverReadable: normalized.serverReadable,
                uiQueries: normalized.uiQueries,
                quota: normalized.quota,
                readableSchemaVersions: normalized.readableSchemaVersions,
                migrations: normalized.migrations,
                identityFields: normalized.identityFields,
            },
        };

        const indexStates = Array.from({ length: stateCount }, (_, i) => ({
            id: `state-${i}`,
            accountId: 'acc-1',
            pluginId: 'plugin.test',
            collectionId: 'items',
            indexId: `idx-${i}`,
            contractId: 'contract-1',
            contractDigest: normalized.contractDigest,
            buildState: 'ready',
            indexedThroughRevision: 10,
            quotaPrefixCounts: {},
            contract: contractRow,
        }));

        const entryFindMany = vi.fn(async (args: { where: { indexStateId: string | { in: string[] } } }) => {
            if (typeof args.where.indexStateId === 'string') {
                return [{ indexStateId: args.where.indexStateId, encodedSortKey: new Uint8Array([1, 2, 3]) }];
            }
            return args.where.indexStateId.in.map((id) => ({
                indexStateId: id,
                encodedSortKey: new Uint8Array([1, 2, 3]),
            }));
        });
        const stateUpdate = vi.fn(async () => ({}));
        const tx = {
            pluginCollectionIndexState: {
                findMany: vi.fn(async () => indexStates),
                update: stateUpdate,
            },
            pluginCollectionIndexEntry: {
                findMany: entryFindMany,
            },
        } as unknown as Parameters<typeof refreshPluginCollectionIndexUsageInTx>[0]['tx'];

        await refreshPluginCollectionIndexUsageInTx({
            tx,
            accountId: 'acc-1',
            indexStateIds: indexStates.map((s) => s.id),
        });

        // Old code: 20 sequential pluginCollectionIndexEntry.findMany calls (N+1). Fixed: 1.
        expect(entryFindMany).toHaveBeenCalledTimes(1);

        let stateIdReads = 0;
        const makeDeltaEntry = (indexStateId: string) => new Proxy(
            { indexStateId, encodedSortKey: new Uint8Array([0x01, 0x02]) },
            {
                get(target, prop, receiver) {
                    if (prop === 'indexStateId') stateIdReads++;
                    return Reflect.get(target, prop, receiver);
                },
            },
        );
        const delta: PluginCollectionUsageDelta = {
            rows: 0n,
            encodedBytes: 0n,
            collections: new Map(),
            contracts: new Map(),
            before: {
                rows: [],
                indexEntries: Array.from({ length: 200 }, (_, i) => makeDeltaEntry(`state-${i % stateCount}`)),
            },
            after: {
                rows: [],
                indexEntries: Array.from({ length: 200 }, (_, i) => makeDeltaEntry(`state-${i % stateCount}`)),
            },
        };
        await readPluginCollectionIndexUsageTransitionInTx({ tx, accountId: 'acc-1', delta });
        expect(stateIdReads).toBeLessThan(1_500);

        let activeReads = 0;
        let maxConcurrentReads = 0;
        const usageFindManyArgs: unknown[] = [];
        const contractUsageFindManyArgs: unknown[] = [];
        const trackConcurrency = async <T,>(result: T): Promise<T> => {
            activeReads++;
            maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
            await Promise.resolve();
            activeReads--;
            return result;
        };
        const mutTx = {
            account: {
                findUniqueOrThrow: vi.fn(() => trackConcurrency({ pluginCollectionRows: 1n, pluginCollectionEncodedBytes: 10n })),
            },
            pluginCollectionUsage: {
                findMany: vi.fn((args: unknown) => {
                    usageFindManyArgs.push(args);
                    return trackConcurrency([]);
                }),
            },
            pluginCollectionContractUsage: {
                findMany: vi.fn((args: unknown) => {
                    contractUsageFindManyArgs.push(args);
                    return trackConcurrency([]);
                }),
            },
        } as unknown as Parameters<typeof readPluginCollectionMutationUsageInTx>[0]['tx'];

        await readPluginCollectionMutationUsageInTx({
            tx: mutTx,
            accountId: 'acc-1',
            changedRows: { rows: [], indexEntries: [] },
        });
        expect(maxConcurrentReads).toBe(3);
        expect((usageFindManyArgs[0] as { select?: Record<string, boolean> }).select).toBeDefined();
        expect((contractUsageFindManyArgs[0] as { select?: Record<string, boolean> }).select).toBeDefined();
    });

    it('avoids Object.keys/fromEntries churn when normalizing scoped usage metadata', () => {
        const normalize = createScopedUsageEvidenceRowNormalizer();
        const subject = {
            kind: 'native' as const,
            machineId: 'machine-1',
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'root',
            nativeSessionKey: 'native-1',
        };
        // Warm the 1 distinct native subject once before measuring per-row metadata normalization.
        normalize({
            agentId: 'codex',
            metadata: { usageAccounting: { path: 'native', status: 'available' }, accountingSubject: subject },
        });
        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        const keysSpy = vi.spyOn(Object, 'keys');
        let fromEntriesCalls = 0;
        let keysCalls = 0;
        try {
            for (let i = 0; i < 500; i++) {
                const admitted = normalize({
                    agentId: 'codex',
                    metadata: {
                        usageAccounting: { path: 'native', status: 'available' },
                        accountingSubject: subject,
                        ...(i < 10 ? { extraDiag: i } : {}),
                    },
                });
                expect(admitted.accountingEvidence.subject?.nativeSessionKey).toBe('native-1');
            }
            fromEntriesCalls = fromEntriesSpy.mock.calls.length;
            keysCalls = keysSpy.mock.calls.length;
        } finally {
            fromEntriesSpy.mockRestore();
            keysSpy.mockRestore();
        }
        // Old code: 10 Object.fromEntries calls + 500+ Object.keys calls inside normalizeScopedUsageMetadata.
        expect(fromEntriesCalls).toBe(0);
        expect(keysCalls).toBeLessThan(20);
    });
});
