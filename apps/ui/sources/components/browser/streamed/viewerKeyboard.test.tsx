import * as React from 'react';
import { describe, expect, it } from 'vitest';
import { act, renderHook, renderScreen } from '@/dev/testkit';
import type { BrowserEditableTargetV1 } from '@happier-dev/protocol';
import type { TextInput } from 'react-native';

import { useBrowserSoftKeyboard } from './useBrowserSoftKeyboard';
import { useBrowserViewerViewport } from './useBrowserViewerViewport';
import { BrowserSoftKeyboardButton } from './BrowserSoftKeyboardButton';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';

describe('browser viewer geometry and soft keyboard', () => {
    it('publishes the floating keyboard button only while visible and shares its native focus outcome', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://floating-keyboard-controls.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        let keyboard!: ReturnType<typeof useBrowserSoftKeyboard>;
        let nativeFocused = false;
        function Host({ enabled = true }: Readonly<{ enabled?: boolean }>) {
            keyboard = useBrowserSoftKeyboard({ enabled, target: { editable: true, inputMode: 'text', secret: true, multiline: false },
                sendText: () => {}, sendKey: () => {} });
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            return <BrowserSoftKeyboardButton visible={keyboard.available && !keyboard.focused} onPress={keyboard.showKeyboard} testID="floating-keyboard" />;
        }
        const screen = await renderMountedCurrentUiContext(<Host />);
        // OS focus/blur is the boundary; the actual soft-keyboard owner decides availability and state.
        const focusTarget = {
            focus: () => { nativeFocused = true; keyboard.sentinelProps.onFocus?.({} as Parameters<NonNullable<typeof keyboard.sentinelProps.onFocus>>[0]); },
            blur: () => { nativeFocused = false; keyboard.sentinelProps.onBlur?.({} as Parameters<NonNullable<typeof keyboard.sentinelProps.onBlur>>[0]); },
            setNativeProps: () => {},
        };
        keyboard.inputRef(focusTarget as unknown as TextInput);
        const executor = createDefaultActionExecutor();
        const caller = { serverId: server.id, surface: 'agent' as const, authority: 'account_automation' as const };
        async function inventory() {
            const read = await executor.execute('ui.current_context.read', {}, caller);
            if (!read.ok) throw new Error(read.errorCode);
            return CurrentUiContextSnapshotV1Schema.parse(read.result).commands;
        }
        try {
            const commands = await inventory();
            expect(commands.map(row => row.title)).toEqual([t('browserPresence.interaction.showKeyboard')]);
            const address = commands[0]!.id;
            await act(async () => expect(await executor.execute('ui.current_context.command.invoke', { commandId: address }, caller)).toMatchObject({ ok: true, result: { value: null } }));
            expect(nativeFocused).toBe(true);
            expect(await inventory()).toEqual([]);
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: address }, caller)).toMatchObject({ ok: false });
            await act(async () => focusTarget.blur());
            expect((await inventory()).map(row => row.title)).toEqual([t('browserPresence.interaction.showKeyboard')]);
            await screen.pressByTestIdAsync('floating-keyboard-show');
            expect(nativeFocused).toBe(true);
            await screen.update(<Host enabled={false} />);
            expect(await inventory()).toEqual([]);
        } finally {
            await screen.unmount();
            await home.dispose();
        }
    });

    it('offers an explicitly summoned computer keyboard without browser editable metadata', async () => {
        const calls: string[] = [];
        const hook = await renderHook(({ enabled }) => useBrowserSoftKeyboard({ enabled, target: null, manual: true,
            sendText: text => calls.push(text), sendKey: key => calls.push(key) }), { initialProps: { enabled: false } });
        try {
            hook.getCurrent().inputRef({
                focus: () => calls.push('focus'), blur: () => calls.push('blur'), setNativeProps: () => {},
            } as unknown as TextInput);
            await hook.rerender({ enabled: true });
            expect(hook.getCurrent().available).toBe(true);
            expect(calls).not.toContain('focus');
            act(() => hook.getCurrent().showKeyboard());
            expect(calls.at(-1)).toBe('focus');
            act(() => hook.getCurrent().sentinelProps.onChangeText?.('\u200b日本'));
            expect(calls.at(-1)).toBe('日本');
            await hook.rerender({ enabled: false });
            expect(calls.at(-1)).toBe('blur');
        } finally { await hook.unmount(); }
    });
    it('publishes only actual geometry/control changes, independently of frame renders and callback identity', async () => {
        const sent: unknown[] = [];
        const viewport = { width: 390, height: 844, deviceScaleFactor: 3 };
        const hook = await renderHook(({ controlling, size }) => useBrowserViewerViewport({ controlling, viewport: size,
            sendViewport: value => { sent.push(value); } }), { initialProps: { controlling: true, size: viewport } });
        try {
            for (let i = 0; i < 20; i++) await hook.rerender({ controlling: true, size: { ...viewport } });
            expect(sent).toEqual([viewport]);
            await hook.rerender({ controlling: false, size: { ...viewport, width: 1440 } });
            expect(sent).toHaveLength(1);
            await hook.rerender({ controlling: true, size: { ...viewport, height: 400 } });
            expect(sent).toEqual([viewport, { ...viewport, height: 400 }]);
        } finally { await hook.unmount(); }
    });

    it('relays Unicode text and deletion while withholding disabled input', async () => {
        const sent: Array<{ text: string } | { key: string }> = [];
        const target: BrowserEditableTargetV1 = { editable: true, inputMode: 'text', secret: true, multiline: false };
        const hook = await renderHook(({ enabled }) => useBrowserSoftKeyboard({ enabled, target,
            sendText: text => { sent.push({ text }); }, sendKey: key => { sent.push({ key }); } }), { initialProps: { enabled: true } });
        try {
            const keyboard = hook.getCurrent();
            expect(keyboard.sentinelProps).toMatchObject({ secureTextEntry: true, autoCorrect: false, autoComplete: 'off' });
            act(() => {
                keyboard.sentinelProps.onChangeText?.('\u200bHello 👩🏽‍💻');
                keyboard.sentinelProps.onChangeText?.('');
            });
            expect(sent).toEqual([{ text: 'Hello 👩🏽‍💻' }, { key: 'Backspace' }]);
            await hook.rerender({ enabled: false });
            act(() => hook.getCurrent().sentinelProps.onChangeText?.('\u200bignored'));
            expect(sent).toHaveLength(2);
            expect(hook.getCurrent().available).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('withholds web IME candidates and sends the committed value once through the input ref', async () => {
        const sent: string[] = [];
        const host = Object.assign(new EventTarget(), { value: '\u200b', focus() {}, blur() {} });
        const composition = (type: string, data = '') => host.dispatchEvent(Object.assign(new Event(type), { data }));
        function Sentinel() {
            const keyboard = useBrowserSoftKeyboard({ enabled: true, manual: true, target: null,
                sendText: text => sent.push(text), sendKey: key => sent.push(key) });
            return React.createElement('input', { ref: (element: HTMLInputElement | null) => keyboard.inputRef(element as unknown as TextInput | null),
                ...keyboard.sentinelProps, 'data-testid': 'ime-sentinel' });
        }
        const screen = await renderScreen(<Sentinel />, { createNodeMock: () => host });
        try {
            const input = screen.root.findByType('input');
            const change = (value: string) => input.props.onChangeText(value);
            await act(async () => {
                composition('compositionstart');
                change('\u200bに');
            });
            expect(sent).toEqual([]);
            await act(async () => {
                composition('compositionend', '日本');
                change('\u200b日本');
                composition('compositionstart');
                change('\u200b候補');
                composition('compositionend');
            });
            expect(sent).toEqual(['日本']);
            expect(host.value).toBe('\u200b');
        } finally { await screen.unmount(); }
    });

    it('resets a React Native Web host (a DOM input without native props) back to the sentinel', async () => {
        const sent: string[] = [];
        const target: BrowserEditableTargetV1 = { editable: true, inputMode: 'text', secret: false, multiline: false };
        const hook = await renderHook(({ enabled }) => useBrowserSoftKeyboard({ enabled, target,
            sendText: text => { sent.push(text); }, sendKey: () => {} }), { initialProps: { enabled: false } });
        try {
            // The web host is the DOM input itself: focus/blur and a value, no setNativeProps.
            const host = { value: '', focus: () => {}, blur: () => {} };
            hook.getCurrent().inputRef(host as unknown as TextInput);
            await hook.rerender({ enabled: true });
            act(() => { hook.getCurrent().sentinelProps.onChangeText?.('\u200ba'); });
            expect(sent).toEqual(['a']);
            expect(host.value).toBe('\u200b');
        } finally { await hook.unmount(); }
    });

    it('sends the first text and the first Backspace after a browser focused the field at its start', async () => {
        const sent: string[] = [];
        const hook = await renderHook(() => useBrowserSoftKeyboard({ enabled: true, manual: true, target: null,
            sendText: text => sent.push(text), sendKey: key => sent.push(key) }));
        try {
            // A browser edits its own field at the caret: at the start as rendered, at the end once the value changes.
            let value = '\u200b';
            let caret = 0;
            const host = { focus: () => {}, blur: () => {}, get value() { return value; },
                set value(next: string) { if (next !== value) { value = next; caret = next.length; } } };
            const edit = (from: number, text: string) => {
                const next = value.slice(0, from) + text + value.slice(caret);
                if (next === value) return;
                host.value = next;
                hook.getCurrent().sentinelProps.onChangeText?.(next);
            };
            hook.getCurrent().inputRef(host as unknown as TextInput);
            act(() => { hook.getCurrent().showKeyboard(); edit(Math.max(0, caret - 1), ''); });
            act(() => { hook.getCurrent().showKeyboard(); edit(caret, 'Grüße.'); });
            expect(sent).toEqual(['Backspace', 'Grüße.']);
        } finally { await hook.unmount(); }
    });

    it('keeps a native keyboard focused across equivalent metadata snapshots', async () => {
        const calls: string[] = [];
        const target: BrowserEditableTargetV1 = { editable: true, inputMode: 'text', secret: false, multiline: false };
        const hook = await renderHook(({ enabled, target }) => useBrowserSoftKeyboard({ enabled, target,
            sendText: () => {}, sendKey: () => {} }), { initialProps: { enabled: false, target } });
        try {
            // Native TextInput is the system boundary; keyboard behavior remains real.
            hook.getCurrent().inputRef({
                focus: () => { calls.push('focus'); }, blur: () => { calls.push('blur'); }, setNativeProps: () => {},
            } as unknown as TextInput);
            await hook.rerender({ enabled: true, target });
            calls.length = 0;
            for (let i = 0; i < 10; i++) await hook.rerender({ enabled: true, target: { ...target } });
            expect(calls).toEqual([]);
            await hook.rerender({ enabled: false, target });
            expect(calls).toContain('blur');
        } finally { await hook.unmount(); }
    });
});
