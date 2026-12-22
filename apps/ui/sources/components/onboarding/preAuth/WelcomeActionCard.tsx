import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, HAPPIER_PAGE_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { StepRowWayButton } from '@/components/onboarding/unauthShell/stepBack';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { usePressFeedback } from '@/components/ui/interactions/usePressFeedback';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { isValidThemeProfileColorValue } from '@/theme/profiles/themeProfileColorValidation';
import { t } from '@/text';
import { WelcomeActionAdmissionContext } from './WelcomeActionList';
import { useWelcomeWaitStage, WelcomeWaitText } from './welcomeWait';

const CARD_INSET = 18;
const CARD_BORDER = 1;
const CARD_RADIUS = 14;
const PILL_RADIUS = 20;
/** Where a card's title starts, so a heading over a group of cards and quiet rows shares their edge. */
export const WELCOME_ACTION_TEXT_INSET = CARD_INSET + CARD_BORDER;

export const WelcomeActionCard = React.memo(function WelcomeActionCard(props: Readonly<{
    testID: string;
    actionId?: string;
    title: string;
    pendingTitle?: string;
    subtitle?: string;
    primary?: boolean;
    /**
     * `button`: a centred welcome CTA with its glyph before the label, rather than an action card.
     * `row`: a quiet way in beneath the cards, on their text edge; its subtitle is the accessible hint.
     * `link`: a quiet text action. With a subtitle it is the way out under a primary card, read as one centred line:
     * the title, then its note after a dot.
     * `pill`: the second door under the primary (direction A): its glyph and title on one rounded line, sized by its
     * words; the subtitle is the accessible hint.
     */
    presentation?: 'card' | 'button' | 'link' | 'row' | 'pill';
    iconName?: IconName;
    /** A pill that opens a choice ends with its chevron (the corner "Run your own Home" / a Home's address). */
    trailingIconName?: IconName;
    /**
     * A provider's own connect colour, exactly as its Home projected it
     * (teams-lane-03/01 §10.2). It sits behind the provider's mark, the way a
     * provider's connect button carries it, so the colour reads as identity while
     * the card keeps the theme's chrome and text contrast. A value that is not a
     * colour is ignored and the mark renders as usual.
     */
    accentColor?: string | null;
    /**
     * Back/Cancel and other escapes leave the current task instead of competing
     * with it. Admission exists to stop a second *mutation* while one is in
     * flight; locking the way out behind a multi-second KDF or network wait
     * would strand the person inside it. An escape is therefore not an admitted
     * action: it stays operable and runs immediately.
     */
    escape?: boolean;
    disabled?: boolean;
    expanded?: boolean;
    /** The work this action started is still running on its owner (a Home's retry), after the press itself returned. */
    busy?: boolean;
    /** Observe the same press lifecycle as the card's tactile response. */
    onPressedChange?: (pressed: boolean) => void;
    controlRef?: React.ComponentProps<typeof HappierPressable>['controlRef'];
}> & Readonly<
    | { unavailable?: Readonly<{ accessory?: React.ReactNode }>; onPress: () => Promise<void> | void }
    | { unavailable: Readonly<{ accessory?: React.ReactNode }>; onPress?: () => Promise<void> | void }
>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const admission = React.useContext(WelcomeActionAdmissionContext);
    const primary = props.primary === true;
    const escape = props.escape === true;
    const actionId = props.actionId ?? props.testID;
    const pending = props.busy === true || (!escape && admission.pendingActionId === actionId);
    const wait = admission.wait?.actionId === actionId ? admission.wait : null;
    const stage = useWelcomeWaitStage(wait);
    const failure = wait?.arrival.phase === 'failed' ? wait.arrival : null;
    const title = failure ? t('welcome.welcomeArrivalRetry')
        : stage !== 'own' ? props.pendingTitle ?? props.title : props.title;
    const subtitle = failure ? failure.message ?? t('welcome.welcomeArrivalFailed')
        : stage === 'slow' ? t('welcome.welcomeArrivalSlow') : props.subtitle;
    // A door that says what it is doing keeps its own words and icon until that work has begun.
    const spinning = pending && (stage !== 'own' || (wait === null && props.pendingTitle === undefined));
    const row = props.presentation === 'row';
    const web = Platform.OS === 'web';
    const descriptionId = React.useId();
    const subtitleId = web && props.subtitle && !row && props.presentation !== 'pill' ? descriptionId : undefined;
    const foreground = primary ? theme.colors.button.primary.tint : props.presentation === 'link' ? theme.colors.text.secondary : theme.colors.text.primary;
    const subtitleColor = primary ? theme.colors.button.primary.tint : theme.colors.text.secondary;
    // Pressed, and its work has begun before its words can say so: it stays pressed until they do.
    const pressFeedback = usePressFeedback({ held: pending && !spinning && failure === null });
    const accentColor = props.accentColor?.trim();
    // A projected connect colour belongs to a door; a quiet way keeps the plain glyph every quiet way uses.
    const accent = !row && accentColor && accentColor !== 'transparent' && isValidThemeProfileColorValue(accentColor)
        ? accentColor
        : null;
    const pill = props.presentation === 'pill';
    const button = props.presentation === 'button' || pill;
    const link = props.presentation === 'link';
    const linkLine = link && Boolean(props.subtitle);

    // The subtitle describes why this sign-in can't run. An accessory, when present, is its only control.
    if (props.unavailable) {
        return (
            <View
                testID={props.testID}
                style={[styles.card, { borderColor: theme.colors.border.default }]}
            >
                <WelcomeActionGround fill={theme.colors.surface.base} radius={CARD_RADIUS} />
                <View testID={`${props.testID}-text`} style={[styles.textBlock, styles.unavailableText]}>
                    <Text testID={`${props.testID}-title`} style={[styles.title, { color: theme.colors.text.primary }]}>{title}</Text>
                    {props.subtitle ? <Text testID={`${props.testID}-subtitle`} style={[styles.subtitle, { color: theme.colors.text.secondary }]}>{props.subtitle}</Text> : null}
                </View>
                {props.unavailable.accessory ?? null}
            </View>
        );
    }

    const onPress = props.onPress;
    return (
        <HappierPressable
            testID={props.testID}
            nativeID={web ? undefined : props.testID}
            controlRef={props.controlRef}
            accessibilityRole="button"
            accessibilityLabel={title}
            accessibilityHint={subtitle}
            describedById={subtitleId}
            expanded={props.expanded}
            disabled={props.disabled || props.busy === true || (!escape && admission.pendingActionId !== null)}
            busy={pending}
            // The admission holds the run. A control waiting for it too would refuse the press that tries again.
            onPress={escape ? onPress : () => { void admission.run(actionId, onPress); }}
            onPressIn={() => {
                pressFeedback.onPressIn();
                props.onPressedChange?.(true);
            }}
            onPressOut={() => {
                pressFeedback.onPressOut();
                props.onPressedChange?.(false);
            }}
            // The ring belongs to the card frame inside the hit area; a pill's hit area is its own width.
            style={pill ? [HAPPIER_FOCUS_RING_DELEGATED_STYLE, stylesheet.pillHit] : HAPPIER_FOCUS_RING_DELEGATED_STYLE}
        >
            {({ hovered, focused }) => (
                // The pressable is the hit area; the card chrome is the animated frame,
                // so the tactile press moves the whole card.
                <Animated.View
                    style={[
                        styles.card,
                        button ? styles.button : null,
                        pill ? styles.pill : null,
                        link ? styles.link : null,
                        linkLine ? styles.linkLineFrame : null,
                        row ? styles.row : null,
                        primary
                            ? { backgroundColor: theme.colors.button.primary.background, borderColor: theme.colors.button.primary.background }
                            : link
                                ? { backgroundColor: 'transparent', borderColor: 'transparent' }
                            : row
                                ? { backgroundColor: hovered ? theme.colors.surface.pressed : 'transparent', borderColor: 'transparent' }
                            // A pill, a button and a card are Elements: their ground is drawn by the material below.
                            : { borderColor: pill || !button ? theme.colors.border.default : 'transparent' },
                        focusRingStyle({ focused, color: theme.colors.border.focus }),
                        pressFeedback.animatedStyle,
                    ]}
                >
                    {primary || link || row ? null : (
                        <WelcomeActionGround
                            fill={pill ? (hovered ? theme.colors.surface.pressed : theme.colors.surface.base)
                                : button ? (hovered ? theme.colors.surface.pressed : theme.colors.surface.elevated)
                                : hovered ? theme.colors.surface.elevated : theme.colors.surface.base}
                            radius={pill ? PILL_RADIUS : button ? theme.borderRadius.md : CARD_RADIUS}
                        />
                    )}
                    {button && spinning ? <ActivitySpinner color={foreground} /> : button && props.iconName ? (
                        <Icon testID={`${props.testID}-icon`} name={props.iconName} size={pill ? 16 : 20}
                            color={pill && !primary ? theme.colors.text.secondary : foreground} />
                    ) : null}
                    {linkLine ? (
                        <Text testID={`${props.testID}-text`} style={[styles.linkLine, { color: theme.colors.text.secondary }]}>
                            <Text testID={`${props.testID}-title`} style={[styles.linkTitle, { color: theme.colors.text.primary }]}>{title}</Text>
                            {props.subtitle ? <Text nativeID={subtitleId} testID={`${props.testID}-subtitle`}>{` · ${props.subtitle}`}</Text> : null}
                        </Text>
                    ) : (
                    <View testID={`${props.testID}-text`}
                        style={button ? [styles.buttonText, pill ? styles.pillText : null] : styles.textBlock}>
                        {pill ? (
                            // A pill is one line: a long title (a Home's address) gives up its middle, never wraps.
                            <MiddleEllipsisText testID={`${props.testID}-title`} value={title} style={[styles.pillTitle, { color: foreground }]} />
                        ) : (
                            <WelcomeWaitText value={title} waiting={wait !== null}>{(text) => (
                                <Text testID={`${props.testID}-title`} style={[row ? styles.rowTitle : styles.title, { color: foreground }]}>{text}</Text>
                            )}</WelcomeWaitText>
                        )}
                        {subtitle && !row && !pill ? (
                            <WelcomeWaitText value={subtitle} waiting={wait !== null}>{(text) => (
                                <Text nativeID={subtitleId} testID={`${props.testID}-subtitle`} role={wait ? 'status' : undefined}
                                    style={[styles.subtitle, { color: subtitleColor }]}>{text}</Text>
                            )}</WelcomeWaitText>
                        ) : null}
                    </View>
                    )}
                    {pill && props.trailingIconName ? (
                        <Icon testID={`${props.testID}-trailing`} name={props.trailingIconName} size={14} color={theme.colors.text.secondary} />
                    ) : null}
                    {!button && spinning ? <ActivitySpinner color={foreground} /> : !button && !link && props.iconName ? (
                        <View
                            testID={accent ? `${props.testID}-accent` : undefined}
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
                            style={accent ? [styles.accentMark, { backgroundColor: accent }] : undefined}
                        >
                            <Icon
                                testID={`${props.testID}-icon`}
                                name={props.iconName}
                                size={20}
                                color={accent ? theme.colors.button.primary.tint : row ? theme.colors.text.secondary : foreground}
                            />
                        </View>
                    ) : null}
                </Animated.View>
            )}
        </HappierPressable>
    );
});

