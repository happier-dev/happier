import * as React from 'react';
import {
    resolveHappierFieldKeyboardType,
    useHappierFieldValueDraft,
    type HappierFieldValueDraftInput,
    type HappierFieldValueKind,
    HappierFieldStepper,
    type HappierFieldStepperBounds,
    HappierFormActions,
} from '@happier-dev/plugin-ui/presentation';
import { View, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { FIELD_BOX_METRICS, resolveFieldBoxColors } from './fieldBox';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item, type ItemProps } from '@/components/ui/lists/Item';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { FieldErrorText, FieldTextInput } from './FieldTextInput';

export type FieldValueKind = HappierFieldValueKind;

export type FieldValueItemProps = Omit<ItemProps, 'rightElement' | 'onPress' | 'showChevron' | 'detail'> & Readonly<{
    /** The saved value, as text. The field follows it whenever it changes. */
    value: string;
    /** A controlled form's acknowledged baseline, when value echoes its unsaved draft. */
    committedValue?: string;
    /** Visible unit beside a numeric draft; it is never included in the stored value. */
    unit?: string;
    stepper?: HappierFieldStepperBounds;
    /**
     * With `stepper`: one compact box holding − value + (a short count beside its label) instead of the
     * value's own field between two buttons. It has no room for a refusal under it.
     */
    compactStepper?: boolean;
    /**
     * Saves the typed value. Called when focus leaves the field or on submit, and only when the draft
     * differs from `value`. Return the text the field should show afterwards (a number moved to its
     * bound, the saved value when the draft was refused); return nothing to keep the draft.
     * Asynchronous saves return their acceptance; `value` supplies the acknowledged saved text.
     */
    onCommit: HappierFieldValueDraftInput['onCommit'];
    /**
     * A value whose save has a consequence worth reading first (where a saved key is used): only Enter or the Save
     * button beneath the row saves it, never leaving the field. Both appear, with the note, while the draft is unsaved.
     */
    saveButton?: Readonly<{ note?: string }>;
    /** Called with each draft as the field keeps it (e.g. to clear a refusal the user is correcting). */
    onDraftChange?: (draft: string) => void;
    /** Lets a related edit include the text still held by this field. */
    readDraftRef?: React.Ref<() => string>;
    /** `integer` and `decimal` keep the draft to digits and return an empty draft to the saved value. */
    kind?: FieldValueKind;
    /** A number that may be negative: the draft keeps one leading minus. */
    signed?: boolean;
    /** A number that may be left empty ("not set"): an empty draft commits instead of returning. */
    allowEmpty?: boolean;
    placeholder?: string;
    /** Test id of the text input (its error is `<fieldTestID>.error`). */
    fieldTestID?: string;
    fieldRef?: React.Ref<React.ComponentRef<typeof FieldTextInput>>;
    /** A bounded value such as a clock time can use the field owner's compact width. */
    fieldStyle?: React.ComponentProps<typeof FieldTextInput>['style'];
    monospace?: boolean;
    /** Masks the draft as it is typed (secrets); pass `value=""` so a saved secret is never echoed. */
    secureTextEntry?: boolean;
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
    /** Controls browser/password-manager autofill for values that must come only from this form. */
    autoComplete?: React.ComponentProps<typeof FieldTextInput>['autoComplete'];
    /** Names the field; defaults to the row title. */
    fieldAccessibilityLabel?: string;
    error?: string | null;
    /** The refusal's other way forward: a button, after a plain sentence saying what it does. Shown only with `error`. */
    errorAction?: Readonly<{ label: string; note: string; onPress: () => void; testID?: string }>;
    /** Focus the field when it appears (a value the user just asked to type). */
    autoFocus?: boolean;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    save: { gap: theme.space.s8 },
    // As a disabled row fades its control.
    off: { opacity: 0.5 },
    saveNote: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));

/** The compact stepper's value: the field's text step, centred, wide enough for a short count. */
const compactValueStyle: TextStyle = {
    ...Typography.default(),
    width: 40,
    padding: 0,
    margin: 0,
    textAlign: 'center',
    fontSize: FIELD_BOX_METRICS.fontSizePx,
    lineHeight: FIELD_BOX_METRICS.lineHeightPx,
    fontVariant: ['tabular-nums'],
};

