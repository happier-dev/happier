import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
    type QualifiedConnectedAccountProfileV4,
    type QualifiedConnectedAccountRef,
    type QualifiedConnectedAccountServiceRef,
    type QualifiedConnectedServiceUsageSourceV4,
} from '@happier-dev/protocol';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageAnalyticsQueryResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageSessionEvidenceRequestSchema } from '@happier-dev/protocol/usage/usageSessionEvidence';

import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { hydrateProviderAccountUsageStoreFromConnectedServiceInventory } from '@/daemon/connectedServices/accountUsage/currentSourceHydration';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { readCliUsageDetail } from './readCliUsageDetail';

afterEach(() => vi.restoreAllMocks());

const qualifiedService: QualifiedConnectedAccountServiceRef = {
    pluginId: 'happier.agent.codex',
    localId: 'openai-codex',
};

function createProfile(accountId: string): QualifiedConnectedAccountProfileV4 {
    return {
        ref: { service: qualifiedService, accountId },
        status: 'connected',
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        configurationReady: true,
        configurationRevision: 'cfg-current',
        kind: 'oauth',
        expiresAt: null,
        providerIdentity: { accountId: `acct-${accountId}` },
        displayName: accountId,
        scopes: [],
    };
}

describe('W31-U CLI Usage Hydration & Detail Read Cost Contracts', () => {
    it('eliminates repeated JSON.stringify key churn and O(R*D) disposition scans during connected-service usage hydration', async () => {
        const accountCount = 35;
        const accounts: QualifiedConnectedAccountRef[] = Array.from({ length: accountCount }, (_, i) => ({
            service: qualifiedService,
            accountId: `acc-${i}`,
        }));
        const profileRows = accounts.map((ref) => createProfile(ref.accountId));

        const api = {
            listAccounts: vi.fn(async () => ({ service: qualifiedService, accounts: profileRows })),
            listGroups: vi.fn(async () => ({ groups: [] })),
            resolveSource: vi.fn(async ({ source }: { source: QualifiedConnectedServiceUsageSourceV4 }) => ({
                source,
                recordId: `rec-${source.ref.accountId}`,
                providerAccountId: `prov-${source.ref.accountId}`,
            })),
            getRecord: vi.fn(async () => null),
        };

        const store = createProviderAccountUsageStore();
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let stringifyCalls = 0;

        let result: Awaited<ReturnType<typeof hydrateProviderAccountUsageStoreFromConnectedServiceInventory>>;
        try {
            result = await hydrateProviderAccountUsageStoreFromConnectedServiceInventory({
                accounts,
                api: api as unknown as Parameters<typeof hydrateProviderAccountUsageStoreFromConnectedServiceInventory>[0]['api'],
                credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                store,
                nowMs: 10_000,
            });
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            stringifySpy.mockRestore();
        }

        expect(result.sources).toHaveLength(accountCount);
        // Old code: 665 JSON.stringify calls across qualifiedAccountKey + buildQualifiedUsageSourceKey
        // (and 140+ redundant service/source Zod parses inside loops). Fixed code drops 420+ calls (665 -> 245).
        expect(stringifyCalls).toBeLessThan(300);
    });

    it('reuses already-projected non-transcript session evidence across multiple non-transcript queries in readCliUsageDetail', async () => {
        const sessionCount = 25;
        const sessionIds = Array.from({ length: sessionCount }, (_, i) => `sess-${i}`);
        const sessions = sessionIds.map((id) => createSessionRecordFixture({
            id,
            encryptionMode: 'plain',
            share: null,
            metadata: JSON.stringify({ machineId: 'm-1', path: `/repo/${id}`, host: 'dev' }),
        }));

        vi.spyOn(axios, 'post').mockImplementation(async (_url, request) => {
            const parsed = UsageSessionEvidenceRequestSchema.parse(request);
            const payload = {
                requests: parsed.requests.map((req) => ({
                    query: req.query,
                    sessionIds: req.sessionIds ?? sessionIds,
                })),
                results: sessions.map((session) => ({
                    sessionId: session.id,
                    detail: { status: 200, body: { session } },
                    turns: { status: 200, body: { sessionId: session.id, turns: [] } },
                })),
            };
            return {
                status: 200,
                headers: { 'content-type': 'application/json' },
                data: Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]),
            };
        });

        const queries = Array.from({ length: 6 }, (_, i) => normalizeUsageQuery({
            period: { startMs: 1_000 + i * 100, endMs: 5_000 + i * 100 },
            includeSessionEvidence: true,
            includeTranscriptEvidence: false,
            includeWorkEvidence: false,
        }));
        const accountingValue = UsageAnalyticsQueryResponseSchema.parse({
            v: 1,
            sessionIds,
            sessionMembership: { turns: sessionIds.map((sessionId) => ({ sessionId, turnId: 't-1', executions: ['happier'] })) },
            totals: {
                eventCount: sessionCount,
                tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 20 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            },
        });

        const nativeIterator = Array.prototype[Symbol.iterator];
        let iteratorSteps = 0;
        const iterSpy = vi.spyOn(Array.prototype, Symbol.iterator).mockImplementation(function (this: unknown[]) {
            const iterator = nativeIterator.call(this);
            const next = iterator.next.bind(iterator);
            iterator.next = () => {
                const step = next();
                if (!step.done) iteratorSteps++;
                return step;
            };
            return iterator;
        });
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        let stringifyCalls = 0;
        let result: Awaited<ReturnType<typeof readCliUsageDetail>>;
        try {
            result = await readCliUsageDetail({
                queries,
                accounting: queries.map((query) => ({ query, value: accountingValue, status: 'available' })),
                credentials: { token: 'token', encryption: null },
                serverId: 'home',
                serverHttpBaseUrl: 'http://usage-batch.test',
                accountEncryptionMode: 'plain',
                allowPrivateRead: true,
                nowMs: 10_000,
                resolveHeaders: () => ({ Authorization: 'Bearer token' }),
            });
            stringifyCalls = stringifySpy.mock.calls.length;
        } finally {
            iterSpy.mockRestore();
            stringifySpy.mockRestore();
        }

        expect(result.howYouWork).toHaveLength(6);
        // Old code: calls getUsageQueryKey (JSON.stringify) ~6x per query + re-runs projectSessionUsageWorkEvidence
        // 6 * 25 = 150 extra times across the 6 non-transcript queries (200+ stringify calls, 22,000+ iterator steps).
        expect(stringifyCalls).toBeLessThan(180);
        expect(iteratorSteps).toBeLessThan(18_000);
    });
});
