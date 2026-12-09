import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPosthogApiClient, type PosthogTransportRequest } from './api/client.js';
import { normalizePosthogApiOrigin } from './connect/origin.js';
import { scanSortedPosthogPage } from './source/scan/sorted.js';
import { readPosthogScopeUnits } from './source/operations.js';
import { POSTHOG_CONNECTED_ACCOUNT_PURPOSE } from './posthogContracts.js';
import { encodePosthogConfiguration, type PosthogConfiguredEnvironment } from './source/instance.js';

afterEach(() => vi.restoreAllMocks());

function makeUuid(index: number): string {
    return `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
}

describe('W59-D PostHog performance cost contracts', () => {
    it('scanSortedPosthogPage avoids O(N*R) Array.shift and O(L*E) environment scans while preserving sorted merge order', async () => {
        const originResult = normalizePosthogApiOrigin('https://eu.posthog.com');
        if (!originResult.ok) throw new Error('invalid origin');
        const origin = originResult.origin;
        const envCount = 15;
        const rowsPerEnv = 15;
        const rawEnvs: PosthogConfiguredEnvironment[] = Array.from({ length: envCount }, (_, i) => ({
            teamUuid: makeUuid(i),
            teamPathId: 1000 + i,
            displayName: `Env ${i}`,
        }));

        let envIndexReads = 0;
        const environments = new Proxy(rawEnvs, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) envIndexReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const client = createPosthogApiClient({
            origin,
            now: () => Date.UTC(2026, 7, 14, 12, 0, 0),
            materializeHeaders: async () => ({ ok: true, authorization: 'Bearer test-key' }),
            transport: async (url: string, _req: PosthogTransportRequest) => {
                const match = /\/api\/projects\/(\d+)\//.exec(url);
                const envIdx = Number(match?.[1] ?? '1000') - 1000;
                const results = Array.from({ length: rowsPerEnv }, (_, r) => ({
                    id: makeUuid(10_000 + envIdx * 100 + r),
                    name: `Err ${envIdx}-${r}`,
                    description: 'boom',
                    status: 'active',
                    first_seen: new Date(Date.UTC(2026, 7, 1, 0, 0, 0) + (r * envCount + envIdx) * 1000).toISOString(),
                    last_seen: new Date(Date.UTC(2026, 7, 2, 0, 0, 0) + (r * envCount + envIdx) * 1000).toISOString(),
                    library: 'web',
                    source: 'app.ts',
                    assignee: null,
                    aggregations: { occurrences: 1, users: 1, sessions: 1 },
                }));
                return new Response(JSON.stringify({ results, hasMore: false, limit: rowsPerEnv, offset: 0, nextOffset: null }), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            },
        });

        let shiftCalls = 0;
        const origShift = Array.prototype.shift;
        let page: Awaited<ReturnType<typeof scanSortedPosthogPage>>;
        Array.prototype.shift = function () {
            shiftCalls += 1;
            return origShift.call(this);
        };
        try {
            page = await scanSortedPosthogPage({
                client,
                origin,
                environments,
                sourceInstanceDigest: 'digest-1',
                sort: { field: 'created', direction: 'asc' },
                page: { kind: 'initial', limit: 1600 },
                window: { from: '2026-07-01T00:00:00.000Z', to: '2026-08-14T00:00:00.000Z' },
                incomplete: false,
                signal: new AbortController().signal,
            });
        } finally {
            Array.prototype.shift = origShift;
        }

        expect(page.ok).toBe(true);
        if (!page.ok) throw new Error('expected ok');
        expect(page.observations).toHaveLength(envCount * rowsPerEnv);
        // Verify monotonically non-decreasing firstSeenMs
        for (let i = 1; i < page.observations.length; i += 1) {
            expect(page.observations[i]!.observation.row.firstSeenMs!)
                .toBeGreaterThanOrEqual(page.observations[i - 1]!.observation.row.firstSeenMs!);
        }
        expect(page.open).toBe(false);
        expect(page.token).toBeNull();

        // On HEAD: shiftCalls === 225 and envIndexReads ~1,800+.
        expect(shiftCalls).toBe(0);
        expect(envIndexReads).toBeLessThanOrEqual(envCount * 3);
    });

    it('readPosthogScopeUnits (configured) indexes environments in O(U + E) instead of O(U * E)', async () => {
        const count = 30;
        const orgUuid = makeUuid(999);
        const unitIds = Array.from({ length: count }, (_, i) => makeUuid(i));
        const rawEnvs = unitIds.map((teamUuid, i) => ({
            teamUuid,
            teamPathId: 2000 + i,
            displayName: `Env ${i}`,
        }));
        const encoded = encodePosthogConfiguration({
            v: 1,
            organizationUuid: orgUuid,
            environments: rawEnvs,
            environmentSelection: { kind: 'selected', unitIds },
            scopeUnits: unitIds.map((id, i) => ({ id, label: `L${i}` })),
            scanWindowPolicy: { kind: 'exact', from: '2026-07-01T00:00:00.000Z', to: '2026-08-15T00:00:00.000Z' },
            detailWindowPolicy: { kind: 'relative', durationMs: 30 * 86_400_000 },
        });
        if (!encoded.ok) throw new Error('expected encoded config');

        const findSpy = vi.spyOn(Array.prototype, 'find');
        const result = await readPosthogScopeUnits(
            {
                v: 1,
                mode: 'configured',
                draft: {
                    v: 1,
                    localInstanceKey: `posthog-org:https://eu.posthog.com:${orgUuid}`,
                    binding: {
                        purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE,
                        account: {
                            service: { pluginId: 'happier.posthog', localId: POSTHOG_CONNECTED_ACCOUNT_PURPOSE },
                            accountId: 'account-1',
                        },
                    },
                    configuration: { v: 1, token: encoded.token },
                },
            },
            {
                services: {
                    http: { request: vi.fn() },
                    connectedAccounts: { materialize: vi.fn(), list: vi.fn() },
                },
                signal: new AbortController().signal,
            } as unknown as Parameters<typeof readPosthogScopeUnits>[1],
        );

        expect(result.kind).toBe('page');
        if (result.kind !== 'page') throw new Error('expected page');
        expect(result.units).toHaveLength(count);
        expect(result.units[0]!.label).toBe('L0');
        expect(result.units[count - 1]!.label).toBe(`L${count - 1}`);
        // On HEAD: Array.prototype.find called 60 times (2x per unitId); after: 0.
        expect(findSpy).toHaveBeenCalledTimes(0);
    });
});
