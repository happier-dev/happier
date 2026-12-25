import 'fake-indexeddb/auto';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import {
    createArtifactStoreBoundary,
    createPlainArtifactHttpFixture,
} from '@/dev/testkit/harness/artifactStoreBoundary';
import { storage } from '@/sync/domains/state/storage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { configureConnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { useWorkBoard, useWorkBoardSummaries } from './useWorkBoards';

let activeAccountId = 'account-a';
const artifactsByAccount = new Map<string, ReturnType<typeof createArtifactStoreBoundary>>([
    ['account-a', createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' })],
    ['account-b', createArtifactStoreBoundary({ ownerAccountId: () => 'account-b', encryptionMode: 'plain' })],
]);

function activeArtifactsBoundary() {
    return artifactsByAccount.get(activeAccountId)!;
}

const runtime = installSessionPaneRuntimeTestHarness({
    configureSocket: (socket) => {
        configureConnectedServerSocketBoundary(socket);
    },
    request: async (input, init) => {
        const url = new URL(String(input));
        return await activeArtifactsBoundary().handle(`${url.pathname}${url.search}`, init);
    },
});

function makeUnrelatedArtifact(id: string, index: number): DecryptedArtifact {
    return {
        id,
        headerVersion: 1,
        bodyVersion: 1,
        seq: index + 1,
        createdAt: 1_000 + index,
        updatedAt: 1_000 + index,
        isDecrypted: true,
        title: `Prompt ${index}`,
        header: { kind: 'prompt_doc.v2', title: `Prompt ${index}` },
        rawHeader: { kind: 'prompt_doc.v2', title: `Prompt ${index}` },
        body: `Prompt body ${index}`,
        storageMode: 'plain',
    };
}

async function flushMicrotasks(): Promise<void> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('useWorkBoards artifact subscription scope cost contract', () => {
    it('stays at 0 wakes on unrelated artifacts, refreshes changed boards, switches Accounts cleanly, and recovers on remove/re-seed', async () => {
        activeAccountId = 'account-a';
        artifactsByAccount.get('account-a')!.clear();
        artifactsByAccount.get('account-b')!.clear();

        const boardAId = '55555555-5555-4555-8555-000000000001';
        const boardBId = '55555555-5555-4555-8555-000000000002';
        const executor = createDefaultActionExecutor();
        expect(
            await executor.execute(
                'boards.apply',
                { intent: { kind: 'create', board: { id: boardAId, name: 'Board A Initial' } } },
                { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true },
            ),
        ).toMatchObject({ ok: true });

        const realSubscribe = storage.subscribe.bind(storage);
        let boardArtifactListenerWakes = 0;
        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            const watchesArtifactFeed = scope !== undefined
                && (scope.artifacts !== undefined || 'artifactWorkBoardArtifacts' in scope);
            if (!watchesArtifactFeed) {
                return realSubscribe(listener, scope);
            }
            return realSubscribe((state, previous) => {
                boardArtifactListenerWakes += 1;
                listener(state, previous);
            }, scope);
        });

        let latestSummaries: ReturnType<typeof useWorkBoardSummaries> = [];
        const boardView: { current: ReturnType<typeof useWorkBoard> } = { current: null };
        let profilerCommits = 0;

        function Harness({ boardId }: Readonly<{ boardId: string | null }>) {
            latestSummaries = useWorkBoardSummaries();
            boardView.current = useWorkBoard(boardId);
            return null;
        }

        function Tree({ boardId }: Readonly<{ boardId: string | null }>) {
            return (
                <runtime.Wrapper>
                    <React.Profiler
                        id="work-boards-scope"
                        onRender={() => {
                            profilerCommits += 1;
                        }}
                    >
                        <Harness boardId={boardId} />
                    </React.Profiler>
                </runtime.Wrapper>
            );
        }

        const screen = await renderScreen(<Tree boardId={boardAId} />);
        try {
            await vi.waitFor(() => {
                expect(boardView.current?.id).toBe(boardAId);
                expect(boardView.current?.name).toBe('Board A Initial');
                expect(latestSummaries.map((item) => item.id)).toEqual([boardAId]);
            });

            // Control 1: 15 unrelated non-board artifact mutations must cause 0 wakes and 0 commits.
            boardArtifactListenerWakes = 0;
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 15; i += 1) {
                    storage.getState().addArtifact(makeUnrelatedArtifact(`prompt-unrelated-${i}`, i));
                }
            });
            await flushMicrotasks();

            expect(
                boardArtifactListenerWakes,
                'unrelated non-board artifacts must cause 0 useWorkBoards artifact-subscription wakes',
            ).toBe(0);
            expect(profilerCommits, 'unrelated non-board artifacts must cause 0 React commits').toBe(0);

            // Control 2: Changed-row positive control — board revision update immediately refreshes mounted board.
            const currentA = storage.getState().artifacts[boardAId];
            const latestBoard = boardView.current;
            if (!currentA?.isDecrypted || !latestBoard) {
                throw new Error('Expected Board A in storage and mounted view');
            }
            const renamedBoardA = { ...latestBoard, name: 'Board A Renamed' };
            const renamedHeaderA = buildWorkBoardArtifactHeaderV1(renamedBoardA);
            const updatedRowA: DecryptedArtifact = {
                ...currentA,
                header: { ...renamedHeaderA, title: renamedBoardA.name },
                rawHeader: renamedHeaderA,
                body: JSON.stringify(renamedBoardA),
                headerVersion: currentA.headerVersion + 1,
                bodyVersion: (currentA.bodyVersion ?? 1) + 1,
            };
            artifactsByAccount.get('account-a')!.replaceStoredRow(
                createPlainArtifactHttpFixture(updatedRowA, 'account-a'),
            );
            profilerCommits = 0;
            await act(async () => {
                storage.getState().applyArtifacts([updatedRowA]);
            });
            await vi.waitFor(() => expect(boardView.current?.name).toBe('Board A Renamed'));
            expect(profilerCommits).toBeGreaterThan(0);

            // Control 3: Scope / Home / Account switch retires Account A cleanly and loads Account B with 0 stale rows.
            activeAccountId = 'account-b';
            await act(async () => {
                await runtime.restoreRealm({
                    serverUrl: 'https://board-scope-home-b.test',
                    serverIdentityId: 'srv_board_scope_b',
                    accountId: 'account-b',
                });
            });
            expect(
                await executor.execute(
                    'boards.apply',
                    { intent: { kind: 'create', board: { id: boardBId, name: 'Board B Initial' } } },
                    { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true },
                ),
            ).toMatchObject({ ok: true });

            await screen.update(<Tree boardId={boardBId} />);
            await vi.waitFor(() => {
                expect(boardView.current?.id).toBe(boardBId);
                expect(boardView.current?.name).toBe('Board B Initial');
                expect(latestSummaries.map((item) => item.id)).toEqual([boardBId]);
            });

            boardArtifactListenerWakes = 0;
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    storage.getState().addArtifact(makeUnrelatedArtifact(`prompt-b-unrelated-${i}`, 100 + i));
                }
            });
            await flushMicrotasks();

            expect(boardArtifactListenerWakes, 'unrelated artifacts after Account switch must cause 0 wakes').toBe(0);
            expect(profilerCommits).toBe(0);

            // Control 4: Removal / re-seed recovery control on Account B.
            artifactsByAccount.get('account-b')!.clear();
            await act(async () => {
                storage.getState().deleteArtifact(boardBId);
            });
            await vi.waitFor(() => {
                expect(boardView.current).toBeNull();
                expect(latestSummaries).toEqual([]);
            });

            boardArtifactListenerWakes = 0;
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    storage.getState().addArtifact(makeUnrelatedArtifact(`prompt-deleted-churn-${i}`, 200 + i));
                }
            });
            await flushMicrotasks();
            expect(boardArtifactListenerWakes, 'unrelated churn while board is deleted must cause 0 wakes').toBe(0);
            expect(profilerCommits).toBe(0);

            expect(
                await executor.execute(
                    'boards.apply',
                    { intent: { kind: 'create', board: { id: boardBId, name: 'Board B Recovered' } } },
                    { serverId: runtime.serverId, surface: 'ui', bypassApprovals: true },
                ),
            ).toMatchObject({ ok: true });
            await vi.waitFor(() => {
                expect(boardView.current?.id).toBe(boardBId);
                expect(boardView.current?.name).toBe('Board B Recovered');
                expect(latestSummaries.map((item) => item.id)).toEqual([boardBId]);
            });

            boardArtifactListenerWakes = 0;
            profilerCommits = 0;
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    storage.getState().addArtifact(makeUnrelatedArtifact(`prompt-post-recover-${i}`, 300 + i));
                }
            });
            await flushMicrotasks();
            expect(boardArtifactListenerWakes, 'unrelated churn after recovery must remain at 0 wakes').toBe(0);
            expect(profilerCommits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
