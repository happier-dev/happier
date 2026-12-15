import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createArtifactsDomain, type ArtifactsDomain } from '@/sync/store/domains/artifacts';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resetMmkvStoresForTests } from '@/dev/reactNativeMmkvStub';
import {
    ChangeKindSchema,
    CHANGES_AFTER_CURSOR_HTTP_HEADER,
    ChangesResponseSchema,
    CurrentCursorResponseSchema,
    type ChangeEntry,
} from '@happier-dev/protocol/changes';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { digest } from '@/platform/digest';
import { encodeBase64 } from '@/encryption/base64';

// Load the real graph before the shared per-test reachability reset.
await vi.importActual('@/sync/domains/machines/reachability/machineReachability');

const json = (value: unknown, status = 200, headers?: HeadersInit) =>
    new Response(JSON.stringify(value), { status, headers });
const currentCursor = (cursor: number) =>
    json(CurrentCursorResponseSchema.parse({ cursor, changesFloor: 0 }));

const scope = { serverId: 'w95b1-inventory-home', accountId: 'w95b1-inventory-person' };
const defaultCredentials: AuthCredentials = { token: 'w95b1-test-bearer' };

function head(id: string, version = 1): Artifact {
    return {
        id,
        kind: 'prompt',
        header: encodePlainArtifactStoredContent({ title: id, kind: 'prompt_doc.v2' }),
        headerVersion: version,
        bodyVersion: version,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        ownerAccountId: scope.accountId,
        access: 'owner',
        encryptionMode: 'plain',
        publicAudience: 'none',
        seq: version,
        createdAt: 1,
        updatedAt: version,
    };
}

function buildNonArtifactChanges(startCursor: number, count: number): ChangeEntry[] {
    const nonArtifactKinds = ['session', 'machine', 'automation'] as const;
    return Array.from({ length: count }, (_, index) => {
        const kind = nonArtifactKinds[index % nonArtifactKinds.length]!;
        const cursor = startCursor + index;
        return {
            cursor,
            kind,
            entityId: `${kind}-${index}`,
            changedAt: 1000 + index,
            hint: null,
        };
    });
}

async function computeBinding(credentials: AuthCredentials): Promise<string> {
    return encodeBase64(await digest('SHA-256', new TextEncoder().encode(resolveAuthCredentialsScopeKey(credentials))));
}

async function runInventoryLoad(
    request: (path: string, init?: RequestInit) => Promise<Response>,
    options: {
        store?: StoreApi<ArtifactsDomain>;
        credentials?: AuthCredentials;
        changesPageLimit?: number;
    } = {},
) {
    const store = options.store ?? createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
    const { prepareWarmCacheStorage } = await import('@/sync/domains/state/warmCachePersistence');
    await prepareWarmCacheStorage();
    const { fetchAndApplyArtifactsList } = await import('./syncArtifacts');
    let startedWith = store.getState().artifacts;
    await fetchAndApplyArtifactsList({
        credentials: options.credentials ?? defaultCredentials,
        encryption: null,
        artifactDataKeys: new Map(),
        serverId: scope.serverId,
        inventoryScope: scope,
        changesPageLimit: options.changesPageLimit ?? 200,
        request,
        inventoryReadStartedWith: startedWith,
        hydrateArtifacts: (rows) => {
            store.getState().applyArtifacts(rows);
            startedWith = store.getState().artifacts;
        },
        applyArtifacts: (rows, source) => {
            store.getState().applyArtifacts(rows, source !== undefined ? startedWith : undefined, undefined, source);
        },
    });
    return { store };
}

/**
 * Simulates the real `/v2/changes` server route (`changesRoutes.ts` + `readAccountChangesPage.ts`):
 * - Parses and validates `?kinds=...` against `ChangeKindSchema`.
 * - When `kinds` is present and `obeyKindsFilter` is true, filters rows by kind and sets
 *   `readThroughSnapshot = true` (advancing `nextCursor = accountSeq` when `!full`).
 * - When `kinds` is absent (or `obeyKindsFilter` is false, modelling an older server),
 *   returns unfiltered mixed-kind pages advancing by `limit`.
 */
