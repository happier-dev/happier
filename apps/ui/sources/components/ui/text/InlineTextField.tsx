import * as React from 'react';
import { Platform, View, type TextInput as NativeTextInput, type StyleProp, type TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Text, TextInput } from './Text';

export type InlineTextEditor = Readonly<{
    value: string;
    placeholder: string;
    accessibilityLabel: string;
    accessibilityHint?: string;
    onChangeText: (next: string) => void;
    onCommit?: (value: string) => void;
    onFocus?: () => void;
    editable?: boolean;
    /** The field a new document starts in. */
    autoFocus?: boolean;
    controlRef?: React.RefObject<NativeTextInput | null>;
    testID?: string;
}>;

/** Caret-only editing shared by entity titles, descriptions and authored block names. */
export function InlineTextField(props: Readonly<{
    editor: InlineTextEditor;
    multiline?: boolean;
    style: StyleProp<TextStyle>;
    /** `ink`: the placeholder is the title a reader sees until one is typed (an unnamed block's kind). */
    placeholderTone?: 'quiet' | 'ink';
    /**
     * At rest (not being edited) the text stops at this many lines with an ellipsis, like the read-only title it
     * stands for; the field under it still holds the whole value, so a click places the caret and readers hear
     * all of it, and focusing it shows everything.
     */
    restingLines?: number;
    /** For a bar that holds one title line: at rest it ends with an ellipsis, and while edited its words move under the caret instead of wrapping. */
    oneLine?: boolean;
}>) {
    const { theme } = useUnistyles();
    const { editor } = props;
    const inputRef = React.useRef<NativeTextInput | null>(null);
    const setInputRef = React.useCallback((input: NativeTextInput | null) => {
        inputRef.current = input;
        if (editor.controlRef) editor.controlRef.current = input;
    }, [editor.controlRef]);
    const valueAtFocusRef = React.useRef(editor.value);
    const latestRef = React.useRef(editor);
    latestRef.current = editor;
    // A canonical writer may trim values; keep spaces and IME text while the person is typing.
    const [focused, setFocused] = React.useState(false);
    const [editingValue, setEditingValue] = React.useState(editor.value);
    // A change that doesn't answer typing was made elsewhere (another device, Undo). Show it, so the next key
    // doesn't write the old text over it.
    const typedRef = React.useRef<string | null>(null);
    React.useLayoutEffect(() => {
        if (typedRef.current === null) {
            valueAtFocusRef.current = editor.value;
            setEditingValue(editor.value);
        }
        typedRef.current = null;
    }, [editor.value]);
    const singleLine = props.multiline !== true;
    const [contentHeight, setContentHeight] = React.useState<number | null>(null);
    const measuredWidthRef = React.useRef<number | null>(null);
    const handleLayout = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
        const width = event.nativeEvent.layout.width;
        if (width <= 0 || measuredWidthRef.current === width) return;
        const initialLayout = measuredWidthRef.current === null;
        measuredWidthRef.current = width;
        // RNW already measures the initial text through onContentSizeChange.
        // Only a later width change needs our wrapping correction; measuring
        // every newly mounted title again serializes layout across the page.
        if (initialLayout) return;
        // RNW reports content-size changes for text edits, not reflow when a
        // docked pane closes. Measure the same textarea at its new width.
        const input = inputRef.current as unknown as { style?: { height: string }; scrollHeight?: number } | null;
        if (!input?.style || typeof input.scrollHeight !== 'number') return;
        const previousHeight = input.style.height;
        input.style.height = 'auto';
        const height = input.scrollHeight;
        input.style.height = previousHeight;
        if (Number.isFinite(height) && height > 0) setContentHeight(Math.ceil(height));
    }, []);
    const handleContentSizeChange = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ contentSize?: Readonly<{ height?: number }> }> }>) => {
        const height = event.nativeEvent.contentSize?.height;
        if (typeof height === 'number' && Number.isFinite(height) && height > 0) setContentHeight(Math.ceil(height));
    }, []);
    const handleKeyPress = React.useCallback((event: Readonly<{
        nativeEvent: Readonly<{ key?: string; shiftKey?: boolean; isComposing?: boolean }>;
        preventDefault?: () => void;
    }>) => {
        if (event.nativeEvent.isComposing === true) return;
        const key = event.nativeEvent.key;
        if (key === 'Escape') {
            event.preventDefault?.();
            const restored = valueAtFocusRef.current;
            // Web blur can run before React applies the restored draft.
            typedRef.current = restored;
            setEditingValue(restored);
            latestRef.current.onChangeText(restored);
            inputRef.current?.blur?.();
            return;
        }
        if (singleLine && key === 'Enter' && event.nativeEvent.shiftKey !== true) {
            event.preventDefault?.();
            inputRef.current?.blur?.();
        }
    }, [singleLine]);
    const restingLines = props.oneLine ? 1 : props.restingLines;
    const value = focused ? editingValue : editor.value;
    // A placeholder that is the title a reader sees rests like one, so a narrow row ends it with an ellipsis.
    const restingText = value.length > 0 ? value : props.placeholderTone === 'ink' ? editor.placeholder : '';
    const resting = restingLines !== undefined && !focused && restingText.length > 0;
    // A field of one line keeps the clamped words' place while it is edited, so the bar doesn't move around it.
    const editingInPlace = props.oneLine === true && focused && value.length > 0;
    const field = (
        <TextInput
            ref={setInputRef}
            testID={editor.testID}
            accessibilityLabel={editor.accessibilityLabel}
            accessibilityHint={editor.accessibilityHint}
            value={value}
            placeholder={editor.placeholder}
            placeholderTextColor={props.placeholderTone === 'ink' ? theme.colors.text.primary : theme.colors.text.tertiary}
            editable={editor.editable !== false}
            autoFocus={editor.autoFocus}
            multiline={props.oneLine !== true}
            {...(Platform.OS === 'web' && !props.oneLine ? { numberOfLines: 1, onContentSizeChange: handleContentSizeChange, onLayout: handleLayout } : {})}
            submitBehavior={singleLine ? 'blurAndSubmit' : 'newline'}
            onKeyPress={handleKeyPress as never}
            onFocus={() => {
                typedRef.current = null;
                valueAtFocusRef.current = latestRef.current.value;
                setEditingValue(latestRef.current.value);
                setFocused(true);
                latestRef.current.onFocus?.();
            }}
            onBlur={() => { setFocused(false); latestRef.current.onCommit?.(typedRef.current ?? editingValue); }}
            onChangeText={(next) => {
                const value = singleLine ? next.replace(/[\r\n]+/g, ' ') : next;
                typedRef.current = value;
                setEditingValue(value);
                latestRef.current.onChangeText(value);
            }}
            scrollEnabled={false}
            style={[props.style, restingLines === 1 ? NO_SCROLLBAR_STYLE : null, contentHeight === null ? null : { height: contentHeight }, resting ? RESTING_FIELD_STYLE : editingInPlace ? EDITING_FIELD_STYLE : null]}
        />
    );
    if (restingLines === undefined) return field;
    // Keep the input's parent and child slot stable through focus and empty-value transitions.
    return (
        <View style={RESTING_FRAME_STYLE}>
            {resting || editingInPlace ? <Text
                testID={editor.testID ? `${editor.testID}-resting` : undefined}
                numberOfLines={restingLines}
                aria-hidden
                importantForAccessibility="no-hide-descendants"
                style={editingInPlace ? [props.style, INVISIBLE_STYLE] : props.style}
            >
                {resting ? restingText : value}
            </Text> : null}
            {field}
        </View>
    );
}

/** A one-line name grows while it is edited, so a browser never draws scroll arrows in it. */
const NO_SCROLLBAR_STYLE = Platform.OS === 'web' ? { overflow: 'hidden' } as const : null;
/** Beside other parts of a row the clamped words give way, as the read-only title does. */
const RESTING_FRAME_STYLE = { position: 'relative', flexShrink: 1, minWidth: 0 } as const;
const IN_PLACE_FIELD_STYLE = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, height: '100%' } as const;
/** The caret after the last letter needs room past the words the field covers. */
const EDITING_FIELD_STYLE = { ...IN_PLACE_FIELD_STYLE, right: -2 } as const;
const INVISIBLE_STYLE = { opacity: 0 } as const;
/** The field lies over the clamped words, invisible, so pressing them edits the title where it was pressed. */
const RESTING_FIELD_STYLE = {
    ...IN_PLACE_FIELD_STYLE,
    // UIKit excludes zero-alpha views from hit-testing and accessibility; hide only the native glyphs.
    ...(Platform.OS === 'web' ? { opacity: 0 } : { color: 'transparent' }),
} as const;
