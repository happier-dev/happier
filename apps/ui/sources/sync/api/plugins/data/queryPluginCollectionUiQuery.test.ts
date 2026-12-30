import { afterEach, describe, expect, it, vi } from 'vitest';
import { x25519 } from '@noble/curves/ed25519';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type {
    NormalizedPluginCollectionUiQueryDescriptorV1,
    PluginCollectionUiQueryRequestV1,
} from '@happier-dev/protocol/plugins/data/collectionUiQueryWireV1';
import {
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    normalizePluginAccountCollectionContractV1,
    sealPluginCollectionPrivatePayloadV1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit';

const secret = new Uint8Array(32).fill(7);
const encryptedAccount = {
    credentials: { token: 'account-token', secret: Buffer.from(secret).toString('base64url') },
    currentness: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
};

const privateProjectionContract = normalizePluginAccountCollectionContractV1({
    pluginId: 'example.tasks',
    contribution: {
        id: 'tasks',
        schemaVersion: 1,
        rowIdField: 'id',
        identityFields: [],
        schema: {
            type: 'object',
            properties: {
                id: { type: 'string', maxLength: 256 },
                status: { type: 'string', maxLength: 16 },
                title: { type: 'string', maxLength: 256 },
            },
            required: ['id', 'status', 'title'],
            additionalProperties: false,
        },
        serverReadable: ['status'],
        indexes: [{
            id: 'by-status',
            fields: [
                { field: 'status', direction: 'asc' },
                { field: 'id', direction: 'asc' },
            ],
        }],
        uiQueries: [{
            id: 'open',
            indexId: 'by-status',
            parameters: { status: { kind: 'string', maxUtf8Bytes: 16, enum: ['open'] } },
            prefix: [{ kind: 'parameter', parameterId: 'status' }],
            order: 'asc',
            pageSize: 50,
            projectedFields: ['status', 'title'],
        }],
        relations: [],
        migrations: [],
    },
});

const descriptor: NormalizedPluginCollectionUiQueryDescriptorV1 = {
    collection: { pluginId: 'example.tasks', collectionId: 'tasks' },
    id: 'open',
    indexId: 'by-status',
    parameters: {
        status: { kind: 'string', maxUtf8Bytes: 16, enum: ['open'] },
    },
    prefix: [{ kind: 'parameter', parameterId: 'status' }],
    order: 'asc',
    pageSize: 50,
    projectedFields: [
        { field: 'status', kind: 'string' },
        { field: 'title', kind: 'string' },
    ],
};

const request: PluginCollectionUiQueryRequestV1 = {
    pluginId: 'example.tasks',
    collectionId: 'tasks',
    readerContext: {
        pluginId: 'example.tasks',
        collectionId: 'tasks',
        schemaVersion: 1,
        contractDigest: 'a'.repeat(43),
    },
    uiQueryId: 'open',
    parameters: { status: 'open' },
};

const response = {
    rows: [{
        context: {
            collection: { pluginId: 'example.tasks', collectionId: 'tasks' },
            rowId: 'task-1',
            revision: 3,
        },
        fields: { status: 'open', title: 'Ship the adapter' },
    }],
    changeCursor: 42,
};

afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

async function loadClient(params?: Readonly<{
    retireOnRequest?: boolean;
    serverProtocolVersion?: number | null;
    addressed?: boolean;
    encryptedAccount?: typeof encryptedAccount;
}>) {
    vi.resetModules();
    let current = true;
    let generation = 1;
    const retireCallbacks = new Set<() => void>();
    const transport = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(async (path) => {
        if (params?.retireOnRequest) current = false;
        if (path === '/v1/account/encryption/currentness') {
            return new Response(JSON.stringify(params?.encryptedAccount?.currentness ?? createPlainAccountEncryptionCurrentnessFixture({
                version: 7,
                updatedAt: 11,
            })), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        }
        return new Response(JSON.stringify(response), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    });
    const releaseAuthority = vi.fn(async () => undefined);
    const focusedScope = { serverId: 'server-a', accountId: 'account-a' };
    const lifetime = {
        scope: params?.addressed ? { serverId: 'server-b', accountId: 'account-b' } : focusedScope,
        isCurrent: () => current,
        onRetire: (callback: () => void) => {
            retireCallbacks.add(callback);
            return {
                dispose: () => {
                    retireCallbacks.delete(callback);
                },
            };
        },
    };

    vi.doMock('@/sync/domains/scope/activeServerAccountScope', () => ({
        captureActiveServerAccountScopeLifetime: () => params?.addressed ? { ...lifetime, scope: focusedScope } : lifetime,
    }));
    vi.doMock('@/sync/domains/server/serverRuntime', () => ({
        getActiveServerHomeCarrier: () => null,
        getActiveServerSnapshot: () => ({
            serverId: 'server-a',
            serverUrl: 'https://server.example',
            generation,
        }),
    }));
    vi.doMock('@/sync/api/session/apiSocket', () => ({
        apiSocket: { request: vi.fn() },
    }));
    vi.doMock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
        captureServerRequestAuthorityForServerAccountScope: async ({ scope }: { scope: typeof focusedScope }) => ({
            scope,
            context: { token: 'account-token', targetServerUrl: scope.serverId === 'server-b' ? 'https://addressed.example' : 'https://server.example',
                credentials: params?.encryptedAccount?.credentials },
            request: transport,
            release: releaseAuthority,
        }),
    }));

    const client = await import('./queryPluginCollectionUiQuery');
    if (params?.serverProtocolVersion !== null) {
        const { recordAccountStoredContentServerRequirements } = await import(
            '@/sync/http/accountStoredContentCompatibility'
        );
        recordAccountStoredContentServerRequirements({
            serverUrl: 'https://server.example',
            requirements: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: params?.serverProtocolVersion ?? 3,
                declarationTransport: 'http-header-and-socket-auth-v1',
            },
        });
        if (params?.addressed) {
            recordAccountStoredContentServerRequirements({
                serverUrl: 'https://addressed.example',
                requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3,
                    declarationTransport: 'http-header-and-socket-auth-v1' },
            });
        }
    }
    return {
        ...client,
        lifetime,
        transport,
        releaseAuthority,
        retire: () => { current = false; },
        retireScope: () => {
            current = false;
            for (const callback of [...retireCallbacks]) callback();
        },
        advanceGeneration: () => { generation += 1; },
    };
}

