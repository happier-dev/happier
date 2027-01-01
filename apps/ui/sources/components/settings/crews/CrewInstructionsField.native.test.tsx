import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import type { AlertButton } from '@/modal/types';
import { storage } from '@/sync/domains/state/storage';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { CrewEditor } from './CrewEditor';
import type { CrewEditorActions } from './crewEditorActions';

type BridgeProps = Readonly<{ onMessage: (event: { nativeEvent: { data: string } }) => void }>;
const bridge = vi.hoisted(() => ({ document: '' }));
const departureAlert = vi.hoisted(() => ({ buttons: [] as AlertButton[] }));
const keyboard = vi.hoisted(() => ({ hideListeners: new Set<() => void>() }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }, {
    Keyboard: {
        addListener(event: string, listener: () => void) {
            if (event === 'keyboardDidHide') keyboard.hideListeners.add(listener);
            return { remove: () => keyboard.hideListeners.delete(listener) };
        },
        dismiss: () => {},
    },
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { alert: (_title, _message, buttons) => { departureAlert.buttons = buttons ?? []; } },
}).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Vitest resolves the extensionless editor to web; select the real CodeMirror bridge as Metro does.
vi.mock('@/components/ui/code/editor/CodeEditor', () => import('@/components/ui/code/editor/CodeEditor.native'));
vi.mock('react-native-webview', () => ({
    WebView: React.forwardRef<{ postMessage: (raw: string) => void }, BridgeProps>(function WebView(props, ref) {
        React.useImperativeHandle(ref, () => ({
            postMessage(raw) {
                const message = JSON.parse(raw);
                if (message.type !== 'requestDoc') return;
                queueMicrotask(() => props.onMessage({ nativeEvent: { data: JSON.stringify({
                    v: 1, type: 'docSnapshot', payload: { requestId: message.payload.requestId, doc: bridge.document },
                }) } }));
            },
        }), [props.onMessage]);
        return React.createElement('WebView', props);
    }),
}));

afterEach(() => {
    standardCleanup();
    departureAlert.buttons = [];
});

const revision = { headerVersion: 1, bodyVersion: 1 };
const final = 'Short. Kind.';
const saved = { ok: true, value: { crewId: 'release', revision: { ...revision, bodyVersion: 2 } } } as const;

async function startEditing(update: CrewEditorActions['update'], mode?: 'default-subagents') {
    storage.setState(state => ({ settings: { ...state.settings, markdownDefaultEditMode: 'rich' } }));
    const crew: CrewArtifactV1 = {
        name: 'Release',
        members: [
            { rowId: 'writer', as: mode ? 'subagent' : 'session', label: 'Writer', job: 'Draft the notes', instructions: 'Short.' },
            { rowId: 'proof', as: 'session', label: 'Proofreader', job: 'Read the notes' },
        ],
    };
    const view = await renderScreen(<CrewEditor mode={mode} api={{ update, get: vi.fn(), create: vi.fn(), remove: vi.fn() }}
        initial={{ crew, saved: { crewId: 'release', revision, access: 'owner' } }}
        roleEntries={[]} rolesStatus="ready" depthLimit={4} onCreated={() => {}} onClose={() => {}} />);
    await view.pressByTestIdAsync('crew.row.writer');
    const page = view.findAllByType('WebView')[0];
    expect(page).toBeDefined();
    const emit = (type: string, payload: unknown) =>
        page.props.onMessage({ nativeEvent: { data: JSON.stringify({ v: 1, type, payload }) } });
    await act(async () => { emit('ready', {}); });
    await act(async () => { emit('docChanged', { doc: 'Short. Ki' }); });

    // The last edit is still in the page when the person leaves the field.
    bridge.document = final;
    expect(update).not.toHaveBeenCalled();
    return view;
}

it('retries a refused save with the last words typed before collapsing the row', async () => {
    const pending = createDeferred<Awaited<ReturnType<CrewEditorActions['update']>>>();
    const update = vi.fn<CrewEditorActions['update']>().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(saved);
    const view = await startEditing(update);
    await view.pressByTestIdAsync('crew.row.writer.close');
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final]);
    expect(view.findByTestId('crew.row.writer.close')).toBeNull();

    await act(async () => {
        pending.resolve({ ok: false, errorCode: 'artifact_update_failed', error: 'Failed to update artifact: 503' });
    });
    await view.pressByTestIdAsync('crew.row.writer.failure.action');
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final, final]);
    expect(view.findByTestId('crew.row.writer.failure.action')).toBeNull();
});

it('opens another row while the save with the last words is pending', async () => {
    const pending = createDeferred<Awaited<ReturnType<CrewEditorActions['update']>>>();
    const update = vi.fn<CrewEditorActions['update']>().mockReturnValueOnce(pending.promise);
    const view = await startEditing(update);
    await view.pressByTestIdAsync('crew.row.proof');
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final]);
    expect(view.findByTestId('crew.row.proof.close')).not.toBeNull();
    await act(async () => { pending.resolve(saved); });
});

it('saves the last words when the phone keyboard hides', async () => {
    const update = vi.fn<CrewEditorActions['update']>().mockResolvedValue(saved);
    await startEditing(update);
    await act(async () => {
        for (const hide of keyboard.hideListeners) hide();
    });
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final]);
});

it('keeps the page and the last words after a refused save on departure', async () => {
    const update = vi.fn<CrewEditorActions['update']>()
        .mockResolvedValueOnce({ ok: false, errorCode: 'artifact_update_failed', error: 'Failed to update artifact: 503' })
        .mockResolvedValueOnce(saved);
    const view = await startEditing(update, 'default-subagents');
    const depart = vi.fn();
    let departure!: true | Promise<boolean>;
    await act(async () => { departure = runGuardedNavigation(depart); });
    const keep = departureAlert.buttons.find(button => button.style === 'cancel');
    expect(keep?.onPress).toBeTypeOf('function');
    await act(async () => {
        keep?.onPress?.();
        expect(await departure).toBe(false);
    });
    expect(depart).not.toHaveBeenCalled();
    expect(view.findByTestId('crew.row.writer.close')).not.toBeNull();
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final]);

    await view.pressByTestIdAsync('crew.row.writer.failure.action');
    await act(async () => { expect(await runGuardedNavigation(depart)).toBe(true); });
    expect(depart).toHaveBeenCalledOnce();
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final, final]);
});

it('lets the person leave after a refused save of the last words', async () => {
    const update = vi.fn<CrewEditorActions['update']>()
        .mockResolvedValueOnce({ ok: false, errorCode: 'artifact_update_failed', error: 'Failed to update artifact: 503' });
    await startEditing(update);
    const depart = vi.fn();
    let departure!: true | Promise<boolean>;
    await act(async () => { departure = runGuardedNavigation(depart); });
    const discard = departureAlert.buttons.find(button => button.style === 'destructive');
    expect(discard?.onPress).toBeTypeOf('function');
    expect(depart).not.toHaveBeenCalled();
    await act(async () => {
        discard?.onPress?.();
        expect(await departure).toBe(true);
    });
    expect(depart).toHaveBeenCalledOnce();
    expect(update.mock.calls.map(([, , body]) => body.members[0]?.instructions)).toEqual([final]);
});
