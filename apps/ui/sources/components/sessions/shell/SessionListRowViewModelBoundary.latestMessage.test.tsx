import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, act } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import {
    applySessionListLatestMessage,
    readLatestMessageSessionIds,
    readSessionListLatestMessage,
    replaceSessionListLatestMessageViewport,
} from '@/sync/runtime/sessionListLatestMessage';
import { SessionListSurfaceDataActiveProvider } from './surface/sessionListSurfaceDataActive';
import { SessionListRowViewModelBoundary } from './SessionListRowViewModelBoundary';
import * as sessionListRowViewModels from './sessionListRowViewModels';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListRowViewport } from './sessionListRowViewport';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

const capturedRowItems = new Map<string, { renderCount: number; latestMessage: string | null | undefined }>();

vi.mock('./sessionListSessionItem', () => ({
    SessionListSessionItem: React.memo(function MockSessionListSessionItem(props: {
        item: { sessionId: string };
        rowViewModel: { latestMessage?: string | null };
    }) {
        const prev = capturedRowItems.get(props.item.sessionId);
        capturedRowItems.set(props.item.sessionId, {
            renderCount: (prev?.renderCount ?? 0) + 1,
            latestMessage: props.rowViewModel.latestMessage,
        });
        return null;
    }),
}));

const SERVER_ID = 'srv_l5_test';
const VIEWPORT_ID = 'vp_l5_test';

function makeRenderableSession(id: string, seq: number, updatedAt: number): SessionListRenderableSession {
    return {
        id,
        serverId: SERVER_ID,
        seq,
        createdAt: 1_000,
        updatedAt,
        active: true,
        activeAt: updatedAt,
        encryptionMode: 'plain',
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: null,
        agentState: null,
    } as unknown as SessionListRenderableSession;
}

function makePlainMessage(id: string, seq: number, text: string, updatedAt: number): SessionMessageV1 {
    return {
        id,
        seq,
        localId: null,
        createdAt: updatedAt,
        updatedAt,
        messageRole: 'agent',
        content: {
            t: 'plain',
            v: {
                role: 'agent',
                content: { type: 'acp', provider: 'codex', data: { type: 'message', message: text } },
            },
        },
    };
}

function makeListItem(sessionId: string): Extract<SessionListIndexItem, { type: 'session' }> {
    return {
        id: `session:${SERVER_ID}:${sessionId}`,
        type: 'session',
        sessionId,
        serverId: SERVER_ID,
        groupKey: 'active',
        groupKind: 'status',
        pinned: false,
    } as unknown as Extract<SessionListIndexItem, { type: 'session' }>;
}

const NOOP = () => {};
const EMPTY_SET = new Set<string>();
const EMPTY_TAGS: Record<string, string[]> = {};
const EMPTY_ARRAY: string[] = [];
const EMPTY_POLICY = { overridesBySessionKey: {} } as unknown as React.ComponentProps<typeof SessionListRowViewModelBoundary>['attentionStandingPolicy'];
const STATIC_VIEWPORT: SessionListRowViewport = {
    subscribe: () => NOOP,
    isSubscribed: () => true,
} as unknown as SessionListRowViewport;
const STATIC_OVERLAY = {} as unknown as React.ComponentProps<typeof SessionListRowViewModelBoundary>['overlayShared'];
const RESOLVE_DROP = () => ({ kind: 'none' } as unknown as ReturnType<React.ComponentProps<typeof SessionListRowViewModelBoundary>['resolveDropResult']>);

