import * as React from 'react';
import { View } from 'react-native';

import { formatPolicyDurationInput, parsePolicyDuration } from '@/components/machines/policy/policyDuration';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';

import { workflowEditorStyles } from './workflowEditorStyles';

/**
 * One authored numeric field for Workflow counts, score bounds and time limits.
 *
 * It keeps the exact text being typed and hands the draft the number that text
 * means. Text that is not a numeral becomes the unresolved number (`NaN`) the
 * canonical validator rejects at that field's path, so "1x" or "1.5" never
 * silently turns into 1, "0" never turns into "no limit", and the page-level
 * command reason names the repair. An empty optional field is omission — the
 * precise meaning "no authored value" — and an empty required field is the
 * same unresolved number. No default, minimum or maximum is invented here:
 * the only constraint is the canonical schema's positive safe integer, echoed
 * inline so the repair is visible where it is typed.
 */

/** Empty text is no value; anything else is the number the text means, `NaN` when it is not a numeral. */
export function parseAuthoredNumber(text: string): number | undefined {
    const trimmed = text.trim();
    if (trimmed.length === 0) return undefined;
    return Number(trimmed);
}

function formatAuthoredNumber(value: number | undefined): string {
    return value === undefined || Number.isNaN(value) ? '' : String(value);
}

/** Display predicate for the canonical `int().positive().safe()` constraint; the validator remains the gate. */
export function isAuthoredPositiveInteger(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

function parseAuthoredDuration(text: string): number | undefined {
    if (text.trim().length === 0) return undefined;
    return parsePolicyDuration(text, { unit: 'ms', minimum: 1 }) ?? Number.NaN;
}

export function formatWorkflowTimeLimit(value: number | undefined): string {
    return value !== undefined && isAuthoredPositiveInteger(value)
        ? formatPolicyDurationInput(value)
        : formatAuthoredNumber(value);
}

export function useWorkflowNumberText<T>(value: T, valueMeant: (text: string) => T, formatValue: (value: T) => string) {
    const [text, setText] = React.useState(() => formatValue(value));
    // The draft is the source of truth; the typed text is kept only while it
    // still means the draft's value, so an external change (undo, reopen)
    // replaces it and an in-progress edit is never overwritten mid-keystroke.
    const textRef = React.useRef(text);
    textRef.current = text;
    React.useEffect(() => {
        if (Object.is(valueMeant(textRef.current), value)) return;
        setText(formatValue(value));
    }, [formatValue, value, valueMeant]);
    return [text, setText] as const;
}

export function WorkflowNumberField(props: Readonly<{
    label: string;
    value: number | undefined;
    onChange: (value: number | undefined) => void;
    editable?: boolean;
    /** A required field has no "omitted" reading: clearing it leaves an unresolved number. */
    required?: boolean;
    /** Score bounds accept signed decimals. Time limits accept durations stored as exact milliseconds. */
    format?: 'finite' | 'duration';
    /** Shown in the empty optional field, naming what omission means. */
    placeholder?: string;
    /** Words after the field when the label reads as a sentence around it ("Stop after [4] rounds"). */
    suffix?: string;
    /** The field's spoken name when the visible label is only the start of that sentence. */
    accessibilityLabel?: string;
    /**
     * `track`: the host's label track names the field beside it, so the field is the shared bordered field box (its
     * placeholder says what empty means, once; the unit after a set value; its repair beneath it), one control
     * line tall like the selects on that track (WF-ACCEPT-1118B item 1, WF-ACCEPT-1119 item 1).
     */
    presentation?: 'inline' | 'track';
    /** What the number means, for assistive technology (the unit and what empty means). */
    accessibilityHint?: string;
    testID: string;
}>): React.ReactElement {
    const { editable = true, onChange, required, value } = props;
    const duration = props.format === 'duration';
    const formatValue = duration ? formatWorkflowTimeLimit : formatAuthoredNumber;
    // What the draft holds for a given text: a required field has no omitted
    // reading, so its empty text is the unresolved number.
    const valueMeant = React.useCallback((candidate: string): number | undefined => {
        const parsed = duration ? parseAuthoredDuration(candidate) : parseAuthoredNumber(candidate);
        return parsed === undefined && required === true ? Number.NaN : parsed;
    }, [duration, required]);
    const [text, setText] = useWorkflowNumberText(value, valueMeant, formatValue);

    const finite = props.format === 'finite';
    const invalid = !finite && value !== undefined && !isAuthoredPositiveInteger(value);
    const invalidMessage = t(duration ? 'workflows.editor.durationRequired' : 'workflows.editor.wholeNumberRequired');
    const keyboardType = finite || duration ? 'default' : 'number-pad';
    const track = props.presentation === 'track';
    const hint = invalid ? invalidMessage : props.accessibilityHint;
    const changeText = (next: string) => {
        setText(next);
        onChange(valueMeant(next));
    };

    if (track) return (
        <FieldTextInput
            testID={props.testID}
            value={text}
            onChangeText={changeText}
            editable={editable}
            keyboardType={keyboardType}
            accessibilityLabel={props.accessibilityLabel ?? props.label}
            {...(props.accessibilityHint === undefined ? {} : { accessibilityHint: props.accessibilityHint })}
            {...(props.placeholder === undefined ? {} : { placeholder: props.placeholder })}
            {...(invalid ? { error: invalidMessage } : {})}
            {...(props.suffix === undefined ? {} : { trailing: <Text style={workflowEditorStyles.metaText}>{props.suffix}</Text> })}
        />
    );

    return (
        <View>
            <View style={workflowEditorStyles.inlineControl}>
                <Text style={workflowEditorStyles.metaText}>{props.label}</Text>
                <TextInput
                    testID={props.testID}
                    style={[workflowEditorStyles.inlineValue, workflowEditorStyles.numberValue]}
                    value={text}
                    editable={editable}
                    keyboardType={keyboardType}
                    accessibilityLabel={props.accessibilityLabel ?? props.label}
                    // The repair reaches assistive technology on the field itself,
                    // not only as nearby text.
                    {...(hint === undefined ? {} : { accessibilityHint: hint })}
                    // No placeholder: an omitted value already reads beside the field (`-omitted`), so it is said once.
                    onChangeText={changeText}
                />
                {props.suffix !== undefined ? (
                    <Text style={workflowEditorStyles.metaText}>{props.suffix}</Text>
                ) : null}
                {value === undefined && props.placeholder !== undefined ? (
                    <Text testID={`${props.testID}-omitted`} style={workflowEditorStyles.groupSummary}>
                        {props.placeholder}
                    </Text>
                ) : null}
            </View>
            {invalid ? (
                <Text
                    testID={`${props.testID}-error`}
                    accessibilityRole="alert"
                    style={workflowEditorStyles.issueText}
                >
                    {invalidMessage}
                </Text>
            ) : null}
        </View>
    );
}
