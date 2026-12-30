import { act } from 'react-test-renderer';
import { createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { serveExternalSessionBrowseHome } from '@/dev/testkit/harness/externalSessionBrowseHome';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    ExternalSessionCandidateV1Schema,
    ExternalSessionsCandidatesListRequestSchema,
} from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';

const candidatesListSpy = vi.hoisted(() => vi.fn());

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));
const network = await installSessionOpsNetworkBoundary();
// Transform the real owner outside a candidate operation's timeout.
await import('./useExternalSessionBrowseCandidates');
// Home restoration loads the real sync runtime; collect it outside each hook's operation budget.
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
function requestIdFor(payload: unknown): string {
    const request = network.socketBoundaries.flatMap(item => item.socket.emitWithAck.mock.calls)
        .map(([event, raw]) => event === SOCKET_RPC_EVENTS.CALL && raw !== null && typeof raw === 'object'
            ? raw as SocketRpcRequestPayload : null)
        .reverse().find(request => request?.params === payload);
    if (!request?.requestId) throw new Error('Expected a cancellable native candidate request');
    return request.requestId;
}
function wasCancelled(requestId: string): boolean {
    return network.socketBoundaries.some(item => item.socket.emit.mock.calls.some(([event, raw]) =>
        event === SOCKET_RPC_EVENTS.CANCEL && raw !== null && typeof raw === 'object'
        && 'requestId' in raw && raw.requestId === requestId));
}
afterAll(() => network.dispose());

const params = {
    machineId: 'machine-1',
    providerId: 'codex' as const,
    source: { kind: 'codexHome' as const, home: 'user' as const },
};

type CandidateFixture = Readonly<{
    remoteSessionId: string;
    title?: string;
    updatedAtMs: number;
    details?: Record<string, unknown>;
    candidateKey?: string;
    linkData?: Readonly<Record<string, unknown>>;
    linkedSessionId?: string;
    imported?: boolean;
    materializedThrough?: number;
    thread?: Readonly<{ kind: 'reviewer' | 'subagent'; parentRemoteSessionId: string | null }>;
    match?: Readonly<{ snippet: string; sourceItemId: string; messageIndex: number }>;
}>;

function page(
    candidates: readonly CandidateFixture[],
    nextCursor: string | null,
) {
    return { ok: true, candidates, nextCursor } as const;
}

function policyScope(sourcePolicyId: `es-source-policy:v1:${string}`) {
    return {
        qualifiedIdentity: {
            v: 1 as const,
            agent: { pluginId: 'acme.review', localId: 'codex' },
            source: { kind: 'codexHome', contractVersion: 1 as const },
        },
        sourcePolicyId,
    } as const;
}