/**
 * A setting whose value is typed in place: the row's label on the left and a field on the right
 * (beneath it on narrow rows). The draft is local while typing and commits when focus leaves the
 * field or on submit, so a number or name never goes through a modal prompt.
 */
export const FieldValueItem = React.memo(function FieldValueItem(props: FieldValueItemProps) {
    const {
        value,
        committedValue,
        unit,
        stepper,
        compactStepper,
        onCommit,
        saveButton,
        onDraftChange,
        readDraftRef,
        kind = 'text',
        signed = false,
        allowEmpty,
        placeholder,
        fieldTestID,
        fieldRef,
        fieldStyle,
        monospace,
        secureTextEntry,
        autoCapitalize,
        autoComplete,
        fieldAccessibilityLabel,
        error,
        errorAction,
        autoFocus,
        accessoryLayout = 'adaptive',
        ...itemProps
    } = props;
    // The draft, its filtering and the commit rule are the shared owner's (a plugin page field
    // typed in place commits through the same one).
    const [pendingSaves, setPendingSaves] = React.useState(0);
    const saving = pendingSaves > 0;
    const save = (draft: string) => {
        const answer = onCommit(draft);
        if (saveButton && answer instanceof Promise) {
            setPendingSaves(count => count + 1);
            const settled = () => setPendingSaves(count => count - 1);
            void answer.then(settled, settled);
        }
        return answer;
    };
    const field = useHappierFieldValueDraft({ value, committedValue, onCommit: save, onDraftChange, kind, signed, allowEmpty, stepper });
    React.useImperativeHandle(readDraftRef, () => () => field.draft, [field.draft]);
    const unsaved = saveButton !== undefined && field.draft !== (committedValue ?? value);

    const title = typeof itemProps.title === 'string' ? itemProps.title : undefined;
    // The subtitle sits beside the field, so it is attached for a screen reader focused on the field.
    const description = typeof itemProps.subtitle === 'string' ? itemProps.subtitle : undefined;
    const input = (
        <FieldValueInputView field={field} inputTestID={fieldTestID} inputRef={fieldRef} title={title} unit={unit} description={error || (unsaved && saveButton?.note) || description}
            commitOnBlur={!saveButton}
            placeholder={placeholder} kind={kind} signed={signed} monospace={monospace} secureTextEntry={secureTextEntry}
            autoCapitalize={autoCapitalize} autoComplete={autoComplete} accessibilityLabel={fieldAccessibilityLabel}
            disabled={itemProps.disabled === true} invalid={Boolean(error)} autoFocus={autoFocus}
            style={[stepper ? { minWidth: 0, width: FIELD_BOX_METRICS.triggerMinWidthPx } : undefined, fieldStyle]} />
    );
    const compact = stepper !== undefined && compactStepper === true;
    const compactValue = compact ? <CompactCountInput field={field} inputTestID={fieldTestID} inputRef={fieldRef} description={description} placeholder={placeholder}
        accessibilityLabel={fieldAccessibilityLabel ?? (unit ? `${title ?? ''} (${unit})` : title ?? '')} kind={kind} signed={signed} disabled={itemProps.disabled} /> : null;
    return (
        <Item
            {...itemProps}
            showChevron={false}
            // The refusal sits beneath the whole row, so the field keeps its place and the row grows below it.
            bottomElement={error || unsaved ? <View style={stylesheet.save}>
                {error ? <FieldErrorText testID={fieldTestID ? `${fieldTestID}.error` : undefined}>{error}</FieldErrorText> : null}
                {error && errorAction ? <>
                    <Text testID={errorAction.testID ? `${errorAction.testID}.note` : undefined} style={stylesheet.saveNote}>{errorAction.note}</Text>
                    <HappierFormActions>
                        <RoundButton testID={errorAction.testID} size="small" display="secondary" title={errorAction.label} onPress={errorAction.onPress} />
                    </HappierFormActions>
                </> : null}
                {unsaved && saveButton?.note ? <Text style={stylesheet.saveNote}>{saveButton.note}</Text> : null}
                {unsaved ? <HappierFormActions>
                    <RoundButton testID={fieldTestID ? `${fieldTestID}.save` : undefined} size="small" title={t('common.save')}
                        accessibilityLabel={`${t('common.save')}: ${title ?? ''}`} loading={saving} onPress={field.commit} />
                    <RoundButton testID={fieldTestID ? `${fieldTestID}.cancel` : undefined} size="small" display="secondary" title={t('common.cancel')}
                        accessibilityLabel={`${t('common.cancel')}: ${title ?? ''}`} disabled={saving} onPress={field.cancel} />
                </HappierFormActions> : null}
            </View> : undefined}
            bottomElementInset="text"
            // A compact count is a short value: it stays beside its label on a phone too.
            accessoryLayout={compact ? 'inline' : accessoryLayout}
            rightElement={stepper ? <StepperBox field={field} testID={fieldTestID} title={title} compact={compact} disabled={itemProps.disabled}
                invalid={Boolean(error)}>{compactValue ?? input}</StepperBox> : input}
        />
    );
});

