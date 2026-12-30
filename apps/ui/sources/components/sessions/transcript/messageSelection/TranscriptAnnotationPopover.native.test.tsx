import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';

import { TranscriptAnnotationPopover } from './TranscriptAnnotationPopover';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native-safe-area-context', async () => {
    const { createSafeAreaContextMock } = await import('@/dev/testkit/mocks/safeAreaContext');
    return createSafeAreaContextMock();
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('NativeKeyboardAvoidingView', props, props.children),
}));

afterEach(standardCleanup);

async function openNote() {
    const cancel = vi.fn();
    const screen = await renderScreen(<ModalProvider />);
    await screen.update(<ModalProvider>
        <TranscriptAnnotationPopover quote="A selected passage" onSave={async () => true} onCancel={cancel} />
    </ModalProvider>);
    const input = () => screen.findAllHostsByTestId('transcript-annotation-editor-note')[0]!;
    return { screen, cancel, input };
}

it('keeps a typed annotation on an outside tap and dismisses a whitespace-only draft', async () => {
    const { screen, cancel, input } = await openNote();

    await act(async () => input().props.onChangeText('Half-written thought'));
    await screen.pressByTestIdAsync('modal-scrim-target');
    expect(cancel).not.toHaveBeenCalled();
    expect(input().props.value).toBe('Half-written thought');

    await act(async () => input().props.onChangeText('   '));
    await screen.pressByTestIdAsync('modal-scrim-target');
    expect(cancel).toHaveBeenCalledOnce();
});

it('discards a typed annotation from the Cancel button', async () => {
    const { screen, cancel, input } = await openNote();

    await act(async () => input().props.onChangeText('Discard this thought'));
    await screen.pressByTestIdAsync('transcript-annotation-editor-cancel');
    expect(cancel).toHaveBeenCalledOnce();
});
