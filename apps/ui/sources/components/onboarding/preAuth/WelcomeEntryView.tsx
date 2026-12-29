import {
    HAPPIER_BALANCED_TEXT_WRAP,
    HAPPIER_CHOICE_ROW_METRICS,
    HappierBodyEdgeContext,
    HappierRadioChoiceList,
    type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { HomeCertificateSignInSource } from '@/auth/flows/homeCertificateSignIn';
import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { StepMotionLayer, useFirstRunWorkflowMotion } from '@/components/ui/motion/stepMotion/StepMotionLayer';
import { runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { STEP_DOOR_WIDTH_PX, StepOrDivider, StepQuietActions } from '@/components/onboarding/unauthShell/StepFormParts';
import { RelayRetentionDisclosure } from '@/components/onboarding/unauthShell/RelayRetentionDisclosure';
import type { StepWay } from '@/components/onboarding/unauthShell/StepWayWells';
import { ShellHeaderClearanceContext, ShellWelcomeOverflowContext, useShellCornerDoor, useShellCornerNote } from '@/components/onboarding/unauthShell/shellCorner';
import { OrganizationPolicyInvalidHelp, OrganizationPolicyManagedLine } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import { HomeContextLine } from '@/components/onboarding/ui/ActiveRelaySummary';
import { t } from '@/text';

import { WelcomeActionCard, WelcomeHomeDoor, WelcomeWays, type WelcomeWay } from './WelcomeActionCard';
import { WelcomeActionList, type WelcomeActionAdmission } from './WelcomeActionList';
import { WelcomeHeadline } from './WelcomeHeadline';
import type { WelcomeEntryViewModel } from './welcomeEntryViewModel';

export type { WelcomeEntryViewModel } from './welcomeEntryViewModel';

export type WelcomeEntryViewInteraction = Readonly<{
    admission: WelcomeActionAdmission;
    getActionId: (index: number) => string | undefined;
    onAction: (index: number, certificateSource?: HomeCertificateSignInSource) => Promise<void> | void;
    /** A notice's one way on (Try again, or the alternative choice), by its test id. */
    onNoticeAction: (testID: string) => void;
    certificateRepair?: Readonly<{ testID: string; label: string; onPress: () => Promise<void> }>;
    /** Opens the Home choice: the Home door, and Choose another Home when the Home can't be used. */
    onSelfHosting: () => void;
    onRetryRetention?: () => void;
    policySupportUrl?: string;
}>;

/** The lead wraps to two balanced lines under the headline, a little narrower than the doors. */
const WELCOME_INTRO_WIDTH_PX = 360;

function WelcomeCertificateRepair({ action }: Readonly<{ action: WelcomeEntryViewInteraction['certificateRepair'] }>) {
    return action ? <WelcomeActionCard testID={action.testID} title={action.label} presentation="pill"
        onPress={() => { void action.onPress(); }} /> : null;
}

const noAction = () => {};
const inertAdmission: WelcomeActionAdmission = { pendingActionId: null, run: async () => {} };

/** The live Welcome and the opening replica share this presentation. */
export const WelcomeEntryView = React.memo(function WelcomeEntryView({
    model, compact, interaction, waysLeading, chosenWay,
}: Readonly<{
    model: WelcomeEntryViewModel;
    compact: boolean;
    interaction?: WelcomeEntryViewInteraction;
    /** Marks the host puts first on the ways row. They can remain visible during approval. */
    waysLeading?: readonly StepWay[];
    /**
     * A ways list's chosen way (`model.ways`) and what it holds once chosen (its form), shown in its row. Choosing a
     * row is `interaction.onAction(index)`; the host keeps the choice and draws the step's primary.
     */
    chosenWay?: Readonly<{ id: string; detail?: React.ReactNode }>;
}>) {
    useUnistyles();
    if (model.ways) return <WelcomeWaysList model={model} ways={model.ways} interaction={interaction} chosen={chosenWay} />;
    return <WelcomeDoors model={model} compact={compact} interaction={interaction} waysLeading={waysLeading} />;
});

/**
 * One Home's ways in as a flow sheet's choice rows (lab home-signin-1204 layout A): each way its mark, name, "Last
 * used" tag and one line, the chosen one holding its form in place. The sheet's head asks the question and its footer
 * draws the chosen way's primary, so the list draws neither.
 */
function WelcomeWaysList({ model, ways, interaction, chosen }: Readonly<{
    model: WelcomeEntryViewModel;
    ways: NonNullable<WelcomeEntryViewModel['ways']>;
    interaction?: WelcomeEntryViewInteraction;
    chosen?: Readonly<{ id: string; detail?: React.ReactNode }>;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const glyphSize = HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx;
    // While a way signs in, the chosen row keeps its ink and only the others hold still (lab s6).
    const busy = interaction !== undefined && interaction.admission.pendingActionId !== null;
    const options = ways.map(({ id, display }): HappierRadioChoiceOption<string> => ({
        id,
        testID: display.testID,
        title: display.title,
        ...(display.subtitle ? { description: display.subtitle } : {}),
        ...(display.tag ? { tag: display.tag } : {}),
        ...(display.iconName ? { leading: <Icon name={display.iconName} size={glyphSize} color={theme.colors.text.primary} /> } : {}),
        detail: chosen?.id === id ? chosen.detail : undefined,
        ...(busy && chosen?.id !== id ? { disabled: true } : {}),
    }));
    return (
        <View testID="welcome-way-rows" style={stylesheet.waysList}>
            {model.notices.map((notice) => <WelcomeNotice key={notice.slot} notice={notice} onAction={interaction?.onNoticeAction} />)}
            <WelcomeCertificateRepair action={interaction?.certificateRepair} />
            {model.policy?.kind === 'managed' ? <OrganizationPolicyManagedLine display={model.policy.display}
                testID={`organization-policy-${model.policy.field}`} supportUrl={interaction?.policySupportUrl} /> : null}
            {options.length > 0 ? (
                <HappierRadioChoiceList<string>
                    presentation="rows"
                    theme={pluginTheme}
                    accessibilityLabel={t('welcome.placeHeadingTitle')}
                    value={chosen?.id ?? null}
                    disabled={!interaction}
                    onChange={(id) => {
                        const way = ways.find((candidate) => candidate.id === id);
                        if (way) void interaction?.onAction(way.index);
                    }}
                    options={options}
                />
            ) : null}
        </View>
    );
}

/** The welcome's doors: its heading, the door cards, the round ways under a centred "or", and its notices. */
function WelcomeDoors({
    model, compact, interaction, waysLeading,
}: Readonly<{
    model: WelcomeEntryViewModel;
    compact: boolean;
    interaction?: WelcomeEntryViewInteraction;
    waysLeading?: readonly StepWay[];
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const [doorPressed, setDoorPressed] = React.useState(false);
    const onDoorPressedChange = model.heading?.rotation && Platform.OS === 'web' ? setDoorPressed : undefined;
    const actionIdAt = (index: number) => interaction?.getActionId(index) ?? `welcome-action-${index}`;
    const secondaryAt = (index: number, display: WelcomeEntryViewModel['doors'][number]['display']) => {
        if (!display.browserChoice) return undefined;
        return {
            testID: `${display.testID}-browser`, title: display.browserChoice,
            onPress: interaction ? () => interaction.onAction(index, 'browser') : noAction,
        };
    };
    const renderAction = ({ index, display }: WelcomeEntryViewModel['doors'][number]) => {
        const actionId = actionIdAt(index);
        const secondary = secondaryAt(index, display);
        return <React.Fragment key={actionId}>
            <WelcomeActionCard {...display} actionId={actionId} onPressedChange={onDoorPressedChange}
                disabled={!interaction} onPress={interaction ? () => interaction.onAction(index, display.certificateSource) : noAction} />
            {secondary ? <WelcomeActionCard {...secondary} presentation="link" disabled={!interaction} /> : null}
        </React.Fragment>;
    };
    const quietWays = model.quietWays.map(({ index, display }): WelcomeWay => ({ ...display, actionId: actionIdAt(index),
        disabled: !interaction, onPress: interaction ? () => interaction.onAction(index, display.certificateSource) : noAction,
        secondary: secondaryAt(index, display) }));
    // A computer's shell takes the self-hosting door to its top-right corner; a phone keeps it under the column.
    const selfHostingInCorner = useShellCornerDoor(model.selfHosting ? {
        testID: model.selfHosting.display.testID, label: model.selfHosting.display.title, onPress: interaction?.onSelfHosting,
    } : null);
    // The shell places the disclosure outside the main column.
    const retentionInCorner = useShellCornerNote(model.retention
        ? { disclosure: model.retention, onRetry: interaction?.onRetryRetention }
        : null);
    const hasWays = model.quietWays.length > 0 || (waysLeading?.length ?? 0) > 0;
    // The "or" only parts the ways from something above them: the doors, or a host's own content where the Welcome has
    // no heading.
    const waysParted = model.doors.length > 0 || model.primaryDoorPending === true || model.heading == null;
    const noticeAction = interaction?.onNoticeAction;
    const firstRun = useFirstRunWorkflowMotion();
    const curtainState = useLaunchCurtainState();
    const animateNotices = firstRun && noticeAction != null && curtainState !== 'up';
    const noticeKey = JSON.stringify(model.notices);
    const [shown, setShown] = React.useState(() => ({ key: noticeKey, notices: model.notices }));
    React.useLayoutEffect(() => {
        if (shown.key === noticeKey) return;
        const commit = () => setShown({ key: noticeKey, notices: model.notices });
        if (animateNotices) runStepMove({ layer: WELCOME_NOTICE_LAYER, kind: 'notice', commit });
        else commit();
    }, [animateNotices, model.notices, noticeKey, shown.key]);
    const visible = animateNotices ? shown.notices : model.notices;
    const [measuredNoticeHeight, setNoticeHeight] = React.useState(0);
    const noticeHeight = visible.length > 0 ? measuredNoticeHeight : 0;
    const headerClearance = React.useContext(ShellHeaderClearanceContext);
    const setOverflow = React.useContext(ShellWelcomeOverflowContext);
    // A top-aligned Home sign-in step uses the same tail without a centering spacer.
    const separateNotices = model.heading != null || model.policy != null;
    const above = setOverflow !== null && separateNotices && noticeHeight <= headerClearance;
    // The notice is measured without its card, so its place never depends on where it stands.
    const tailCardPadding = compact && noticeHeight > 0 ? 2 * theme.space.s8 : 0;
    React.useLayoutEffect(() => {
        setOverflow?.(separateNotices && !above ? noticeHeight + tailCardPadding : 0);
    }, [above, noticeHeight, separateNotices, setOverflow, tailCardPadding]);
    React.useLayoutEffect(() => () => setOverflow?.(0), [setOverflow]);
    const notices = <WelcomeNotices notices={visible} onAction={noticeAction}
        placement={above ? 'header' : separateNotices ? 'tail' : 'inline'} compact={compact}
        motionKey={animateNotices ? shown.key : undefined} onMeasure={setNoticeHeight} />;
    return (
        <View testID="welcome-decision-panel" style={[styles.root, compact ? styles.rootCompact : null]}
            pointerEvents={interaction ? 'auto' : 'none'} accessibilityElementsHidden={!interaction}
            aria-hidden={!interaction}
            importantForAccessibility={interaction ? 'auto' : 'no-hide-descendants'}>
            {model.heading || model.policy ? <View style={[styles.aboveDoors, compact ? styles.aboveDoorsCompact : null]}>
                {model.heading ? <View style={styles.headingBlock}>
                    {model.context ? <View style={styles.context}>
                        <HomeContextLine testID="welcome-home-context" {...model.context} />
                    </View> : null}
                    {model.heading.rotation && !(compact && model.heading.compact) ? (
                        <WelcomeHeadline headline={model.heading.rotation} interactive={interaction != null}
                            pressed={doorPressed || interaction?.admission.pendingActionId != null}
                            lineStyle={[styles.title, compact ? styles.headlineCompact : null]}
                            line2Style={[styles.subtitleTitle, compact ? styles.headlineCompact : null]} />
                    ) : <>
                        <Text accessibilityRole="header" style={[styles.title, compact ? styles.headlineCompact : null]}>
                            {compact && model.heading.compact ? model.heading.compact.title : model.heading.title}
                        </Text>
                        <Text accessibilityRole="header" style={[styles.subtitleTitle, compact ? styles.headlineCompact : null]}>
                            {compact && model.heading.compact ? model.heading.compact.subtitle : model.heading.subtitle}
                        </Text>
                    </>}
                    {model.heading.intro ? (
                        <Text testID="welcome-intro" style={[styles.intro, compact ? styles.introCompact : null]}>
                            {model.heading.intro}
                        </Text>
                    ) : null}
                </View> : null}
                {model.policy?.kind === 'managed' ? <OrganizationPolicyManagedLine display={model.policy.display}
                    testID={`organization-policy-${model.policy.field}`} supportUrl={interaction?.policySupportUrl} /> :
                    model.policy?.kind === 'invalid' ? <OrganizationPolicyInvalidHelp interactive={Boolean(interaction)} /> : null}
            </View> : null}
            <WelcomeActionList admission={interaction?.admission ?? inertAdmission}>
                <View style={styles.actionStack}>
                    {!separateNotices ? notices : null}
                    {!model.homeBlocked ? <WelcomeCertificateRepair action={interaction?.certificateRepair} /> : null}
                    {model.homeBlocked ? (
                        <WelcomeHomeBlocked blocked={model.homeBlocked} interaction={interaction} actionIdAt={actionIdAt} />
                    ) : <View style={styles.ways}>
                        <View testID="welcome-doors" style={styles.doors}>
                            {model.primaryDoorPending ? <PendingPrimaryDoor /> : null}
                            {model.doors.map(renderAction)}
                        </View>
                        {hasWays ? (
                            // The ways row (owner 2026-11-19): a centred "or", then round marks without captions.
                            <View testID="welcome-quiet-ways" style={[styles.quietWays, waysParted ? null : styles.quietWaysAlone]}>
                                {waysParted ? <StepOrDivider label={t('common.or')} /> : null}
                                <WelcomeWays ways={quietWays} leading={waysLeading} label={model.quietWaysTitle} compact={compact}
                                    onPressedChange={onDoorPressedChange} />
                            </View>
                        ) : null}
                    </View>}
                    {model.trust || model.plainSignUp ? (
                        <View style={styles.trust}>
                            {model.plainSignUp ? <PlanetCard shown={!model.heading}>
                                <Text testID="welcome-plain-sign-up" style={styles.trustText}>{model.plainSignUp}</Text>
                            </PlanetCard> : null}
                            {model.trust ? <Text testID="welcome-trust" style={styles.trustText}>{model.trust}</Text> : null}
                            {/* The Home's retention line belongs to the greeting, not to a later step's ways. */}
                            {model.retention && !retentionInCorner && (model.heading || model.trust) ? (
                                <View style={styles.retention}>
                                    <RelayRetentionDisclosure testID="welcome-retention"
                                        disclosure={{ ...model.retention, retry: interaction?.onRetryRetention }} />
                                </View>
                            ) : null}
                        </View>
                    ) : null}
                    {model.selfHosting && !selfHostingInCorner ? (
                        <View style={styles.selfHosting}>
                            <WelcomeHomeDoor testID={model.selfHosting.display.testID} label={model.selfHosting.display.title}
                                align="center" onPress={interaction?.onSelfHosting} />
                        </View>
                    ) : null}
                </View>
            </WelcomeActionList>
            {separateNotices ? notices : null}
        </View>
    );
}

/**
 * The Home this welcome is for can't be used (owner 2026-12-01): where the doors stand, the Home by name with its cause,
 * then Retry (the one primary) and Choose another Home side by side, then the ways in that don't need this Home on one
 * quiet line. The Home door above names the Home only, so the state is said once.
 */
function WelcomeHomeBlocked({ blocked, interaction, actionIdAt }: Readonly<{
    blocked: NonNullable<WelcomeEntryViewModel['homeBlocked']>;
    interaction?: WelcomeEntryViewInteraction;
    actionIdAt: (index: number) => string;
}>) {
    const styles = stylesheet;
    const { retry, chooseHome } = blocked;
    const admission = interaction?.admission;
    return (
        <View style={styles.blocked}>
            <View testID="welcome-auth-blocked" role="status" aria-live="polite" accessibilityLiveRegion="polite"
                style={styles.blockedCopy}>
                <Text style={styles.blockedTitle}>{blocked.title}</Text>
                {blocked.reason ? <Text style={styles.blockedReason}>{blocked.reason}</Text> : null}
            </View>
            <View style={styles.blockedActions}>
                {retry ? (
                    <WelcomeActionCard testID="welcome-auth-blocked-retry" title={retry.label} presentation="pill" primary
                        iconName="arrow-clockwise" busy={retry.busy} disabled={!interaction}
                        onPress={interaction ? () => interaction.onNoticeAction('welcome-auth-blocked-retry') : noAction} />
                ) : null}
                {chooseHome ? (
                    <WelcomeActionCard testID="welcome-choose-another-home" title={chooseHome.label} presentation="pill"
                        primary={!retry} iconName="hard-drives" disabled={!interaction}
                        onPress={interaction ? interaction.onSelfHosting : noAction} />
                ) : null}
                <WelcomeCertificateRepair action={interaction?.certificateRepair} />
            </View>
            {blocked.others.length > 0 ? (
                <StepQuietActions testID="welcome-start-differently" lead={blocked.othersLead}
                    actions={blocked.others.map(({ index, display }) => ({
                        testID: display.testID,
                        label: display.title,
                        disabled: !interaction || admission?.pendingActionId != null,
                        onPress: () => { if (interaction) void interaction.admission.run(actionIdAt(index), () => interaction.onAction(index)); },
                    }))} />
            ) : null}
        </View>
    );
}

/** A disabled primary door holds the same box as the admitted action while the catalog is loading. */
function PendingPrimaryDoor() {
    return (
        <View testID="welcome-primary-door-pending">
            <WelcomeActionCard actionId="welcome-primary-door-pending" testID="welcome-primary-door-pending-card"
                title={t('welcome.welcomePrimaryButton')} subtitle={t('welcome.welcomePrimarySubtitle')} primary disabled
                onPress={noAction} />
        </View>
    );
}

/** The retention note's card, for quiet words that stand on the planet: a phone's tail, or a later step's long column. */
function PlanetCard({ shown, style, children }: Readonly<{ shown: boolean; style?: ViewStyle; children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    return shown ? (
        <GlassSurface surfaceGroup="card" nested finishRole={null} solidColor={theme.colors.surface.base}
            style={[stylesheet.planetCard, { borderColor: theme.colors.border.default }, style]}>
            {children}
        </GlassSurface>
    ) : children;
}

const WELCOME_NOTICE_LAYER = 'welcome-notices';

function WelcomeNotices({ notices, onAction, placement, compact, motionKey, onMeasure }: Readonly<{
    notices: WelcomeEntryViewModel['notices'];
    onAction?: (testID: string) => void;
    placement: 'header' | 'tail' | 'inline';
    compact: boolean;
    motionKey?: string;
    /** Reports the measured slot, including the gap above the doors. */
    onMeasure: (height: number) => void;
}>) {
    const box = React.useRef<View>(null);
    const empty = notices.length === 0;
    const lines = notices.map(notice => <WelcomeNotice key={notice.slot} notice={notice} onAction={onAction} />);
    React.useLayoutEffect(() => {
        // Web measures before paint, so the lines above never overlap a newly arrived notice for a frame.
        const node = box.current as unknown as HTMLElement | null;
        if (empty) onMeasure(0);
        else if (Platform.OS === 'web' && node?.getBoundingClientRect) onMeasure(node.getBoundingClientRect().height);
    }, [empty, notices, onMeasure]);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => onMeasure(event.nativeEvent.layout.height), [onMeasure]);
    return (
        <View ref={box} testID={empty ? undefined : 'welcome-notice-slot'} onLayout={onLayout}
            pointerEvents={empty ? 'none' : undefined}
            style={empty ? stylesheet.emptyNoticeSlot : placement === 'header' ? stylesheet.noticeAboveHeading
                : placement === 'tail'
                    ? [stylesheet.noticeTail, compact ? stylesheet.noticeTailCompact : null]
                    : stylesheet.noticeInColumn}>
            <StepMotionLayer layerKey={WELCOME_NOTICE_LAYER} stepKey={motionKey} active={motionKey !== undefined}
                warmOnMount={false} retainContent style={stylesheet.noticeLines}>
                {/* On a phone the tail stands on the planet, so its words take the same card as the retention note. */}
                <PlanetCard shown={placement === 'tail' && compact && !empty} style={stylesheet.noticeTailCard}>{lines}</PlanetCard>
            </StepMotionLayer>
        </View>
    );
}

function WelcomeNotice({ notice, onAction }: Readonly<{
    notice: WelcomeEntryViewModel['notices'][number];
    onAction?: (testID: string) => void;
}>) {
    const { action } = notice;
    return (
        <HappierBodyEdgeContext.Provider value>
            <SurfaceStateCard
                testID={notice.testID}
                size="line"
                lineLayout="notice"
                kind={notice.kind}
                title={notice.title}
                reason={notice.reason}
                accessibilitySemantics="status"
                actionGlyph={action?.glyph}
                action={action ? {
                    testID: action.testID, label: action.label, disabled: !onAction,
                    onPress: onAction ? () => onAction(action.testID) : noAction,
                } : undefined}
            />
        </HappierBodyEdgeContext.Provider>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    // A flow sheet's body: a notice above the rows on the column's edge, a group apart.
    waysList: {
        width: '100%',
        gap: theme.space.s12,
    },
    // Direction A: one centred column over the planet; the headline is art-directed, the doors narrower than it.
    root: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        width: '100%',
        maxWidth: 520,
        alignSelf: 'center',
        gap: theme.space.s24,
    },
    rootCompact: {
        gap: theme.space.s16,
    },
    context: {
        maxWidth: '100%',
        marginBottom: theme.space.s12,
    },
    headingBlock: {
        // The column's width, so the headline's fixed line can fit itself to it (its parts stand by transform).
        alignSelf: 'stretch',
        maxWidth: '100%',
        alignItems: 'center',
        // No vertical gap between the two title lines — matches the brand
        // tagline's `Start coding anywhere. / Continue everywhere.` rhythm, where
        // line-height == font-size and the lines sit flush against each other.
    },
    title: {
        ...Typography.default('semiBold'),
        fontSize: 44,
        // line-height == font-size mirrors the brand tagline (48/48). At 44px
        // this gives the same tight, deliberate vertical spacing the planet
        // tagline uses on the left pane.
        lineHeight: 44,
        // Web draws this at Inter Display (variable optical size), whose own spacing is already tight: −0.015em
        // there; native's static text face keeps −0.035em.
        letterSpacing: Platform.select({ web: -0.66, default: -1.54 }),
        textAlign: 'center',
        color: theme.colors.text.primary,
        // Two short lines split evenly: no word alone on the last line (web; native has no balance).
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    subtitleTitle: {
        ...Typography.default('semiBold'),
        fontSize: 44,
        lineHeight: 44,
        letterSpacing: Platform.select({ web: -0.66, default: -1.54 }),
        textAlign: 'center',
        color: theme.colors.text.secondary,
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    actionStack: {
        gap: theme.space.s12,
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
        alignSelf: 'center',
    },
    // The heading block shares the reserved top of the column with startup policy copy.
    aboveDoors: {
        alignSelf: 'stretch',
        alignItems: 'center',
        gap: theme.space.s24,
    },
    aboveDoorsCompact: {
        gap: theme.space.s16,
    },
    emptyNoticeSlot: {
        position: 'absolute',
    },
    noticeAboveHeading: {
        position: 'absolute',
        bottom: '100%',
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
        alignSelf: 'center',
        paddingBottom: theme.space.s12,
    },
    noticeTail: {
        width: '100%',
        maxWidth: STEP_DOOR_WIDTH_PX,
        marginTop: -theme.space.s24,
        paddingTop: theme.space.s12,
    },
    noticeTailCompact: {
        marginTop: theme.space.s8 - theme.space.s16,
        marginBottom: theme.space.s8,
    },
    noticeTailCard: {
        gap: theme.space.s12,
        marginVertical: -(theme.space.s8 + StyleSheet.hairlineWidth),
    },
    planetCard: {
        paddingVertical: theme.space.s8,
        paddingHorizontal: theme.space.s12,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: theme.borderRadius.lg,
    },
    noticeInColumn: {
        marginBottom: -theme.space.s12,
        paddingBottom: theme.space.s12,
    },
    noticeLines: {
        gap: theme.space.s12,
    },
    ways: {
        width: '100%',
    },
    blocked: {
        width: '100%',
        alignItems: 'center',
        gap: theme.space.s16,
    },
    blockedCopy: {
        alignItems: 'center',
        gap: theme.space.s4,
    },
    blockedTitle: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
        textAlign: 'center',
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    blockedReason: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    // Retry and Choose another Home side by side, sized by their words, centred on the column.
    blockedActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        gap: theme.space.s12,
    },
    doors: {
        gap: theme.space.s12,
        width: '100%',
    },
    quietWays: {
        marginTop: theme.space.s8,
        gap: theme.space.s16,
    },
    // Without doors the named way stands where they would, at the column's first step below the heading.
    quietWaysAlone: {
        marginTop: 0,
    },
    // Lab Approve: 44 px wells 20 px apart on one line, centred under the "or" (a longer row reaches past the doors'
    // width evenly on both sides rather than wrapping under itself).
    // The headline's own sentence (`lead`), well above the doors' subtitles and the trust line (`body`).
    intro: {
        ...Typography.variant('lead'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
        maxWidth: WELCOME_INTRO_WIDTH_PX,
        marginTop: theme.space.s16,
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    introCompact: {
        marginTop: theme.space.s10,
    },
    headlineCompact: {
        fontSize: 40,
        lineHeight: 40,
        letterSpacing: Platform.select({ web: -0.6, default: -1.4 }),
    },
    selfHosting: {
        marginTop: theme.space.s8,
        alignItems: 'center',
    },
    trust: {
        marginTop: theme.space.s4,
        alignItems: 'center',
    },
    trustText: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
        ...HAPPIER_BALANCED_TEXT_WRAP,
    },
    retention: {
        width: '100%',
        paddingTop: theme.space.s16,
    },
}));