/**
 * An Element's ground: on the welcome atmosphere it is glass (the planet and field read through it), under Reduce
 * Transparency and anywhere without an atmosphere it is exactly this solid fill. The material owner decides which.
 */
function WelcomeActionGround(props: Readonly<{ fill: string; radius: number }>) {
    return <GlassSurface surfaceGroup="card" nested finishRole={null} solidColor={props.fill} children={null}
        // Inside the frame's hairline (a child paints over its parent's border), its corners concentric with the frame's.
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: props.radius - CARD_BORDER, pointerEvents: 'none' }} />;
}

/**
 * One way in on the ways row (direction A, owner 2026-11-19): a round mark without a caption; its title is the
 * tooltip on hover and focus and its accessible name, its subtitle the hint. Admitted like every welcome action.
 */
export const WelcomeWayButton = React.memo(function WelcomeWayButton(props: Readonly<{
    testID: string;
    actionId?: string;
    title: string;
    subtitle?: string;
    iconName?: IconName;
    disabled?: boolean;
    expanded?: boolean;
    onPress: () => Promise<void> | void;
}>) {
    const admission = React.useContext(WelcomeActionAdmissionContext);
    const actionId = props.actionId ?? props.testID;
    return (
        <StepRowWayButton
            testID={props.testID}
            nativeID={Platform.OS === 'web' ? undefined : props.testID}
            accessibilityLabel={props.title}
            accessibilityHint={props.subtitle}
            tooltip={props.title}
            expanded={props.expanded}
            iconName={props.iconName ?? 'arrow-right'}
            disabled={props.disabled || admission.pendingActionId !== null}
            busy={admission.pendingActionId === actionId}
            onPress={() => admission.run(actionId, props.onPress)}
        />
    );
});

