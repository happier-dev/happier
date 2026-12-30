import * as React from 'react';
import { JSDOM } from 'jsdom';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { dispatchEscapeToLayerStack } from '@/keyboard/escape';
import type { CodeEditorHandle, CodeEditorProps } from '@/components/ui/code/editor/codeEditorTypes';
import { unavailableSessionBoardActions } from '@/sync/domains/session/board/sessionBoardActionsPort';
import { createSessionSurfaceNoteDocumentV1, readSessionSurfaceNoteTextV1, SessionBoardMutationV1Schema, SessionSurfaceItemV1Schema } from '@happier-dev/protocol/sessions/board';
import { realBoardActions } from '../sessionBoardActionsTestkit';

import { SessionBoardNoteEditorCard } from './SessionBoardNoteEditorCard';
import { resolveSessionBoardFailurePresentation } from '../sessionBoardFailurePresentation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const navigationHarness = vi.hoisted(() => ({
    dispatch: vi.fn(),
    enabled: false,
    onPreventRemove: null as null | ((event: { data: { action: unknown } }) => void),
}));

const editorHarness = vi.hoisted(() => ({
    value: '',
    flushPendingChange: vi.fn(async () => undefined),
    focus: vi.fn(),
}));
const alertRequested = vi.hoisted(() => vi.fn());

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit');
    return createExpoRouterMock({ navigation: { dispatch: navigationHarness.dispatch } }).module;
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit');
    return createReactNavigationNativeMock({
        usePreventRemove: (enabled, onPreventRemove) => {
            navigationHarness.enabled = enabled;
            navigationHarness.onPreventRemove = onPreventRemove;
        },
    });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit');
    return createExpoRouterMock({ navigation: { dispatch: navigationHarness.dispatch } }).module;
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit');
    return createModalModuleMock({ spies: {
        alert: (_title, _message, buttons) => {
            alertRequested();
            buttons?.find((button) => button.style === 'destructive')?.onPress?.();
        },
    } }).module;
});

