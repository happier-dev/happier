import * as React from 'react';
import { withSessionInputAuthorityV1, readSessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { Encryption } from '@/sync/encryption/encryption';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { encodeBase64 } from '@/encryption/base64';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import type { SessionMessagesWindowState } from '@/sync/runtime/sessionMessagesWindowState';
import { AppSessionTranscriptSourceProvider } from './appSessionTranscriptSource';
import { useSessionTranscriptSource } from './SessionTranscriptSourceContext';

afterEach(standardCleanup);
let home: Awaited<ReturnType<typeof serveSessionActionHome>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

describe('source-owned Find history paging', () => {
    it('continues both frontiers of a route-created encrypted window through the real decrypt and reducer pipeline', async () => {
        const id = 'find-encrypted-window';
        const secret = new Uint8Array(32).fill(7);
        const dataKey = new Uint8Array(32).fill(8);
        const encryption = await Encryption.create(secret);
        await encryption.initializeSessions(new Map([[id, dataKey]]));
        const reader = encryption.getSessionEncryption(id)!;
        const { ownerMetadata: _ownerMetadata, ...facts } = createPlainSessionCurrentProjectionRecordFixture({ id, seq: 102 });
        const session = SessionCurrentProjectionRecordV1Schema.parse({
            ...facts, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
            metadata: await reader.encryptRaw({ path: '/workspace', host: 'fixture' }),
            dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })),
        });
        const request = vi.fn<(url: URL) => Promise<Response>>();
        home = await serveSessionActionHome({
            homes: [{ key: 'owner', serverUrl: 'https://find-history.test', accountId: 'account-a', accountMode: 'e2ee',
                credentials: { token: createAccountTokenForTests('account-a'), secret: encodeBase64(secret, 'base64url') },
                encryptionCurrentness: () => ({ mode: 'e2ee', version: 1, updatedAt: 1,
                    signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(deriveAccountSigningPublicKey(secret)),
                    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
                    recipientEnvelopeReadiness: { status: 'available' },
                }),
            }],
            route: ({ path, url }) => {
                if (path === `/v1/sessions/${id}/messages`) return request(url);
                if (path === `/v2/sessions/${id}`) return Response.json({ session });
                if (path === '/v2/sessions' || path === '/v2/sessions/active')
                    return Response.json({ sessions: [session], nextCursor: null, hasNext: false });
                // A fresh encrypted Account has no Project rows; plain row content is invalid here.
                if (path === '/v1/account/project-rows/list')
                    return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
                return undefined;
            },
        });
        const { sync } = await import('@/sync/syncEngine');
        const previous = storage.getState();
        // Admit the served encrypted record through the production route reader.
        expect(await sync.ensureSessionVisibleForMessageRoute(id, {
            serverId: home.serverId, hydrateMessages: false, includeTurnsProjection: false,
        })).toMatchObject({ kind: 'available' });
        const owner = sync as unknown as {
            setSessionTargetWindowState(id: string, state: SessionMessagesWindowState): void;
        };
        const previousWindow = sync.getSessionTargetWindowState(id);
        const encryptedRow = async (seq: number, text: string) => ({
            id: `m${seq}`, seq, localId: null, sidechainId: null, createdAt: seq, updatedAt: seq,
            content: { t: 'encrypted', c: await reader.encryptRaw({ role: 'user', content: { type: 'text', text } }) },
        });
        request.mockResolvedValueOnce(Response.json({ messages: [await encryptedRow(100, 'target')], hasMore: true, nextBeforeSeq: 100 }))
            .mockResolvedValueOnce(Response.json({ messages: [await encryptedRow(101, 'newer loaded')], hasMore: true, nextAfterSeq: 101 }));
        const hook = await renderHook(() => {
            const source = useSessionTranscriptSource();
            return { source, history: source.history.useState(), messages: source.useMessagesById() };
        }, { wrapper: (props) => <AppSessionTranscriptSourceProvider sessionId={id}>{props.children}</AppSessionTranscriptSourceProvider> });
        try {
            await act(async () => { expect(await hook.getCurrent().source.history.loadTargetWindow?.({ kind: 'route-message-id', routeMessageId: 'server:m100', seqHint: 100 })).toMatchObject({ status: 'loaded' }); });
            const windowId = sync.getSessionTargetWindowState(id).windowId;
            // A failed ciphertext must remain retryable without certifying or advancing its frontier.
            request.mockResolvedValueOnce(Response.json({ messages: [{ ...await encryptedRow(99, 'unreadable'), content: { t: 'encrypted', c: 'unreadable-ciphertext' } }], hasMore: false, nextBeforeSeq: null }));
            await act(async () => { expect(await hook.getCurrent().source.history.loadFindPage?.('older')).toMatchObject({ status: 'retryable_error', hasMore: true }); });
            expect(hook.getCurrent().history).toMatchObject({ hasOlder: true, targetWindow: { olderCursor: 100 } });
            request.mockResolvedValueOnce(Response.json({ messages: [await encryptedRow(99, 'older needle')], hasMore: false, nextBeforeSeq: null }));
            await act(async () => { expect(await hook.getCurrent().source.history.loadFindPage?.('older')).toMatchObject({ status: 'no_more', loaded: 1, hasMore: false }); });
            expect(new URL(String(request.mock.calls[2][0]), 'https://sync.test').searchParams.get('beforeSeq')).toBe('100');
            expect(new URL(String(request.mock.calls[3][0]), 'https://sync.test').searchParams.get('beforeSeq')).toBe('100');
            expect(sync.getSessionTargetWindowState(id).windowId).toBe(windowId);
            expect(Object.values(hook.getCurrent().messages)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'user-text', text: 'older needle' })]));
            request.mockResolvedValueOnce(Response.json({ messages: [await encryptedRow(102, 'newer needle')], hasMore: false, nextAfterSeq: null }));
            await act(async () => { await hook.getCurrent().source.history.loadFindPage?.('newer'); });
            expect(new URL(String(request.mock.calls[4][0]), 'https://sync.test').searchParams.get('afterSeq')).toBe('101');
            expect(hook.getCurrent().history).toMatchObject({ hasOlder: false, hasNewer: false });
            expect(Object.values(hook.getCurrent().messages)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'user-text', text: 'newer needle' })]));
        } finally {
            await hook.unmount();
            owner.setSessionTargetWindowState(id, previousWindow);
            storage.setState(previous);
        }
    });
});