/** The compact − count + box on its own, for a row that brings its own words. It saves as the row above does. */
export function FieldCountStepper(props: Readonly<{
    testID: string; title: string; description?: string; value: string; stepper: HappierFieldStepperBounds; disabled?: boolean;
    onCommit: HappierFieldValueDraftInput['onCommit'];
}>) {
    const field = useHappierFieldValueDraft({ value: props.value, onCommit: props.onCommit, kind: 'integer', stepper: props.stepper });
    const box = <StepperBox field={field} testID={props.testID} title={props.title} compact disabled={props.disabled}>
        <CompactCountInput field={field} inputTestID={props.testID} accessibilityLabel={props.title} description={props.description} kind="integer" signed={false} disabled={props.disabled} />
    </StepperBox>;
    return props.disabled ? <View style={stylesheet.off}>{box}</View> : box;
}

function StepperBox(props: Readonly<{
    field: ReturnType<typeof useHappierFieldValueDraft>; testID?: string; title?: string; compact: boolean; disabled?: boolean; invalid?: boolean; children: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const { field, title = '' } = props;
    return <HappierFieldStepper
        testID={props.testID} colors={resolveFieldBoxColors(theme, props.invalid ? 'invalid' : 'idle')}
        focusColor={theme.colors.border.focus}
        decreaseLabel={`${t('common.decrease')}: ${title}`}
        increaseLabel={`${t('common.increase')}: ${title}`}
        compact={props.compact} disabled={props.disabled} canDecrement={field.canDecrement} canIncrement={field.canIncrement}
        onStep={field.stepBy} renderSymbol={(symbol) => <Text style={{ color: theme.colors.text.primary }}>{symbol}</Text>}
    >{props.children}</HappierFieldStepper>;
}

function CompactCountInput(props: Readonly<{
    field: ReturnType<typeof useHappierFieldValueDraft>; inputTestID?: string; inputRef?: FieldValueItemProps['fieldRef']; accessibilityLabel: string; description?: string;
    placeholder?: string; kind: FieldValueKind; signed: boolean; disabled?: boolean;
}>) {
    const { theme } = useUnistyles();
    const { field } = props;
    return <TextInput
        ref={props.inputRef}
        testID={props.inputTestID}
        value={field.draft}
        onChangeText={field.change}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.description}
        keyboardType={resolveHappierFieldKeyboardType(props.kind, props.signed)}
        // A count that follows a default shows it muted, never an empty box between − and + (R2 defaults).
        placeholder={props.placeholder}
        placeholderTextColor={theme.colors.input.placeholder}
        editable={props.disabled !== true}
        onBlur={field.commit}
        onSubmitEditing={field.commit}
        onKeyPress={event => { if (event.nativeEvent.key === 'Escape') field.cancel(); }}
        style={[compactValueStyle, { color: theme.colors.text.primary }]}
    />;
}