/** One way in under the doors: a round mark in a row, or a named pill when it stands alone. */
export type WelcomeSecondaryAction = Readonly<{
    testID: string;
    title: string;
    onPress: () => Promise<void> | void;
}>;

export type WelcomeWay = Readonly<{
    testID: string;
    actionId?: string;
    title: string;
    pendingTitle?: string;
    subtitle?: string;
    iconName?: IconName;
    accentColor?: string | null;
    disabled?: boolean;
    onPress: () => Promise<void> | void;
    secondary?: WelcomeSecondaryAction;
}>;

/**
 * The ways in under the doors (owner 2026-11-19): round marks without captions, in one centred row (spread across the
 * column on a phone). A lone way is named instead, as a pill with its glyph and title: a captionless mark alone reads
 * as a riddle. `leading` marks come first in the row and keep it a row.
 */
export function WelcomeWays(props: Readonly<{
    ways: readonly WelcomeWay[];
    leading?: React.ReactNode;
    /** The row's group name for assistive technology. */
    label?: string;
    compact?: boolean;
    onPressedChange?: (pressed: boolean) => void;
}>): React.ReactElement {
    const [opened, setOpened] = React.useState<string | null>(null);
    const wayId = (way: WelcomeWay) => way.actionId ?? way.testID;
    const selected = props.ways.find((way) => wayId(way) === opened && way.secondary);
    const expanded = (way: WelcomeWay) => way.secondary ? way === selected : undefined;
    const choose = (way: WelcomeWay) => way.secondary
        ? () => setOpened((current) => current === wayId(way) ? null : wayId(way))
        : way.onPress;
    const detail = selected?.secondary ? (
        <View>
            <WelcomeActionCard {...selected} testID={`${selected.testID}-selected`} primary />
            <WelcomeActionCard {...selected.secondary} presentation="link" disabled={selected.disabled} />
        </View>
    ) : null;
    const lone = props.leading == null && props.ways.length === 1 ? props.ways[0]! : null;
    if (lone) {
        return <>
            <WelcomeActionCard {...lone} presentation="pill" primary={false} expanded={expanded(lone)} onPress={choose(lone)} onPressedChange={props.onPressedChange} />
            {detail}
        </>;
    }
    return (
        <>
            <View role="group" aria-label={props.label} style={[stylesheet.waysRow, props.compact ? stylesheet.waysRowCompact : null]}>
                {props.leading}
                {props.ways.map(way => <WelcomeWayButton key={wayId(way)} testID={way.testID} actionId={way.actionId}
                    title={way.title} subtitle={way.subtitle} iconName={way.iconName} disabled={way.disabled} expanded={expanded(way)} onPress={choose(way)} />)}
            </View>
            {detail}
        </>
    );
}

