import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createSessionSurfaceNoteDocumentV1,
    readSessionSurfaceNoteTextV1,
    SessionBoardMutationV1Schema,
    SessionSurfaceItemV1Schema,
    type SessionSurfaceItemV1,
    SESSION_BOARD_DEFAULT_OVERVIEW_TITLE_V1,
} from '@happier-dev/protocol/sessions/board';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import type { CodeEditorHandle, CodeEditorProps } from '@/components/ui/code/editor/codeEditorTypes';
import type { CallerHostedHtmlRuntime } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import {
    projectSessionBoard,
    type SessionBoardSnapshot,
    type SessionBoardItemUpsertInput,
} from '@/sync/domains/session/board';

import { SessionBoardContinuityProvider } from './SessionBoardContinuity';
import { SessionBoardControllerOwner } from './SessionBoardControllerProvider';
import { SessionBoardPane } from './SessionBoardPane';
import { createSessionBoardSourceAvailabilityResolver } from './sessionBoardItemPresentation';
import { storage } from '@/sync/domains/state/storage';
import { realBoardActions } from './sessionBoardActionsTestkit';
import { unavailableSessionBoardActions } from '@/sync/domains/session/board/sessionBoardActionsPort';

const editorHarness = vi.hoisted(() => ({
    value: '',
    flushPendingChange: vi.fn(async () => undefined),
}));

// CodeMirror's platform surface is the embedded-editor boundary; the Board,
// controller, Note editor and Markdown field/ref forwarding remain real.
vi.mock('@/components/ui/code/editor/CodeEditor', () => ({
    CodeEditor: React.forwardRef<CodeEditorHandle, CodeEditorProps>(function MockCodeEditor(props, ref) {
        React.useImperativeHandle(ref, () => ({
            flushPendingChange: editorHarness.flushPendingChange,
            getValue: () => editorHarness.value,
            focus: () => undefined,
            revealLine: () => undefined,
            runCommand: () => undefined,
            subscribeHistory: () => () => undefined,
            setDecorations: () => undefined,
            removeDecoration: () => undefined,
            onDecorationPress: () => () => undefined,
        }), []);
        return React.createElement('MockCodeEditor', props);
    }),
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit');
    return createExpoRouterMock({ navigation: { dispatch: () => undefined } }).module;
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit');
    return createReactNavigationNativeMock();
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit');
    return createExpoRouterMock().module;
});

const EMPTY_SNAPSHOT = projectSessionBoard({
    layout: undefined,
    items: new Map(),
    capabilities: { readTranscript: true, editSessionRecords: true },
    freshness: 'fresh',
    reachability: 'reachable',
    loading: 'idle',
    incomplete: false,
});

const PLUGIN_RUNTIME = Object.freeze({
    accountLifetime: null,
    pluginUiProjection: null,
    pluginBrowserProjection: null,
    phase: 'unavailable' as const,
    interactionEnabled: false,
    machineId: null,
    serverId: 'home-1',
    platform: 'web' as const,
});

function populatedSnapshot(input: SessionBoardItemUpsertInput): SessionBoardSnapshot {
    return projectSessionBoard({
        layout: {
            revision: 'layout-revision-1',
            outcome: {
                status: 'ready',
                value: {
                    v: 1,
                    tabs: [{
                        id: input.placement!.tabId!,
                        title: input.placement!.tabTitle!,
                        items: [{ itemId: input.itemId, width: input.placement!.width! }],
                    }],
                },
            },
        },
        items: new Map([[input.itemId, {
            revision: 'item-revision-1',
            outcome: { status: 'ready' as const, value: input.item },
        }]]),
        capabilities: { readTranscript: true, editSessionRecords: true },
        freshness: 'fresh',
        reachability: 'reachable',
        loading: 'idle',
        incomplete: false,
    });
}

const HOSTED_HTML_ITEM: SessionSurfaceItemV1 = {
    v: 1,
    title: 'Build dashboard',
    frame: 'card',
    height: { mode: 'auto', fallback: 'regular' },
    source: {
        kind: 'hostedHtml',
        source: artifactHtmlBundleFromBodyV1('<main>Build status</main>'),
        requestedCapabilities: { hostMethods: [], actions: [], networkOrigins: [] },
    },
};

const HOSTED_HTML_SNAPSHOT = projectSessionBoard({
    layout: {
        revision: 'layout-revision-1',
        outcome: {
            status: 'ready',
            value: {
                v: 1,
                tabs: [{ id: 'overview', title: SESSION_BOARD_DEFAULT_OVERVIEW_TITLE_V1, items: [{ itemId: 'html-1', width: 'medium' }] }],
            },
        },
    },
    items: new Map([['html-1', {
        revision: 'html-revision-1',
        outcome: { status: 'ready' as const, value: HOSTED_HTML_ITEM },
    }]]),
    capabilities: { readTranscript: true, editSessionRecords: true },
    freshness: 'fresh',
    reachability: 'reachable',
    loading: 'idle',
    incomplete: false,
});

function hostedHtmlRuntime(): CallerHostedHtmlRuntime {
    return {
        serverIdentityId: 'server-identity-1',
        accountId: 'account-1',
        accountEncryptionMode: 'plain',
        hostOrigin: 'https://app.example.com',
        admittedHostMethods: [],
        createRequestController: () => ({
            handleRequest: async () => null,
            dispose: () => undefined,
        }),
        lifetime: {
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => undefined }),
        },
    };
}

