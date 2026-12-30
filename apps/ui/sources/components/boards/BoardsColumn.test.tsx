import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildWorkBoardArtifactHeaderV1} from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildWorkBoardItemKeyV1, createWorkBoardV1, type WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createDeferred, createPlainAccountEncryptionCurrentnessFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { BoardsColumn } from './BoardsColumn';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { BoardScreen } from './BoardScreen';
import { BoardsIndex } from './BoardsIndex';
import { createFilteredBoardRoute } from './boardsRoutes';
import { projectBoardMembership } from './model/boardMembership';
import { useDispatchWorkBoardIntent } from './model/useWorkBoards';
import { AppShellColumnContext } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { PinnedBoardNeedsYouCount } from './PinnedBoardNeedsYouCount';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { act } from 'react-test-renderer';
import { createArtifactStoreBoundary, type ArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { SideChatContext } from '@/components/sessions/sideChat/SideChatProvider';
import { router } from 'expo-router';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { t } from '@/text';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets';

// Native and navigation adapters are external boundaries; the Board store and collection stay real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
const route = vi.hoisted((): { pathname: string; params: Record<string, string> } => ({ pathname: '/boards/alpha', params: {} }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => route.pathname, params: () => route.params }).module;
});
// The applied connection is a network/environment boundary. Keep Account lifetime and readers real,
// as in workflowLibraryReads.test.tsx, while declaring this HTTP fixture's Home connected.
vi.mock('@/sync/runtime/orchestration/connectionManager', async importOriginal => {
    const actual = await importOriginal<typeof import('@/sync/runtime/orchestration/connectionManager')>();
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    return { ...actual, getAppliedActiveServerSnapshot: () => getActiveServerSnapshot(), isAppliedActiveServerRuntimeAvailable: () => true };
});

const boards = [createWorkBoardV1({ id: 'alpha', name: 'Alpha release' }), createWorkBoardV1({ id: 'beta', name: 'Beta work' })];
const artifacts = boards.map(board => ({
    id: board.id, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
} satisfies Artifact));
let home: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
let credentials: AuthCredentials | null = null;
let unreadableAlpha: 'malformed_json' | 'content_unavailable' | null = null;
let liveBoard: WorkBoardV1 | null = null;
let bodyGate: Promise<void> | null = null;
let indexGate: Promise<void> | null = null;
let failIndex = false;
let noBoards = false;
/** Set by a case that saves: the Home then keeps its own rows and answers, or refuses, each Board write. */
let boardWrites: 'refused' | 'kept' | null = null;
let boardRows: ArtifactStoreBoundary;
let previousStorageState = getStorage().getState();

const deviceState = vi.hoisted(() => ({ type: 'tablet' as 'phone' | 'tablet' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useDeviceType: () => deviceState.type,
}));

function CommandPublication() {
    const commands = useCurrentUiContextComposedCommands();
    const enrichment = React.useMemo(() => ({ commands }), [commands]);
    usePublishCurrentUiContext(enrichment);
    return null;
}
function CommandPage({ children }: React.PropsWithChildren) {
    return <CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
        <CommandPublication />{children}
    </CurrentUiContextCommandsProvider>;
}

