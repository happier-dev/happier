import { resolveThemeSurfaceState } from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { useHappierFieldBoxScopeHeight, useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import * as React from 'react';
import {
    HAPPIER_FIELD_TEXT_METRICS,
    HappierFieldTextBox,
    resolveHappierFieldTextInputMetrics,
    useHappierHitArea,
    type HappierFieldTextBoxProps,
} from '@happier-dev/plugin-ui/presentation';
import { Platform, View, type StyleProp, type TextInputProps as RNTextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { FIELD_BOX_METRICS, resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { extractWebAttachmentFilesFromDataTransfer } from '@/utils/files/webAttachmentDataTransfer';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';

/**
 * An inline field action's square (reveal, clear, choose another): a quiet icon button at the field's end, inside the
 * box and smaller than its value line, so the field's text stays its loudest part.
 */
export const FIELD_INLINE_ACTION_SIZE_PX = 18;

export type FieldTextInputProps = Readonly<{
    value: string;
    onChangeText: (text: string) => void;
    /** Names the field for assistive technology (the row title it sits beside). */
    accessibilityLabel: string;
    /** The field's current state for assistive technology ("A token is saved"); an error replaces it. */
    accessibilityHint?: string;
    /** The `nativeID` of a persistent visible label (`FieldItem` `labelNativeID`) that names this field. */
    accessibilityLabelledBy?: string;
    /** The `nativeID` of persistent visible help (a form field's support line) that describes this field. */
    accessibilityDescribedBy?: string;
    placeholder?: string;
    /** The field's refusal, shown under it and announced. */
    error?: string | null;
    /**
     * Marks the field invalid when its refusal is shown once for a group of fields (a filter's
     * clauses) instead of under this field; pair it with an `accessibilityHint` naming the problem.
     */
    invalid?: boolean;
    multiline?: boolean;
    /** A document field can replace its draft with the contents of a dropped text file on web. */
    acceptTextFileDrop?: boolean;
    /** A multiline field's minimum height, in lines (default 3): a JSON document needs more room than a note. */
    minLines?: number;
    /** A multiline field grows with its text so the whole value stays visible (a decision, a title); `document` always does. */
    growWithText?: boolean;
    /** `false` shows a value that can be read, selected and copied but not changed (an export). */
    editable?: boolean;
    /** Commands, identifiers and paths read better in the monospace face. */
    monospace?: boolean;
    /**
     * The placeholder is the value an empty field stands for (the address a Home answers at, a default
     * path), not prose: a `monospace` field then sets it in the value's face too.
     */
    placeholderIsValue?: boolean;
    autoCapitalize?: RNTextInputProps['autoCapitalize'];
    autoFocus?: boolean;
    /** Selects the whole value on focus, so typing replaces a suggested value (a rename). */
    selectTextOnFocus?: boolean;
    /** Masks the value as it is typed (secrets); the value is never echoed back. */
    secureTextEntry?: boolean;
    /** A secure one-time input suppresses native copy/cut actions. */
    contextMenuHidden?: boolean;
    keyboardType?: RNTextInputProps['keyboardType'];
    inputMode?: RNTextInputProps['inputMode'];
    /** Password-manager and autofill association (an email that is also the sign-in username). */
    autoComplete?: RNTextInputProps['autoComplete'];
    textContentType?: RNTextInputProps['textContentType'];
    returnKeyType?: RNTextInputProps['returnKeyType'];
    onSubmitEditing?: () => void;
    /** Raw key presses (web carries Escape here): an in-place field cancels on Escape. */
    onKeyPress?: RNTextInputProps['onKeyPress'];
    /** Fires when focus leaves the field: fields that commit a draft (numbers, prompts) save here. */
    onBlur?: () => void;
    maxLength?: number;
    /** Test id of the input; its error is `<testID>.error`. */
    testID?: string;
    style?: StyleProp<ViewStyle>;
    /** Inline field actions (paste, reveal, clear), kept inside the shared field box at `FIELD_INLINE_ACTION_SIZE_PX`. */
    trailing?: React.ReactNode;
    /** Where the typed text sits in the field (a count against its unit sits right). */
    textAlign?: 'left' | 'center' | 'right';
    /** A fixed adornment the value continues (the `/` of a shortcut), drawn in the field box before the text. */
    leading?: React.ReactNode;
    /**
     * `document`: long prose edited in place (a role's instructions) as a soft filled card at reading
     * size that grows with its text. Default `field`: the bordered box of a row's control.
     */
    presentation?: 'field' | 'document';
}>;

/**
 * A configuration page's text field: the bordered field box a page select also uses, placed as a
 * row's control (`Item` `rightElement`, `accessoryLayout="adaptive"`), with its error beneath it.
 */
export const FieldTextInput = React.memo(React.forwardRef<React.ElementRef<typeof TextInput>, FieldTextInputProps>(
    function FieldTextInput(props, ref) {
        const host = React.useRef<React.ElementRef<typeof TextInput> | null>(null);
        const [dropFailed, setDropFailed] = React.useState(false);
        const attach = React.useCallback((node: React.ElementRef<typeof TextInput> | null) => {
            host.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
        }, [ref]);
        React.useEffect(() => {
            if (Platform.OS !== 'web' || !props.acceptTextFileDrop) return;
            // RNW's host ref is a DOM input; native never enters this adapter.
            const input = host.current as unknown as HTMLElement | null;
            if (!input?.addEventListener) return;
            let current = true;
            const drag = (event: DragEvent) => { event.preventDefault(); };
            const drop = (event: DragEvent) => {
                event.preventDefault();
                if (props.editable === false) return;
                const file = extractWebAttachmentFilesFromDataTransfer(event.dataTransfer)[0];
                if (!file) return;
                void file.text().then(text => {
                    if (current) { setDropFailed(false); props.onChangeText(text); }
                }, () => { if (current) setDropFailed(true); });
            };
            input.addEventListener('dragover', drag);
            input.addEventListener('drop', drop);
            return () => {
                current = false;
                input.removeEventListener('dragover', drag);
                input.removeEventListener('drop', drop);
            };
        }, [props.acceptTextFileDrop, props.editable, props.onChangeText]);
        const { theme } = useUnistyles();
        const styles = stylesheet;
        const surfaceState = resolveThemeSurfaceState('input', { disabled: props.editable === false });
        const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
        const textSurfaceStyle = themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'input', part: 'text', state: surfaceState } : undefined);
        const error = props.error || (dropFailed ? t('common.error') : null);
        const invalid = Boolean(error) || props.invalid === true;
        const emptyDrop = props.acceptTextFileDrop && !props.value;
        const presentation = props.presentation ?? 'field';
        // A surface that sets its controls at one height of its own (a signed-out step) draws this box at that height.
        const scopeHeightPx = useHappierFieldBoxScopeHeight();
        const inputMetrics = resolveHappierFieldTextInputMetrics({
            multiline: props.multiline,
            minLines: props.minLines,
            presentation,
            ...(scopeHeightPx === null ? {} : { heightPx: scopeHeightPx }),
        });
        const hitArea = useHappierHitArea({ restingStyle: () => inputMetrics });
        const colors = resolveFieldBoxColors(theme, invalid ? 'invalid' : 'idle', presentation);
        // A document grows with its text instead of scrolling inside a fixed box.
        const grows = (presentation === 'document' || props.growWithText === true) && props.multiline === true;
        // The web reports the taller of the text and the box, so a height is only true under the minimum it was measured
        // with. When the minimum changes (Describe's tall field settles to a note) it is dropped and measured again: the
        // handler's new identity makes the input re-measure itself once the box has its new size.
        const minLines = props.minLines;
        const [measured, setMeasured] = React.useState<Readonly<{ height: number; minLines: number | undefined }> | null>(null);
        const handleContentSizeChange = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ contentSize?: Readonly<{ height?: number }> }> }>) => {
            const height = event.nativeEvent.contentSize?.height;
            if (typeof height === 'number' && Number.isFinite(height) && height > 0) setMeasured({ height: Math.ceil(height), minLines });
        }, [minLines]);
        const contentHeight = measured !== null && measured.minLines === minLines ? measured.height : null;
        return (
            <HappierFieldTextBox
                themeSurface={{ surface: 'input', part: 'root', state: surfaceState }}
                presentation={presentation}
                multiline={props.multiline}
                acceptsDrop={emptyDrop}
                colors={colors}
                leading={props.leading}
                trailing={props.trailing}
                // App callers pass React Native layout styles; the shared box keeps its anatomy under them.
                style={props.style as HappierFieldTextBoxProps['style']}
                error={error ? (
                    <Text
                        testID={props.testID ? `${props.testID}.error` : undefined}
                        accessibilityRole="alert"
                        accessibilityLiveRegion="polite"
                        style={styles.error}
                    >
                        {error}
                    </Text>
                ) : undefined}
            >
                <TextInput
                    {...{ dataSet: themeSurfaceDataSet('input', 'text', surfaceState) }}
                    ref={attach}
                    testID={props.testID}
                    value={props.value}
                    onChangeText={props.onChangeText}
                    placeholder={emptyDrop ? undefined : props.placeholder}
                    placeholderTextColor={theme.colors.input.placeholder}
                    accessibilityLabel={props.accessibilityLabel}
                    accessibilityHint={error ?? props.accessibilityHint ?? (emptyDrop ? props.placeholder : undefined)}
                    accessibilityLabelledBy={props.accessibilityLabelledBy}
                    aria-describedby={props.accessibilityDescribedBy}
                    aria-invalid={invalid}
                    autoCapitalize={props.autoCapitalize ?? 'none'}
                    autoCorrect={false}
                    autoFocus={props.autoFocus}
                    selectTextOnFocus={props.selectTextOnFocus}
                    secureTextEntry={props.secureTextEntry}
                    contextMenuHidden={props.contextMenuHidden}
                    keyboardType={props.keyboardType}
                    inputMode={props.inputMode}
                    autoComplete={props.autoComplete}
                    textContentType={props.textContentType}
                    returnKeyType={props.returnKeyType}
                    onSubmitEditing={props.onSubmitEditing}
                    onKeyPress={props.onKeyPress}
                    onBlur={props.onBlur}
                    maxLength={props.maxLength}
                    // A multiline field keeps the platform default: Return inserts a newline and
                    // keeps focus. Only a single-line field leaves on Return unless it submits.
                    blurOnSubmit={props.multiline ? undefined : !props.onSubmitEditing}
                    multiline={props.multiline}
                    editable={props.editable}
                    {...(Platform.OS === 'web' ? {} : { hitSlop: hitArea.hitSlop, onLayout: hitArea.onLayout })}
                    {...(grows ? { onContentSizeChange: handleContentSizeChange, scrollEnabled: false } : {})}
                    style={[
                        styles.input,
                        // The input's text box inside the field box is the shared owner's.
                        inputMetrics,
                        // The mono face is for what is typed (a path, a command); an empty field's placeholder is
                        // prose ("Whole repository") on an ordinary configuration field, unless it is the value
                        // the empty field stands for.
                        props.monospace && (props.value || props.placeholderIsValue) ? styles.inputMono : null,
                        // A one-line field too narrow for its placeholder ends it with an ellipsis, never a clipped word.
                        Platform.OS === 'web' && !props.multiline ? WEB_ONE_LINE_OVERFLOW : null,
                        grows && contentHeight !== null ? { height: Math.max(contentHeight, 0) } : null,
                        props.textAlign ? { textAlign: props.textAlign, fontVariant: ['tabular-nums'] } : null,
                        // A right-aligned value keeps a word space before its trailing unit.
                        props.textAlign === 'right' && props.trailing ? { paddingRight: theme.space.s4 } : null,
                        { color: colors.valueColor },
                        textSurfaceStyle,
                    ]}
                />
                {emptyDrop ? <View pointerEvents="none" style={styles.dropPlaceholder} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <Icon name="paperclip" size={14} color={theme.colors.text.secondary} />
                    <Text variant="body" style={{ color: theme.colors.text.secondary }}>{props.placeholder}</Text>
                </View> : null}
            </HappierFieldTextBox>
        );
    },
));

/** RN-web passes `textOverflow` to the DOM input; React Native's TextStyle has no such field. */
const WEB_ONE_LINE_OVERFLOW: Pick<TextStyle, 'color'> & Readonly<{ textOverflow: 'ellipsis' }> = { textOverflow: 'ellipsis' };

const stylesheet = StyleSheet.create((theme) => ({
    dropPlaceholder: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center', gap: theme.space.s4 },
    input: {
        ...Typography.default(),
    },
    inputMono: {
        ...Typography.mono(),
        fontSize: FIELD_BOX_METRICS.fontSizePx - 0.5,
    },
    error: {
        ...Typography.default(),
        fontSize: HAPPIER_FIELD_TEXT_METRICS.errorFontSizePx,
        lineHeight: HAPPIER_FIELD_TEXT_METRICS.errorLineHeightPx,
        color: theme.colors.state.danger.textForeground,
    },
}));