describe('queryActivePluginCollectionUiQuery', () => {
    it('uses one active Account-scoped authenticated request and returns only the validated projection', async () => {
        const { queryActivePluginCollectionUiQuery, transport, releaseAuthority } = await loadClient();

        await expect(queryActivePluginCollectionUiQuery({ descriptor, request })).resolves.toEqual(response);
        const [path, init] = transport.mock.calls[0]!;
        expect(path).toBe('/v1/plugins/data/ui-query');
        expect(init).toMatchObject({
            method: 'POST',
        });
        expect(JSON.parse(String(init.body))).toEqual(request);
        expect(new Headers(init.headers).get(
            ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
        )).toBe(String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION));
        expect(releaseAuthority).toHaveBeenCalledTimes(1);
    });

    it('reads the bound Home through a focus change and aborts when its credential retires', async () => {
        const client = await loadClient({ addressed: true, serverProtocolVersion: 2 });
        const addressedResponse = { ...response, rows: response.rows.map(row => ({
            ...row, fields: { ...row.fields, title: 'Addressed Home task' },
        })) };
        client.transport.mockImplementationOnce(async () => {
            client.advanceGeneration();
            return Response.json(addressedResponse);
        });
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request }, {
            accountLifetime: client.lifetime,
        });
        try {
            await pager.refresh();
            expect(pager.getSnapshot()).toMatchObject({ status: 'ready', rows: addressedResponse.rows });

            client.transport.mockImplementationOnce(async () => {
                client.retireScope();
                return Response.json(response);
            });
            await pager.refresh();
            expect(client.transport.mock.calls.at(-1)?.[1].signal?.aborted).toBe(true);
            expect(pager.getSnapshot()).toEqual({ status: 'idle', rows: [], hasMore: false });
        } finally {
            pager.dispose();
        }
    });

    it('refreshes an addressed collection when its secondary Home publishes a collection wake', async () => {
        const client = await loadClient({ addressed: true });
        const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const refreshedResponse = {
            ...response,
            changeCursor: 43,
            rows: response.rows.map(row => ({
                ...row, fields: { ...row.fields, title: 'Updated on the addressed Home' },
            })),
        };
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request }, {
            accountLifetime: client.lifetime,
        });
        try {
            await pager.refresh();
            expect(pager.getSnapshot()).toMatchObject({ status: 'ready', rows: response.rows });
            client.publishActivePluginCollectionUiQueryChanges([{
                cursor: 99,
                kind: 'pluginDomain',
                changedAt: 10,
                entityId: 'pluginDomain/example.tasks/data-collection/tasks',
                hint: {
                    pluginDomain: 'dataCollection',
                    pluginId: 'example.tasks',
                    collectionId: 'tasks',
                    contractDigest: 'a'.repeat(43),
                    revision: 4,
                    full: true,
                },
            }]);
            publishHomeAccountChangeWake('server-b', {
                t: 'account-change',
                changeKinds: ['pluginDomain'],
                entityIds: ['pluginDomain/example.tasks/data-collection/projects'],
            }, 'socket');
            expect(pager.getSnapshot()).toMatchObject({ status: 'ready', rows: response.rows });
            expect(client.transport).toHaveBeenCalledTimes(1);

            client.transport.mockResolvedValueOnce(Response.json(refreshedResponse));
            publishHomeAccountChangeWake('server-b', {
                t: 'account-change',
                changeKinds: ['pluginDomain'],
                entityIds: ['pluginDomain/example.tasks/data-collection/tasks'],
            }, 'socket');

            await vi.waitFor(() => expect(pager.getSnapshot()).toMatchObject({
                status: 'ready', rows: refreshedResponse.rows,
            }));
        } finally {
            pager.dispose();
        }
    });

    it('opens private logical fields in the current Account and strips the transport envelope', async () => {
        const client = await loadClient();
        const privateRequest = {
            ...request,
            readerContext: {
                pluginId: privateProjectionContract.pluginId,
                collectionId: privateProjectionContract.collectionId,
                schemaVersion: privateProjectionContract.schemaVersion,
                contractDigest: privateProjectionContract.contractDigest,
            },
        };
        client.transport.mockImplementation(async (path) => {
            if (path === '/v1/account/encryption/currentness') {
                return new Response(JSON.stringify(createPlainAccountEncryptionCurrentnessFixture({
                    version: 7,
                    updatedAt: 11,
                })), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return new Response(JSON.stringify({
                rows: [{
                    context: response.rows[0]!.context,
                    fields: { status: 'open' },
                    logicalRow: {
                        content: {
                            t: 'plain',
                            v: { title: 'Private title', retainedFutureField: 'kept in stored content' },
                        },
                        projection: { status: 'open' },
                    },
                }],
                changeCursor: 42,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });

        const result = await client.queryActivePluginCollectionUiQuery({
            descriptor: privateProjectionContract.uiQueries[0]!,
            contract: privateProjectionContract,
            request: privateRequest,
        });

        expect(result).toEqual({
            rows: [{
                context: response.rows[0]!.context,
                fields: { status: 'open', title: 'Private title' },
            }],
            changeCursor: 42,
        });
        expect(result).not.toHaveProperty('rows.0.logicalRow');
        expect(client.transport.mock.calls.map(([path]) => path)).toEqual([
            '/v1/account/encryption/currentness',
            '/v1/plugins/data/ui-query',
        ]);
    });

    it('refuses a private UI query row whose key lacks Account authorship', async () => {
        const client = await loadClient({ encryptedAccount });
        const { pluginId, collectionId, schemaVersion, contractDigest } = privateProjectionContract;
        const rowId = 'task-1';
        const resourceDataKey = getRandomBytes(32);
        const encryptedDataKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'legacy', purpose: 'collection', dataKey: resourceDataKey, randomBytes: getRandomBytes,
            recipientPublicKey: x25519.getPublicKey(resolveAccountContentSecretKey({ type: 'legacy', secret })),
        }), 'base64');
        const c = sealPluginCollectionPrivatePayloadV1({
            payload: { title: 'Private title' }, resourceDataKey, randomBytes: getRandomBytes,
            sealedFor: { pluginId, collectionId, rowId, ownerAccountId: 'account-a' },
        });
        client.transport.mockImplementationOnce(async () => Response.json(encryptedAccount.currentness))
            .mockImplementationOnce(async () => Response.json({
                rows: [{ context: response.rows[0]!.context, fields: { status: 'open' },
                    logicalRow: { content: { t: 'encrypted', k: 'collection', c }, projection: { status: 'open' }, encryptedDataKey } }],
                changeCursor: 42,
            }));
        await expect(client.queryActivePluginCollectionUiQuery({
            descriptor: privateProjectionContract.uiQueries[0]!,
            contract: privateProjectionContract,
            request: { ...request, readerContext: { pluginId, collectionId, schemaVersion, contractDigest } },
        })).resolves.toEqual({ status: 'unavailable', reason: 'account-content-mismatch' });
    });

    it('returns the canonical invalid-query outcome from a 400 response', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient();
        transport.mockResolvedValueOnce(new Response(JSON.stringify({
            error: 'collection_query_invalid',
        }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
        }));

        await expect(queryActivePluginCollectionUiQuery({ descriptor, request })).resolves.toEqual({
            error: 'collection_query_invalid',
        });
    });

    it('returns the canonical unavailable-collection outcome from a 404 response', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient();
        transport.mockResolvedValueOnce(new Response(JSON.stringify({
            error: 'collection_unavailable',
        }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
        }));

        await expect(queryActivePluginCollectionUiQuery({ descriptor, request })).resolves.toEqual({
            error: 'collection_unavailable',
        });
    });

    it('returns the canonical index-not-ready outcome from a 409 response', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient();
        transport.mockResolvedValueOnce(new Response(JSON.stringify({
            error: 'collection_index_not_ready',
        }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
        }));

        await expect(queryActivePluginCollectionUiQuery({ descriptor, request })).resolves.toEqual({
            error: 'collection_index_not_ready',
        });
    });

    it('rejects a non-2xx body outside the canonical Protocol error union', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient();
        transport.mockResolvedValueOnce(new Response(JSON.stringify({
            error: 'unrecognized_server_error',
        }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
        }));

        await expect(queryActivePluginCollectionUiQuery({ descriptor, request }))
            .rejects.toThrow('request failed with status 400');
    });

    it('returns typed unavailable before issuing a Data request to a V2-only server', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient({
            serverProtocolVersion: 2,
        });

        await expect(queryActivePluginCollectionUiQuery({ descriptor, request })).resolves.toEqual({
            status: 'unavailable',
            reason: 'server-protocol-too-old',
        });
        expect(transport).not.toHaveBeenCalled();
    });

    it('rejects invalid static parameters before issuing the request', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient();

        await expect(queryActivePluginCollectionUiQuery({
            descriptor,
            request: { ...request, parameters: {} },
        })).rejects.toThrow('UI query parameter "status" is required');
        expect(transport).not.toHaveBeenCalled();
    });

    it('rejects a request outside its admitted collection before issuing it', async () => {
        const { queryActivePluginCollectionUiQuery, transport } = await loadClient();

        await expect(queryActivePluginCollectionUiQuery({
            descriptor,
            request: { ...request, collectionId: 'other-tasks' },
        })).rejects.toThrow('does not match its admitted descriptor');
        expect(transport).not.toHaveBeenCalled();
    });

    it('drops a response when its captured Account lifetime or server generation is no longer current', async () => {
        const client = await loadClient({ retireOnRequest: true });

        await expect(client.queryActivePluginCollectionUiQuery({ descriptor, request }))
            .rejects.toThrow('Active Account scope changed');
        expect(client.releaseAuthority).toHaveBeenCalledTimes(1);

        const staleGeneration = await loadClient();
        staleGeneration.transport.mockImplementationOnce(async () => {
            staleGeneration.advanceGeneration();
            return new Response(JSON.stringify(response), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            });
        });
        await expect(staleGeneration.queryActivePluginCollectionUiQuery({ descriptor, request }))
            .rejects.toThrow('Active server generation changed');
        expect(staleGeneration.releaseAuthority).toHaveBeenCalledTimes(1);
    });

    it('coalesces matching content-free AccountChange invalidations and retires with the Account scope', async () => {
        const client = await loadClient();
        const onInvalidated = vi.fn();
        const watch = client.watchActivePluginCollectionUiQuery({ descriptor, request, onInvalidated });

        client.publishActivePluginCollectionUiQueryChanges([
            {
                cursor: 10,
                kind: 'pluginDomain',
                entityId: 'pluginDomain/example.tasks/data-collection/tasks',
                changedAt: 10,
                hint: {
                    pluginDomain: 'dataCollection',
                    pluginId: 'example.tasks',
                    collectionId: 'tasks',
                    contractDigest: 'a'.repeat(43),
                    revision: 1,
                    rowIds: ['task-1'],
                },
            },
            {
                cursor: 11,
                kind: 'pluginDomain',
                entityId: 'pluginDomain/example.tasks/data-collection/tasks',
                changedAt: 11,
                hint: {
                    pluginDomain: 'dataCollection',
                    pluginId: 'example.tasks',
                    collectionId: 'tasks',
                    contractDigest: 'a'.repeat(43),
                    revision: 2,
                    full: true,
                },
            },
            {
                cursor: 12,
                kind: 'pluginDomain',
                entityId: 'pluginDomain/example.tasks/data-collection/projects',
                changedAt: 12,
                hint: {
                    pluginDomain: 'dataCollection',
                    pluginId: 'example.tasks',
                    collectionId: 'projects',
                    contractDigest: 'a'.repeat(43),
                    revision: 1,
                    full: true,
                },
            },
        ]);

        expect(onInvalidated).toHaveBeenCalledTimes(1);

        client.resetActivePluginCollectionUiQueryWatches();
        expect(onInvalidated).toHaveBeenCalledTimes(2);

        client.retireScope();
        client.publishActivePluginCollectionUiQueryChanges([
            {
                cursor: 13,
                kind: 'pluginDomain',
                entityId: 'pluginDomain/example.tasks/data-collection/tasks',
                changedAt: 13,
                hint: {
                    pluginDomain: 'dataCollection',
                    pluginId: 'example.tasks',
                    collectionId: 'tasks',
                    contractDigest: 'a'.repeat(43),
                    revision: 3,
                    full: true,
                },
            },
        ]);
        expect(onInvalidated).toHaveBeenCalledTimes(2);

        watch.dispose();
    });

    it('keeps opaque cursor advancement inside the Data pager and exposes only one bounded page snapshot', async () => {
        const client = await loadClient();
        const firstPage = {
            ...response,
            rows: Array.from({ length: descriptor.pageSize }, (_, index) => ({
                ...response.rows[0]!,
                context: { ...response.rows[0]!.context, rowId: `task-${index + 1}` },
            })),
            nextCursor: 'next_page',
        };
        const secondPage = {
            ...response,
            rows: [{
                ...response.rows[0]!,
                context: { ...response.rows[0]!.context, rowId: 'task-51', revision: 4 },
            }],
            changeCursor: 43,
        };
        client.transport
            .mockResolvedValueOnce(new Response(JSON.stringify(firstPage), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }))
            .mockResolvedValueOnce(Response.json(secondPage))
            .mockResolvedValueOnce(Response.json(firstPage));
        const pager = client.createActivePluginCollectionUiQueryPager({
            descriptor,
            request,
        });

        await pager.refresh();
        expect(pager.getSnapshot()).toEqual({
            status: 'ready',
            rows: firstPage.rows,
            hasMore: true,
        });
        expect(pager.getSnapshot()).not.toHaveProperty('nextCursor');

        await pager.loadMore();
        expect(JSON.parse(String(client.transport.mock.calls[1]?.[1]?.body))).toEqual({
            ...request,
            cursor: 'next_page',
        });
        expect(pager.getSnapshot()).toEqual({
            status: 'ready',
            rows: secondPage.rows,
            hasMore: false,
        });

        await pager.refresh();
        expect(JSON.parse(String(client.transport.mock.calls[2]?.[1]?.body))).toEqual(request);
        expect(pager.getSnapshot()).toEqual({
            status: 'ready',
            rows: firstPage.rows,
            hasMore: true,
        });
        pager.dispose();
    });

    it('retains a canonical query error as the pager error outcome', async () => {
        const client = await loadClient();
        client.transport.mockResolvedValueOnce(new Response(JSON.stringify({
            error: 'collection_index_not_ready',
        }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
        }));
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request });

        await pager.refresh();

        expect(pager.getSnapshot()).toEqual({
            status: 'error',
            rows: [],
            hasMore: false,
            error: { error: 'collection_index_not_ready' },
        });
        pager.dispose();
    });

    it('serializes a refresh requested synchronously by a snapshot subscriber', async () => {
        const client = await loadClient();
        const pendingResponses: Array<(response: Response) => void> = [];
        client.transport.mockImplementation(() => new Promise<Response>((resolve) => {
            pendingResponses.push(resolve);
        }));
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request });
        let requestedRefresh = false;
        let subscriberRefresh: Promise<void> | undefined;
        const unsubscribe = pager.subscribe(() => {
            if (!requestedRefresh && pager.getSnapshot().status === 'loading') {
                requestedRefresh = true;
                subscriberRefresh = pager.refresh();
            }
        });

        const initialRefresh = pager.refresh();
        await vi.waitFor(() => expect(client.transport).toHaveBeenCalledTimes(1));

        // The subscriber's refresh is queued behind this read. It must not
        // create a second active authenticated request while notification is
        // still unwinding.
        expect(client.transport).toHaveBeenCalledTimes(1);
        const first = pendingResponses.shift();
        if (!first) throw new Error('expected the first query response to be pending');
        first(new Response(JSON.stringify(response), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));

        await vi.waitFor(() => expect(client.transport).toHaveBeenCalledTimes(2));
        const second = pendingResponses.shift();
        if (!second) throw new Error('expected the queued query response to be pending');
        second(new Response(JSON.stringify(response), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));

        await initialRefresh;
        await subscriberRefresh;
        expect(pager.getSnapshot()).toMatchObject({ status: 'ready', rows: response.rows });
        unsubscribe();
        pager.dispose();
    });

    it('resets an in-flight opaque continuation after a matching AccountChange and rejects its late page', async () => {
        const client = await loadClient();
        const firstPage = {
            ...response,
            nextCursor: 'opaque-page-2',
        };
        const staleContinuation = {
            ...response,
            rows: [{
                ...response.rows[0]!,
                context: { ...response.rows[0]!.context, rowId: 'stale-page-2', revision: 4 },
            }],
        };
        const refreshedPage = {
            ...response,
            changeCursor: 43,
            rows: [{
                ...response.rows[0]!,
                context: { ...response.rows[0]!.context, rowId: 'fresh-page-1', revision: 5 },
            }],
        };
        let resolveStaleContinuation!: (value: Response) => void;
        const staleContinuationPromise = new Promise<Response>((resolve) => {
            resolveStaleContinuation = resolve;
        });
        client.transport
            .mockResolvedValueOnce(new Response(JSON.stringify(firstPage), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }))
            .mockImplementationOnce(() => staleContinuationPromise)
            .mockResolvedValueOnce(new Response(JSON.stringify(refreshedPage), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }));
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request });
        const publishedRowIds: string[][] = [];
        const unsubscribe = pager.subscribe(() => {
            publishedRowIds.push(pager.getSnapshot().rows.map((row) => row.context.rowId));
        });

        await pager.refresh();
        const continuation = pager.loadMore();
        await vi.waitFor(() => expect(client.transport).toHaveBeenCalledTimes(2));
        expect(JSON.parse(String(client.transport.mock.calls[1]?.[1]?.body))).toEqual({
            ...request,
            cursor: 'opaque-page-2',
        });

        client.publishActivePluginCollectionUiQueryChanges([{
            cursor: 43,
            kind: 'pluginDomain',
            entityId: 'pluginDomain/example.tasks/data-collection/tasks',
            changedAt: 10,
            hint: {
                pluginDomain: 'dataCollection',
                pluginId: 'example.tasks',
                collectionId: 'tasks',
                contractDigest: 'a'.repeat(43),
                revision: 2,
                full: true,
            },
        }]);
        resolveStaleContinuation(new Response(JSON.stringify(staleContinuation), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        await continuation;

        expect(client.transport).toHaveBeenCalledTimes(3);
        expect(JSON.parse(String(client.transport.mock.calls[2]?.[1]?.body))).toEqual(request);
        expect(pager.getSnapshot()).toEqual({
            status: 'ready',
            rows: refreshedPage.rows,
            hasMore: false,
        });
        expect(publishedRowIds.flat()).not.toContain('stale-page-2');
        unsubscribe();
        pager.dispose();
    });

    it('retires a blocked Account A pager without stale publication or queued reread, while a new Account pager remains usable', async () => {
        const client = await loadClient();
        const pendingResponses: Array<(response: Response) => void> = [];
        client.transport.mockImplementation(() => new Promise<Response>((resolve) => {
            pendingResponses.push(resolve);
        }));
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request });
        const onSnapshot = vi.fn();
        const unsubscribe = pager.subscribe(onSnapshot);

        const refresh = pager.refresh();
        await vi.waitFor(() => expect(client.transport).toHaveBeenCalledTimes(1));
        client.publishActivePluginCollectionUiQueryChanges([{
            cursor: 10,
            kind: 'pluginDomain',
            entityId: 'pluginDomain/example.tasks/data-collection/tasks',
            changedAt: 10,
            hint: {
                pluginDomain: 'dataCollection',
                pluginId: 'example.tasks',
                collectionId: 'tasks',
                contractDigest: 'a'.repeat(43),
                revision: 1,
                full: true,
            },
        }]);
        client.retireScope();
        onSnapshot.mockClear();
        const first = pendingResponses.shift();
        if (!first) throw new Error('Account A query was not pending.');
        first(new Response(JSON.stringify(response), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        }));
        await refresh;

        expect(onSnapshot).not.toHaveBeenCalled();
        expect(client.transport).toHaveBeenCalledTimes(1);
        unsubscribe();

        const accountB = await loadClient();
        const accountBPager = accountB.createActivePluginCollectionUiQueryPager({ descriptor, request });
        await expect(accountBPager.refresh()).resolves.toBeUndefined();
        expect(accountBPager.getSnapshot()).toMatchObject({
            status: 'ready',
            rows: response.rows,
        });
        accountBPager.dispose();
    });

    it('drops Account A last-known rows synchronously when its scope retires', async () => {
        const client = await loadClient();
        const pager = client.createActivePluginCollectionUiQueryPager({ descriptor, request });

        await pager.refresh();
        expect(pager.getSnapshot()).toMatchObject({
            status: 'ready',
            rows: response.rows,
        });

        client.retireScope();

        expect(pager.getSnapshot()).toEqual({
            status: 'idle',
            rows: [],
            hasMore: false,
        });
        await expect(pager.refresh()).resolves.toBeUndefined();
        expect(client.transport).toHaveBeenCalledTimes(1);
        pager.dispose();
    });
});