function createChangesServerMock(params: {
    accountSeq: number;
    allChanges: readonly ChangeEntry[];
    obeyKindsFilter: boolean;
}) {
    const requests: Array<{ path: string; after: number; limit: number; kindsParam: string | null }> = [];
    let nonArtifactRowsReturned = 0;
    let artifactRowsReturned = 0;

    const handleChanges = (path: string, init?: RequestInit): Response => {
        const url = new URL(path, 'https://inventory.test');
        const headerAfter = new Headers(init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER);
        const after = headerAfter !== null ? Number(headerAfter) : Number(url.searchParams.get('after') ?? '0');
        const limit = Number(url.searchParams.get('limit') ?? '200');
        const kindsParam = url.searchParams.get('kinds');
        requests.push({ path, after, limit, kindsParam });

        let selectedKinds: readonly string[] | undefined;
        if (kindsParam !== null) {
            const parts = kindsParam.split(',');
            if (parts.length === 0 || !parts.every((part) => ChangeKindSchema.safeParse(part).success)) {
                return json({ error: 'invalid_params' }, 400);
            }
            if (params.obeyKindsFilter) {
                selectedKinds = parts;
            }
        }

        const eligible = params.allChanges.filter(
            (entry) => entry.cursor > after && (selectedKinds === undefined || selectedKinds.includes(entry.kind)),
        );
        const slice = eligible.slice(0, limit);
        const full = eligible.length > limit;
        const readThroughSnapshot = selectedKinds !== undefined;
        const nextCursor = full
            ? slice.at(-1)!.cursor
            : readThroughSnapshot
                ? params.accountSeq
                : (slice.at(-1)?.cursor ?? params.accountSeq);

        for (const row of slice) {
            if (row.kind === 'artifact') artifactRowsReturned += 1;
            else nonArtifactRowsReturned += 1;
        }

        const headers = headerAfter !== null ? { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: String(after) } : undefined;
        return json(ChangesResponseSchema.parse({ changes: slice, nextCursor, full }), 200, headers);
    };

    return {
        handleChanges,
        requests,
        getStats: () => ({
            httpPages: requests.length,
            nonArtifactRowsReturned,
            artifactRowsReturned,
        }),
    };
}