describe('useExternalSessionBrowseCandidates pagination', () => {
    let home: Awaited<ReturnType<typeof serveExternalSessionBrowseHome>>;
    beforeEach(async () => {
        candidatesListSpy.mockReset();
        home = await serveExternalSessionBrowseHome({
            homes: [{ key: 'browse', serverUrl: 'https://browse-pagination.test', accountId: 'browse-account' }],
            route: request => createPlainMachineReadHttpResponseFixture(request.path,
                { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }, 'browse-account') ?? undefined,
        });
        network.setRpcResponder(async call => {
            if (call.method !== RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST) throw new Error(`Unexpected Browse RPC ${call.method}`);
            return candidatesListSpy(call.payload, { serverId: home.serverId, requestId: requestIdFor(call.payload) });
        });
    });

    afterEach(async () => {
        standardCleanup();
        await home.dispose();
    });

    it('validates a 50-row page and its request once on the ordinary Browse path', async () => {
        const requestParse = vi.spyOn(ExternalSessionsCandidatesListRequestSchema._zod, 'run');
        const rowParse = vi.spyOn(ExternalSessionCandidateV1Schema._zod, 'run');
        const candidates = Array.from({ length: 50 }, (_, index) => ({
            remoteSessionId: `session-${index}`, title: `Session ${index}`, updatedAtMs: index,
        }));
        candidatesListSpy.mockResolvedValueOnce(page(candidates, 'next-page'));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        try {
            const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));
            expect(hook.getCurrent().candidates.map(row => row.remoteSessionId))
                .toEqual(candidates.map(row => row.remoteSessionId));
            expect(hook.getCurrent().nextCursor).toBe('next-page');
            expect({ requests: requestParse.mock.calls.length, rows: rowParse.mock.calls.length })
                .toEqual({ requests: 1, rows: 50 });
        } finally {
            requestParse.mockRestore();
            rowParse.mockRestore();
        }
    });

    it('refuses malformed Machine results and Machine replies that impersonate Action approval', async () => {
        candidatesListSpy
            .mockResolvedValueOnce({ ok: true, candidates: [{ remoteSessionId: 'missing-update-time' }] })
            .mockResolvedValueOnce({
                ...page([], null),
                kind: 'approval_request_created',
                actionId: 'sessions.external.candidates.list',
                artifactId: 'not-an-approval',
            });
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const request = { machineId: params.machineId, agentId: params.providerId, source: params.source };
        const context = { surface: 'ui' as const, serverId: home.serverId, signal: new AbortController().signal };

        await expect(execute('sessions.external.candidates.list', request, context))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
        await expect(execute('sessions.external.candidates.list', request, context))
            .resolves.toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    });

    it('retains the published array and rows across equal refreshes and replaces only a changed row', async () => {
        const first = { remoteSessionId: 'one', title: 'One', updatedAtMs: 1, details: { a: 1, b: 2 } };
        const second = { remoteSessionId: 'two', title: 'Two', updatedAtMs: 2, details: { a: 2 } };
        const firstAgain = { ...first, details: { b: 2, a: 1 } };
        candidatesListSpy
            .mockResolvedValueOnce(page([first, second], 'first'))
            .mockResolvedValueOnce(page([firstAgain, { ...second }], 'second'))
            .mockResolvedValueOnce(page([{ ...firstAgain, title: 'Changed' }, { ...second }], 'third'));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));
        const original = hook.getCurrent().candidates;
        expect(original).toHaveLength(2);

        await act(async () => { await hook.getCurrent().reload(); });
        expect(hook.getCurrent().nextCursor).toBe('second');
        expect(hook.getCurrent().candidates).toBe(original);

        await act(async () => { await hook.getCurrent().reload(); });
        const changed = hook.getCurrent().candidates;
        expect(hook.getCurrent().nextCursor).toBe('third');
        expect(changed[0]).toMatchObject({ title: 'Changed' });
        expect(changed[0]).not.toBe(original[0]);
        expect(changed[0]?.details).toBe(original[0]?.details);
        expect(changed[1]).toBe(original[1]);
    });

    it('admits only one same-tick request for each scope and cursor', async () => {
        const nextPage = createDeferred<ReturnType<typeof page>>();
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'one', title: 'One', updatedAtMs: 1 },
            ], 'cursor-1'))
            .mockImplementationOnce(() => nextPage.promise);
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        await act(async () => {
            void hook.getCurrent().loadMore();
            void hook.getCurrent().loadMore();
        });

        expect(candidatesListSpy).toHaveBeenCalledTimes(2);
        expect(candidatesListSpy).toHaveBeenLastCalledWith(
            expect.objectContaining({ cursor: 'cursor-1' }),
            expect.objectContaining({ requestId: expect.any(String) }),
        );

        nextPage.resolve(page([], null));
        await flushHookEffects();
    });

    it('paginates with the search mode that produced an opaque cursor', async () => {
        const fullRootPage = createDeferred<ReturnType<typeof page> & Readonly<{
            searchIncomplete: true;
        }>>();
        candidatesListSpy
            .mockResolvedValueOnce({
                ...page([
                    { remoteSessionId: 'fast-result', title: 'Fast result', updatedAtMs: 1 },
                ], 'shared-cursor'),
                searchIncomplete: true,
            })
            .mockImplementationOnce(() => fullRootPage.promise)
            .mockResolvedValueOnce({
                ...page([
                    { remoteSessionId: 'fast-page-two', title: 'Fast page two', updatedAtMs: 3 },
                ], 'fast-cursor-two'),
                searchIncomplete: true,
            })
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'full-page-two', title: 'Full page two', updatedAtMs: 4 },
            ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'result',
        }));

        expect(hook.getCurrent().nextCursor).toBe('shared-cursor');
        const fastPaginationRequestKey = hook.getCurrent().paginationRequestKey;

        await act(async () => {
            await hook.getCurrent().loadMore();
        });

        expect(candidatesListSpy).toHaveBeenNthCalledWith(3, expect.objectContaining({
            cursor: 'shared-cursor',
            searchMode: 'fast',
        }), expect.objectContaining({ requestId: expect.any(String) }));
        expect(hook.getCurrent().nextCursor).toBe('fast-cursor-two');

        fullRootPage.resolve({
            ...page([
                { remoteSessionId: 'full-result', title: 'Full result', updatedAtMs: 2 },
            ], 'shared-cursor'),
            searchIncomplete: true,
        });
        await flushHookEffects();

        expect(hook.getCurrent().nextCursor).toBe('shared-cursor');
        expect(hook.getCurrent().paginationRequestKey).not.toBe(fastPaginationRequestKey);

        await act(async () => {
            await hook.getCurrent().loadMore();
        });

        expect(candidatesListSpy).toHaveBeenNthCalledWith(4, expect.objectContaining({
            cursor: 'shared-cursor',
            searchMode: 'full',
        }), expect.objectContaining({ requestId: expect.any(String) }));
        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual([
            'fast-result',
            'fast-page-two',
            'full-result',
            'full-page-two',
        ]);
    });

    it('replaces a completed full-search preview with its canonical page order', async () => {
        candidatesListSpy
            .mockResolvedValueOnce({
                ...page([
                    { remoteSessionId: 'preview-older', title: 'Preview older', updatedAtMs: 1 },
                ], 'fast-cursor'),
                searchIncomplete: true,
            })
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'full-newest', title: 'Full newest', updatedAtMs: 3 },
                { remoteSessionId: 'preview-older', title: 'Preview older', updatedAtMs: 1 },
            ], 'full-cursor'));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'preview',
        }));

        await flushHookEffects();

        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual([
            'full-newest',
            'preview-older',
        ]);
        expect(hook.getCurrent().nextCursor).toBe('full-cursor');
        expect(hook.getCurrent().searchIncomplete).toBe(false);
    });

    it('identity-merges page mutations and keeps loaded rows visible after a page failure', async () => {
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'one', title: 'Old title', updatedAtMs: 1, details: { path: '/repo' } },
            ], 'cursor-1'))
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'one', title: 'New title', updatedAtMs: 2, details: { linked: true } },
                { remoteSessionId: 'two', title: 'Two', updatedAtMs: 1 },
            ], 'cursor-2'))
            .mockRejectedValueOnce(new Error('next page failed'));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        await act(async () => {
            await hook.getCurrent().loadMore();
        });
        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({
                remoteSessionId: 'one',
                title: 'New title',
                details: { path: '/repo', linked: true },
            }),
            expect.objectContaining({ remoteSessionId: 'two' }),
        ]);

        await act(async () => {
            await hook.getCurrent().loadMore();
        });
        expect(hook.getCurrent().error).toBe('externalSessions.browseAgentFailed');
        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['one', 'two']);
        expect(hook.getCurrent().nextCursor).toBe('cursor-2');
    });

    it('rebuilds from the root once when the daemon resets a dead continuation', async () => {
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'one', title: 'One', updatedAtMs: 1 },
            ], 'cursor-1'))
            .mockResolvedValueOnce({
                ok: true,
                candidates: [],
                nextCursor: null,
                cursorReset: true,
            })
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'one', title: 'One', updatedAtMs: 1 },
                { remoteSessionId: 'two', title: 'Two', updatedAtMs: 2 },
            ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        await act(async () => {
            await hook.getCurrent().loadMore();
        });
        await flushHookEffects();

        // The reset is not a failure: no error is surfaced, the rejected
        // continuation is gone, and the root rebuild republished the listing.
        expect(hook.getCurrent().error).toBeNull();
        expect(hook.getCurrent().nextCursor).toBeNull();
        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId))
            .toEqual(['one', 'two']);
        expect(hook.getCurrent().candidatesAuthoritative).toBe(true);
        // Exactly one rebuild: the dead cursor is never sent again.
        expect(candidatesListSpy).toHaveBeenCalledTimes(3);
        expect(candidatesListSpy.mock.calls[2]?.[0]).not.toHaveProperty('cursor');
    });

    it('preserves canonical link and import annotations from the daemon response', async () => {
        candidatesListSpy.mockResolvedValueOnce(page([{
            remoteSessionId: 'one',
            updatedAtMs: 1,
            linkedSessionId: 'session-one',
            imported: true,
            materializedThrough: 100,
        }], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));
        await flushHookEffects();

        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({
                linkedSessionId: 'session-one',
                imported: true,
                materializedThrough: 100,
            }),
        ]);
    });

    it('surfaces when the daemon could not confirm every candidate annotation', async () => {
        candidatesListSpy.mockResolvedValueOnce({
            ...page([{
                remoteSessionId: 'one',
                updatedAtMs: 1,
            }], null),
            annotationsIncomplete: true,
        });
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        await flushHookEffects();

        expect(hook.getCurrent().annotationsIncomplete).toBe(true);
        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ remoteSessionId: 'one' }),
        ]);
    });

    it('retains annotation uncertainty while an appended page preserves earlier rows', async () => {
        candidatesListSpy
            .mockResolvedValueOnce({
                ...page([{
                    remoteSessionId: 'one',
                    updatedAtMs: 1,
                }], 'cursor-1'),
                annotationsIncomplete: true,
            })
            .mockResolvedValueOnce(page([{
                remoteSessionId: 'two',
                updatedAtMs: 2,
            }], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        await act(async () => {
            await hook.getCurrent().loadMore();
        });

        expect(hook.getCurrent().annotationsIncomplete).toBe(true);
        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['one', 'two']);
    });

    it('clears annotation uncertainty when a root replacement confirms the visible rows', async () => {
        candidatesListSpy
            .mockResolvedValueOnce({
                ...page([{
                    remoteSessionId: 'one',
                    updatedAtMs: 1,
                }], null),
                annotationsIncomplete: true,
            })
            .mockResolvedValueOnce(page([{
                remoteSessionId: 'one',
                updatedAtMs: 2,
            }], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        expect(hook.getCurrent().annotationsIncomplete).toBe(true);

        await act(async () => {
            await hook.getCurrent().reload();
        });

        expect(hook.getCurrent().annotationsIncomplete).toBe(false);
        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ remoteSessionId: 'one', updatedAtMs: 2 }),
        ]);
    });

    it('identity-merges duplicate candidates within the root replacement page', async () => {
        candidatesListSpy.mockResolvedValueOnce(page([
            { remoteSessionId: 'one', title: 'Old title', updatedAtMs: 1, details: { path: '/repo' } },
            { remoteSessionId: 'one', title: 'New title', updatedAtMs: 2, details: { linked: true } },
        ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({
                remoteSessionId: 'one',
                title: 'New title',
                updatedAtMs: 2,
                details: { path: '/repo', linked: true },
            }),
        ]);
    });

    it('keeps project-qualified candidates distinct when their native ids collide', async () => {
        candidatesListSpy.mockResolvedValueOnce(page([
            {
                remoteSessionId: 'duplicate-native-id',
                candidateKey: 'project-a-key',
                linkData: { projectId: 'project-a' },
                title: 'Project A',
                updatedAtMs: 2,
            },
            {
                remoteSessionId: 'duplicate-native-id',
                candidateKey: 'project-b-key',
                linkData: { projectId: 'project-b' },
                title: 'Project B',
                updatedAtMs: 1,
            },
        ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ candidateKey: 'project-a-key', title: 'Project A' }),
            expect.objectContaining({ candidateKey: 'project-b-key', title: 'Project B' }),
        ]);
    });

    it('preserves the daemon candidate order for equal timestamps', async () => {
        candidatesListSpy.mockResolvedValueOnce(page([
            {
                remoteSessionId: 'z-session',
                candidateKey: 'z-key',
                updatedAtMs: 10,
            },
            {
                remoteSessionId: 'ä-session',
                candidateKey: 'ä-key',
                updatedAtMs: 10,
            },
        ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual([
            'z-session',
            'ä-session',
        ]);
    });

    it('ends pagination when a source returns a cursor cycle', async () => {
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'one', title: 'One', updatedAtMs: 1 },
            ], 'cursor-1'))
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'two', title: 'Two', updatedAtMs: 2 },
            ], 'cursor-1'));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        await act(async () => {
            await hook.getCurrent().loadMore();
        });

        expect(hook.getCurrent().nextCursor).toBeNull();
        await act(async () => {
            await hook.getCurrent().loadMore();
        });
        expect(candidatesListSpy).toHaveBeenCalledTimes(2);
    });

    it('fences an in-flight page when the browse scope changes and clears page loading state', async () => {
        const stalePage = createDeferred<ReturnType<typeof page>>();
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'old-root', title: 'Old root', updatedAtMs: 1 },
            ], 'old-cursor'))
            .mockImplementationOnce(() => stalePage.promise)
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'new-root', title: 'New root', updatedAtMs: 2 },
            ], 'old-cursor'));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(
            (hookParams: typeof params) => useExternalSessionBrowseCandidates(hookParams),
            { initialProps: params },
        );
        const firstScopePaginationRequestKey = hook.getCurrent().paginationRequestKey;

        await act(async () => {
            void hook.getCurrent().loadMore();
        });
        expect(hook.getCurrent().loadingMore).toBe(true);

        await hook.rerender({ ...params, machineId: 'machine-2' });

        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['new-root']);
        expect(hook.getCurrent().nextCursor).toBe('old-cursor');
        expect(hook.getCurrent().paginationRequestKey).not.toBe(firstScopePaginationRequestKey);
        expect(hook.getCurrent().loadingMore).toBe(false);

        stalePage.resolve(page([
            { remoteSessionId: 'stale-page', title: 'Stale page', updatedAtMs: 3 },
        ], null));
        await flushHookEffects();

        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['new-root']);
    });

    // Live defect (2026-09-27): switching Codex → Claude showed the Codex rows labelled "Claude" while
    // the Claude index was still building, then kept them when the Claude listing failed. Rows belong
    // to the listing (machine, Home, Agent, source) that served them.
    it.each([
        ['a failed listing', () => ({ ok: false, errorCode: 'agent_unavailable' }) as const],
    ] as const)('never shows the previous Agent\'s rows under the new Agent while it answers with %s', async (_answer, claudeAnswer) => {
        const claudeNext = createDeferred<ReturnType<typeof page>>();
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'codex-row', title: 'Codex row', updatedAtMs: 1 },
            ], null))
            .mockResolvedValueOnce(claudeAnswer())
            .mockImplementation(() => claudeNext.promise);
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        type AgentParams = Readonly<{
            machineId: string;
            providerId: 'codex' | 'claude';
            source: Readonly<{ kind: 'codexHome'; home: 'user' }> | Readonly<{ kind: 'claudeConfig' }>;
        }>;
        const hook = await renderHook(
            (hookParams: AgentParams) => useExternalSessionBrowseCandidates(hookParams as never),
            { initialProps: params as AgentParams },
        );
        await flushHookEffects();
        expect(hook.getCurrent().candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['codex-row']);

        await hook.rerender({ machineId: 'machine-1', providerId: 'claude', source: { kind: 'claudeConfig' } });
        await flushHookEffects();

        expect(hook.getCurrent().candidates).toEqual([]);
        claudeNext.resolve(page([], null));
        await flushHookEffects();
    });

    it.each([
        ['machine', { ...params, machineId: null }],
        ['Agent', { ...params, providerId: null }],
        ['source', { ...params, source: null }],
    ] as const)('aborts and clears a valid scope when its %s selection becomes invalid', async (_scopeKind, invalidParams) => {
        const stalePage = createDeferred<ReturnType<typeof page>>();
        let staleRequest: string | undefined;
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'loaded-result', title: 'Loaded result', updatedAtMs: 1 },
            ], 'stale-cursor'))
            .mockImplementationOnce((_request, options: Readonly<{ requestId: string }>) => {
                staleRequest = options.requestId;
                return stalePage.promise;
            });
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        type NullableBrowseParams = {
            machineId: string | null;
            providerId: typeof params.providerId | null;
            source: typeof params.source | null;
        };
        const initialParams: NullableBrowseParams = params;
        const hook = await renderHook(
            (hookParams: NullableBrowseParams) => useExternalSessionBrowseCandidates(hookParams),
            { initialProps: initialParams },
        );

        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ remoteSessionId: 'loaded-result' }),
        ]);
        await act(async () => {
            void hook.getCurrent().loadMore();
        });
        expect(hook.getCurrent().loadingMore).toBe(true);
        expect(staleRequest).toEqual(expect.any(String));
        expect(wasCancelled(staleRequest!)).toBe(false);

        await hook.rerender(invalidParams);

        expect(wasCancelled(staleRequest!)).toBe(true);
        expect(hook.getCurrent()).toMatchObject({
            candidates: [],
            nextCursor: null,
            loading: false,
            loadingMore: false,
            searchAugmenting: false,
            searchIncomplete: false,
            autoLinkPolicyScope: null,
            error: null,
        });

        stalePage.resolve(page([
            { remoteSessionId: 'stale-result', title: 'Stale result', updatedAtMs: 1 },
        ], null));
        await flushHookEffects();

        expect(hook.getCurrent().candidates).toEqual([]);
        expect(candidatesListSpy).toHaveBeenCalledTimes(2);
    });

    it('hides the previous source policy while a changed scope is loading', async () => {
        const nextScopePage = createDeferred<ReturnType<typeof page> & {
            autoLinkPolicyScopeV1: ReturnType<typeof policyScope>;
        }>();
        const firstScope = policyScope(`es-source-policy:v1:${'a'.repeat(64)}`);
        const secondScope = policyScope(`es-source-policy:v1:${'b'.repeat(64)}`);
        candidatesListSpy
            .mockResolvedValueOnce({
                ...page([], null),
                autoLinkPolicyScopeV1: firstScope,
            })
            .mockImplementationOnce(() => nextScopePage.promise);
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(
            (hookParams: typeof params) => useExternalSessionBrowseCandidates(hookParams),
            { initialProps: params },
        );

        expect(hook.getCurrent().autoLinkPolicyScope).toEqual(firstScope);

        await hook.rerender({ ...params, machineId: 'machine-2' });

        expect(hook.getCurrent().autoLinkPolicyScope).toBeNull();
        expect(hook.getCurrent().loading).toBe(true);

        nextScopePage.resolve({
            ...page([], null),
            autoLinkPolicyScopeV1: secondScope,
        });
        await flushHookEffects();

        expect(hook.getCurrent().autoLinkPolicyScope).toEqual(secondScope);
    });

    it('starts a fresh root request when filters rebound to an aborted scope', async () => {
        const firstScopePage = createDeferred<ReturnType<typeof page>>();
        const secondScopePage = createDeferred<ReturnType<typeof page>>();
        candidatesListSpy
            .mockImplementationOnce(() => firstScopePage.promise)
            .mockImplementationOnce(() => secondScopePage.promise)
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'fresh-root', title: 'Fresh root', updatedAtMs: 3 },
            ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(
            (hookParams: typeof params) => useExternalSessionBrowseCandidates(hookParams),
            { initialProps: params },
        );

        await hook.rerender({ ...params, machineId: 'machine-2' });
        await hook.rerender(params);

        expect(candidatesListSpy).toHaveBeenCalledTimes(3);
        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ remoteSessionId: 'fresh-root' }),
        ]);

        firstScopePage.resolve(page([
            { remoteSessionId: 'stale-first-scope', updatedAtMs: 1 },
        ], null));
        secondScopePage.resolve(page([
            { remoteSessionId: 'stale-second-scope', updatedAtMs: 2 },
        ], null));
        await flushHookEffects();

        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ remoteSessionId: 'fresh-root' }),
        ]);
    });

    it('requests internal threads only when asked and treats that listing as its own', async () => {
        const thread = { kind: 'reviewer', parentRemoteSessionId: 'top-level' } as const;
        candidatesListSpy
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'top-level', title: 'Top level', updatedAtMs: 2 },
            ], null))
            .mockResolvedValueOnce(page([
                { remoteSessionId: 'top-level', title: 'Top level', updatedAtMs: 2 },
                { remoteSessionId: 'reviewer', updatedAtMs: 1, thread },
            ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const initialProps: typeof params & Readonly<{ includeThreads?: boolean }> = params;
        const hook = await renderHook(
            (hookParams: typeof initialProps) => useExternalSessionBrowseCandidates(hookParams),
            { initialProps },
        );
        await flushHookEffects();
        expect(candidatesListSpy.mock.calls[0]?.[0]).not.toHaveProperty('includeThreads');

        await hook.rerender({ ...params, includeThreads: true });
        await flushHookEffects();

        expect(candidatesListSpy).toHaveBeenCalledTimes(2);
        expect(candidatesListSpy.mock.calls[1]?.[0]).toMatchObject({ includeThreads: true });
        expect(hook.getCurrent().candidates).toEqual([
            expect.objectContaining({ remoteSessionId: 'top-level' }),
            expect.objectContaining({ remoteSessionId: 'reviewer', thread }),
        ]);
    });

    it('serves a Browse root page in one request', async () => {
        candidatesListSpy.mockResolvedValueOnce(page([
            { remoteSessionId: 'warm', title: 'Warm', updatedAtMs: 5 },
        ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates(params));

        expect(candidatesListSpy).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent()).toMatchObject({
            candidates: [expect.objectContaining({ remoteSessionId: 'warm' })],
            loading: false,
        });
    });

    it('keeps one in-flight search when an equivalent source object is rematerialized', async () => {
        const fastPage = createDeferred<ReturnType<typeof page> & Readonly<{
            searchIncomplete: true;
        }>>();
        candidatesListSpy
            .mockImplementationOnce(() => fastPage.promise)
            .mockResolvedValueOnce(page([
                {
                    remoteSessionId: 'full-match',
                    title: 'Initial QA Response',
                    updatedAtMs: 6,
                },
            ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const initialParams = {
            ...params,
            searchTerm: 'Initial QA Response',
        };
        const hook = await renderHook(
            (hookParams: typeof initialParams) => useExternalSessionBrowseCandidates(hookParams),
            { initialProps: initialParams },
        );

        expect(candidatesListSpy).toHaveBeenCalledTimes(1);
        await hook.rerender({
            ...initialParams,
            source: { ...initialParams.source },
        });
        expect(candidatesListSpy).toHaveBeenCalledTimes(1);

        fastPage.resolve({
            ...page([], 'fast-cursor'),
            searchIncomplete: true,
        });
        await flushHookEffects();

        expect(candidatesListSpy).toHaveBeenCalledTimes(2);
        expect(candidatesListSpy).toHaveBeenLastCalledWith(
            expect.objectContaining({
                searchMode: 'full',
                searchTerm: 'Initial QA Response',
            }),
            expect.objectContaining({ requestId: expect.any(String) }),
        );
        expect(hook.getCurrent()).toMatchObject({
            candidates: [
                expect.objectContaining({
                    remoteSessionId: 'full-match',
                    title: 'Initial QA Response',
                }),
            ],
            error: null,
            loading: false,
        });
    });

    it('continues empty incomplete full-search pages until a matching candidate is reachable', async () => {
        candidatesListSpy
            .mockResolvedValueOnce({
                ...page([], 'fast-cursor'),
                searchIncomplete: true,
            })
            .mockResolvedValueOnce({
                ...page([], 'full-cursor'),
                searchIncomplete: true,
            })
            .mockResolvedValueOnce(page([
                {
                    remoteSessionId: 'deep-match',
                    title: 'Continuity proof marker WINDOWS_FINAL',
                    updatedAtMs: 6,
                },
            ], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'Continuity proof marker WINDOWS_FINAL',
        }));

        expect(candidatesListSpy).toHaveBeenCalledTimes(3);
        expect(candidatesListSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({
            searchMode: 'fast',
            searchTerm: 'Continuity proof marker WINDOWS_FINAL',
        }), expect.objectContaining({ requestId: expect.any(String) }));
        expect(candidatesListSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({
            searchMode: 'full',
            searchTerm: 'Continuity proof marker WINDOWS_FINAL',
        }), expect.objectContaining({ requestId: expect.any(String) }));
        expect(candidatesListSpy).toHaveBeenNthCalledWith(3, expect.objectContaining({
            cursor: 'full-cursor',
            searchMode: 'full',
            searchTerm: 'Continuity proof marker WINDOWS_FINAL',
        }), expect.objectContaining({ requestId: expect.any(String) }));
        expect(hook.getCurrent()).toMatchObject({
            candidates: [
                expect.objectContaining({
                    remoteSessionId: 'deep-match',
                    title: 'Continuity proof marker WINDOWS_FINAL',
                }),
            ],
            error: null,
            loading: false,
            searchIncomplete: false,
        });
    });

    it('reports incomplete coverage for a retained fast result omitted by a completed full search', async () => {
        const preview = { remoteSessionId: 'preview', title: 'Target preview', updatedAtMs: 1 };
        const confirmed = { remoteSessionId: 'confirmed', title: 'Target result', updatedAtMs: 2 };
        candidatesListSpy
            .mockResolvedValueOnce({ ...page([preview], 'fast-cursor'), searchIncomplete: true })
            .mockResolvedValueOnce(page([confirmed], null))
            .mockResolvedValueOnce({ ...page([preview], 'fast-cursor'), searchIncomplete: true })
            .mockResolvedValueOnce(page([confirmed, preview], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({ ...params, searchTerm: 'target' }));

        expect(hook.getCurrent().candidates.map(candidate => candidate.remoteSessionId)).toEqual(['confirmed', 'preview']);
        expect(hook.getCurrent().searchAugmenting).toBe(false);
        expect(hook.getCurrent().nextCursor).toBe(null);
        expect(hook.getCurrent().searchIncomplete).toBe(true);

        await act(async () => { await hook.getCurrent().reload(); });

        expect(hook.getCurrent().candidates.map(candidate => candidate.remoteSessionId)).toEqual(['confirmed', 'preview']);
        expect(hook.getCurrent().searchIncomplete).toBe(false);
    });

    it.each(['confirmation', 'removal'] as const)(
        'keeps coverage incomplete across pagination until a retained fast result settles by %s',
        async (settlement) => {
            const preview = { remoteSessionId: 'preview', title: 'Target preview', updatedAtMs: 1 };
            const firstFull = { remoteSessionId: 'first-full', title: 'Target first result', updatedAtMs: 2 };
            const nextFull = { remoteSessionId: 'next-full', title: 'Target next result', updatedAtMs: 3 };
            const confirmedPreview = { ...preview, title: 'Target confirmed preview', updatedAtMs: 4 };
            candidatesListSpy
                .mockResolvedValueOnce({ ...page([preview], 'fast-cursor'), searchIncomplete: true })
                .mockResolvedValueOnce(page([firstFull], 'first-full-cursor'))
                .mockResolvedValueOnce(page([nextFull], 'next-full-cursor'))
                .mockResolvedValueOnce(page([confirmedPreview], null));
            const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
            const hook = await renderHook(() => useExternalSessionBrowseCandidates({ ...params, searchTerm: 'target' }));
            const candidateIds = () => hook.getCurrent().candidates.map(candidate => candidate.remoteSessionId);

            expect(candidateIds()).toEqual(['first-full', 'preview']);
            expect(hook.getCurrent().searchIncomplete).toBe(true);

            await act(async () => { await hook.getCurrent().loadMore(); });
            expect(candidateIds()).toEqual(['first-full', 'preview', 'next-full']);
            expect(hook.getCurrent().nextCursor).toBe('next-full-cursor');
            expect(hook.getCurrent().searchIncomplete).toBe(true);

            if (settlement === 'confirmation') {
                await act(async () => { await hook.getCurrent().loadMore(); });
                expect(candidateIds()).toEqual(['first-full', 'preview', 'next-full']);
                expect(hook.getCurrent().candidates[1]?.title).toBe(confirmedPreview.title);
                expect(hook.getCurrent().nextCursor).toBe(null);
            } else {
                await act(async () => { hook.getCurrent().removeCandidate(preview.remoteSessionId); });
                expect(candidateIds()).toEqual(['first-full', 'next-full']);
                expect(hook.getCurrent().nextCursor).toBe('next-full-cursor');
            }
            expect(hook.getCurrent().searchIncomplete).toBe(false);
        },
    );

    it('rebuilds the listing when a full-search continuation expires', async () => {
        const preview = { remoteSessionId: 'preview', title: 'Preview', updatedAtMs: 1 };
        const recovered = { remoteSessionId: 'recovered', title: 'Recovered', updatedAtMs: 2 };
        candidatesListSpy
            .mockResolvedValueOnce({ ...page([preview], 'fast-cursor'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], 'full-cursor'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], null), cursorReset: true })
            .mockResolvedValueOnce(page([recovered], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'target',
        }));

        expect(hook.getCurrent()).toMatchObject({
            candidates: [expect.objectContaining(recovered)],
            error: null,
            searchIncomplete: false,
            searchAugmenting: false,
        });
        expect(candidatesListSpy).toHaveBeenCalledTimes(4);
        expect(candidatesListSpy.mock.calls[3]?.[0]).not.toHaveProperty('cursor');
    });

    it('keeps the preview and allows a fresh Retry when the rebuilt search also expires', async () => {
        const preview = { remoteSessionId: 'preview', title: 'Preview', updatedAtMs: 1 };
        const recovered = { remoteSessionId: 'recovered', title: 'Recovered', updatedAtMs: 2 };
        candidatesListSpy
            .mockResolvedValueOnce({ ...page([preview], 'fast-cursor-1'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], 'full-cursor-1'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], null), cursorReset: true })
            .mockResolvedValueOnce({ ...page([preview], 'fast-cursor-2'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], 'full-cursor-2'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], null), cursorReset: true })
            .mockResolvedValueOnce(page([recovered], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'target',
        }));

        expect(candidatesListSpy).toHaveBeenCalledTimes(6);
        expect(hook.getCurrent()).toMatchObject({
            candidates: [expect.objectContaining(preview)],
            error: expect.any(String),
            nextCursor: null,
            searchIncomplete: true,
            searchAugmenting: false,
        });
        await act(async () => { await hook.getCurrent().reload(); });
        expect(candidatesListSpy).toHaveBeenCalledTimes(7);
        expect(candidatesListSpy.mock.calls[6]?.[0]).not.toHaveProperty('cursor');
        expect(hook.getCurrent()).toMatchObject({
            candidates: [expect.objectContaining(recovered)],
            error: null,
            searchIncomplete: false,
        });
    });

    it.each([false, true])('exhausts more than twenty empty full-search pages (terminal match: %s)', async (hasMatch) => {
        candidatesListSpy.mockResolvedValueOnce({
            ...page([], 'fast-cursor'),
            searchIncomplete: true,
        });
        for (let pageNumber = 1; pageNumber <= 21; pageNumber += 1) {
            candidatesListSpy.mockResolvedValueOnce({
                ...page([], `full-cursor-${pageNumber}`),
                searchIncomplete: true,
            });
        }
        candidatesListSpy.mockResolvedValueOnce(page(hasMatch
            ? [{ remoteSessionId: 'deep-match', title: 'Deep result', updatedAtMs: 6 }]
            : [], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'deep result',
        }));

        expect(hook.getCurrent()).toMatchObject({
            candidates: hasMatch ? [expect.objectContaining({ remoteSessionId: 'deep-match' })] : [],
            nextCursor: null,
            loading: false,
            searchAugmenting: false,
            searchIncomplete: false,
            error: null,
        });
    });

    it('stops automatic empty full-search continuation when a cursor cycles', async () => {
        const preview = { remoteSessionId: 'preview', title: 'Preview', updatedAtMs: 1 };
        candidatesListSpy
            .mockResolvedValueOnce({ ...page([preview], 'fast-cursor'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], 'full-cursor-1'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], 'full-cursor-2'), searchIncomplete: true })
            .mockResolvedValueOnce({ ...page([], 'full-cursor-1'), searchIncomplete: true })
            .mockResolvedValueOnce(page([{ remoteSessionId: 'must-not-publish', updatedAtMs: 2 }], null));
        const { useExternalSessionBrowseCandidates } = await import('./useExternalSessionBrowseCandidates');
        const hook = await renderHook(() => useExternalSessionBrowseCandidates({
            ...params,
            searchTerm: 'deep result',
        }));

        expect(candidatesListSpy).toHaveBeenCalledTimes(4);
        expect(hook.getCurrent()).toMatchObject({
            candidates: [expect.objectContaining(preview)],
            loading: false,
            searchAugmenting: false,
            searchIncomplete: true,
        });
    });
});
