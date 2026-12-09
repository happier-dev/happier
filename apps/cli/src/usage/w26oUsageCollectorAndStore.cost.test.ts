import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    buildProviderAccountUsageRecordId,
    type ConnectedServiceUsageSourceV1,
    type ProviderAccountUsageRecordKeyV1,
    type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';
import { ConnectedServiceUsageSourceV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { createNativeUsageProjectResolver } from './collector/nativeUsageProjectResolver';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';

afterEach(() => {
    vi.restoreAllMocks();
    withdrawActiveProjectAccountRowsSnapshot();
});

const authority = { serverId: 'home', accountId: 'account-w26o', machineId: 'machine-w26o' };
const token = `header.${Buffer.from(JSON.stringify({ sub: authority.accountId })).toString('base64url')}.signature`;

describe('W26-O CLI usage & quota producer cost contracts', () => {
    it('deduplicates repeated project witnesses within a single native usage publication run', async () => {
        const rows: ProjectAccountRowV1[] = [];
        const transport = mockProjectAccountRowsHttpBoundary(rows);
        const directory = await mkdtemp(join(tmpdir(), 'happier-w26o-project-cost-'));
        try {
            const rawStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            let deriveCalls = 0;
            const storage = {
                ...rawStorage,
                deriveOpaqueIdentity: (input: Parameters<typeof rawStorage.deriveOpaqueIdentity>[0]) => {
                    deriveCalls += 1;
                    return rawStorage.deriveOpaqueIdentity(input);
                },
            };
            const begin = createNativeUsageProjectResolver({
                authority,
                storage,
                serverHttpBaseUrl: 'https://home.test',
                readCredentials: async () => ({ token, encryption: null }),
            });
            const resolve = begin(new AbortController().signal);

            // Simulate 20 observations referencing the same native project across
            // repeated calls and label variants (e.g. ready + linked passes in one publication run).
            const results = await Promise.all([
                ...Array.from({ length: 10 }, () => resolve({ rootPath: '/work/w26o-repo', label: 'w26o-repo' })),
                ...Array.from({ length: 10 }, () => resolve({ rootPath: '/work/w26o-repo' })),
            ]);

            const firstKey = results[0]!.projectKey;
            expect(results.every((r) => r.projectKey === firstKey)).toBe(true);
            // Must issue only 1 project-organization read/write + 1 HMAC derivation, not 20x.
            const orgReads = transport.mock.calls.filter(([url]) => url.endsWith('/read')).length;
            const orgWrites = transport.mock.calls.filter(([url]) => url.endsWith('/mutate')).length;
            expect(orgReads).toBeLessThanOrEqual(1);
            expect(orgWrites).toBeLessThanOrEqual(1);
            expect(deriveCalls).toBeLessThanOrEqual(1);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('avoids redundant Zod re-parsing of admitted sources and snapshots in ProviderAccountUsageStore', () => {
        const store = createProviderAccountUsageStore();
        const recordKey: ProviderAccountUsageRecordKeyV1 = {
            providerId: 'claude',
            accountSubjectId: 'sub_w26o_cost',
            subjectKind: 'subscription',
            quotaScope: 'account',
        };
        const baseSnapshot: ProviderAccountUsageSnapshotV1 = {
            v: 1,
            recordId: buildProviderAccountUsageRecordId(recordKey),
            recordKey,
            providerId: 'claude',
            accountSubject: { kind: 'providerSubject', id: 'sub_w26o_cost' },
            observedAtMs: 1_000,
            fetchedAtMs: 1_000,
            staleAfterMs: 300_000,
            source: 'runtimeSignal',
            confidence: 'confirmed',
            state: 'loaded_data',
            planLabel: 'Team',
            meters: [],
        };
        const sources: ConnectedServiceUsageSourceV1[] = Array.from({ length: 12 }, (_, index) => ({
            serviceId: 'anthropic',
            profileId: `profile-${index}`,
            bindingKind: 'profile' as const,
        }));

        // Prime the store with 10 existing sources, then ingest a newer snapshot carrying all 12.
        store.recordSnapshot(baseSnapshot, { sources: sources.slice(0, 10) });

        const sourceParseSpy = vi.spyOn(ConnectedServiceUsageSourceV1Schema, 'parse');
        const snapshotParseSpy = vi.spyOn(ProviderAccountUsageSnapshotV1Schema, 'parse');

        const outcome = store.recordSnapshot(
            { ...baseSnapshot, observedAtMs: 2_000, fetchedAtMs: 2_000 },
            { sources },
        );
        expect(outcome.status).toBe('snapshot_advanced');
        expect(outcome.sourceLinked).toBe(true);
        // Each incoming source should be parsed at most once (12), never 5-6x (60-80+).
        expect(sourceParseSpy.mock.calls.length).toBeLessThanOrEqual(sources.length);
        // Unredirected snapshot with unchanged subscription should be parsed once, not twice.
        expect(snapshotParseSpy.mock.calls.length).toBeLessThanOrEqual(1);
    });
});