/**
 * The Home door: the chosen Home's address (or "Run your own Home") as a pill that opens the Home choice. It names the
 * Home only; a Home that can't be used is said once, where the doors stand (owner 2026-12-01). The shell's top-right
 * corner on a computer and the column's foot on a phone both draw it.
 */
export const WelcomeHomeDoor = React.memo(function WelcomeHomeDoor(props: Readonly<{
    testID: string;
    label: string;
    /** `end`: the corner, flush right; `center`: under the column. */
    align: 'end' | 'center';
    /** The corner pill ends with the chevron of the choice it opens. */
    chevron?: boolean;
    onPress?: () => void;
}>) {
    return (
        <View testID="welcome-home-door" style={[stylesheet.homeDoor, props.align === 'end' ? stylesheet.homeDoorEnd : null]}>
            {/* A pill centres itself in its parent; its own box keeps the corner's pill flush with the line's end. */}
            <View style={stylesheet.homeDoorPill}>
                <WelcomeActionCard testID={props.testID} title={props.label} presentation="pill" iconName="hard-drives"
                    trailingIconName={props.chevron ? 'caret-right' : undefined}
                    disabled={!props.onPress} onPress={() => props.onPress?.()} />
            </View>
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    card: {
        minHeight: 66,
        borderWidth: CARD_BORDER,
        borderRadius: CARD_RADIUS,
        paddingHorizontal: CARD_INSET,
        paddingVertical: theme.space.s10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s16,
    },
    textBlock: { flex: 1, gap: 0 },
    // A button stands as the one button of the app (RoundButton `large`): the `md` radius, sized by its words
    // and padding, so a sign-in form's action reads like Restore's (owner review 11-16).
    button: {
        minHeight: 0,
        justifyContent: 'center',
        gap: theme.space.s8,
        borderRadius: theme.borderRadius.md,
        paddingVertical: theme.space.s10,
    },
    // Lab `.ar-cta2`: a 40 px rounded line on the page, its hairline the ink edge.
    pill: {
        alignSelf: 'center',
        maxWidth: '100%',
        minHeight: 40,
        borderRadius: PILL_RADIUS,
        paddingVertical: 0,
        paddingHorizontal: theme.space.s16,
    },
    homeDoor: { alignItems: 'center', gap: theme.space.s4, maxWidth: '100%' },
    homeDoorEnd: { alignItems: 'flex-end' },
    homeDoorPill: { maxWidth: '100%' },
    // The welcome's one body size (owner 2026-11-20): a pill's words read at the doors' subtitle size.
    pillTitle: { ...Typography.variant('body') },
    pillHit: { alignSelf: 'center', maxWidth: '100%' },
    pillText: { minWidth: 0, maxWidth: '100%', alignItems: 'stretch' },
    link: { paddingHorizontal: 0, paddingVertical: theme.space.s8, borderWidth: 0 },
    linkLineFrame: { minHeight: 0, justifyContent: 'center' },
    linkLine: { ...Typography.variant('label'), flexShrink: 1, textAlign: 'center' },
    linkTitle: { ...Typography.variant('label', 'semiBold') },
    buttonText: { gap: 0, alignItems: 'center', flexShrink: 1 },
    row: { minHeight: HAPPIER_PAGE_METRICS.compactRowMinHeightPx, paddingVertical: theme.space.s4 },
    // The same frame, quieter: its words still read while its action waits.
    unavailableText: { opacity: 0.6 },
    accentMark: {
        width: 32,
        height: 32,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    title: {  ...Typography.variant('heading'),  },
    rowTitle: {  ...Typography.variant('label'),  },
    subtitle: {  ...Typography.variant('body'),  },
    waysRow: {
        flexDirection: 'row',
        alignSelf: 'center',
        justifyContent: 'center',
        gap: theme.space.s20,
    },
    // A phone spreads the row across the column (lab phone Approve), so every way fits on the one line.
    waysRowCompact: {
        alignSelf: 'stretch',
        justifyContent: 'space-between',
        gap: 0,
    },
}));