describe('W95B-1 artifact delta sync ?kinds=artifact cost & compatibility contract', () => {
    beforeEach(() => {
        resetMmkvStoresForTests();
        vi.resetModules();
    });

    afterEach(() => {
        vi.resetModules();
    });

    async function seedWarmCacheAtCursor10() {
        await runInventoryLoad(async (path) => {
            if (path === '/v2/cursor') return currentCursor(10);
            return json([head('retained')]);
        });
        vi.resetModules();
    }

    it('sends ?kinds=artifact, receives 0 non-artifact rows, and advances cursor in 1 HTTP page past 500 non-artifact changes', async () => {
        await seedWarmCacheAtCursor10();

        const changedArtifact = head('changed-art', 2);
        const allChanges: ChangeEntry[] = [
            ...buildNonArtifactChanges(11, 500),
            { cursor: 511, kind: 'artifact', entityId: changedArtifact.id, changedAt: 2000, hint: null },
        ];
        const server = createChangesServerMock({
            accountSeq: 511,
            allChanges,
            obeyKindsFilter: true,
        });
        const readBatchRequests: string[][] = [];

        const { store } = await runInventoryLoad(async (path, init) => {
            if (path === '/v2/cursor') return currentCursor(511);
            if (path.startsWith('/v2/changes?')) return server.handleChanges(path, init);
            if (path === '/v1/artifacts/read') {
                const body = JSON.parse(String(init?.body ?? '{}')) as { artifactIds?: string[] };
                readBatchRequests.push(body.artifactIds ?? []);
                return json({
                    projection: 'headers',
                    items: [{ artifactId: changedArtifact.id, ok: true, artifact: changedArtifact }],
                });
            }
            throw new Error(`Unexpected request path: ${path}`);
        }, { changesPageLimit: 200 });

        const stats = server.getStats();
        expect({
            kindsParams: server.requests.map((req) => req.kindsParam),
            ...stats,
        }).toEqual({
            kindsParams: ['artifact'],
            httpPages: 1,
            nonArtifactRowsReturned: 0,
            artifactRowsReturned: 1,
        });
        expect(readBatchRequests).toEqual([[changedArtifact.id]]);

        expect(Object.keys(store.getState().artifacts).sort()).toEqual(['changed-art', 'retained']);
        expect(store.getState().artifacts['changed-art']?.headerVersion).toBe(2);

        const { loadArtifactInventoryWarmCache } = await import('@/sync/domains/state/warmCachePersistence');
        const binding = await computeBinding(defaultCredentials);
        const persisted = loadArtifactInventoryWarmCache(scope.serverId, scope.accountId, binding);
        expect(persisted?.cursor).toBe('511');
        expect(persisted?.artifacts.map((item) => item.id).sort()).toEqual(['changed-art', 'retained']);
    });

    it('advances warm cache cursor in 1 HTTP page with 0 rows and 0 artifact reads when 500 changes have 0 artifact entries', async () => {
        await seedWarmCacheAtCursor10();

        const server = createChangesServerMock({
            accountSeq: 510,
            allChanges: buildNonArtifactChanges(11, 500),
            obeyKindsFilter: true,
        });
        let readBatchCalls = 0;

        const { store } = await runInventoryLoad(async (path, init) => {
            if (path === '/v2/cursor') return currentCursor(510);
            if (path.startsWith('/v2/changes?')) return server.handleChanges(path, init);
            if (path === '/v1/artifacts/read') {
                readBatchCalls += 1;
                return json({ projection: 'headers', items: [] });
            }
            throw new Error(`Unexpected request path: ${path}`);
        }, { changesPageLimit: 200 });

        const stats = server.getStats();
        expect({
            kindsParams: server.requests.map((req) => req.kindsParam),
            ...stats,
        }).toEqual({
            kindsParams: ['artifact'],
            httpPages: 1,
            nonArtifactRowsReturned: 0,
            artifactRowsReturned: 0,
        });
        expect(readBatchCalls).toBe(0);
        expect(Object.keys(store.getState().artifacts)).toEqual(['retained']);

        const { loadArtifactInventoryWarmCache } = await import('@/sync/domains/state/warmCachePersistence');
        const binding = await computeBinding(defaultCredentials);
        expect(loadArtifactInventoryWarmCache(scope.serverId, scope.accountId, binding)?.cursor).toBe('510');
    });

    it('stays backward-compatible when an older server ignores ?kinds=artifact and returns mixed kinds', async () => {
        await seedWarmCacheAtCursor10();

        const changedArtifact = head('legacy-changed-art', 2);
        const allChanges: ChangeEntry[] = [
            ...buildNonArtifactChanges(11, 500),
            { cursor: 511, kind: 'artifact', entityId: changedArtifact.id, changedAt: 2000, hint: null },
        ];
        const server = createChangesServerMock({
            accountSeq: 511,
            allChanges,
            obeyKindsFilter: false,
        });
        const readBatchRequests: string[][] = [];

        const { store } = await runInventoryLoad(async (path, init) => {
            if (path === '/v2/cursor') return currentCursor(511);
            if (path.startsWith('/v2/changes?')) return server.handleChanges(path, init);
            if (path === '/v1/artifacts/read') {
                const body = JSON.parse(String(init?.body ?? '{}')) as { artifactIds?: string[] };
                readBatchRequests.push(body.artifactIds ?? []);
                return json({
                    projection: 'headers',
                    items: [{ artifactId: changedArtifact.id, ok: true, artifact: changedArtifact }],
                });
            }
            throw new Error(`Unexpected request path: ${path}`);
        }, { changesPageLimit: 200 });

        // Client still sends kinds=artifact on every page; server ignores it and returns 3 mixed pages.
        expect(server.requests.length).toBe(3);
        expect(server.requests.every((req) => req.kindsParam === 'artifact')).toBe(true);
        expect(server.getStats().nonArtifactRowsReturned).toBe(500);
        expect(server.getStats().artifactRowsReturned).toBe(1);
        // Defensive client-side filter ignores all 500 non-artifact rows and reads only the artifact.
        expect(readBatchRequests).toEqual([[changedArtifact.id]]);
        expect(Object.keys(store.getState().artifacts).sort()).toEqual(['legacy-changed-art', 'retained']);

        const { loadArtifactInventoryWarmCache } = await import('@/sync/domains/state/warmCachePersistence');
        const binding = await computeBinding(defaultCredentials);
        expect(loadArtifactInventoryWarmCache(scope.serverId, scope.accountId, binding)?.cursor).toBe('511');
    });

    it('forwards non-empty kinds in fetchChanges and omits kinds query param when undefined or empty', async () => {
        const { fetchChanges } = await import('@/sync/api/session/apiChanges');
        const captured: Array<{ path: string; afterHeader: string | null }> = [];
        const request = async (path: string, init?: RequestInit) => {
            const afterHeader = new Headers(init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER);
            captured.push({ path, afterHeader });
            const headers = afterHeader !== null ? { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: afterHeader } : undefined;
            return json(ChangesResponseSchema.parse({ changes: [], nextCursor: 10 }), 200, headers);
        };

        await fetchChanges({ credentials: defaultCredentials, request, afterCursor: '10', limit: 200 });
        await fetchChanges({ credentials: defaultCredentials, request, afterCursor: '10', limit: 200, kinds: [] });
        await fetchChanges({ credentials: defaultCredentials, request, afterCursor: '10', limit: 200, kinds: ['artifact'] });
        await fetchChanges({
            credentials: defaultCredentials,
            request,
            afterCursor: '10',
            limit: 200,
            kinds: ['artifact', 'session'],
        });

        const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import(
            '@/sync/api/capabilities/serverFeaturesClient'
        );
        resetServerFeaturesClientForTests();
        try {
            primeServerFeaturesSnapshot({
                serverId: scope.serverId,
                snapshot: {
                    status: 'ready',
                    features: FeaturesResponseSchema.parse({
                        features: {},
                        capabilities: { changes: { cursorHeaderVersion: 1 } },
                    }),
                },
            });
            await fetchChanges({
                credentials: defaultCredentials,
                request,
                serverId: scope.serverId,
                afterCursor: '10',
                limit: 200,
                kinds: ['artifact'],
            });
        } finally {
            resetServerFeaturesClientForTests();
        }

        const parsed = captured.map((entry) => ({
            params: new URL(entry.path, 'https://inventory.test').searchParams,
            afterHeader: entry.afterHeader,
        }));

        expect(parsed[0]!.params.has('kinds')).toBe(false);
        expect(parsed[1]!.params.has('kinds')).toBe(false);
        expect(parsed[2]!.params.get('kinds')).toBe('artifact');
        expect(parsed[3]!.params.get('kinds')).toBe('artifact,session');
        expect(parsed[4]!.params.has('after')).toBe(false);
        expect(parsed[4]!.params.get('kinds')).toBe('artifact');
        expect(parsed[4]!.afterHeader).toBe('10');
    });
});
