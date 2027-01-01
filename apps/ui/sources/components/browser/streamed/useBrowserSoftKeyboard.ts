import * as React from 'react';
import type { TextInput, TextInputProps } from 'react-native';
import type { BrowserEditableTargetV1 } from '@happier-dev/protocol';

// A real editable host is needed to summon mobile keyboards. The sentinel lets a
// backspace at the start still produce a native text change without reading the page.
const SENTINEL = '\u200b';

function readSentinelText(text: string): string {
    return text.startsWith(SENTINEL) ? text.slice(SENTINEL.length) : text;
}

type SentinelHost = TextInput & Readonly<{ setNativeProps?: (props: Readonly<{ text: string }>) => void }>;

/** Native hosts take the sentinel through native props; React Native Web's host is the DOM input itself. */
function writeSentinel(host: SentinelHost | null): void {
    if (!host) return;
    if (typeof host.setNativeProps === 'function') host.setNativeProps({ text: SENTINEL });
    else if ('value' in host) {
        // A changed value puts the caret behind it. A field focused as rendered has its caret before the sentinel:
        // text would carry it along and Backspace would find nothing. (Email fields refuse setSelectionRange.)
        const input = host as unknown as { value: string };
        input.value = '';
        input.value = SENTINEL;
    }
}

/** Behavior for the UI lane's hidden TextInput; all text uses the existing viewer input relay. */
export function useBrowserSoftKeyboard(input: Readonly<{
    enabled: boolean;
    target: BrowserEditableTargetV1 | null;
    /** Computer viewers summon the keyboard explicitly, without browser editable metadata. */
    manual?: boolean;
    sendText(text: string): void;
    sendKey(key: string): void;
}>) {
    const hostRef = React.useRef<TextInput>(null);
    const composing = React.useRef(false);
    const justCommitted = React.useRef<string | null>(null);
    const [focused, setFocused] = React.useState(false);
    const available = input.enabled && (input.manual === true || input.target?.editable === true && input.target.inputMode !== 'none');
    const availableRef = React.useRef(available);
    availableRef.current = available;
    const callbacks = React.useRef(input);
    callbacks.current = input;

    const reset = React.useCallback(() => {
        composing.current = false;
        justCommitted.current = null;
        writeSentinel(hostRef.current);
    }, []);
    const showKeyboard = React.useCallback(() => {
        if (!availableRef.current) return;
        writeSentinel(hostRef.current);
        hostRef.current?.focus();
    }, []);
    const hideKeyboard = React.useCallback(() => { hostRef.current?.blur(); reset(); }, [reset]);

    React.useEffect(() => {
        if (!available) hideKeyboard();
        else if (!input.manual) showKeyboard();
        return hideKeyboard;
    }, [available, input.manual, input.target?.editable && input.target.inputMode, input.target?.editable && input.target.multiline,
        input.target?.editable && input.target.secret, hideKeyboard, showKeyboard]);

    const onChangeText = React.useCallback((text: string) => {
        if (!availableRef.current) { reset(); return; }
        if (composing.current) return;
        const committed = readSentinelText(text);
        const previousCommit = justCommitted.current;
        if (previousCommit !== null && (committed === previousCommit || text === SENTINEL)) { reset(); return; }
        if (!text) callbacks.current.sendKey('Backspace');
        else if (committed) callbacks.current.sendText(committed);
        reset();
    }, [reset]);

    const beginComposition = React.useCallback(() => {
        composing.current = true;
        justCommitted.current = null;
    }, []);
    const endComposition = React.useCallback((event: Event) => {
        if (!composing.current) return;
        const committed = readSentinelText((event as CompositionEvent).data);
        reset();
        if (availableRef.current && committed) {
            callbacks.current.sendText(committed);
            justCommitted.current = committed;
        }
    }, [reset]);
    const inputRef = React.useCallback((host: TextInput | null) => {
        // React Native Web exposes the DOM input. Subscribe at the host because
        // TextInput does not forward composition props.
        const previous = hostRef.current;
        if (previous && 'removeEventListener' in previous) {
            const input = previous as unknown as EventTarget;
            input.removeEventListener('compositionstart', beginComposition);
            input.removeEventListener('compositionend', endComposition);
        }
        reset();
        hostRef.current = host;
        if (host && 'addEventListener' in host) {
            const input = host as unknown as EventTarget;
            input.addEventListener('compositionstart', beginComposition);
            input.addEventListener('compositionend', endComposition);
        }
    }, [beginComposition, endComposition, reset]);

    const target = input.target?.editable ? input.target : null;
    const sentinelProps: TextInputProps = {
        defaultValue: SENTINEL,
        editable: available,
        inputMode: target?.inputMode ?? 'text',
        multiline: target?.multiline ?? false,
        secureTextEntry: target?.secret ?? false,
        autoCorrect: target ? !target.secret : false,
        autoComplete: 'off',
        onChangeText,
        onFocus: () => setFocused(true),
        onBlur: () => { setFocused(false); reset(); },
        onSubmitEditing: () => { if (availableRef.current && !composing.current) callbacks.current.sendKey('Enter'); },
    };
    return { inputRef, sentinelProps, available, focused, showKeyboard, hideKeyboard };
}
