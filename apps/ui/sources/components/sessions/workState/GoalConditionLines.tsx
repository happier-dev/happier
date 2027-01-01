import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

const MARK_PX = 16;

export type GoalConditionLineState = Readonly<{
    kind: 'met' | 'notMet' | 'notKnown';
    /** The state in a word or two: "Checked", "Not known yet". */
    label: string;
    /** What was found or what is missing, when there is something to say. */
    detail?: string;
    /** Only a person can say it, and nobody has. */
    needsYou?: boolean;
    /** What it says is being read for the first time. */
    loading?: boolean;
}>;

/**
 * One way to know that it worked: what we look at, what it should be, and what the last look found, on one line
 * where they fit. A Goal and a plan card draw the same line. Pressing the line changes it; pressing what was found
 * opens where the answer comes from.
 */
export function GoalConditionLine(props: Readonly<{
    name: string;
    target?: string;
    state?: GoalConditionLineState;
    /** The person took it out of the Goal: it no longer counts, and still says what it was. */
    leftOut?: boolean;
    onEdit?: () => void;
    onOpen?: () => void;
    /** In the conversation's card: its mark first, then what it is, and what was found below that. */
    card?: boolean;
    /** The agent is at work, so what doesn't hold yet is on its way. */
    working?: boolean;
    testID?: string;
}>) {
    const { state, leftOut } = props;
    // A condition written in one field says its words once.
    const target = props.target === props.name ? undefined : props.target;
    if (props.card) return <GoalConditionCardLine {...props} target={target} />;
    const named = (
        <>
            <Text style={[styles.name, leftOut ? styles.leftOut : null]}>{props.name}</Text>
            {target ? <Text style={[styles.target, leftOut ? styles.leftOut : null]}>{target}</Text> : null}
        </>
    );
    const found = state ? (
        <>
            <GoalConditionMark state={state} leftOut={leftOut === true} />
            <Text testID={props.testID ? `${props.testID}-state` : undefined} style={styles.stateWords}>
                {state.detail ? `${state.label}: ${state.detail}` : state.label}
            </Text>
        </>
    ) : null;
    // A word or two stand beside the target; a sentence needs the line below.
    const stateStyle = [styles.state, state?.detail || leftOut ? styles.stateBelow : styles.stateBeside];
    return (
        <View testID={props.testID} style={styles.line}>
            {props.onEdit ? (
                <HappierPressable
                    testID={props.testID ? `${props.testID}-edit` : undefined}
                    accessibilityRole="button"
                    accessibilityLabel={[t('common.edit'), props.name, target].filter(Boolean).join(', ')}
                    onPress={props.onEdit}
                    style={styles.words}
                >
                    {named}
                </HappierPressable>
            ) : <View style={styles.words}>{named}</View>}
            {!state ? null : props.onOpen ? (
                <HappierPressable
                    testID={props.testID ? `${props.testID}-open` : undefined}
                    accessibilityRole="button"
                    accessibilityLabel={[props.name, state.label, state.detail].filter(Boolean).join(', ')}
                    onPress={props.onOpen}
                    style={stateStyle}
                >
                    {found}
                </HappierPressable>
            ) : <View style={stateStyle}>{found}</View>}
        </View>
    );
}

function GoalConditionCardLine(props: React.ComponentProps<typeof GoalConditionLine>) {
    const { theme } = useUnistyles();
    const { state, leftOut } = props;
    // Here the mark says whether it holds, so a reading stands alone: "33 of 34".
    const words = !state ? null : !state.detail ? state.label : state.kind === 'notKnown' ? `${state.label}: ${state.detail}` : state.detail;
    const found = words === null ? null
        : <Text testID={props.testID ? `${props.testID}-state` : undefined} style={styles.cardState}>{words}</Text>;
    return (
        <View testID={props.testID} style={styles.cardLine}>
            <View style={styles.cardMark}>
                {(props.working || state?.loading) && !leftOut && state?.kind !== 'met' && !state?.needsYou
                    ? <ActivitySpinner size={MARK_PX} color={theme.colors.text.secondary} />
                    : state ? <GoalConditionMark state={state} leftOut={leftOut === true} /> : null}
            </View>
            <View style={styles.cardWords}>
                <Text style={[styles.cardName, leftOut ? styles.leftOut : null]}>
                    {props.name}
                    {props.target ? <Text style={styles.cardTarget}>{`  ${props.target}`}</Text> : null}
                </Text>
                {found === null || !props.onOpen ? found : (
                    <HappierPressable
                        testID={props.testID ? `${props.testID}-open` : undefined}
                        accessibilityRole="button"
                        accessibilityLabel={[props.name, state?.label, state?.detail].filter(Boolean).join(', ')}
                        onPress={props.onOpen}
                    >
                        {found}
                    </HappierPressable>
                )}
            </View>
        </View>
    );
}