type FieldValueInputViewProps = Readonly<{
    inputRef?: FieldValueItemProps['fieldRef'];
    field: ReturnType<typeof useHappierFieldValueDraft>;
    /** `false` leaves saving to Enter and the row's Save button. */
    commitOnBlur?: boolean;
    inputTestID?: string;
    /** The field's label, for its accessible name when no `accessibilityLabel` is given. */
    title?: string;
    unit?: string;
    description?: string;
    placeholder?: string;
    kind: FieldValueKind;
    signed: boolean;
    monospace?: boolean;
    secureTextEntry?: boolean;
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
    autoComplete?: React.ComponentProps<typeof FieldTextInput>['autoComplete'];
    accessibilityLabel?: string;
    disabled: boolean;
    error?: string | null;
    /** The field's refusal is drawn elsewhere (a row's own bottom): the box is only marked invalid. */
    invalid?: boolean;
    autoFocus?: boolean;
    style?: React.ComponentProps<typeof FieldTextInput>['style'];
}>;

/** The bordered value field itself, over a draft from the shared field owner (`useHappierFieldValueDraft`). */
function FieldValueInputView(props: FieldValueInputViewProps) {
    const { theme } = useUnistyles();
    const { field, unit, title, kind } = props;
    return (
        <FieldTextInput
            ref={props.inputRef}
            testID={props.inputTestID}
            value={field.draft}
            onChangeText={field.change}
            accessibilityLabel={props.accessibilityLabel ?? (unit ? `${title ?? ''} (${unit})` : title ?? '')}
            trailing={unit ? <Text style={{ fontSize: FIELD_BOX_METRICS.fontSizePx, color: theme.colors.text.secondary }}>{unit}</Text> : undefined}
            accessibilityHint={props.description}
            placeholder={props.placeholder}
            keyboardType={resolveHappierFieldKeyboardType(kind, props.signed)}
            monospace={props.monospace}
            secureTextEntry={props.secureTextEntry}
            autoCapitalize={props.autoCapitalize}
            autoComplete={props.autoComplete}
            editable={!props.disabled}
            error={props.error}
            invalid={props.invalid}
            autoFocus={props.autoFocus}
            onBlur={props.commitOnBlur === false ? undefined : field.commit}
            onSubmitEditing={field.commit}
            onKeyPress={event => { if (event.nativeEvent.key === 'Escape') field.cancel(); }}
            style={props.style}
            // A number with its unit reads as one phrase ("3 messages"): the digits sit against the unit.
            textAlign={unit && kind !== 'text' ? 'right' : undefined}
        />
    );
}

/**
 * A value field standing on its own, where its label is drawn by the surrounding row (a setting card's option row):
 * the same draft, filtering and commit rule as `FieldValueItem`, without a row of its own.
 */
export function FieldValueInput(props: Readonly<{
    value: string;
    onCommit: HappierFieldValueDraftInput['onCommit'];
    onDraftChange?: (draft: string) => void;
    kind?: FieldValueKind;
    allowEmpty?: boolean;
    placeholder?: string;
    testID?: string;
    /** The input's own test id (the element itself carries `testID`). */
    fieldTestID?: string;
    accessibilityLabel: string;
    accessibilityHint?: string;
    /** Visible unit beside a number; never part of the value. */
    unit?: string;
    /** A bounded value (a percentage) can be narrower than the field box. */
    fieldStyle?: FieldValueItemProps['fieldStyle'];
    error?: string | null;
    /** The refusal is drawn by the surrounding row: the box is only marked invalid. */
    invalid?: boolean;
    disabled?: boolean;
}>) {
    const kind = props.kind ?? 'text';
    const field = useHappierFieldValueDraft({ value: props.value, onCommit: props.onCommit, onDraftChange: props.onDraftChange,
        kind, signed: false, allowEmpty: props.allowEmpty });
    return (
        <FieldValueInputView field={field} inputTestID={props.fieldTestID} kind={kind} signed={false} placeholder={props.placeholder}
            accessibilityLabel={props.accessibilityLabel} description={props.accessibilityHint} unit={props.unit} style={props.fieldStyle}
            disabled={props.disabled === true} error={props.error} invalid={props.invalid} />
    );
}
