import { HappierDivider, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { StepWayWells, type StepWay } from './StepWayWells';

/** The centred door column shared by welcome, notices and problem steps. */
export const STEP_DOOR_WIDTH_PX = 380;

/**
 * A step's one primary, handed to a host that draws it in its own footer (a flow sheet such as Add a Home): the form
 * publishes what the button shows and its press, and draws no button of its own.
 */
export type HostedStepPrimary = Readonly<{
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void | Promise<void>;
    /** The footer's one quiet line about what pressing it does (or keeps), when the step has one. */
    note?: string;
}>;

/**
 * The drawn height of every field on a signed-out step (a link, an address, an email, a password, a select), set once
 * by the signed-out shell for everything in it: the drawn height of the step's call to action (`StepPrimaryButton`,
 * a `large` pill, 42 px with its border; the first-open lab draws its fields at 42 too), so a field and the button
 * under it read as one set. It sits between the page control height (32), a configuration row's density, and a hero
 * field (48), which outweighed the step's heading (owner, 2026-11-26).
 */
export const STEP_FIELD_HEIGHT_PX = 42;

/**
 * The parts every signed-out form is made of, so Login, the email forms and Connect to a Home read as
 * one anatomy (owner review 11-16): a field's label over its control, one line under the control that
 * says what it is for or why it was refused, and a thin "or" between two ways to do the same thing.
 * The control is the shared `FieldTextInput` at {@link STEP_FIELD_HEIGHT_PX}, its touch target reached by
 * the hit area rather than drawn (a password: `PasswordField`, a choice: the field select, the same box). A field's parts sit in a
 * `StepFieldGroup`, and a form's groups stand a section apart.
 */
/**
 * A step's fields as one block (lab direction A `.r4-fieldrow`): a readable 420 px column centred under the heading,
 * its groups a group apart (16 px), whatever the step column's width.
 */
export function StepForm(props: Readonly<{ children: React.ReactNode; testID?: string }>) {
    return <View testID={props.testID} style={styles.form}>{props.children}</View>;
}

export function StepFieldGroup(props: Readonly<{ children: React.ReactNode; testID?: string }>) {
    return <View testID={props.testID} style={styles.group}>{props.children}</View>;
}

export function StepFieldLabel(props: Readonly<{ children: string; nativeID?: string }>) {
    return <Text nativeID={props.nativeID} style={styles.label}>{props.children}</Text>;
}

export function StepFieldHelp(props: Readonly<{
    children: React.ReactNode;
    tone?: 'help' | 'error';
    testID?: string;
    nativeID?: string;
}>) {
    const error = props.tone === 'error';
    return (
        <Text
            testID={props.testID}
            nativeID={props.nativeID}
            style={error ? styles.error : styles.help}
            accessibilityRole={error ? 'alert' : undefined}
            accessibilityLiveRegion={error ? 'polite' : undefined}
        >
            {props.children}
        </Text>
    );
}

/** The label's look for an owner that draws its own label (`PasswordField`); read while rendering. */
export function stepFieldLabelStyle() {
    return styles.label;
}

/**
 * The one centred "or" between two ways to do the same thing: two decorative hairlines from the shared divider with the
 * word on the column's axis. The whole divider is hidden from assistive technology; the ways it separates are named.
 */
export function StepOrDivider(props: Readonly<{ label: string }>) {
    const { theme } = useUnistyles();
    return (
        <View testID="step-or-divider" style={styles.or} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <HappierDivider decorative color={theme.colors.border.default} style={styles.orRule} />
            <Text style={styles.orText}>{props.label}</Text>
            <HappierDivider decorative color={theme.colors.border.default} style={styles.orRule} />
        </View>
    );
}

/**
 * A step's other ways in under its actions (lab direction A Approve): the "or", then the ways row (`StepWayWells`).
 */
export function StepWaysRow(props: Readonly<{ ways: readonly StepWay[]; label?: string; testID?: string }>) {
    return (
        <View testID={props.testID} style={styles.ways}>
            <StepOrDivider label={t('common.or')} />
            <StepWayWells ways={props.ways} label={props.label} />
        </View>
    );
}

/**
 * A step's quiet way on under its actions ("Lost your key?", "Back to sign in"): the shared text action, centred on
 * the column like the primary above it (lab direction A `.r3-quiet`), at the flow secondary's label size (ruling 12-19 S3).
 */
export function StepQuietAction(props: Readonly<{ label: string; onPress: () => void; testID?: string; disabled?: boolean }>) {
    return (
        <View style={styles.quiet}>
            <TextLinkButton testID={props.testID} nativeID={Platform.OS === 'web' ? undefined : props.testID}
                label={props.label} size="label" onPress={props.onPress} disabled={props.disabled} />
        </View>
    );
}

/**
 * Two or three quiet ways on as one centred line, a dot between them (lab direction A "Forgot password? · Create an
 * account"), optionally led by the words that introduce them ("Or start differently:").
 */
export function StepQuietActions(props: Readonly<{
    actions: readonly Readonly<{ label: string; onPress: () => void; testID?: string; disabled?: boolean }>[];
    lead?: string;
    testID?: string;
}>) {
    return (
        <View testID={props.testID} style={styles.quietLine}>
            {props.lead ? <Text style={styles.quietLead}>{props.lead}</Text> : null}
            {/* The ways stay one group: a line too narrow for all of it breaks after the lead, never after a dot. */}
            <View style={styles.quietLine}>
                {props.actions.map((action, index) => (
                    <React.Fragment key={action.testID ?? action.label}>
                        {index > 0 ? <Text style={styles.quietDot} accessibilityElementsHidden importantForAccessibility="no">·</Text> : null}
                        <TextLinkButton testID={action.testID} nativeID={Platform.OS === 'web' ? undefined : action.testID}
                            label={action.label} onPress={action.onPress} disabled={action.disabled} />
                    </React.Fragment>
                ))}
            </View>
        </View>
    );
}

/** The fields' readable width on a computer (lab direction A). */
const STEP_FORM_MAX_WIDTH_PX = 420;

const styles = StyleSheet.create((theme) => ({
    form: {
        width: '100%',
        maxWidth: STEP_FORM_MAX_WIDTH_PX,
        alignSelf: 'center',
        gap: theme.space.s16,
    },
    // Label → field → its line: 6 px apart (lab direction A rhythm 6 / 16 / 24).
    group: {
        width: '100%',
        gap: theme.space.s6,
    },
    label: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    help: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    error: {
        ...Typography.variant('meta'),
        color: theme.colors.state.danger.textForeground,
    },
    // Centred along the row: the shared text action hugs its words with its own cross-axis alignment.
    quiet: {
        flexDirection: 'row',
        justifyContent: 'center',
    },
    quietLine: {
        maxWidth: '100%',
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        columnGap: theme.space.s8,
    },
    // The lead reads at the links' own size, in the sentence's weight, so the links stand out of it.
    quietLead: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.secondary,
    },
    quietDot: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    // The rule's width on every step (lab direction A: 380 px, centred), whatever the column around it.
    or: {
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
        alignSelf: 'center',
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
    },
    // Both strokes share the row equally, so the word sits on the column's axis whatever its length.
    orRule: {
        flex: 1,
        flexBasis: 0,
        alignSelf: 'center',
    },
    orText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    ways: {
        width: '100%',
        gap: theme.space.s16,
    },
}));