function GoalConditionMark({ state, leftOut }: Readonly<{ state: GoalConditionLineState; leftOut: boolean }>) {
    const { theme } = useUnistyles();
    if (leftOut) return <Icon name="cloud-slash" size={MARK_PX} color={theme.colors.text.tertiary} />;
    if (state.loading) return <ActivitySpinner size={MARK_PX} color={theme.colors.text.secondary} />;
    if (state.needsYou) return <View style={styles.needsYou}><View style={styles.needsYouDot} /></View>;
    if (state.kind === 'notKnown') return null;
    const met = state.kind === 'met';
    return (
        <Icon
            name={met ? 'check-circle' : 'warning-circle'}
            size={MARK_PX}
            color={met ? theme.colors.state.success.foreground : theme.colors.state.danger.foreground}
        />
    );
}

/** The same line while it is changed: two fields and a way to take it out. */
export function GoalConditionFields(props: Readonly<{
    name: string;
    /** Null where the target is a number that is compared, which has its own row. */
    target: string | null;
    onChange: (patch: Readonly<{ name?: string; target?: string }>) => void;
    onRemove: () => void;
    /** The person pressed this line to change it: its field is ready to type in. */
    autoFocus?: boolean;
    /** The person just added this line: its name comes first. */
    autoFocusName?: boolean;
    disabled?: boolean;
    testID?: string;
}>) {
    return (
        <View testID={props.testID} style={styles.fields}>
            <FieldTextInput
                testID={props.testID ? `${props.testID}-name` : undefined}
                style={styles.field}
                value={props.name}
                autoFocus={props.autoFocusName}
                onChangeText={name => props.onChange({ name })}
                accessibilityLabel={t('session.planOutput.checkName')}
                placeholder={t('session.planOutput.checkName')}
            />
            {props.target === null ? null : <FieldTextInput
                testID={props.testID ? `${props.testID}-target` : undefined}
                style={styles.field}
                value={props.target}
                autoFocus={props.autoFocus}
                selectTextOnFocus={props.autoFocus}
                onChangeText={target => props.onChange({ target })}
                accessibilityLabel={t('session.planOutput.checkMeasure')}
                placeholder={t('session.planOutput.checkMeasure')}
            />}
            <IconButton
                testID={props.testID ? `${props.testID}-remove` : undefined}
                iconName="x"
                variant="plain"
                disabled={props.disabled}
                accessibilityLabel={t('session.planOutput.remove', { name: props.name })}
                onPress={props.onRemove}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s2, paddingVertical: theme.space.s6, minWidth: 0 },
    // Below this much room for its words, what was found moves beneath them.
    words: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
    name: { ...Typography.variant('body'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    target: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary, flexShrink: 1, maxWidth: '60%', textAlign: 'right' },
    leftOut: { color: theme.colors.text.secondary, textDecorationLine: 'line-through' },
    state: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    stateBeside: { flexShrink: 0, maxWidth: '100%' },
    stateBelow: { width: '100%' },
    stateWords: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
    cardLine: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 11 },
    cardMark: { width: MARK_PX, alignItems: 'center' },
    cardWords: { flex: 1, minWidth: 0 },
    cardName: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    cardTarget: { ...Typography.variant('body') },
    cardState: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    needsYou: { width: MARK_PX, alignItems: 'center' },
    needsYouDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.attention.foreground },
    fields: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    field: { flex: 1, minWidth: 0 },
}));
