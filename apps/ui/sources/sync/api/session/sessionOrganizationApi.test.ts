import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    serverFetch: vi.fn(),
    runtimeFetchWithServerReachability: vi.fn(),
}));

vi.mock('@/sync/http/client', () => ({
    serverFetch: mocks.serverFetch,
}));

vi.mock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch', () => ({
    runtimeFetchWithServerReachability: mocks.runtimeFetchWithServerReachability,
}));

const credentials = { token: 'token-a', secret: 'secret-a' };

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function organizationSnapshotResponse() {
    return {
        snapshot: {
            schemaVersion: 1,
            version: 9,
            pins: [],
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
        },
    };
}

describe('sessionOrganizationApi', () => {
    it('deletes a label through its captured Account endpoint', async () => {
        const { deleteSessionOrganizationLabel } = await import('./sessionOrganizationApi');
        mocks.runtimeFetchWithServerReachability.mockResolvedValue(jsonResponse({ error: 'wrong-account-endpoint' }, 409));
        const request = { labelKind: 'workspace' as const, scopeKey: 'workspace' };
        await expect(deleteSessionOrganizationLabel({ credentials, serverUrl: 'https://other.example', request,
            requestAtEndpoint: async (path, init) => {
                expect(path).toBe('/v2/session-organization/labels');
                expect(init?.method).toBe('DELETE');
                return jsonResponse({ ...request, archived: true });
            },
        })).resolves.toEqual({ ...request, archived: true });
    });
    it('writes and clears session appearances at the captured Account endpoint and requests them explicitly', async () => {
        const { setSessionAppearance, fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        const display = { t: 'plain' as const, v: { color: { kind: 'accent', key: 'green' } } };
        const sessionAppearances = Array.from({ length: 1_001 }, (_, index) => ({
            sessionId: `restored-${index}`, display, updatedAt: 8,
        }));
        const requestAtEndpoint = vi.fn(async (path: string, init?: RequestInit) => {
            if (init?.method === 'PUT') {
                expect(path).toBe('/v2/session-organization/appearances/session%2Fone');
                const body = JSON.parse(String(init.body));
                return jsonResponse({ appearance: body.display ? { sessionId: 'session/one', display: body.display, updatedAt: 8 } : null });
            }
            expect(new URL(path, 'https://home.example').searchParams.get('includeSessionAppearances')).toBe('true');
            return jsonResponse({ snapshot: { ...organizationSnapshotResponse().snapshot, sessionAppearances } });
        });
        await expect(setSessionAppearance({ credentials, requestAtEndpoint, sessionId: 'session/one', request: { display } }))
            .resolves.toEqual({ appearance: { sessionId: 'session/one', display, updatedAt: 8 } });
        await expect(setSessionAppearance({ credentials, requestAtEndpoint, sessionId: 'session/one', request: { display: null } }))
            .resolves.toEqual({ appearance: null });
        await expect(fetchSessionOrganizationSnapshot({ credentials, requestAtEndpoint, request: { includeSessionAppearances: true } }))
            .resolves.toEqual({ snapshot: { ...organizationSnapshotResponse().snapshot, sessionAppearances } });
        expect(mocks.serverFetch).not.toHaveBeenCalled();
        expect(mocks.runtimeFetchWithServerReachability).not.toHaveBeenCalled();
    });
    beforeEach(() => {
        mocks.serverFetch.mockReset();
        mocks.runtimeFetchWithServerReachability.mockReset();
    });

    it('preserves only strict scope refusals before decoding organization mutation results', async () => {
        const { applySessionOrganizationBatch, setSessionAppearance } = await import('./sessionOrganizationApi');
        const requestAtEndpoint = async () => jsonResponse({ error: 'credential_scope_denied' }, 403);
        const pinBatch = { sessionIds: ['same'], op: { kind: 'pin' as const, request: { pinned: false } } };
        for (const operation of [
            () => applySessionOrganizationBatch({ credentials, request: pinBatch, requestAtEndpoint }),
            () => setSessionAppearance({ credentials, sessionId: 'same', request: { display: null }, requestAtEndpoint }),
        ]) {
            await expect(operation()).rejects.toMatchObject({ code: 'credential_scope_denied', status: 403 });
        }
    });

    it('preserves the typed Home refusal when a moved folder branch does not fit', async () => {
        const { upsertSessionOrganizationFolder } = await import('./sessionOrganizationApi');
        const requestAtEndpoint = async (path: string, init?: RequestInit) => {
            expect(path).toBe('/v2/session-organization/folders');
            expect(init?.method).toBe('POST');
            return jsonResponse({ error: 'invalid-parent-folder' }, 400);
        };
        await expect(upsertSessionOrganizationFolder({
            credentials, requestAtEndpoint,
            request: { folderId: 'branch', folderKey: 'branch-key', parentFolderId: 'too-deep', parentFolderKey: 'too-deep-key',
                sortKey: null, display: { t: 'plain', v: { name: 'Release' } } },
        })).rejects.toMatchObject({ code: 'invalid-parent-folder', status: 400 });
    });

    it('requires current pin memberships in an HTTP snapshot rather than adapting a predecessor server response', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ snapshot: {
            ...organizationSnapshotResponse().snapshot,
            pins: [{ sessionId: 'retained', sortKey: 'a', pinnedAt: 1 }],
        } }));
        await expect(fetchSessionOrganizationSnapshot({ credentials })).rejects.toBeInstanceOf(
            (await import('@/utils/errors/errors')).HappyError,
        );
    });

    it('writes one batch through the captured Account endpoint rather than the active Home transport', async () => {
        const { applySessionOrganizationBatch } = await import('./sessionOrganizationApi');
        const pin = { sessionId: 'pinned', sortKey: null, pinnedAt: 1, listPinned: false, railPinned: true };
        const dispatched: unknown[] = [];
        const requestAtEndpoint = async (path: string, init?: RequestInit) => {
            expect(path).toBe('/v2/session-organization/batch');
            expect(init?.method).toBe('POST');
            dispatched.push(JSON.parse(String(init?.body)));
            return jsonResponse({ results: [{ sessionId: 'pinned', ok: true, result: { pin } },
                { sessionId: 'other', ok: false, error: 'session-pin-limit-exceeded', limit: 5 }] });
        };
        const request = { sessionIds: ['pinned', 'other'], op: { kind: 'pin' as const, request: { pinned: true, surface: 'rail' as const } } };
        await expect(applySessionOrganizationBatch({ credentials, requestAtEndpoint, request })).resolves.toEqual({ results: [
            { sessionId: 'pinned', ok: true, result: { pin } },
            { sessionId: 'other', ok: false, error: 'session-pin-limit-exceeded', limit: 5 },
        ] });
        expect(dispatched).toEqual([request]);
        expect(mocks.serverFetch).not.toHaveBeenCalled();
        expect(mocks.runtimeFetchWithServerReachability).not.toHaveBeenCalled();
    });

    it('refuses a batch response that does not answer exactly the requested Sessions in order', async () => {
        const { applySessionOrganizationBatch } = await import('./sessionOrganizationApi');
        const requestAtEndpoint = async () => jsonResponse({ results: [{ sessionId: 'b', ok: true, result: {} }, { sessionId: 'a', ok: true, result: {} }] });
        await expect(applySessionOrganizationBatch({ credentials, requestAtEndpoint,
            request: { sessionIds: ['a', 'b'], op: { kind: 'tags', request: { tagIds: [] } } } })).rejects.toBeInstanceOf(
            (await import('@/utils/errors/errors')).HappyError,
        );
    });

    it('refuses unknown mutation fields before dispatching any write', async () => {
        const { applySessionOrganizationBatch } = await import('./sessionOrganizationApi');
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ results: [] }));
        const request = { pinned: true, surface: 'rail' as const, wholeMetadata: { bot: { kind: 'bot' } } };
        await expect(applySessionOrganizationBatch({ credentials,
            request: { sessionIds: ['pinned'], op: { kind: 'pin', request } } as never })).rejects.toBeTruthy();
        expect(mocks.serverFetch).not.toHaveBeenCalled();
        expect(mocks.runtimeFetchWithServerReachability).not.toHaveBeenCalled();
    });

    it('fetches a scoped organization snapshot through the canonical route', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse(organizationSnapshotResponse()));

        const response = await fetchSessionOrganizationSnapshot({
            credentials,
            request: {
                includeFolders: true,
                includeTags: true,
                includeLabels: true,
                includeAllFolderAssignments: true,
                includeAllTagAssignments: true,
                assignmentSessionIds: ['s1', 's2'],
                folderIds: ['folder-a'],
                tagIds: ['tag-a'],
                orderScopes: [{ scopeKind: 'folder', scopeKey: 'folder-a' }],
            },
        });

        expect(response.snapshot.version).toBe(9);
        expect(mocks.serverFetch).toHaveBeenCalledWith(
            expect.stringContaining('/v2/session-organization?'),
            expect.objectContaining({
                headers: expect.objectContaining({
                    Authorization: 'Bearer token-a',
                    'Content-Type': 'application/json',
                }),
            }),
            { includeAuth: false },
        );
        const requestUrl = new URL(String(mocks.serverFetch.mock.calls[0]?.[0]), 'http://localhost');
        expect(requestUrl.searchParams.get('projectionVersion')).toBe('2');
        expect(requestUrl.searchParams.get('includeFolders')).toBe('true');
        expect(requestUrl.searchParams.get('includeTags')).toBe('true');
        expect(requestUrl.searchParams.get('includeLabels')).toBe('true');
        expect(requestUrl.searchParams.get('includeAllFolderAssignments')).toBe('true');
        expect(requestUrl.searchParams.get('includeAllTagAssignments')).toBe('true');
        expect(requestUrl.searchParams.get('assignmentSessionIds')).toBe('s1,s2');
        expect(requestUrl.searchParams.get('folderIds')).toBe('folder-a');
        expect(requestUrl.searchParams.get('tagIds')).toBe('tag-a');
        expect(JSON.parse(String(requestUrl.searchParams.get('orderScopes')))).toEqual([
            { scopeKind: 'folder', scopeKey: 'folder-a' },
        ]);
    });

    it('consumes every standing in a current snapshot without truncating the released-reader boundary', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        const attentionStandings = Array.from({ length: 501 }, (_, index) => ({
            sessionId: `session-${index}`, standing: true, updatedAt: 1,
        }));
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ snapshot: {
            ...organizationSnapshotResponse().snapshot, attentionStandings,
        } }));
        const response = await fetchSessionOrganizationSnapshot({ credentials });
        expect(response.snapshot.attentionStandings).toEqual(attentionStandings);
        const requestUrl = new URL(String(mocks.serverFetch.mock.calls[0]?.[0]), 'http://localhost');
        expect(requestUrl.searchParams.get('projectionVersion')).toBe('2');
    });

    it('uses the row server URL for a batch outside the active server and keeps a false standing verbatim', async () => {
        const { applySessionOrganizationBatch } = await import('./sessionOrganizationApi');
        mocks.runtimeFetchWithServerReachability.mockResolvedValueOnce(jsonResponse({ results: [
            { sessionId: 's1', ok: true, result: { standing: { sessionId: 's1', standing: false, updatedAt: 12 } } },
        ] }));

        const response = await applySessionOrganizationBatch({
            credentials,
            serverUrl: 'https://row-server.example.test/api/',
            request: { sessionIds: ['s1'], op: { kind: 'attentionStanding', request: { standing: false } } },
        });

        expect(response.results).toHaveLength(1);
        expect(mocks.serverFetch).not.toHaveBeenCalled();
        expect(mocks.runtimeFetchWithServerReachability).toHaveBeenCalledWith({
            serverUrl: 'https://row-server.example.test/api',
            token: 'token-a',
            url: 'https://row-server.example.test/api/v2/session-organization/batch',
            init: expect.objectContaining({
                method: 'POST',
                // `false` is a real value here, not an omission: the body must carry it verbatim so
                // the server can tell "removed from Needs attention" from "cleared the override".
                body: JSON.stringify({ sessionIds: ['s1'], op: { kind: 'attentionStanding', request: { standing: false } } }),
                headers: expect.objectContaining({
                    Authorization: 'Bearer token-a',
                    'Content-Type': 'application/json',
                }),
            }),
        });
    });

    it('asks for attention standings in the session list snapshot query', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        const { createSessionListOrganizationSnapshotRequest } = await import(
            '@/sync/engine/sessions/sessionListOrganizationSnapshotRequest'
        );
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse(organizationSnapshotResponse()));

        await fetchSessionOrganizationSnapshot({
            credentials,
            request: createSessionListOrganizationSnapshotRequest(),
        });

        const requestUrl = new URL(String(mocks.serverFetch.mock.calls[0]?.[0]), 'http://localhost');
        expect(requestUrl.searchParams.get('includeAttentionStandings')).toBe('true');
    });

    it('returns an empty compatibility snapshot when the organization route is missing', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({
            error: 'Not found',
            path: '/v2/session-organization',
        }, 404));

        const response = await fetchSessionOrganizationSnapshot({ credentials });

        expect(response.snapshot.version).toBe(0);
        expect(response.snapshot.pins).toEqual([]);
        expect(response.snapshot.folderAssignments).toEqual([]);
        expect(response.snapshot.tagAssignments).toEqual([]);
    });

    it('rejects malformed snapshot responses at the API boundary', async () => {
        const { fetchSessionOrganizationSnapshot } = await import('./sessionOrganizationApi');
        mocks.serverFetch.mockResolvedValueOnce(jsonResponse({ snapshot: { version: 'not-a-number' } }));

        await expect(fetchSessionOrganizationSnapshot({ credentials }))
            .rejects.toThrow('Failed to fetch session organization snapshot');
    });
});