// The embedded CodeMirror platform surface cannot mount in react-test-renderer;
// keep MarkdownCodeEditorField and its ref forwarding/mode decisions real.
vi.mock('@/components/ui/code/editor/CodeEditor', () => ({
    CodeEditor: React.forwardRef<CodeEditorHandle, CodeEditorProps>(function MockCodeEditor(props, ref) {
        React.useImperativeHandle(ref, () => ({
            flushPendingChange: editorHarness.flushPendingChange,
            getValue: () => editorHarness.value,
            focus: editorHarness.focus,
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

const actions = unavailableSessionBoardActions;
const revision1 = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
const revision2 = 'ssr1.AAAACHN5c3JlY18yAAAAAg';

describe('SessionBoardNoteEditorCard', () => {
    afterEach(() => standardCleanup());

    beforeEach(() => {
        // The note's guard and save logic is driven through the raw source boundary above: the person's own
        // "Markdown opens as: Raw" preference selects it (Markdown opens in Rich by default).
        storage.setState((state) => ({ settings: { ...state.settings, markdownDefaultEditMode: 'raw' } }));
        navigationHarness.dispatch.mockReset();
        navigationHarness.enabled = false;
        navigationHarness.onPreventRemove = null;
        editorHarness.value = '';
        editorHarness.flushPendingChange.mockClear();
        editorHarness.focus.mockClear();
        alertRequested.mockClear();
    });

    it('keeps a note mounted when its final embedded snapshot cannot be confirmed', async () => {
        const onCancel = vi.fn();
        const guard = { current: null as ((transition: () => void) => Promise<boolean>) | null };
        const screen = await renderScreen(<SessionBoardNoteEditorCard
            sessionId="session-1" itemId="note-1" expectedItemRevision="rev-1"
            initialTitle="Plan" initialBody="base" reachable actions={actions} onCancel={onCancel}
            onGuardChange={next => { guard.current = next; }}
        />);
        editorHarness.value = 'Pending native edit';
        editorHarness.flushPendingChange.mockRejectedValueOnce(new Error('snapshot_unconfirmed'));
        expect(guard.current).not.toBeNull();
        await expect(guard.current!(onCancel)).resolves.toBe(false);
        expect(onCancel).not.toHaveBeenCalled();
        expect(alertRequested).not.toHaveBeenCalled();
        expect(screen.findByTestId('session-board-note-editor')).not.toBeNull();
        await screen.unmount();
    });

    it('does not prompt to discard when the final embedded edit restored the saved Note', async () => {
        const onCancel = vi.fn();
        const screen = await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision="rev-1"
                initialTitle="Plan"
                initialBody="base"
                reachable
                actions={actions}
                onCancel={onCancel}
            />,
        );
        act(() => { screen.tree.root.findByType('MockCodeEditor').props.onChange('changed'); });
        editorHarness.value = 'base';
        await act(async () => { screen.findByTestId('session-board-note-editor-cancel')?.props.onPress(); });
        expect(onCancel).toHaveBeenCalledOnce();
        expect(alertRequested).not.toHaveBeenCalled();
    });

    it('moves focus from the title into the incumbent markdown body on Enter', async () => {
        const screen = await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={null}
                initialTitle=""
                initialBody=""
                reachable
                actions={actions}
                onCancel={vi.fn()}
            />,
        );

        await act(async () => {
            screen.findByTestId('session-board-note-editor-title')?.props.onSubmitEditing();
        });

        expect(editorHarness.focus).toHaveBeenCalledOnce();
    });

    it('uses the same flushed save for Cmd/Ctrl+Enter', async () => {
        const submitted: Array<ReturnType<typeof SessionBoardMutationV1Schema.parse>> = [];
        const savingActions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: null });
            submitted.push(SessionBoardMutationV1Schema.parse(JSON.parse(String(init.body))));
            return Response.json({ operation: 'upsert_item', itemId: 'note-1', outcome: 'created', itemRevision: revision1, layoutRevision: revision1 });
        }, undefined, { serverId: 'home-1', sessionId: 'session-1' });
        const screen = await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={null}
                placement={{ tabId: 'overview', tabTitle: 'Overview', width: 'medium' }}
                initialTitle="Release"
                initialBody="Body"
                reachable
                actions={savingActions}
                onCancel={vi.fn()}
            />,
        );
        editorHarness.value = 'Body with final keystroke';
        const preventDefault = vi.fn();

        await act(async () => {
            screen.findByTestId('session-board-note-editor-title')?.props.onKeyPress({
                nativeEvent: { key: 'Enter', metaKey: true },
                preventDefault,
            });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(preventDefault).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(submitted).toHaveLength(1));
        const mutation = submitted[0];
        const item = mutation?.operation === 'upsert_item' && mutation.itemContent.t === 'plain'
            ? SessionSurfaceItemV1Schema.parse(mutation.itemContent.v) : null;
        expect(item?.source.kind).toBe('declarative');
        expect(item?.source.kind === 'declarative'
            ? readSessionSurfaceNoteTextV1(item.source.document)
            : null).toBe('Body with final keystroke');
    });

    it.each(['title', 'body'] as const)('leaves the composer shortcut alone and saves from the note %s', async (field) => {
        const dom = new JSDOM('<textarea id="composer"></textarea><input id="title"><div id="body"><textarea></textarea></div>');
        vi.stubGlobal('window', dom.window);
        const document: Document = dom.window.document;
        const submitted = vi.fn();
        const savingActions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: null });
            submitted();
            return Response.json({ operation: 'upsert_item', itemId: 'note-1', outcome: 'created', itemRevision: revision1, layoutRevision: revision1 });
        }, undefined, { serverId: 'home-1', sessionId: 'session-1' });
        try {
            const screen = await renderScreen(<SessionBoardNoteEditorCard
                sessionId="session-1" itemId="note-1" expectedItemRevision={null}
                placement={{ tabId: 'overview', tabTitle: 'Overview', width: 'medium' }}
                initialTitle="Release" initialBody="Body" reachable actions={savingActions} onCancel={vi.fn()}
            />, {
                createNodeMock: ({ props }) => props.testID === 'session-board-note-editor-title'
                    ? document.getElementById('title')
                    : props.testID === 'session-board-note-editor-body-field' ? document.getElementById('body') : null,
            });
            const composer = document.getElementById('composer')!;
            const send = vi.fn();
            composer.addEventListener('keydown', send);
            const press = async (target: Element) => {
                await act(async () => {
                    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
                        key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true,
                    }));
                });
            };
            await press(composer);
            expect(send).toHaveBeenCalledOnce();
            expect(submitted).not.toHaveBeenCalled();
            editorHarness.value = 'Updated note';
            await press(document.querySelector(field === 'title' ? '#title' : '#body textarea')!);
            await vi.waitFor(() => expect(submitted).toHaveBeenCalledOnce());
            expect(send).toHaveBeenCalledOnce();
            await screen.unmount();
        } finally {
            standardCleanup();
            dom.window.close();
            vi.unstubAllGlobals();
        }
    });

    it('keeps the draft visible and explains when Save is awaiting approval', async () => {
        const approvalsCreate = vi.fn(async () => ({ artifactId: 'approval-1' }));
        const approvalActions = realBoardActions(async (_path, init) => {
            if (init?.method !== 'PUT') return Response.json({ record: null });
            throw new Error('Approval must precede the Board mutation');
        }, approvalsCreate, { serverId: 'home-1', sessionId: 'session-1' });
        const screen = await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={null}
                placement={{ tabId: 'overview', tabTitle: 'Overview', width: 'medium' }}
                initialTitle="Release"
                initialBody="Body"
                reachable
                actions={approvalActions}
                requestApprovalContinuation={vi.fn()}
                onCancel={vi.fn()}
            />,
        );

        await act(async () => {
            screen.findByTestId('session-board-note-editor-title')?.props.onChangeText('Release plan');
            screen.findByTestId('session-board-note-editor-save')?.props.onPress();
            await Promise.resolve();
            await Promise.resolve();
        });

        await vi.waitFor(async () => {
            await act(async () => {});
            expect(approvalsCreate).toHaveBeenCalledOnce();
            expect(screen.findHostByTestId('session-board-note-editor-notice')).not.toBeNull();
            expect(screen.findByTestId('session-board-note-editor-save')?.props.disabled).toBe(true);
        });
        expect(approvalsCreate).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-board-note-editor-title')?.props.value).toBe('Release plan');
        expect(screen.findHostByTestId('session-board-note-editor-notice')?.props.children)
            .toBe(resolveSessionBoardFailurePresentation('approval_required').message);
        expect(resolveSessionBoardFailurePresentation('approval_required').kind).toBe('approvalRequired');
        expect(screen.findByTestId('session-board-note-editor-cancel')?.props.disabled).not.toBe(true);
        expect(screen.findByTestId('session-board-note-editor-save')?.props.disabled).toBe(true);
    });

    it('shows the renamed note beside the draft once the conflict refresh settles', async () => {
        const requestRecoveryRefresh = vi.fn();
        const latestItem = SessionSurfaceItemV1Schema.parse({
            v: 1, title: 'Release checklist', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
            source: { kind: 'declarative', document: createSessionSurfaceNoteDocumentV1('Body') },
        });
        const renderEditor = (refreshed: boolean) => (
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={revision1}
                initialTitle="Release"
                initialBody="Body"
                latestRevision={refreshed ? revision2 : null}
                latestBody={refreshed ? 'Body' : null}
                recoveryObservation={{ state: 'settled', revision: refreshed ? revision2 : null, item: refreshed ? latestItem : null }}
                reachable
                actions={realBoardActions(async (path, init) => {
                    if (init?.method === 'PUT') throw new Error('Stale editor must not write');
                    // Visual admission also reads the layout at its exact address.
                    if (new URL(path, 'https://home-1.test').searchParams.get('kind') === 'layout.v1') return Response.json({ record: null });
                    return Response.json({ record: {
                        id: 'note-row',
                        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'note-1' },
                        content: { t: 'plain', v: latestItem },
                        revision: revision2,
                        createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z',
                    } });
                }, undefined, { serverId: 'home-1', sessionId: 'session-1' })}
                requestRecoveryRefresh={requestRecoveryRefresh}
                onCancel={vi.fn()}
            />
        );
        const screen = await renderScreen(renderEditor(false));
        editorHarness.value = 'Local draft body';

        await act(async () => {
            screen.findByTestId('session-board-note-editor-save')?.props.onPress();
            await Promise.resolve();
            await Promise.resolve();
        });

        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findHostByTestId('session-board-note-editor-notice')?.props.children)
                .toBe(resolveSessionBoardFailurePresentation('session_board_revision_conflict').message);
            expect(requestRecoveryRefresh).toHaveBeenCalledOnce();
        });
        expect(screen.findByTestId('session-board-note-editor-save')?.props.disabled).toBe(true);
        expect(screen.findByTestId('session-board-note-editor-review')).toBeNull();

        await screen.update(renderEditor(true));
        expect(screen.findByTestId('session-board-note-editor-title')?.props.value).toBe('Release');
        expect(screen.getTextContent()).toContain('Release checklist');
        expect(screen.findByTestId('session-board-note-editor-save')?.props.disabled).toBe(false);
    });

    it('routes Escape from an editable body through the same unsaved guard', async () => {
        const onCancel = vi.fn();
        await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={null}
                initialTitle=""
                initialBody=""
                reachable
                actions={actions}
                onCancel={onCancel}
            />,
        );
        editorHarness.value = 'unsaved body';

        await act(async () => {
            expect(dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'textarea' } })).toBe(true);
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(editorHarness.flushPendingChange).toHaveBeenCalledOnce();
        expect(onCancel).toHaveBeenCalledOnce();
    });

    it('continues the exact blocked navigation after discarding an unsaved note', async () => {
        const onCancel = vi.fn();
        const screen = await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={null}
                initialTitle="Draft"
                initialBody=""
                reachable
                actions={actions}
                onCancel={onCancel}
                guardNavigation
            />,
        );

        await act(async () => {
            screen.findByTestId('session-board-note-editor-title')?.props.onChangeText('Changed');
        });
        expect(navigationHarness.enabled).toBe(true);

        const action = { type: 'GO_BACK', source: 'board-details' };
        await act(async () => {
            navigationHarness.onPreventRemove?.({ data: { action } });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(onCancel).toHaveBeenCalledOnce();
        expect(navigationHarness.dispatch).toHaveBeenCalledWith(action);
    });

    it('flushes a final debounced body edit before deciding whether navigation may remove the editor', async () => {
        const onCancel = vi.fn();
        await renderScreen(
            <SessionBoardNoteEditorCard
                sessionId="session-1"
                itemId="note-1"
                expectedItemRevision={null}
                initialTitle=""
                initialBody=""
                reachable
                actions={actions}
                onCancel={onCancel}
                guardNavigation
            />,
        );

        // The embedded editor has the person's final keystroke, but its debounced
        // onChange has not published it into the React draft yet.
        editorHarness.value = 'final character';
        const action = { type: 'GO_BACK', source: 'board-details' };
        await act(async () => {
            navigationHarness.onPreventRemove?.({ data: { action } });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(editorHarness.flushPendingChange).toHaveBeenCalledOnce();
        expect(alertRequested).toHaveBeenCalledOnce();
        expect(onCancel).toHaveBeenCalledOnce();
        expect(navigationHarness.dispatch).toHaveBeenCalledWith(action);
    });
});
