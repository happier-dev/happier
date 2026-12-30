import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
    createPlainSessionByIdResponseFixture,
    createPlainSessionCurrentProjectionRecordFixture,
    createSessionAccessFixture,
    createSessionFixture,
    createSessionOwnerViewerFixture,
    createSessionViewerFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createSessionListQuerySourceHarness } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { resolveSessionComposerSuggestions } from '@/components/sessions/agentInput/sessionComposerSuggestions';
import { fetchSessionListQueryPageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

async function openLinkedSession() {
    const boundary = await createSessionListQuerySourceHarness();
    onTestFinished(() => boundary.dispose());

    const serverId = boundary.focusedHome();
    const session = createSessionFixture({ id: 'linked-session', ownerAccountId: boundary.accountId(serverId) });
    const colleague = createSessionFixture({
        id: 'colleague-session', ownerAccountId: 'colleague',
        access: createSessionAccessFixture('view'), viewer: createSessionViewerFixture(),
        metadata: { ...session.metadata!, summary: { text: 'Colleague project', updatedAt: 1 } },
    });
    boundary.http.answer(serverId, `/v2/sessions/${session.id}`, {
        body: createPlainSessionByIdResponseFixture({ ...session, viewer: createSessionOwnerViewerFixture(session) }),
    });
    const source = { kind: 'query', allowV1Fallback: false, body: {
        v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
        audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
    } } as const;
    const requestedCursors: (string | null)[] = [];
    function serveListPage(
        sessions: readonly ReturnType<typeof createSessionFixture>[],
        options?: { nextCursor?: string; dispatched?: () => void; respondAfter?: Promise<void> },
    ) {
        const nextCursor = options?.nextCursor ?? null;
        boundary.http.answer(serverId, '/v2/sessions/query', { select(body) {
            const cursor = body && typeof body === 'object' && 'cursor' in body && typeof body.cursor === 'string'
                ? body.cursor : null;
            requestedCursors.push(cursor);
            const firstAccessiblePage = cursor === null
                && body && typeof body === 'object' && 'scope' in body && body.scope === 'all_accessible';
            options?.dispatched?.();
            return { respondAfter: options?.respondAfter, body: {
                sessions: firstAccessiblePage ? sessions.map(session => ({
                    ...createPlainSessionByIdResponseFixture(session).session,
                    metadata: createPlainSessionCurrentProjectionRecordFixture({ metadata: session.metadata }).metadata,
                })) : [],
                nextCursor: firstAccessiblePage ? nextCursor : null,
                hasNext: Boolean(firstAccessiblePage && nextCursor),
                attentionNextCursor: null,
                attentionHasNext: false,
            } };
        } });
    }
    serveListPage([colleague]);
    const signal = new AbortController().signal;
    await sync.ensureSessionVisibleForMessageRoute(session.id, { serverId, hydrateMessages: false, signal });
    expect(storage.getState().sessions[session.id]?.id).toBe(session.id);
    expect(storage.getState().sessionListRowsByServerId[serverId]?.[colleague.id]).toBeUndefined();

    return {
        colleague,
        requestedCursors,
        serveListPage,
        loadList: () => fetchSessionListQueryPageForHome(serverId, { source, membership: 'query', signal }),
        switchAccount: () => boundary.switchAccount(serverId, 'query-account-replacement'),
        suggest: (query: string, querySignal = signal) => resolveSessionComposerSuggestions({ serverId, sessionId: session.id },
            query, { kinds: ['session'], signal: querySignal }),
    };
}

const fileQueries = ['@src/', '@src/a', '@src/ap', '@src/app', '@src/app.'];

describe('Session link composer', () => {
    it('finds the same colleague’s Session with @ before and after the Session list opens', async () => {
        const { colleague, requestedCursors, loadList, suggest } = await openLinkedSession();

        expect(await suggest('plain text')).toEqual([]);
        expect(requestedCursors).toEqual([]);

        const cold = await suggest('@');
        expect(requestedCursors).toEqual([null]);
        await loadList();
        const warm = await suggest('@');
        expect(warm.map(item => item.key)).toEqual([`session-${colleague.id}`]);
        expect(cold.map(item => item.key)).toEqual(warm.map(item => item.key));
    });

    it('uses the loaded Session list for both a bare @ and a matching name without querying Home', async () => {
        const { colleague, requestedCursors, loadList, suggest } = await openLinkedSession();
        await loadList();
        requestedCursors.length = 0;

        for (const input of ['@', '@colleague']) {
            const matches = await suggest(input);
            expect.soft(matches.map(item => item.key)).toEqual([`session-${colleague.id}`]);
        }
        expect(requestedCursors).toEqual([]);
    });

    it('keeps file-like queries local when another Session is already loaded', async () => {
        const { requestedCursors, loadList, suggest } = await openLinkedSession();
        await loadList();
        requestedCursors.length = 0;

        for (const input of fileQueries) expect(await suggest(input)).toEqual([]);
        expect(requestedCursors).toEqual([]);
    });

    it('shares one cold list read across five keys even when the first key is cancelled', async () => {
        const { colleague, requestedCursors, serveListPage, suggest } = await openLinkedSession();
        const dispatched = createDeferred<void>();
        const release = createDeferred<void>();
        serveListPage([colleague], {
            nextCursor: 'older-sessions',
            dispatched: () => dispatched.resolve(),
            respondAfter: release.promise,
        });
        const controller = new AbortController();
        const first = suggest(fileQueries[0], controller.signal);
        await dispatched.promise;
        try {
            controller.abort();
            expect(await first).toEqual([]);
        } finally {
            release.resolve();
        }
        for (const input of fileQueries.slice(1)) expect(await suggest(input)).toEqual([]);
        expect(requestedCursors).toEqual([null]);
    });

    it('finds a colleague on a cold link and keeps a reopened picker local', async () => {
        const { colleague, requestedCursors, suggest } = await openLinkedSession();

        expect((await suggest('@colleague')).map(item => item.key)).toEqual([`session-${colleague.id}`]);
        expect(requestedCursors).toEqual([null]);
        expect(await suggest('plain text')).toEqual([]);
        expect((await suggest('@')).map(item => item.key)).toEqual([`session-${colleague.id}`]);
        expect(await suggest('@src/app')).toEqual([]);
        expect(requestedCursors).toEqual([null]);
    });

    it('reads again for the replacement Account after an empty answer', async () => {
        const { requestedCursors, serveListPage, suggest, switchAccount } = await openLinkedSession();
        serveListPage([]);
        expect(await suggest('@src/app')).toEqual([]);
        expect(requestedCursors).toEqual([null]);

        await switchAccount();
        requestedCursors.length = 0;
        expect(await suggest('@src/app')).toEqual([]);
        expect(await suggest('@src/app.')).toEqual([]);
        expect(requestedCursors).toEqual([null]);
    });

    it('retains an empty answer for a person with just the linked Session', async () => {
        const { requestedCursors, serveListPage, suggest } = await openLinkedSession();
        serveListPage([]);

        for (const input of fileQueries) expect(await suggest(input)).toEqual([]);
        expect(requestedCursors).toEqual([null]);
    });
});