describe('SessionListRowViewModelBoundary latestMessage gating (L5)', () => {
    afterEach(() => {
        capturedRowItems.clear();
        replaceSessionListLatestMessageViewport(VIEWPORT_ID, []);
        storage.setState((state) => ({
            ...state,
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [SERVER_ID]: {},
            },
        }));
        vi.restoreAllMocks();
    });

    it('avoids cover/Back row re-renders and unchanged re-entry fetches, and skips rowViewModel rebuild on rowDetailLatestMessage toggle', async () => {
        const ids = ['s1', 's2', 's3', 's4'];
        const addresses = ids.map((sessionId) => ({ serverId: SERVER_ID, sessionId }));
        const items = ids.map(makeListItem);

        const seedRows = (seqOverrides: Record<string, { seq: number; updatedAt: number }> = {}) => {
            const byId: Record<string, SessionListRenderableSession> = {};
            for (const id of ids) {
                const override = seqOverrides[id];
                byId[id] = makeRenderableSession(id, override?.seq ?? 10, override?.updatedAt ?? 10_000);
            }
            storage.setState((state) => ({
                ...state,
                sessionListRowsByServerId: {
                    ...state.sessionListRowsByServerId,
                    [SERVER_ID]: byId,
                },
            }));
        };
        seedRows();

        const buildVmSpy = vi.spyOn(sessionListRowViewModels, 'buildSessionListRowViewModel');

        function Harness(props: Readonly<{ dataActive: boolean; rowDetailLatestMessage: boolean }>) {
            return (
                <SessionListSurfaceDataActiveProvider dataActive={props.dataActive}>
                    {items.map((item) => (
                        <SessionListRowViewModelBoundary
                            key={item.sessionId}
                            item={item}
                            agentSwitchingEnabled={false}
                            allKnownTags={EMPTY_ARRAY}
                            attentionStandingEnabled={false}
                            attentionStandingPolicy={EMPTY_POLICY}
                            compact={false}
                            compactMinimal={false}
                            currentUserId={null}
                            dragEnabled={false}
                            draggingSessionKey={null}
                            draftScope={null}
                            unscopedSelectionIsUnique={true}
                            nativeContextMenuSessionKey={null}
                            onDragStart={NOOP}
                            onDropResult={NOOP}
                            onNativeContextMenuOpenChangeSessionKey={null}
                            onRegisterTreeRowBounds={NOOP}
                            onSetTagsSessionKey={null}
                            onTogglePinnedSessionKey={null}
                            onUnregisterTreeRowBounds={NOOP}
                            overlayShared={STATIC_OVERLAY}
                            pinnedSessionKeys={EMPTY_SET}
                            reachableSessionDisplay={undefined}
                            resolveDropResult={RESOLVE_DROP}
                            rowViewport={STATIC_VIEWPORT}
                            rowHeight={64}
                            selectedSessionId={null}
                            sessionTags={EMPTY_TAGS}
                            showPinnedServerBadge={false}
                            showServerBadge={false}
                            tagsEnabled={false}
                            treeRowId={item.id}
                            rowContextEnabled={true}
                            rowContextIdentityDisplay="avatar"
                            rowContextGroupServerId={null}
                            rowContextGroupProjectKey={null}
                            rowContextGroupFallbackKey={null}
                            rowContextBaseline={null}
                            rowContextProjectTitle={null}
                            rowContextProjectFaviconServerId={null}
                            rowContextProjectFaviconMachineId={null}
                            rowContextProjectFaviconWorkspacePath={null}
                            rowContextStatusWords={false}
                            rowDetailCurrentWork={true}
                            rowDetailProgress={true}
                            rowDetailLatestMessage={props.rowDetailLatestMessage}
                            rowDetailProject={true}
                            rowDetailBranch={true}
                            rowDetailMachine={true}
                            rowDetailPullRequest={false}
                            rowDetailChanges={false}
                        />
                    ))}
                </SessionListSurfaceDataActiveProvider>
            );
        }

        const screen = await renderScreen(<Harness dataActive={true} rowDetailLatestMessage={true} />);

        // Initial viewport entry + populate previews for all 4 rows.
        const initialEntered = replaceSessionListLatestMessageViewport(VIEWPORT_ID, addresses, true);
        expect(initialEntered).toHaveLength(4);
        await act(async () => {
            await Promise.all(initialEntered.map((demand, idx) =>
                applySessionListLatestMessage(
                    demand,
                    makePlainMessage(`m-${idx}`, 10, `Latest preview ${idx}`, 10_000),
                    null,
                    () => true,
                ),
            ));
        });

        for (let i = 0; i < ids.length; i += 1) {
            expect(capturedRowItems.get(ids[i]!)?.latestMessage).toBe(`Latest preview ${i}`);
        }

        const totalRowRenders = () => ids.reduce((sum, id) => sum + (capturedRowItems.get(id)?.renderCount ?? 0), 0);
        const rendersBeforeCover = totalRowRenders();

        // 1. Cover: surface becomes inactive and viewport releases live demand with retainDeparted=true.
        await act(async () => {
            screen.update(<Harness dataActive={false} rowDetailLatestMessage={true} />);
        });
        await act(async () => {
            replaceSessionListLatestMessageViewport(VIEWPORT_ID, [], true, { retainDeparted: true });
        });

        expect(readLatestMessageSessionIds(SERVER_ID)).toEqual([]);
        expect(totalRowRenders() - rendersBeforeCover).toBe(0);
        for (let i = 0; i < ids.length; i += 1) {
            expect(capturedRowItems.get(ids[i]!)?.latestMessage).toBe(`Latest preview ${i}`);
        }

        // Simulate 1 session advancing while covered (s2), while s1/s3/s4 remain unchanged.
        await act(async () => {
            seedRows({ s2: { seq: 11, updatedAt: 11_000 } });
        });

        const unchangedIds = ['s1', 's3', 's4'];
        const unchangedRowRenders = () => unchangedIds.reduce((sum, id) => sum + (capturedRowItems.get(id)?.renderCount ?? 0), 0);
        const unchangedRendersBeforeBack = unchangedRowRenders();

        // 2. Back: surface becomes active again. Only the changed session (s2) enters for refresh!
        let reentered: ReturnType<typeof replaceSessionListLatestMessageViewport> = [];
        await act(async () => {
            reentered = replaceSessionListLatestMessageViewport(VIEWPORT_ID, addresses, true, { retainDeparted: true });
        });
        await act(async () => {
            screen.update(<Harness dataActive={true} rowDetailLatestMessage={true} />);
        });

        expect(reentered.map((d) => d.address.sessionId)).toEqual(['s2']);
        // Unchanged rows keep their exact preview with 0 re-renders on Back.
        expect(unchangedRowRenders() - unchangedRendersBeforeBack).toBe(0);
        for (let i = 0; i < ids.length; i += 1) {
            expect(readSessionListLatestMessage(addresses[i]!)).toBe(`Latest preview ${i}`);
        }

        // 3. Toggling rowDetailLatestMessage OFF -> ON must NOT rebuild buildSessionListRowViewModel.
        buildVmSpy.mockClear();
        await act(async () => {
            screen.update(<Harness dataActive={true} rowDetailLatestMessage={false} />);
        });
        await act(async () => {
            replaceSessionListLatestMessageViewport(VIEWPORT_ID, [], true, { retainDeparted: false });
        });
        expect(buildVmSpy).toHaveBeenCalledTimes(0);
        expect(readSessionListLatestMessage(addresses[0]!)).toBeNull();
        expect(capturedRowItems.get('s1')?.latestMessage).toBeUndefined();

        await act(async () => {
            screen.update(<Harness dataActive={true} rowDetailLatestMessage={true} />);
        });
        expect(buildVmSpy).toHaveBeenCalledTimes(0);
    });
});