function itemActionIds(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    itemId: string,
): readonly string[] {
    const owner = screen.tree.root.findAll(
        (node) => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID
            === `session-board-item-${itemId}-actions`,
        { deep: true },
    ).at(-1);
    return ((owner?.props as { actions?: ReadonlyArray<{ id: string }> } | undefined)?.actions ?? [])
        .map((action) => action.id);
}

describe('SessionBoardPane native Note flow', () => {
    const initialStorageState = storage.getState();
    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialStorageState, true);
    });

    it('creates and rereads a blank-Board Note through the mounted Action port without losing the final editor value', async () => {
        // The WebView-hosted rich surface is the other embedded-editor boundary; this flow
        // exercises the raw CodeMirror one the mock above stands in for.
        storage.setState((state) => ({ settings: { ...state.settings, markdownDefaultEditMode: 'raw' } }));
        const mutations: Array<ReturnType<typeof SessionBoardMutationV1Schema.parse>> = [];
        const actions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: null });
            const mutation = SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body)));
            mutations.push(mutation);
            if (mutation.operation !== 'upsert_item') throw new Error('Expected a Note upsert');
            const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
            return Response.json({ operation: 'upsert_item', outcome: 'created', itemId: mutation.itemId, itemRevision: revision, layoutRevision: revision });
        }, undefined, { serverId: 'home-1', sessionId: 'session-1' });
        const renderMountedPane = (snapshot: SessionBoardSnapshot) => {
            const binding = { status: 'ready' as const, snapshot, refresh: () => undefined };
            return (
                <SessionBoardContinuityProvider sessionId="session-1" serverId="home-1">
                    <SessionBoardControllerOwner
                        address={{ serverId: 'home-1', sessionId: 'session-1' }}
                        input={{ sessionId: 'session-1', serverId: 'home-1', binding, actions }}
                        binding={binding}
                        actions={actions}
                        pluginRuntime={PLUGIN_RUNTIME}
                        callerHostedHtmlRuntime={null}
                    >
                        <SessionBoardPane
                            sessionId="session-1"
                            serverId="home-1"
                            host="details"
                            density="full"
                            layout="grid"
                        />
                    </SessionBoardControllerOwner>
                </SessionBoardContinuityProvider>
            );
        };

        const screen = await renderScreen(renderMountedPane(EMPTY_SNAPSHOT));
        expect(screen.findHostByTestId('session-board-pane-surface-empty')).not.toBeNull();

        // A blank Board leads with its own first step (Add a note); the Add popover is for a Board with content.
        await act(async () => {
            screen.pressByTestId('session-board-pane-surface-empty-action');
        });
        expect(screen.findByTestId('session-board-note-editor-title')).not.toBeNull();

        await act(async () => {
            screen.findByTestId('session-board-note-editor-title')?.props.onChangeText?.('Release note');
        });
        editorHarness.value = 'Body including the final keystroke!';
        await act(async () => {
            screen.findByTestId('session-board-note-editor-save')?.props.onPress?.();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId('session-board-note-editor-title')).toBeNull();
        });
        expect(mutations).toHaveLength(1);
        const mutation = mutations[0];
        if (mutation?.operation !== 'upsert_item' || mutation.itemContent.t !== 'plain') {
            throw new Error('Expected the mounted Note editor to persist a plain upsert');
        }
        expect(mutation.placement?.layoutContent).toMatchObject({ t: 'plain', v: { tabs: [{
            id: 'overview', title: SESSION_BOARD_DEFAULT_OVERVIEW_TITLE_V1, items: [{ itemId: mutation.itemId, width: 'medium' }],
        }] } });
        const submitted: SessionBoardItemUpsertInput = {
            sessionId: 'session-1', itemId: mutation.itemId, expectedItemRevision: null,
            item: SessionSurfaceItemV1Schema.parse(mutation.itemContent.v),
            placement: { tabId: 'overview', tabTitle: SESSION_BOARD_DEFAULT_OVERVIEW_TITLE_V1, width: 'medium' },
        };
        expect(submitted.item.source.kind).toBe('declarative');
        expect(submitted.item.source.kind === 'declarative'
            ? readSessionSurfaceNoteTextV1(submitted.item.source.document)
            : null).toBe('Body including the final keystroke!');

        await screen.update(renderMountedPane(populatedSnapshot(submitted)));

        expect(screen.findByTestId('session-board-note-editor-title')).toBeNull();
        expect(screen.getTextContent()).toContain('Release note');
        expect(screen.getTextContent()).toContain('Body including the final keystroke!');
        expect(screen.findByTestId('session-board-pane-surface-add-trigger')).not.toBeNull();
    });

    it('opens a shared Board editor in the pane where Edit was requested', async () => {
        const address = { serverId: 'home-1', sessionId: 'session-1' };
        const actions = unavailableSessionBoardActions;
        const note = (title: string): SessionSurfaceItemV1 => ({
            v: 1, title, frame: 'card', height: { mode: 'auto', fallback: 'regular' },
            source: { kind: 'declarative', document: createSessionSurfaceNoteDocumentV1(title) },
        });
        const snapshot = projectSessionBoard({
            layout: { revision: 'layout', outcome: { status: 'ready', value: { v: 1, tabs: [{
                id: 'overview', title: SESSION_BOARD_DEFAULT_OVERVIEW_TITLE_V1,
                items: [{ itemId: 'grid-note', width: 'medium' }, { itemId: 'focused-note', width: 'medium' }],
            }] } } },
            items: new Map((['grid-note', 'focused-note'] as const).map(
                id => [id, { revision: 'item', outcome: { status: 'ready' as const, value: note(id === 'grid-note' ? 'Grid Note' : 'Focused Note') } }],
            )),
            capabilities: { readTranscript: true, editSessionRecords: true },
            freshness: 'fresh', reachability: 'reachable', loading: 'idle', incomplete: false,
        });
        const binding = { status: 'ready' as const, snapshot, refresh: () => undefined };
        const screen = await renderScreen(
            <SessionBoardContinuityProvider {...address}>
                <SessionBoardControllerOwner address={address} input={{ ...address, binding, actions }}
                    binding={binding} actions={actions} pluginRuntime={PLUGIN_RUNTIME} callerHostedHtmlRuntime={null}>
                    <SessionBoardPane {...address} host="details" density="full" layout="grid" testID="board-grid" />
                    <SessionBoardPane {...address} host="details" density="full" layout="grid"
                        testID="board-focused" focusedItemId="focused-note" />
                </SessionBoardControllerOwner>
            </SessionBoardContinuityProvider>,
        );
        const menu = screen.tree.root.findAll(node => node.props.overflowTriggerTestID === 'session-board-item-grid-note-actions').at(-1);
        const edit = (menu?.props.actions as ReadonlyArray<{ id: string; onPress: () => void }> | undefined)
            ?.find(action => action.id === 'edit');
        expect(edit).toBeDefined();
        await act(async () => { edit?.onPress(); });

        const title = screen.findByTestId('session-board-note-editor-title');
        expect(title?.props.value).toBe('Grid Note');
        expect(screen.findHostByTestId('board-grid')?.findAll(node => node === title)).toHaveLength(1);
    });

    it('keeps the Note draft and explains a loss of Edit while connected', async () => {
        const writes: string[] = [];
        const actions = realBoardActions(async (_path, init) => {
            if (init?.method === 'PUT') writes.push(String(init.body));
            return Response.json({ record: null });
        }, undefined, { serverId: 'home-1', sessionId: 'session-1' });
        const address = { serverId: 'home-1', sessionId: 'session-1' };
        const pane = (canEdit: boolean) => {
            const binding = { status: 'ready' as const, snapshot: { ...EMPTY_SNAPSHOT, canEdit }, refresh: () => undefined };
            return (
                <SessionBoardContinuityProvider {...address}>
                    <SessionBoardControllerOwner address={address} input={{ ...address, binding, actions }}
                        binding={binding} actions={actions} pluginRuntime={PLUGIN_RUNTIME} callerHostedHtmlRuntime={null}>
                        <SessionBoardPane {...address} host="details" density="full" layout="grid" />
                    </SessionBoardControllerOwner>
                </SessionBoardContinuityProvider>
            );
        };

        const screen = await renderScreen(pane(true));
        await screen.pressByTestIdAsync('session-board-pane-surface-empty-action');
        await act(async () => {
            screen.findByTestId('session-board-note-editor-title')?.props.onChangeText?.('Draft after downgrade');
        });
        expect(screen.findByTestId('session-board-note-editor-save')?.props.disabled).toBe(false);

        await screen.update(pane(false));
        expect(screen.findByTestId('session-board-note-editor-title')?.props.value).toBe('Draft after downgrade');
        const save = screen.findByTestId('session-board-note-editor-save');
        expect(save?.props.disabled).toBe(true);
        expect(save?.props.accessibilityHint).toBe(t('sessionBoard.mutation.denied'));
        await act(async () => { save?.props.onPress?.(); });
        expect(writes).toEqual([]);
    });

    it('offers hosted-HTML Edit only when the mounted caller runtime can render the editor', async () => {
        const actions = unavailableSessionBoardActions;
        const renderMountedPane = (runtime: CallerHostedHtmlRuntime | null) => {
            const binding = { status: 'ready' as const, snapshot: HOSTED_HTML_SNAPSHOT, refresh: () => undefined };
            return (
                <SessionBoardContinuityProvider sessionId="session-1" serverId="home-1">
                    <SessionBoardControllerOwner
                        address={{ serverId: 'home-1', sessionId: 'session-1' }}
                        input={{
                            sessionId: 'session-1',
                            serverId: 'home-1',
                            binding,
                            actions,
                            callerHostedHtmlAvailable: runtime !== null,
                            resolveSourceAvailability: createSessionBoardSourceAvailabilityResolver({
                                hostedHtmlRendererAvailable: runtime !== null,
                            }),
                        }}
                        binding={binding}
                        actions={actions}
                        pluginRuntime={PLUGIN_RUNTIME}
                        callerHostedHtmlRuntime={runtime}
                    >
                        <SessionBoardPane
                            sessionId="session-1"
                            serverId="home-1"
                            host="details"
                            density="full"
                            layout="grid"
                        />
                    </SessionBoardControllerOwner>
                </SessionBoardContinuityProvider>
            );
        };

        const unavailable = await renderScreen(renderMountedPane(null));
        expect(itemActionIds(unavailable, 'html-1')).not.toContain('edit');
        expect(unavailable.findByTestId('session-board-hosted-html-editor')).toBeNull();
        expect(unavailable.findByTestId('session-board-item-html-1-state')).not.toBeNull();

        const runtime = hostedHtmlRuntime();
        const available = await renderScreen(renderMountedPane(runtime));
        const actionOwner = available.tree.root.findAll(
            (node) => (node.props as { overflowTriggerTestID?: string }).overflowTriggerTestID
                === 'session-board-item-html-1-actions',
            { deep: true },
        ).at(-1);
        const edit = ((actionOwner?.props as {
            actions?: ReadonlyArray<{ id: string; onPress: () => void }>;
        } | undefined)?.actions ?? []).find((action) => action.id === 'edit');
        expect(edit).toBeDefined();

        await act(async () => { edit?.onPress(); });
        expect(available.findByTestId('session-board-hosted-html-editor')).not.toBeNull();
    });
});
