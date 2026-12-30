import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWorkBoardItemKeyV1, createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import type { BoardCard } from '../model/boardCards';
import { BoardSettingsButton } from './BoardSettingsPopover';
import { Switch } from '@/components/ui/forms/Switch';
import { act } from 'react-test-renderer';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useDispatchWorkBoardIntent, useWorkBoardSaveState } from '../model/useWorkBoards';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildWorkBoardArtifactHeaderV1} from '@happier-dev/protocol/boards/workBoardArtifactV1';

const platform = Platform.OS;

afterEach(() => {
    standardCleanup();
    Platform.OS = platform;
    vi.useRealTimers();
});

// The renderer has no layout engine; only the physical anchor is supplied.
const layout = { createNodeMock: () => ({
    getBoundingClientRect: () => ({ left: 100, top: 50, right: 180, bottom: 82, width: 80, height: 32 }),
    measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(100, 50, 80, 32),
}) };

describe('Board settings picked items', () => {
    it('deletes the exact reviewed Board through the shared save queue without another default question', async () => {
        const board = createWorkBoardV1({ id: 'reviewed-board', name: 'Delete me' });
        const home = await createPlainArtifactHomeFixture('https://board-reviewed-delete.test', { accountId: 'owner', currentAccount: true,
            handleRequest: async path => path === '/v2/account/settings'
                ? Response.json({ content: { t: 'plain', v: {} }, version: 0 }) : null });
        home.boundary.replaceStoredRow({ id: board.id, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none' });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        if (!credentials) throw new Error('Expected the Board Home credential');
        // Boards read and write only for a sign-in the connection has admitted.
        await restoreConnectionToActiveServer(credentials);
        const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        let dispatch: ReturnType<typeof useDispatchWorkBoardIntent> | undefined;
        function Queue() { dispatch = useDispatchWorkBoardIntent(); return null; }
        try {
            await renderScreen(<InjectedAuthProvider credentials={credentials}><Queue /></InjectedAuthProvider>);
            let outcome: Awaited<ReturnType<NonNullable<typeof dispatch>>> | undefined;
            await act(async () => { outcome = await dispatch!({ kind: 'delete', boardId: board.id }, { confirmed: true }); });
            expect(confirmation, JSON.stringify(outcome)).not.toHaveBeenCalled();
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'applied' });
            expect(home.boundary.read(board.id)).toBeNull();
            expect(home.requests.filter(request => request.method === 'DELETE' && request.path.startsWith(`/v1/artifacts/${board.id}`)))
                .toHaveLength(1);
        } finally { await standardCleanup(); await disconnectActiveServerConnection(); await home.dispose(); confirmation.mockRestore(); }
    });

    it.each(['applied', 'refused', 'canceled'] as const)('settles a confirmed delete through the Action before leaving (%s)', async disposition => {
        const board = createWorkBoardV1({ id: 'delete-board', name: 'Delete me' });
        const home = await createPlainArtifactHomeFixture('https://board-delete.test', { accountId: 'owner', currentAccount: true,
            handleRequest: async (path, init) => {
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
                if (path.startsWith(`/v1/artifacts/${board.id}`) && init?.method === 'DELETE' && disposition === 'refused')
                    return Response.json({ error: 'artifact_access_denied' }, { status: 403 });
                return null;
            },
        });
        home.boundary.replaceStoredRow({ id: board.id, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none' });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
        if (!credentials) throw new Error('Expected the Board Home credential');
        // Boards read and write only for a sign-in the connection has admitted.
        await restoreConnectionToActiveServer(credentials);
        const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(disposition !== 'canceled');
        let departures = 0;
        let leftBeforeAcknowledgement = false;
        let saveState: ReturnType<typeof useWorkBoardSaveState> | undefined;
        function Settings() {
            const dispatch = useDispatchWorkBoardIntent();
            saveState = useWorkBoardSaveState();
            return <BoardSettingsButton board={board}
                homes={{ activeServerId: home.home.id, mountedServerIds: [home.home.id], isHomeMounted: () => true }}
                pickedCards={[]} canvasAvailable dispatch={dispatch} onRemoveItem={() => {}}
                onDeleted={() => { departures++; leftBeforeAcknowledgement = home.boundary.read(board.id) !== null; }}
                open onOpenChange={() => {}} onAddByHand={() => {}} />;
        }
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><Settings /></InjectedAuthProvider>, layout);
            await screen.pressByTestIdAsync('board-settings.delete');
            await waitForHomeGovernance(() => {
                if (disposition === 'applied') expect(home.boundary.read(board.id)).toBeNull();
                else if (disposition === 'refused') expect(saveState?.failures.at(-1)).toMatchObject({ intent: { kind: 'delete', boardId: board.id }, reason: 'unavailable' });
                else expect(confirmation).toHaveBeenCalledTimes(1);
            });
            // The person's own No is not a failed save.
            if (disposition === 'canceled') expect(saveState?.failures.at(-1)).toBeUndefined();
            expect(confirmation).toHaveBeenCalledTimes(1);
            expect(departures).toBe(disposition === 'applied' ? 1 : 0);
            expect(leftBeforeAcknowledgement).toBe(false);
            expect(home.requests.filter(request => request.method === 'DELETE' && request.path.startsWith(`/v1/artifacts/${board.id}`)))
                .toHaveLength(disposition === 'canceled' ? 0 : 1);
            if (disposition !== 'applied') expect(home.boundary.read(board.id)).not.toBeNull();
        } finally { await standardCleanup(); await disconnectActiveServerConnection(); await home.dispose(); confirmation.mockRestore(); }
    });
    it('says under Download PDF what it means, then names the widgets it waits for and takes a second press', async () => {
        const download = vi.fn(() => new Promise<void>(() => {}));
        const button = (pdfWaitingFor: readonly string[]) => <BoardSettingsButton
            board={createWorkBoardV1({ id: 'board', name: 'Board' })}
            homes={{ activeServerId: null, mountedServerIds: [], isHomeMounted: () => false }}
            pickedCards={[]} canvasAvailable dispatch={async () => ({ status: 'applied', boards: { v: 1, boards: [] } })}
            onRemoveItem={() => {}} onDeleted={() => {}} open onOpenChange={() => {}} onAddByHand={() => {}}
            onDownloadPdf={download} pdfNote="The Home reads it once" pdfWaitingFor={pdfWaitingFor}
        />;
        const screen = await renderScreen(button([]), layout);
        expect(screen.getTextContent()).toContain('The Home reads it once');
        await screen.pressByTestIdAsync('board-settings.download-pdf');
        await screen.update(button(['Orders', 'Sales']));
        expect(screen.getTextContent()).toContain('Orders, Sales');
        await screen.pressByTestIdAsync('board-settings.download-pdf');
        expect(download).toHaveBeenCalledTimes(2);
    });
    it('only saves a typed Board name and follows a colleague rename while untouched', async () => {
        const dispatch = vi.fn(async () => ({ status: 'applied' as const, boards: { v: 1 as const, boards: [] } }));
        const button = (name: string) => <BoardSettingsButton
            board={createWorkBoardV1({ id: 'board', name })}
            homes={{ activeServerId: null, mountedServerIds: [], isHomeMounted: () => false }}
            pickedCards={[]} canvasAvailable dispatch={dispatch}
            onRemoveItem={() => {}} onDeleted={() => {}} open onOpenChange={() => {}} onAddByHand={() => {}}
        />;
        const screen = await renderScreen(button('Before'), layout);
        const field = () => screen.findByTestId('board-settings.name')!;
        await act(async () => { field().props.onFocus?.(); });
        await screen.update(button('Colleague rename'));
        await act(async () => { field().props.onBlur(); });
        expect(dispatch).not.toHaveBeenCalled();
        expect(field().props.value).toBe('Colleague rename');
        await act(async () => { field().props.onChangeText('My rename'); });
        await act(async () => { field().props.onSubmitEditing(); });
        await act(async () => { field().props.onBlur(); });
        expect(dispatch).toHaveBeenCalledExactlyOnceWith({ kind: 'update', boardId: 'board', patch: { name: 'My rename' } });
    });

    it('says why the settings went away and keeps the half-typed name when Edit is taken away', async () => {
        const dispatch = vi.fn(async () => ({ status: 'applied' as const, boards: { v: 1 as const, boards: [] } }));
        const button = (readOnly: boolean) => <BoardSettingsButton
            board={createWorkBoardV1({ id: 'board', name: 'Board' })} readOnly={readOnly}
            homes={{ activeServerId: null, mountedServerIds: [], isHomeMounted: () => false }}
            pickedCards={[]} canvasAvailable dispatch={dispatch}
            onRemoveItem={() => {}} onDeleted={() => {}} open onOpenChange={() => {}} onAddByHand={() => {}}
        />;
        const screen = await renderScreen(button(false), layout);
        await act(async () => { screen.findByTestId('board-settings.name')!.props.onChangeText('Half a na'); });
        await screen.update(button(true));
        expect(screen.findByTestId('board-settings.name')?.props.value).toBe('Half a na');
        expect(screen.getTextContent()).toContain(t('sessionBoard.mutation.denied'));
        expect(screen.getTextContent()).not.toContain(t('selectionList.emptyMatch'));
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('downloads the Board as a PDF once per press and closes when the file is saved', async () => {
        let saved = () => {};
        const download = vi.fn(() => new Promise<void>(resolve => { saved = resolve; }));
        const onOpenChange = vi.fn();
        const screen = await renderScreen(<BoardSettingsButton
            board={createWorkBoardV1({ id: 'board', name: 'Board' })}
            homes={{ activeServerId: null, mountedServerIds: [], isHomeMounted: () => false }}
            pickedCards={[]} canvasAvailable dispatch={async () => ({ status: 'applied', boards: { v: 1, boards: [] } })}
            onRemoveItem={() => {}} onDeleted={() => {}} open onOpenChange={onOpenChange} onAddByHand={() => {}} onDownloadPdf={download}
        />, layout);
        await screen.pressByTestIdAsync('board-settings.download-pdf');
        expect(download).toHaveBeenCalledOnce();
        expect(screen.findHostByTestId('board-settings.download-pdf')?.props.disabled).toBe(true);
        expect(onOpenChange).not.toHaveBeenCalledWith(false);
        await act(async () => { saved(); });
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('keeps Add keyboard-reachable on a Board with no picked items', async () => {
        Platform.OS = 'web';
        const addByHand = vi.fn();
        const screen = await renderScreen(<BoardSettingsButton
            board={createWorkBoardV1({ id: 'empty-board', name: 'Board' })}
            homes={{ activeServerId: null, mountedServerIds: [], isHomeMounted: () => false }}
            pickedCards={[]} canvasAvailable dispatch={async () => ({ status: 'applied', boards: { v: 1, boards: [] } })}
            onRemoveItem={() => {}} onDeleted={() => {}} open onOpenChange={() => {}} onAddByHand={addByHand}
        />, layout);
        expect(screen.findHostByTestId('board-settings.picks:settings:option:picks')?.props.tabIndex).toBe(-1);
        const addButton = screen.findHostByTestId('board-settings.add');
        expect(addButton).toBeTruthy();
        expect(addButton?.props.disabled).not.toBe(true);
        expect(addButton?.props.tabIndex).not.toBe(-1);
        await screen.pressByTestIdAsync('board-settings.add');
        expect(addByHand).toHaveBeenCalledOnce();
    });

    it('keeps settings short and removes picks through a separate navigable list', async () => {
        Platform.OS = 'web';
        const cards: BoardCard[] = Array.from({ length: 40 }, (_, index) => {
            const ref = { kind: 'workflow' as const, qualifiedId: { serverId: 'home', id: `w${index}` } };
            return { key: buildWorkBoardItemKeyV1(ref), ref, picked: true, availability: 'ready', title: `Workflow ${index}`,
                status: { state: 'idle', attentionType: null, bucket: 'idle', tone: 'neutral', word: 'Idle' }, body: { kind: 'none' } };
        });
        const remove = vi.fn();
        vi.useFakeTimers();
        const dispatch = vi.fn(async () => ({ status: 'applied' as const, boards: { v: 1 as const, boards: [] } }));
        const screen = await renderScreen(<BoardSettingsButton
            board={{ ...createWorkBoardV1({ id: 'board', name: 'Board' }), source: { picked: cards.map(card => card.ref) } }}
            homes={{ activeServerId: null, mountedServerIds: [], isHomeMounted: () => false }}
            pickedCards={cards} canvasAvailable dispatch={dispatch} onRemoveItem={remove}
            onDeleted={() => {}} open onOpenChange={() => {}} onAddByHand={() => {}}
        />, layout);
        expect(Boolean(screen.findHostByTestId('board-settings.name'))).toBe(true);
        const summary = screen.findHostByTestId('board-settings.picks:settings:option:picks');
        expect(summary?.props.tabIndex).toBe(0);
        expect(screen.findHostByTestId(`board-settings.remove.${cards[0]!.key}`)).toBeNull();
        // Advance the real Deferred clock boundary before inspecting its switches.
        await flushHookEffects({ cycles: 1, runOnlyPendingTimers: true });
        vi.useRealTimers();
        const switches = screen.findAllByType(Switch);
        const snap = switches.find(node => node.props.testID === 'board-settings.snap');
        const pin = switches.find(node => node.props.testID === 'board-settings.pin');
        expect(snap).toBeDefined();
        expect(pin).toBeDefined();
        await act(async () => {
            snap!.props.onValueChange(false);
            pin!.props.onValueChange(true);
        });
        expect(dispatch).toHaveBeenCalledWith({ kind: 'update', boardId: 'board', patch: { snap: false } });
        expect(dispatch).toHaveBeenCalledWith({ kind: 'update', boardId: 'board', patch: { pinnedInSessions: true } });
        // The row's words turn it on too, as every switch row in the app.
        dispatch.mockClear();
        await screen.pressByTestIdAsync('board-settings.pin-row');
        expect(dispatch).toHaveBeenCalledWith({ kind: 'update', boardId: 'board', patch: { pinnedInSessions: true } });
        expect(screen.findHostByTestId('board-settings.delete')).not.toBeNull();
        await screen.pressByTestIdAsync('board-settings.picks:settings:option:picks');
        await screen.pressByTestIdAsync(`board-settings.remove.${cards[39]!.key}`);
        expect(remove).toHaveBeenCalledWith(cards[39]!.ref);
        await screen.pressByTestIdAsync('board-settings.picks:header:leading:back-chip');
        expect(screen.findHostByTestId('board-settings.delete')).not.toBeNull();
    });
});