describe('BoardsColumn collection search', () => {
    beforeEach(async () => {
        previousStorageState = getStorage().getState();
        unreadableAlpha = null;
        liveBoard = null;
        bodyGate = null;
        indexGate = null;
        failIndex = false;
        noBoards = false;
        boardWrites = null;
        route.pathname = '/boards/alpha';
        route.params = {};
        const artifactBoundary = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
        boardRows = artifactBoundary;
        home = await serveActionHomes({
            homes: [{ key: 'boards', serverUrl: 'https://boards-column.test', accountId: 'owner' }],
            route: async request => {
                if (request.path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (boardWrites) {
                    if (boardWrites === 'refused' && request.method === 'POST' && request.path.startsWith('/v1/artifacts/')) {
                        return Response.json({ error: 'unavailable' }, { status: 503 });
                    }
                    return (await artifactBoundary.handle(`${request.path}${request.url.search}`, {
                        method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
                    })) ?? undefined;
                }
                const rows = (noBoards ? [] : artifacts).map(artifact => liveBoard && artifact.id === liveBoard.id ? {
                    ...artifact, header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(liveBoard)),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(liveBoard) }),
                    headerVersion: 2, bodyVersion: 2, updatedAt: 2,
                } : artifact);
                for (const row of rows) artifactBoundary.replaceStoredRow(row);
                if (request.path === '/v1/artifacts' && failIndex) return new Response(null, { status: 500 });
                if (request.path === '/v1/artifacts' && indexGate) await indexGate;
                // The Artifact server selects by coarse kind and reports completeness; every row here is classified.
                if (request.path === '/v1/artifacts') return Response.json(request.url.searchParams.has('kind') ? { items: rows, hasUnclassified: false } : rows);
                const artifact = rows.find(row => request.path === `/v1/artifacts/${row.id}`);
                if (artifact && bodyGate) await bodyGate;
                if (artifact?.id === 'alpha' && unreadableAlpha) return Response.json({ ...artifact,
                    body: encodePlainArtifactStoredContent(unreadableAlpha === 'malformed_json'
                        ? { body: '{ invalid Board JSON' } : { body: 42 }),
                });
                return artifact ? Response.json(artifact) : (await artifactBoundary.handle(request.path)) ?? undefined;
            },
        });
        // The HTTP helper selects a browser tab; this node renderer has no sessionStorage.
        // Establish the same real device selection that workflowLibraryReads' fixture uses.
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        await setActiveServer({ serverId: home.homes.boards!.id, scope: 'device' });
        credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.boards!.serverUrl);
        const scope = { serverId: home.homes.boards!.id, accountId: 'owner' };
        getStorage().setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
        vi.useFakeTimers();
    });
    afterEach(async () => {
        await standardCleanup();
        vi.useRealTimers();
        await home?.dispose();
        home = null;
        retireActiveServerAccountScopeLifetime();
        invalidateAccountEncryptionModeCache();
        getStorage().setState(previousStorageState);
        vi.restoreAllMocks();
    });

    it('opens a Side Chat pinned to the displayed Board and publishes its readable address', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        const serverId = home!.homes.boards!.id;
        const openDraft = vi.fn(() => true);
        const screen = await renderMountedCurrentUiContext(
            <SideChatContext.Provider value={{ serverId, openDraft, open: async () => ({ status: 'applied' }), toggleSwitcher() {} }}>
                <BoardScreen boardId="alpha" />
            </SideChatContext.Provider>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('board-empty')).not.toBeNull());
        await screen.pressByTestIdAsync('board-header.ask-agent');
        expect(openDraft).toHaveBeenCalledWith(
            { serverId, accountId: 'owner' },
            expect.objectContaining({ recordRef: { kind: 'workBoard', id: 'alpha' } }),
        );
        const read = await createDefaultActionExecutor().execute('ui.current_context.read', {}, { surface: 'agent' });
        if (!read.ok) throw new Error('Expected mounted Board context');
        expect(CurrentUiContextSnapshotV1Schema.parse(read.result).entity).toEqual({
            kind: 'workBoard', label: 'Alpha release', reference: { boardId: 'alpha' },
        });
        await screen.unmount();
    });

    it('opens the digest sheet from the Board menu, and the Workflow editor keeps the disclosure choice off', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        const screen = await renderMountedCurrentUiContext(<BoardScreen boardId="alpha" />, { withModalProvider: true });
        await vi.waitFor(() => expect(screen.findByTestId('board-empty')).not.toBeNull());
        // The digest lives in the Board's ⋯ menu, not as another header button (data-views v4, boards B1–B5).
        expect(screen.findByTestId('board-header.schedule-digest')).toBeNull();
        await screen.pressByTestIdAsync('board-header.settings');
        await vi.waitFor(() => expect(screen.findByTestId('board-settings.schedule-digest')).not.toBeNull());
        await screen.pressByTestIdAsync('board-settings.schedule-digest');
        // Send a digest opens its sheet over the Board (data-views v8); no unsaved Workflow draft is opened.
        await vi.waitFor(() => expect(screen.findByTestId('board-digest-sheet')).not.toBeNull());
        expect(vi.mocked(router.push).mock.calls.some(([destination]) => typeof destination === 'object'
            && destination !== null && 'pathname' in destination && destination.pathname === '/workflows/new')).toBe(false);
        await screen.unmount();

        const seed = { name: 'Alpha release digest', definition: { version: 1 as const, defaults: {}, inputs: [], blocks: [
            { kind: 'action' as const, id: 'digest', actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, input: {
                boardId: { kind: 'literal' as const, value: 'alpha' },
                discloseSnapshotToHomeForRender: { kind: 'literal' as const, value: false },
            } },
        ] } };
        if (!seed?.definition) throw new Error('Expected a Workflow definition draft');
        const definition = seed.definition;
        const block = definition.blocks[0];
        if (block?.kind !== 'action') throw new Error('Expected a digest Action draft');
        const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { WorkflowActionBlockEditor } = await import('@/components/workflows/editor/WorkflowActionBlockEditor');
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'digest', name: seed.name, definition });
        const onChangeBlock = vi.fn();
        const editor = await renderScreen(<WorkflowActionBlockEditor block={block} draft={draft} ordinal={1} total={1}
            selected actions={[]} onSelect={() => {}} onChangeBlock={onChangeBlock} testIDPrefix="digest" />);
        const disclosure = editor.findAllByProps({
            accessibilityRole: 'switch', accessibilityLabel: t('workflows.bi.digestDisclosure'),
        }).find(node => typeof node.props.onPress === 'function');
        expect(disclosure?.props.checked ?? disclosure?.props.accessibilityState?.checked).toBe(false);
        await pressTestInstanceAsync(disclosure, 'digest disclosure');
        expect(onChangeBlock).toHaveBeenLastCalledWith(expect.objectContaining({ input: {
            ...block.input, discloseSnapshotToHomeForRender: { kind: 'literal', value: true },
        } }));
        await editor.unmount();
    });

    it('lets the answering agent open a named Board', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        const screen = await renderMountedCurrentUiContext(<CommandPage><BoardsColumn /></CommandPage>);
        await vi.waitFor(() => expect(screen.findByTestId('boards-column:board:beta')).not.toBeNull());
        const executor = createDefaultActionExecutor();
        const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
        expect(read.ok).toBe(true);
        if (!read.ok) throw new Error('Expected mounted Board commands');
        const snapshot = CurrentUiContextSnapshotV1Schema.parse(read.result);
        const open = snapshot.commands.find(command => command.title === 'Beta work');
        expect(open).toBeDefined();
        await act(async () => {
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: open!.id }, { surface: 'agent' }))
                .toMatchObject({ ok: true });
        });
        expect(router.push).toHaveBeenCalledWith('/boards/beta');
        await screen.unmount();
    });

    it('lets the answering agent retry the visible failed Board projection', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        failIndex = true;
        const failed = await renderMountedCurrentUiContext(<CommandPage><BoardsColumn /></CommandPage>);
        await vi.waitFor(() => expect(failed.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'boards-read-state')?.props.kind).toBe('error'));
        const executor = createDefaultActionExecutor();
        const refusal = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
        if (!refusal.ok) throw new Error('Expected mounted recovery commands');
        const retry = CurrentUiContextSnapshotV1Schema.parse(refusal.result).commands.find(command => command.title === t('surfaceState.tryAgain'));
        expect(retry).toBeDefined();
        failIndex = false;
        await act(async () => {
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: retry!.id }, { surface: 'agent' }))
                .toMatchObject({ ok: true });
        });
        await vi.waitFor(() => expect(failed.findByTestId('boards-read-state')).toBeNull());
        expect(failed.findByTestId('boards-column:board:beta')).not.toBeNull();
        await failed.unmount();
    });

    it('dismisses arrival news through the visible control', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        const { useWorkBoardReadState } = await import('./model/useWorkBoards');
        let refresh = () => Promise.resolve();
        function Refresh() { refresh = useWorkBoardReadState('alpha').retry; return null; }
        const screen = await renderMountedCurrentUiContext(<CommandPage><BoardsColumn /><BoardScreen boardId="alpha" /><Refresh /></CommandPage>);
        await vi.waitFor(() => expect(screen.findByTestId('board-empty')).not.toBeNull());
        const serverId = home!.homes.boards!.id;
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'arrived', name: 'Arrived note',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
            inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'New note' } } },
        });
        liveBoard = { ...boards[0]!, widgets: [{ kind: 'widget', size: 'medium',
            ref: { surface: { serverId, accountId: 'owner', owner: { kind: 'workBoard', boardId: 'alpha' } }, instanceId: 'arrived' },
            instance: { v: 1, id: 'arrived', definition: { kind: 'inline', definition }, bindings: {} },
        }] };
        await act(async () => { await refresh(); });
        await vi.waitFor(() => expect(screen.findByTestId('board-widgets-arrived')).not.toBeNull());
        const executor = createDefaultActionExecutor();
        const commands = async () => {
            const read = await executor.execute('ui.current_context.read', {}, { surface: 'agent' });
            if (!read.ok) throw new Error('Expected mounted Board arrival context');
            return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
        };
        const inventory = await commands();
        const retainedTitles = ['Alpha release', 'Beta work', t('boards.digest.menu'),
            `${t('widgetDefinition.aboutTitle')}: ${definition.name}`, `${t('widgetFrame.groupAddTo')}: ${definition.name}`,
            `${t('common.rename')}: ${definition.name}`];
        expect(inventory.map(command => command.title).sort()).toEqual([...retainedTitles, t('boards.widgets.dismiss')].sort());
        const dismiss = inventory.find(command => command.title === t('boards.widgets.dismiss'))!;
        await act(async () => { expect(await executor.execute('ui.current_context.command.invoke',
            { commandId: dismiss.id }, { surface: 'agent' })).toMatchObject({ ok: true }); });
        expect(screen.findByTestId('board-widgets-arrived')).toBeNull();
        expect(screen.findByTestId('board-widget:arrived')).not.toBeNull();
        expect((await commands()).map(command => command.title).sort()).toEqual(retainedTitles.sort());
        expect(await executor.execute('ui.current_context.command.invoke', { commandId: dismiss.id }, { surface: 'agent' }))
            .toMatchObject({ ok: false });
        await screen.unmount();
    });

    it('leads a refused card move back to its own Board, where Try again saves that place', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        const ref = { kind: 'session' as const, qualifiedId: { serverId: home!.homes.boards!.id, id: 'moved-session' } };
        const key = buildWorkBoardItemKeyV1(ref);
        const alpha: WorkBoardV1 = { ...boards[0]!, source: { picked: [ref] } };
        for (const [index, board] of [alpha, boards[1]!].entries()) boardRows.replaceStoredRow({ ...artifacts[index]!,
            header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }) });
        const savedPlace = () => (JSON.parse(boardRows.readPlainBody('alpha')!) as WorkBoardV1).positionsByItemRef[key];
        boardWrites = 'refused';

        const isHomeMounted = () => true;
        const context = { board: alpha, isHomeMounted, membership: projectBoardMembership(alpha, { isHomeMounted, sections: {}, filtered: null }) };
        let move: ReturnType<typeof useDispatchWorkBoardIntent> | undefined;
        /** The Canvas carry's own save, without a pointer to drag with. */
        function CanvasMove() { move = useDispatchWorkBoardIntent(context); return null; }
        const page = (boardId: string) => {
            route.pathname = `/boards/${boardId}`;
            return <InjectedAuthProvider credentials={credentials}><BoardsColumn />
                <AppPaneProvider key={boardId}><BoardScreen boardId={boardId} />{boardId === 'alpha' ? <CanvasMove /> : null}</AppPaneProvider>
            </InjectedAuthProvider>;
        };
        const screen = await renderScreen(page('alpha'));
        const failureLine = (testID: string) => screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === testID);
        await vi.waitFor(() => expect(screen.findByTestId('board-header')).not.toBeNull());
        await act(async () => { await move!({ kind: 'set_positions', boardId: 'alpha', positionsByItemRef: { [key]: { x: 48, y: 24 } } }); });
        await vi.waitFor(() => expect(failureLine('board-save-failed')).toBeDefined());

        await screen.update(page('beta'));
        await vi.waitFor(() => expect(failureLine('boards-column:save-failed')).toBeDefined());
        boardWrites = 'kept';
        vi.mocked(router.push).mockClear();
        // Only the Board knows which cards it holds, so the list opens it instead of saving from here.
        await act(async () => { await failureLine('boards-column:save-failed')!.props.action!.onPress(); });
        expect(router.push).toHaveBeenCalledWith('/boards/alpha');
        expect(savedPlace()).toBeUndefined();

        await screen.update(page('alpha'));
        await vi.waitFor(() => expect(failureLine('board-save-failed')?.props.action?.label).toBe(t('boards.saveFailed.retry')));
        await act(async () => { await failureLine('board-save-failed')!.props.action!.onPress(); });
        await vi.waitFor(() => expect(savedPlace()).toEqual({ x: 48, y: 24 }));
        await vi.waitFor(() => expect(failureLine('board-save-failed')).toBeUndefined());
        await screen.unmount();
    });

    it('selects no saved Board beside a filtered view, and says that its save failed', async () => {
        vi.useRealTimers();
        await home!.restoreActiveConnection();
        for (const [index, board] of boards.entries()) boardRows.replaceStoredRow({ ...artifacts[index]!,
            header: encodePlainArtifactStoredContent(buildWorkBoardArtifactHeaderV1(board)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }) });
        boardWrites = 'refused';
        const { Item } = await import('@/components/ui/lists/Item');
        let save: ReturnType<typeof useDispatchWorkBoardIntent> | undefined;
        function Save() { save = useDispatchWorkBoardIntent(); return null; }
        // The router boundary here does not announce a new address, so each address mounts its own page.
        const page = (address: string) => <InjectedAuthProvider credentials={credentials}>
            <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                <React.Fragment key={address}><BoardsColumn /><AppPaneProvider><BoardsIndex /></AppPaneProvider></React.Fragment><Save />
            </AppShellColumnContext.Provider>
        </InjectedAuthProvider>;
        const failure = () => screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'boards-column:save-failed');
        const selected = () => screen.findAllByType(Item)
            .filter(row => row.props.testID?.startsWith('boards-column:board:') && row.props.selected === true)
            .map(row => row.props.testID);
        route.pathname = '/boards';
        const screen = await renderScreen(page('saved'));
        await vi.waitFor(() => expect(selected()).toHaveLength(1));
        const shown = selected()[0]!.slice('boards-column:board:'.length);
        await act(async () => { await save!({ kind: 'update', boardId: shown, patch: { name: 'Refused name' } }); });
        // The Board on the page says its own failed save.
        expect(failure()).toBeUndefined();

        const filter = createFilteredBoardRoute(normalizeSessionListFilterV1({ scope: 'all_accessible', underSessionId: 'coordinator' }));
        route.params = { filter: new URL(filter, 'https://app.test').searchParams.get('filter')! };
        await screen.update(page('filtered'));
        await vi.waitFor(() => expect(failure()).toBeDefined());
        expect(selected()).toEqual([]);
        await screen.unmount();
    });

    // More opens this page with no tab bar and no native header, so its head is the only way out.
    it('gives the phone page its own Back, and leaves the column beside a page without one', async () => {
        deviceState.type = 'phone';
        route.pathname = '/boards';
        await import('@/components/navigation/shell/PhoneMainTabLine');
        const page = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn surface="page" /></InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(page.findHostByTestId('main-screen:back')).not.toBeNull();
        deviceState.type = 'tablet';
        const column = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn /></InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(column.findHostByTestId('main-screen:back')).toBeNull();
        expect(column.findHostByTestId('boards-column:back')).toBeNull();
    });

    // F2 (WHOLE-PAGE-ACCEPT-1112): every phone main screen opens on the same head as My work and Projects.
    it('heads the phone Boards main screen with the Home line and the main-screen title row', async () => {
        deviceState.type = 'phone';
        route.pathname = '/boards';
        // The Home line is a lazy chunk of the main-screen head: load it first so the first paint can show it.
        await import('@/components/navigation/shell/PhoneMainTabLine');
        const page = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn surface="page" /></InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(page.findHostByTestId('main-tab-nav-row')).not.toBeNull();
        expect(page.findHostByTestId('main-header-home-line')).not.toBeNull();
        // The magnifier and "+" are the main-screen head's, on the title row.
        expect(page.findHostByTestId('boards-column:search:toggle')).not.toBeNull();
        expect(page.findHostByTestId('boards-column:new:header')).not.toBeNull();
        expect(page.findHostByTestId('main-screen:back')).not.toBeNull();
        expect(page.findHostByTestId('boards-column:back')).toBeNull();
        act(() => {
            getStorage().setState({ localSettings: {
                ...getStorage().getState().localSettings,
                navigationSurfacePlacementsV1: { phoneLauncher: { orderedIds: [], placements: { boards: 'pinned' } } },
            } });
        });
        expect(page.findHostByTestId('main-screen:back')).toBeNull();
    });

    it('keeps search behind its toggle, filters real Board names and creates from the header instead of a list row', async () => {
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn /></InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull();
        expect(screen.findHostByTestId('boards-column:board:beta')).not.toBeNull();
        // A main screen's search waits behind its magnifier; the "+" in the title row is how a board is made.
        expect(screen.findHostByTestId('boards-column:search')).toBeNull();
        expect(screen.findHostByTestId('boards-column:new:header')).not.toBeNull();
        expect(screen.findHostByTestId('boards-column:new-row')).toBeNull();
        const { Item } = await import('@/components/ui/lists/Item');
        const navigation = screen.findAllByType(Item).filter(node => node.props.testID?.startsWith('boards-column:board:'));
        expect(navigation).toHaveLength(2);
        expect(navigation.every(node => node.props.rowRole === 'item' && node.props.titleLines === 1)).toBe(true);
        // Every Board would carry the same Boards glyph, so no row draws a leading mark and the names start on
        // the list's edge (LIST-ICONS-1108).
        expect(navigation.flatMap(node => node.findAll(child => typeof child.props.name === 'string').map(child => child.props.name))).toEqual([]);

        screen.pressByTestId('boards-column:search:toggle');
        await flushHookEffects();
        screen.changeTextByTestId('boards-column:search', '  ALPHA  ');
        await flushHookEffects();
        expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull();
        expect(screen.findHostByTestId('boards-column:board:beta')).toBeNull();

        screen.changeTextByTestId('boards-column:search', 'not a board');
        await flushHookEffects();
        expect(screen.findHostByTestId('boards-column:board:alpha')).toBeNull();
        screen.changeTextByTestId('boards-column:search', '');
        await flushHookEffects();
        expect(screen.findHostByTestId('boards-column:board:beta')).not.toBeNull();
    });

    it('restores a filtered phone Boards list after opening its only result and going Back', async ({ onTestFinished }) => {
        vi.useRealTimers();
        const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
        const browser = await installBrowserRuntimeForTests({ url: 'https://boards-column.test/boards' });
        onTestFinished(() => {
            browser.restore();
            deviceState.type = 'tablet';
        });
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        const servedHome = home!.homes.boards!;
        await setActiveServer({ serverId: servedHome.profileId });
        // The browser boundary has its own credential storage, separate from the renderer's setup.
        expect(await TokenStorage.setCredentialsForServerUrl(servedHome.serverUrl, { serverId: servedHome.id }, credentials!)).toBe(true);
        await home!.restoreActiveConnection();
        const { Dimensions } = await import('react-native');
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        deviceState.type = 'phone';
        route.pathname = '/boards';
        const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
        const { WorkspaceShell } = await import('@/components/appShell/workspace/WorkspaceShell');
        const { registerWorkspaceRouteContext } = await import('@/components/appShell/workspace/workspaceRouteContext');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { DefaultBackButton } = await import('@/components/navigation/Header');
        const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
        const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        registerWorkspaceRouteContext(key => {
            if (key === './(app)/boards/index.tsx') return import('@/app/(app)/boards/index');
            if (key === './(app)/boards/[boardId].tsx') return import('@/app/(app)/boards/[boardId]');
            throw new Error(`Unexpected Boards route: ${key}`);
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <InboxSummaryProvider><MainAppTabStateProvider><AppPaneProvider>
                <WorkspaceProvider enabled={false} phone catalog={catalog}>{() =>
                    <WorkspaceShell catalog={catalog} />
                }</WorkspaceProvider>
            </AppPaneProvider></MainAppTabStateProvider></InboxSummaryProvider>
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('split-canvas-content-slot-group:1')).not.toBeNull());
            const layout = { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } };
            await act(async () => {
                screen.findByTestId('split-canvas-host')!.props.onLayout(layout);
                screen.findByTestId('split-canvas-content-slot-group:1')!.props.onLayout(layout);
            });
            await vi.waitFor(() => expect(screen.findHostByTestId('boards-column:board:beta')).not.toBeNull());
            await screen.pressByTestIdAsync('boards-column:search:toggle');
            screen.changeTextByTestId('boards-column:search', 'Alpha');
            await flushHookEffects();
            expect(screen.findHostByTestId('boards-column:board:beta')).toBeNull();

            await screen.pressByTestIdAsync('boards-column:board:alpha');
            await vi.waitFor(() => expect(browser.window.location.pathname).toBe('/boards/alpha'));
            await vi.waitFor(() => expect(screen.findHostByTestId('board-empty')).not.toBeNull());
            await act(async () => { screen.findByType(DefaultBackButton).props.onPress(); });
            await vi.waitFor(() => expect(browser.window.location.pathname).toBe('/boards'));
            await vi.waitFor(() => expect(screen.findHostByTestId('boards-column:search')?.props.value).toBe('Alpha'));
            expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull();
            expect(screen.findHostByTestId('boards-column:board:beta')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('selects no row on the phone main screen while the column beside a page selects the board it shows', async () => {
        route.pathname = '/boards';
        const selectedRows = async (surface: 'page' | 'plane') => {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn surface={surface} /></InjectedAuthProvider>);
            await flushHookEffects({ runOnlyPendingTimers: true });
            await flushHookEffects({ runOnlyPendingTimers: true });
            const { Item } = await import('@/components/ui/lists/Item');
            expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull();
            return screen.findAllByType(Item).filter(node => node.props.testID?.startsWith('boards-column:board:') && node.props.selected === true)
                .map(node => node.props.testID);
        };
        // On the main screen nothing is open, so nothing is selected; beside a page the first board is what it shows.
        deviceState.type = 'phone';
        expect(await selectedRows('page')).toEqual([]);
        deviceState.type = 'tablet';
        expect(await selectedRows('plane')).toHaveLength(1);
    });

    it('draws the phone main screen\'s boards as the column\'s own rows, flat with the kind\'s mark (owner 2026-11-15: one row anatomy, no card)', async () => {
        route.pathname = '/boards';
        const boardRows = async (surface: 'page' | 'plane') => {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn surface={surface} /></InjectedAuthProvider>);
            await flushHookEffects({ runOnlyPendingTimers: true });
            await flushHookEffects({ runOnlyPendingTimers: true });
            const { Item } = await import('@/components/ui/lists/Item');
            const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
            expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull();
            const row = screen.findAllByType(Item).find(node => node.props.testID === 'boards-column:board:alpha')!;
            return { row, grouped: screen.findAllByType(ItemGroup).some(group => group.findAll(node => node.props.testID === 'boards-column:board:alpha').length > 0) };
        };
        deviceState.type = 'phone';
        const page = await boardRows('page');
        // No card around the list and no chevron on its content rows; the row leads with the kind's mark.
        expect(page.grouped).toBe(false);
        expect(page.row.props.showChevron).toBe(false);
        expect(page.row.props.icon).toBeTruthy();
        deviceState.type = 'tablet';
        const column = await boardRows('plane');
        expect(column.grouped).toBe(false);
        expect(column.row.props.showChevron).toBe(false);
    });

    it('gives the empty phone page the Boards empty state with its New board action', async () => {
        noBoards = true;
        deviceState.type = 'phone';
        const page = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn surface="page" /></InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(page.findHostByTestId('boards-column:empty')).not.toBeNull();
        expect(page.findHostByTestId('boards-column:empty:new')).not.toBeNull();
        deviceState.type = 'tablet';
        // Beside the page, the page's own empty state says it once; the column stays quiet.
        const column = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn /></InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(column.findHostByTestId('boards-column:empty')).toBeNull();
    });

    it('renders the index names while every Board body is still pending', async () => {
        const gate = createDeferred<void>();
        bodyGate = gate.promise;
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsColumn surface="page" /></InjectedAuthProvider>);
            await flushHookEffects({ runOnlyPendingTimers: true });
            await flushHookEffects({ runOnlyPendingTimers: true });
            expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull();
            expect(screen.findHostByTestId('boards-column:board:beta')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Alpha release');
        } finally {
            bodyGate = null;
            gate.resolve();
            await flushHookEffects();
        }
    });

    // Beside the column, the column says the index's read state; the page speaks only for its own Board.
    it.each([
        ['the index', () => { const gate = createDeferred<void>(); indexGate = gate.promise; return gate; }, 'boards-read-state'],
        ['the open Board body', () => { const gate = createDeferred<void>(); bodyGate = gate.promise; return gate; }, 'board-pending'],
    ] as const)('presents the read state for %s once across the column and the page', async (_label, hold, stateId) => {
        const gate = hold();
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                    <BoardsColumn /><AppPaneProvider><BoardScreen boardId="alpha" /></AppPaneProvider>
                </AppShellColumnContext.Provider>
            </InjectedAuthProvider>);
            await flushHookEffects({ runOnlyPendingTimers: true });
            await flushHookEffects({ runOnlyPendingTimers: true });
            const loading = screen.findAllByType(SurfaceStateCard)
                .filter(state => state.props.kind === 'loading' && state.props.testID === stateId);
            expect(loading).toHaveLength(1);
            expect(screen.findAllByType(SurfaceStateCard)
                .filter(state => state.props.kind === 'loading')).toHaveLength(1);
            if (stateId === 'board-pending') {
                expect(screen.findHostByTestId('board-header')).not.toBeNull();
                expect(screen.getTextContent()).toContain('Alpha release');
            }
        } finally {
            indexGate = null;
            bodyGate = null;
            gate.resolve();
            await flushHookEffects();
        }
    });

    it('still says the Board is opening when Retry re-reads a failed index and the column stays quiet over its rows', async () => {
        const { useWorkBoardReadState } = await import('./model/useWorkBoards');
        const body = createDeferred<void>();
        bodyGate = body.promise;
        let retry: () => unknown = () => undefined;
        function Retry() { retry = useWorkBoardReadState().retry; return null; }
        const index = createDeferred<void>();
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
                    <BoardsColumn /><AppPaneProvider><BoardScreen boardId="alpha" /></AppPaneProvider><Retry />
                </AppShellColumnContext.Provider>
            </InjectedAuthProvider>);
            const loading = () => screen.findAllByType(SurfaceStateCard).filter(state => state.props.kind === 'loading').map(state => state.props.testID);
            await waitForHomeGovernance(() => expect(loading()).toEqual(['board-pending']));
            failIndex = true;
            await act(async () => { await retry(); });
            await waitForHomeGovernance(() => expect(screen.findAllByTestId('boards-read-stale').length).toBeGreaterThan(0));
            failIndex = false;
            indexGate = index.promise;
            await act(async () => { void retry(); });
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('board-header')).not.toBeNull());
            expect(loading()).toEqual(['board-pending']);
        } finally {
            failIndex = false;
            indexGate = null;
            bodyGate = null;
            index.resolve();
            body.resolve();
            await flushHookEffects();
        }
    });

    it('re-reads the index quietly while the column already shows its rows', async () => {
        const gate = createDeferred<void>();
        indexGate = gate.promise;
        try {
            const { BoardReadState } = await import('./BoardReadState');
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <BoardReadState place="column" size="line" retained />
            </InjectedAuthProvider>);
            await flushHookEffects({ runOnlyPendingTimers: true });
            expect(screen.getTextContent()).not.toContain('Opening Boards');
        } finally {
            indexGate = null;
            gate.resolve();
            await flushHookEffects();
        }
    });

    it('keeps the index read state on the page when no column is beside it', async () => {
        const gate = createDeferred<void>();
        indexGate = gate.promise;
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><BoardsIndex /></InjectedAuthProvider>);
            await flushHookEffects({ runOnlyPendingTimers: true });
            expect(screen.getTextContent().split('Opening Boards').length - 1).toBe(1);
        } finally {
            indexGate = null;
            gate.resolve();
            await flushHookEffects();
        }
    });

    it('keeps populated column and pinned chrome free of card title construction while attention stays live', async () => {
        const serverId = home!.homes.boards!.id;
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>{null}</InjectedAuthProvider>);
        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        await act(async () => { await getSyncSingleton().awaitBootstrapForegroundAcquisition(); });
        let titleReads = 0;
        const rows = Object.fromEntries(Array.from({ length: 40 }, (_, index) => {
            const row = createSessionListRenderableSessionFixture({ id: `chrome-${index}`, active: true, activeAt: Date.now(), metadata: {
                path: '/repo', host: 'test', homeDir: '/home/test',
                get name() { titleReads += 1; return `Session ${index}`; },
            } });
            return [row.id, row];
        }));
        liveBoard = { ...boards[0]!, pinnedInSessions: true, source: { picked: Object.keys(rows).map(id => ({ kind: 'session', qualifiedId: { serverId, id } })) } };
        getStorage().setState({ sessionListRowsByServerId: { [serverId]: rows } });
        await screen.update(<InjectedAuthProvider credentials={credentials}><BoardsColumn />
            <PinnedBoardNeedsYouCount board={{ id: 'alpha', name: liveBoard.name, pinnedInSessions: true, source: { sections: [] }, counts: null }} />
        </InjectedAuthProvider>);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('boards-column:board:alpha')).not.toBeNull());
        expect(titleReads).toBe(0);
        // The pending-timer flush crossed the original runtime observation's freshness deadline.
        // A live permission prompt needs both current runtime presence and current request evidence.
        const updated = { ...rows['chrome-7']!, activeAt: Date.now(), hasPendingPermissionRequests: true, pendingRequestObservedAt: Date.now() };
        act(() => { getStorage().setState({ sessionListRowsByServerId: { [serverId]: { ...rows, [updated.id]: updated } } }); });
        expect(screen.findHostByTestId('boards-column:board:alpha:need-you')).not.toBeNull();
        expect(screen.findHostByTestId('pinned-board:alpha:need-you')).not.toBeNull();
        expect(titleReads).toBe(0);
    });

    it.each(['malformed_json', 'content_unavailable'] as const)('opens a named unreadable Board state for %s and keeps the neighboring Board reachable', async failure => {
        unreadableAlpha = failure;
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <BoardsColumn /><AppPaneProvider><BoardScreen boardId="alpha" /></AppPaneProvider>
        </InjectedAuthProvider>);
        await flushHookEffects({ runOnlyPendingTimers: true });
        await flushHookEffects({ runOnlyPendingTimers: true });
        expect(screen.findHostByTestId('board-unreadable')).not.toBeNull();
        expect(screen.findHostByTestId('board-not-found')).toBeNull();
        expect(screen.findHostByTestId('boards-column:board:beta')).not.toBeNull();
        const state = screen.tree.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'board-unreadable');
        expect(state?.props.title).toContain('Alpha release');
        expect(state?.props.action?.onPress).toBeTypeOf('function');
    });
});
