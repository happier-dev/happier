/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// RN Web's TextInput stops keydown at the field, and its Pressable stops Enter at the button; only the
// real components show whether a shortcut still reaches the window-level dispatcher.
vi.mock('react-native', async () => vi.importActual('react-native-web'));

const { Pressable, Text } = await import('react-native');
const { TextInput } = await import('@/components/ui/text/Text');
const { KeyboardShortcutProvider, useKeyboardShortcutHandlers } = await import('./KeyboardShortcutProvider');

function Editor(props: Readonly<{ onSave: () => void; onKeyPress?: (event: { preventDefault: () => void; nativeEvent: { key: string } }) => void }>) {
    useKeyboardShortcutHandlers(React.useMemo(() => ({ 'workflow.save': props.onSave }), [props.onSave]));
    const [name, setName] = React.useState('');
    return <TextInput testID="name" accessibilityLabel="Name" value={name} onChangeText={setName} onKeyPress={props.onKeyPress as never} />;
}

async function pressInField(element: React.ReactElement, key: KeyboardEventInit) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<KeyboardShortcutProvider handlers={{}}>{element}</KeyboardShortcutProvider>));
        const field = container.querySelector<HTMLElement>('[data-testid="name"]')!;
        field.focus();
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...key });
        await act(async () => { field.dispatchEvent(event); });
        return event;
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
}

it('runs an editable-allowed command from a text field whose keydown RN Web stops', async () => {
    const save = vi.fn();
    const event = await pressInField(<Editor onSave={save} />, { key: 's', code: 'KeyS', altKey: true });
    expect(save).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
});

it('leaves a key the field handled itself, and ordinary typing, to the field', async () => {
    const save = vi.fn();
    await pressInField(<Editor onSave={save} onKeyPress={(event) => { if (event.nativeEvent.key === 's') event.preventDefault(); }} />,
        { key: 's', code: 'KeyS', altKey: true });
    const typed = await pressInField(<Editor onSave={save} />, { key: 's', code: 'KeyS' });
    expect(save).not.toHaveBeenCalled();
    expect(typed.defaultPrevented).toBe(false);
});

function RunPanel(props: Readonly<{ onRun: () => void }>) {
    useKeyboardShortcutHandlers(React.useMemo(() => ({ 'workflow.run': props.onRun }), [props.onRun]));
    return <Pressable testID="name" role="button" onPress={() => undefined}><Text>Machine</Text></Pressable>;
}

it('runs a Mod+Enter command while a button has focus, and leaves plain Enter to the button', async () => {
    const run = vi.fn();
    const event = await pressInField(<RunPanel onRun={run} />, { key: 'Enter', code: 'Enter', ctrlKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    await pressInField(<RunPanel onRun={run} />, { key: 'Enter', code: 'Enter' });
    expect(run).toHaveBeenCalledTimes(1);
});
