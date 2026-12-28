import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { CodeEditorHandle, CodeEditorProps } from '@/components/ui/code/editor/codeEditorTypes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

import { CrewInstructionsField } from './CrewInstructionsField';

const keyboard = vi.hoisted(() => ({ hidden: new Set<() => void>() }));
// The device keyboard and the text editor inside its web view are the platform.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }, {
    Keyboard: { dismiss: () => {}, isVisible: () => false, addListener: (name: string, listener: () => void) => {
        if (name === 'keyboardDidHide') keyboard.hidden.add(listener);
        return { remove: () => { keyboard.hidden.delete(listener); } };
    } },
}));
vi.mock('@/components/ui/code/editor/CodeEditor', () => ({
    CodeEditor: React.forwardRef<CodeEditorHandle, CodeEditorProps>(function SourceEditor(props, ref) {
        React.useImperativeHandle(ref, () => ({ flushPendingChange: async () => {}, getValue: () => props.value }) as never, [props.value]);
        return React.createElement('SourceEditor', props);
    }),
}));

afterEach(standardCleanup);

it('saves a phone\u2019s typed instructions once, when its keyboard goes away', async () => {
    storage.setState(state => ({ settings: { ...state.settings, markdownDefaultEditMode: 'raw' } }));
    const onCommit = vi.fn();
    const view = await renderScreen(<CrewInstructionsField testID="field" label="Instructions" value="Short." editable adds={false} onCommit={onCommit} />);
    const hide = () => act(async () => { for (const listener of [...keyboard.hidden]) listener(); });
    await hide();
    expect(onCommit).not.toHaveBeenCalled();
    await act(async () => { view.findAll(node => String(node.type) === 'SourceEditor')[0]!.props.onChange('Short. Kind.'); });
    expect(onCommit).not.toHaveBeenCalled();
    await hide();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Short. Kind.', 'Short.');
});
