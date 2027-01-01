// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import type { Href } from 'expo-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { clearActiveUnsavedChangesGuard } from './runGuardedNavigation';
import type { UnsavedChangesDecision } from './useUnsavedChangesBeforeRemoveGuard';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));

const { ExpoRoot, Stack, router, useNavigation } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { useUnsavedChangesBeforeRemoveGuard } = await import('./useUnsavedChangesBeforeRemoveGuard');

beforeEach(async () => {
    await loadSyncSingletonForTests();
    clearActiveUnsavedChangesGuard();
    window.history.replaceState(null, '', '/');
});
afterEach(() => standardCleanup());

async function openEditor(input: Readonly<{
    dirty: boolean; interceptWhenClean?: boolean; decisions: readonly UnsavedChangesDecision[]; leaves?: (attempt: number) => boolean;
}>) {
    const decisions = [...input.decisions];
    // A guard that asks again finds no further answer and stays, so a loop ends here.
    const requestDecision = vi.fn(async () => decisions.shift() ?? 'keepEditing');
    const onContinue = vi.fn();
    function Editor() {
        const navigation = useNavigation();
        // Like the real editors: the draft is not cleared, so every render finds it dirty again.
        const isDirtyRef = React.useRef(input.dirty);
        isDirtyRef.current = input.dirty;
        useUnsavedChangesBeforeRemoveGuard({
            isDirty: input.dirty, isDirtyRef, interceptWhenClean: input.interceptWhenClean, requestDecision, tag: 'editor',
            onContinue: action => {
                onContinue();
                const attempt = onContinue.mock.calls.length;
                if (attempt < 4 && (input.leaves?.(attempt) ?? true)) navigation.dispatch(action as never);
            },
        });
        return React.createElement('EditorPage');
    }
    const context = getMockContext({
        _layout: () => <Stack screenOptions={{ headerShown: false }} />,
        index: () => React.createElement('HomePage'),
        list: () => React.createElement('ListPage'),
        editor: Editor,
    });
    const screen = await renderScreen(<ExpoRoot context={context} location={new URL('/', window.location.origin)} />);
    // The stack keeps the pages beneath mounted, so only a mounted or gone editor tells whether it left.
    const mounted = (page: string) => screen.findAllByType(page as never).length === 1;
    await act(async () => { router.push('/list' as Href); });
    await vi.waitFor(() => expect(mounted('ListPage')).toBe(true));
    await act(async () => { router.push('/editor' as Href); });
    await vi.waitFor(() => expect(mounted('EditorPage')).toBe(true));
    return {
        requestDecision, onContinue,
        pages: () => ['HomePage', 'ListPage', 'EditorPage'].filter(mounted),
        back: async () => {
            await act(async () => { router.back(); });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        },
    };
}

it('leaves for the page beneath after one Discard, though the draft stays dirty', async () => {
    const editor = await openEditor({ dirty: true, decisions: ['discard'] });
    await editor.back();
    expect(editor.pages()).toEqual(['HomePage', 'ListPage']);
    expect(editor.requestDecision).toHaveBeenCalledOnce();
    expect(editor.onContinue).toHaveBeenCalledOnce();
});

it('stays on Keep editing and asks again at the next Back', async () => {
    const editor = await openEditor({ dirty: true, decisions: ['keepEditing', 'discard'] });
    await editor.back();
    expect(editor.pages()).toEqual(['HomePage', 'ListPage', 'EditorPage']);
    expect(editor.onContinue).not.toHaveBeenCalled();
    await editor.back();
    expect(editor.requestDecision).toHaveBeenCalledTimes(2);
    expect(editor.onContinue).toHaveBeenCalledOnce();
    expect(editor.pages()).toEqual(['HomePage', 'ListPage']);
});

it('guards a page again that stayed after Discard', async () => {
    const editor = await openEditor({ dirty: true, decisions: ['discard', 'keepEditing'], leaves: attempt => attempt > 1 });
    await editor.back();
    expect(editor.pages()).toEqual(['HomePage', 'ListPage', 'EditorPage']);
    await editor.back();
    expect(editor.requestDecision).toHaveBeenCalledTimes(2);
    expect(editor.pages()).toEqual(['HomePage', 'ListPage', 'EditorPage']);
});

it('leaves a clean page that is always intercepted without a question', async () => {
    const editor = await openEditor({ dirty: false, interceptWhenClean: true, decisions: [] });
    await editor.back();
    expect(editor.requestDecision).not.toHaveBeenCalled();
    expect(editor.onContinue).toHaveBeenCalledOnce();
    expect(editor.pages()).toEqual(['HomePage', 'ListPage']);
});