describe('source-owned initial Session input', () => {
    it('does not label the loaded tail as the initial input and picks the first user row once the start is covered', async () => {
        const id = 'initial-input-coverage';
        const previous = storage.getState();
        const hook = await renderHook(() => {
            const source = useSessionTranscriptSource();
            return source.useInitialUserMessage?.(true) ?? null;
        }, { wrapper: ({ children }) => <AppSessionTranscriptSourceProvider sessionId={id}>{children}</AppSessionTranscriptSourceProvider> });
        try {
            await act(async () => {
                storage.getState().applyMessages(id, [{
                    id: 'later-input', seq: 10, localId: null, createdAt: 10, role: 'user', isSidechain: false,
                    content: { type: 'text', text: 'Follow-up question' },
                }]);
            });
            expect(hook.getCurrent()).toBeNull();

            await act(async () => {
                storage.getState().applyMessages(id, [{
                    id: 'initial-input', seq: 2, localId: null, createdAt: 2, role: 'user', isSidechain: false,
                    content: { type: 'text', text: 'Initial question' },
                }, {
                    id: 'opening-output', seq: 1, localId: null, createdAt: 1, role: 'agent', isSidechain: false,
                    content: [{ type: 'text', text: 'Ready to help' }],
                }]);
                storage.getState().markSessionMessagesHistoryStartLoaded(id);
            });
            expect(hook.getCurrent()).toMatchObject({ kind: 'user-text', seq: 2, text: 'Initial question' });
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });
});


describe('source-owned admitted Turn input', () => {
    it('retains the newer authority input when an older same-turn read finishes later', () => {
        const previous = storage.getState();
        const id = 'authority-input-order';
        const session = { ...createSessionFixture({ id, encryptionMode: 'plain', latestTurnId: 'one-turn',
            latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 100 }),
            latestTurnAuthorityInput: { turnId: 'one-turn', localId: 'newer', observedAt: 300 } };
        try {
            storage.getState().applySessions([session], 'projection');
            storage.getState().applySessions([{ ...session,
                latestTurnAuthorityInput: { turnId: 'one-turn', localId: 'older', observedAt: 200 },
            }], 'full');
            expect(storage.getState().sessions[id].latestTurnAuthorityInput).toMatchObject({
                localId: 'newer', observedAt: 300,
            });
            storage.getState().applySessions([{ ...session,
                latestTurnAuthorityInput: { turnId: 'one-turn', localId: 'newest', observedAt: 400 },
            }], 'projection');
            expect(storage.getState().sessions[id].latestTurnAuthorityInput).toMatchObject({
                localId: 'newest', observedAt: 400,
            });
        } finally { storage.setState(previous); }
    });
    it('recovers the exact current authority input beyond the loaded page and after reopening', async () => {
        const id = 'mid-turn-second-device';
        const previous = storage.getState();
        const requests: string[] = [];
        const activeTurn = { latestTurnId: 'long-turn', latestTurnStatus: 'in_progress' as const,
            latestTurnStatusObservedAt: 100 };
        const sessionRecord = SessionCurrentProjectionRecordV1Schema.parse({
            ...createPlainSessionCurrentProjectionRecordFixture({ id, seq: 350 }), ...activeTurn,
        });
        const firstInput = { turnId: activeTurn.latestTurnId, localId: 'first-authority', observedAt: 100 };
        let latestTurnAuthorityInput = firstInput;
        const { SESSION_MESSAGES_PAGE_SIZE, SessionMessagesPageV1Schema, SessionMessageV1Schema } =
            await import('@happier-dev/protocol/sessions/messages/sessionMessagesPageV1');
        const tailPage = SessionMessagesPageV1Schema.parse({
            messages: Array.from({ length: SESSION_MESSAGES_PAGE_SIZE }, (_, offset) => {
                const seq = sessionRecord.seq - offset;
                return {
                    id: `tail-${seq}`, seq, localId: null, messageRole: 'user', createdAt: seq,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Later conversation' } } },
                };
            }),
            hasMore: true, nextBeforeSeq: sessionRecord.seq - SESSION_MESSAGES_PAGE_SIZE + 1,
        });
        const row = (localId: string) => SessionMessageV1Schema.parse({
            id: `row-${localId}`, localId, seq: localId === 'first-authority' ? 1 : 175,
            messageRole: 'user', createdAt: 1, updatedAt: 1,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId },
                meta: withSessionInputAuthorityV1({}, {
                    v: 1, producer: 'pluginSession',
                    caller: { kind: 'plugin', pluginId: 'happier.channels', contributionLocalId: 'inbound' },
                    sourceAuthority: { mediatorPluginId: 'happier.channels', sourceRef: 'binding',
                        sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'off',
                        approvalProfileId: localId === 'first-authority' ? 'profile:original' : 'profile:steered' },
                    permission: { admittedPermissionCeiling: 'default' },
                }),
            } },
        });
        const rows = new Map(['first-authority', 'steered-authority'].map(id => [id, row(id)]));
        home = await serveSessionActionHome({
            homes: [{ key: 'owner', serverUrl: 'https://current-authority.test', accountId: 'account-a',
                accountMode: 'plain', currentAccount: true }],
            route: ({ path, url, method, headers }) => {
                if (path === '/v2/cursor' || path === '/v2/changes')
                    return createEmptyAccountBootstrapHttpResponse(path, { method, headers }) ?? undefined;
                if (path === `/v1/sessions/${id}/turns`) return Response.json(SessionTurnsProjectionV1Schema.parse({
                    v: 1, sessionId: id, latestTurnId: activeTurn.latestTurnId, updatedAt: latestTurnAuthorityInput.observedAt,
                    turns: [{ turnId: activeTurn.latestTurnId, status: 'in_progress', startedAt: 100, updatedAt: 100 }],
                    latestTurnAuthorityInput,
                }));
                if (path === `/v1/sessions/${id}/messages`) {
                    if (url.searchParams.has('afterSeq')) {
                        const afterSeq = Number(url.searchParams.get('afterSeq'));
                        const messages = tailPage.messages.filter(message => message.seq > afterSeq);
                        return Response.json({ messages, hasMore: false, nextAfterSeq: messages[0]?.seq ?? null });
                    }
                    return Response.json(tailPage);
                }
                if (path.startsWith(`/v2/sessions/${id}/messages/by-local-id/`)) {
                    const localId = decodeURIComponent(path.split('/').at(-1)!);
                    requests.push(localId);
                    const message = rows.get(localId);
                    return message ? Response.json({ message }) : new Response(null, { status: 404 });
                }
                if (path === `/v2/sessions/${id}`) return Response.json({ session: sessionRecord });
                if (path === '/v2/sessions' || path === '/v2/sessions/active')
                    return Response.json({ sessions: [sessionRecord], nextCursor: null, hasNext: false });
                return undefined;
            },
        });
        const servedHome = home;
        const { sync } = await import('@/sync/syncEngine');
        const serverId = servedHome.serverId;
        let progress: unknown = 'Home Session and Turn hydration';
        onTestFailed(() => console.info('[authority input journey]', {
            progress, requests, sessionPaths: servedHome.httpRequests
                .filter(request => request.path.includes(id)).map(request => request.path),
        }));
        const observe = (stage: string) => {
            const state = storage.getState();
            const session = state.sessions[id];
            const transcript = state.sessionMessages[id];
            progress = { stage, turn: session?.latestTurnId, authority: session?.latestTurnAuthorityInput,
                isLoaded: transcript?.isLoaded, loadedRows: transcript?.messageIdsOldestFirst.length };
        };
        expect(await sync.ensureSessionVisibleForMessageRoute(id, {
            serverId, hydrateMessages: false, includeTurnsProjection: true,
        })).toMatchObject({ kind: 'available' });
        const session = storage.getState().sessions[id];
        expect(session).toMatchObject({ ...activeTurn, latestTurnAuthorityInput: firstInput });
        const mount = () => renderHook(() => useSessionTranscriptSource().useCurrentTurnUserMessage?.(true) ?? null,
            { wrapper: ({ children }) => <AppSessionTranscriptSourceProvider sessionId={id} serverId={serverId}>{children}</AppSessionTranscriptSourceProvider> });
        observe('mount');
        let hook = await mount();
        const currentProfile = () => resolveSessionApprovalProfileReferenceV1({},
            readSessionInputCausalPermissionAuthorityV1(hook.getCurrent()?.meta, 'stored'));
        try {
            expect(requests).toEqual([]);
            // Open through the real Home transcript reader. The tail contains neither admitted input.
            observe('load the Home transcript tail');
            await act(async () => {
                expect(await sync.ensureSessionVisibleForMessageRoute(id, {
                    serverId, forceRefresh: true, includeTurnsProjection: true, awaitMessageHydration: true,
                })).toMatchObject({ kind: 'available' });
            });
            observe('Home transcript tail settled');
            const transcript = storage.getState().sessionMessages[id];
            expect(transcript?.isLoaded).toBe(true);
            expect(Object.values(transcript?.messagesById ?? {})).toContainEqual(
                expect.objectContaining({ kind: 'user-text', seq: sessionRecord.seq, text: 'Later conversation' }),
            );
            await vi.waitFor(() => {
                observe('first input published');
                expect(requests).toEqual(['first-authority']);
                expect(hook.getCurrent()).toMatchObject({ localId: 'first-authority', text: 'first-authority' });
            });
            expect(currentProfile()).toBe('profile:original');
            observe('steered Turn read');
            latestTurnAuthorityInput = { turnId: 'long-turn', localId: 'steered-authority', observedAt: 200 };
            await act(async () => {
                expect(await sync.ensureSessionVisibleForMessageRoute(id, {
                    serverId, forceRefresh: true, hydrateMessages: false, includeTurnsProjection: true,
                })).toMatchObject({ kind: 'available' });
            });
            await vi.waitFor(() => {
                observe('steered input published');
                expect(hook.getCurrent()).toMatchObject({ localId: 'steered-authority', text: 'steered-authority' });
            });
            expect(currentProfile()).toBe('profile:steered');
            expect(requests).toEqual(['first-authority', 'steered-authority']);
            observe('reopen transcript');
            await hook.unmount();
            hook = await mount();
            expect(hook.getCurrent()).toMatchObject({ localId: 'steered-authority' });
            expect(currentProfile()).toBe('profile:steered');
            await act(async () => storage.getState().applySessions([{ ...session,
                latestTurnId: 'continued-turn', latestTurnStatusObservedAt: 300,
                latestTurnAuthorityInput: { turnId: 'continued-turn', localId: 'first-authority', observedAt: 300 },
            }], 'projection'));
            expect(currentProfile()).toBe('profile:original');
            expect(requests).toEqual(['first-authority', 'steered-authority']);
            await act(async () => storage.getState().applySessions([{ ...session,
                latestTurnStatus: 'completed', latestTurnStatusObservedAt: 400,
            }], 'projection'));
            expect(hook.getCurrent()).toBeNull();
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });
    it('uses the exact committed local id and clears it when the Turn stops or changes', async () => {
        const id = 'active-input-projection';
        const previous = storage.getState();
        const input = { turnId: 'external-turn', localId: 'accepted-input', observedAt: 100 };
        const session = {
            ...createSessionFixture({ id, latestTurnId: input.turnId, latestTurnStatus: 'in_progress' }),
            latestTurnAuthorityInput: input,
        };
        const hook = await renderHook(() => {
            const source = useSessionTranscriptSource();
            return source.useCurrentTurnUserMessage?.(true) ?? null;
        }, { wrapper: ({ children }) => <AppSessionTranscriptSourceProvider sessionId={id}>{children}</AppSessionTranscriptSourceProvider> });
        try {
            await act(async () => {
                storage.getState().applySessions([session]);
                storage.getState().applyMessages(id, [
                    { id: 'm1', seq: 1, localId: input.localId, createdAt: 1, role: 'user', isSidechain: false,
                        content: { type: 'text', text: 'Admitted request' } },
                    { id: 'm2', seq: 2, localId: 'later-input', createdAt: 2, role: 'user', isSidechain: false,
                        content: { type: 'text', text: 'Unrelated request' } },
                ]);
            });
            expect(hook.getCurrent()).toMatchObject({ kind: 'user-text', localId: input.localId, text: 'Admitted request' });
            await act(async () => storage.getState().applySessions([{ ...session, latestTurnStatus: 'completed', latestTurnStatusObservedAt: 4 }], 'projection'));
            expect(hook.getCurrent()).toBeNull();
            await act(async () => storage.getState().applySessions([{ ...session, latestTurnId: 'ordinary-turn', latestTurnStatusObservedAt: 6 }], 'projection'));
            expect(hook.getCurrent()).toBeNull();
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });
});
