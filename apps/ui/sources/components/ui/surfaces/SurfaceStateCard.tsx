import { HAPPIER_SURFACE_FAILURE_SCENE, HAPPIER_ICON_BUTTON_WELL_SIZE, HAPPIER_STATE_LINE_METRICS, HAPPIER_STATE_SIZE_METRICS, HappierDisclosureToggle, HappierSurfaceState, HappierSurfaceStateFit, HappierSurfaceStateLiveLine, joinHappierFacts, resolveHappierStateFailureGlyph, resolveHappierStateLineGlyphTone, resolveHappierSurfaceStateQuiet, type HappierSceneInput, type HappierStateSize, type HappierSurfaceStateAction, type HappierSurfaceStateBindings, type HappierSurfaceStateKind, type HappierSurfaceStateLive } from '@happier-dev/plugin-ui/presentation';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import * as React from 'react';
import { useReportSurfaceStateContent } from '@happier-dev/plugin-ui/advanced';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover/Popover';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { DisclosedCodeText, useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { BareSectionLineEdge } from '@/components/ui/lists/listPresentation';
import { useSectionLeadingColumn } from '@/components/ui/lists/sectionLeadingColumn';
import { t } from '@/text';

import { readDemoUnavailableSurfaceCopy } from './demoUnavailablePresentation';
import { SurfaceStateSummaryTextStyleContext, usePageSurfaceStateSize, useSurfaceStateCardSize, useSurfaceStateQuietActions } from './surfaceStateSize';
import { useSurfaceStateElapsedSeconds } from './useSurfaceStateElapsedSeconds';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useModalContentId } from '@/modal/ModalProvider';

export type SurfaceStateKind = HappierSurfaceStateKind;
/**
 * The container the state sits in (see `HappierStateSize`), or `line`: the compact in-list variant — one
 * quiet line on the rows' edge (glyph · sentence · inline link) that keeps a section in place when it is
 * loading, empty, failed or denied.
 */
export type SurfaceStateSize = HappierStateSize | 'line';
export type SurfaceStateAccessibilitySemantics = 'status' | 'alert';

export { SurfaceStateContentContext, type SurfaceStateContentReport } from '@happier-dev/plugin-ui/advanced';

export type SurfaceStateAction = HappierSurfaceStateAction & Readonly<{
    shortcutCommandId?: React.ComponentProps<typeof RoundButton>['shortcutCommandId'];
}>;

/** A notice's round recovery: the phone toolbar's well size, so it reads as an object on the line, not a glyph. */
const NOTICE_ROUND_ACTION_PX = HAPPIER_ICON_BUTTON_WELL_SIZE;
const NOTICE_ROUND_ACTION_WELL_STYLE = { width: NOTICE_ROUND_ACTION_PX, height: NOTICE_ROUND_ACTION_PX, borderRadius: NOTICE_ROUND_ACTION_PX / 2 } as const;

const DEFAULT_ICONS: Partial<Record<SurfaceStateKind, IconName>> = {
    empty: 'tray',
    success: 'check-circle',
    warning: 'warning-circle',
};

/** A line's glyph when its kind has no failure glyph; its tint is the shared `resolveHappierStateLineGlyphTone`. */
const LINE_ICONS: Partial<Record<SurfaceStateKind, IconName | null>> = {
    empty: null,
    success: 'check-circle',
    warning: 'warning',
};

/**
 * A wait becomes worth narrating after this long: a first read that answers quickly never shows the
 * line, one that doesn't says so instead of spinning silently (pane-states lab 0, "L").
 */
export const STILL_WAITING_AFTER_MS = 5_000;

/** A present-tense line under the state: "Reconnecting · next try in 8 s", "Still waiting · 12 s". */
export type SurfaceStateLive = HappierSurfaceStateLive;

const stylesheet = StyleSheet.create((theme) => ({
    detail: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        textAlign: 'center',
        marginTop: theme.space.s6,
    },
    quiet: {
        ...Typography.default(),
        color: theme.colors.text.tertiary,
        textAlign: 'center',
    },
    quietLink: {
        ...Typography.default(),
        color: theme.colors.text.secondary,
        textDecorationLine: 'underline',
    },
    /** The inline recovery of a line (lab `.pj-line a`): ink, semibold, a soft hover; the same as the freshness line's. */
    lineAction: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
    /** A cause block's headline (lab o-fail `.cause1 .r-label`): the label step in ink. */
    causeTitle: {
        ...Typography.variant('label'),
        color: theme.colors.text.primary,
    },
    /** A notice's title over its quiet second line: the words in ink, one weight up. */
    lineTitle: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
    /** A state line is prose: proportional figures, so host names and ids keep their natural spacing. */
    lineText: {
        ...Typography.default(),
        color: theme.colors.text.secondary,
    },
    /** The live progress line's figures change in place, so they stay tabular. */
    liveText: {
        ...Typography.default(),
        color: theme.colors.text.secondary,
        fontVariant: ['tabular-nums'],
    },
    summaryTrigger: {
        alignSelf: 'flex-start',
        maxWidth: '100%',
        minWidth: 0,
    },
    summaryDetails: {
        padding: theme.space.s12,
    },
    fullWidth: {
        alignSelf: 'stretch',
        width: '100%',
    },
}));

/**
 * Core's adapter over the ONE shared state composition (`HappierSurfaceState` in plugin-ui, which the
 * public plugin `SurfaceState` renders too; audit XS-3, pane-states lab 0): empty that invites, loading,
 * unavailable/offline, error with cause and recovery, permission denied, and the compact in-list line.
 * This adapter binds core typography, `RoundButton`, glyphs and the canonical {@link EmptyState} tile, and
 * keeps core's lifetimes private: the content-replacement report, the iOS announcer, the "Still waiting"
 * clock and translations. Stale content is not a card but {@link SurfaceFreshnessLine} over the retained
 * content.
 *
 * Size comes from the container: the right sidebar, details drawer and phone panes set it once through
 * `SurfaceStateSizeProvider`, and an explicit `size` wins. A whole-body replacement outside a sized
 * container takes the phone page step on phone, while desktop and other cards keep their unsized centred
 * column. One message per state; the container never resizes around it.
 *
 * i18n is the caller's responsibility: `title` and `reason` are already-translated HUMAN copy (route
 * reason codes through `resolveReasonCopy` first). The raw machine code goes on `diagnosticCode`: it is
 * never the headline, reason or an accessibility label. On a failure card (error, unavailable, warning)
 * it stays behind a quiet, collapsed "Details" disclosure for support and expert users (DESIGN.md "Error
 * and recovery copy"); every card keeps it on a testID marker for QA.
 */
/** The empty leading column a glyphless line keeps among rows that reserve one. */
const EMPTY_LINE_GLYPH = <></>;

type SurfaceStateCardProps = Readonly<{
    testID?: string;
    kind: SurfaceStateKind;
    /** A narrow contribution can disclose the existing card from its own title. */
    summaryTitle?: string;
    /** This state replaces the body; an empty state can use compact room inside a widget group. */
    replacesContent?: boolean;
    /** The recovery is the widget body's one way forward, including when a surrounding surface offers it. */
    ownsWidgetAction?: boolean;
    /** The container step; defaults to the enclosing `SurfaceStateSizeProvider`. */
    size?: SurfaceStateSize;
    /** Existing inline anatomy for a state inside a sheet; whole-pane states stay centered. */
    layout?: 'centered' | 'inline';
    /** `start`: under a page's own header and tabs a whole state stands at the top, never in the middle of a tall panel. */
    placement?: 'center' | 'start';
    /** `menu`: a line state among a transient menu's rows (a picker's empty or failed list) sits on their label edge. */
    lineDensity?: 'menu' | 'catalog';
    /**
     * `notice`: a door-width notice in a centred column (first-open welcome): the title over the reason on its own quiet
     * line, the action as a round icon button flush on the line's end (`actionGlyph`). `after`: the action follows its
     * sentence on one line while both fit ("3 viewed files hidden · Show"). `cause`: a flow step's failure under its
     * fields (lab o-fail): the title over the reason in a lightly tinted block, no glyph, Details and the recovery as
     * words under them. Line size only.
     */
    lineLayout?: 'sentence' | 'notice' | 'after' | 'cause';
    /** A notice's round action: `retry` for Try again, `forward` for the alternative choice. */
    actionGlyph?: 'retry' | 'forward';
    /** Already-translated title: what is here, or what failed, in the person's words. */
    title: string;
    /** Optional glyph decoration inside the existing title Text; semantic copy stays in `title`. */
    titleContent?: React.ReactNode;
    /** Already-translated human explanation — the promise, or the cause (never a raw reason code). */
    reason?: string | null;
    /** Optional glyph decoration inside the existing reason Text; semantic copy stays in `reason`. */
    reasonContent?: React.ReactNode;
    /** Raw machine reason code — collapsed Details disclosure and testID marker only. */
    diagnosticCode?: string | null;
    /** Sanitized diagnostics or correlation shown with the code inside Details; never spoken. */
    diagnosticDetail?: string | null;
    /** Optional sanitized supplemental detail. Never pass a raw machine code. */
    detail?: string;
    /** The one next step (create the first item, retry, check again…). */
    action?: SurfaceStateAction;
    /** A quiet second way forward beside it. */
    secondaryAction?: SurfaceStateAction;
    /** "How it works": a quiet link under the actions, after the {@link note} when there is one. */
    learnMore?: SurfaceStateAction;
    /** A quiet line under the actions: a prerequisite ("Runs on a machine in Personal Home.") or a reassurance ("Nothing is lost."). */
    note?: string;
    /** Controls that belong with the action: a choice it affects, or why it cannot proceed. Directly under the actions, before the note. */
    actionFooter?: React.ReactNode;
    /**
     * The present, under the copy ("Reconnecting · next try in 8 s"). A sized loading state narrates a
     * long wait on its own ("Still waiting · 12 s") unless this is given.
     */
    live?: SurfaceStateLive;
    /** Caller-owned domain summary, after copy/live and before actions. Compact line states omit it. */
    body?: React.ReactNode;
    /** Quiet context for the next action, after the domain summary. */
    actionCaption?: string;
    /**
     * Caller-owned glyph when a surface has a domain-specific icon. `null` on a centred card: its container already
     * draws the picture (a flow sheet's head), so the card draws no glyph or scene of its own.
     */
    icon?: React.ReactNode;
    /** Override the per-kind default glyph. */
    iconName?: IconName;
    /**
     * The Daybreak scene drawn in the glyph's place (plugin-ui scene registry) when the card is centred
     * with room for it; a line or inline card keeps its glyph. Pass a built-in scene id or a scene
     * defined once.
     */
    scene?: HappierSceneInput;
    animationEnabled?: boolean;
    /** Opts this dynamic state into one live-region owner; static cards stay silent by default. */
    accessibilitySemantics?: SurfaceStateAccessibilitySemantics;
}>;

export function SurfaceStateCard({ summaryTitle, ...props }: SurfaceStateCardProps): React.ReactElement {
    return summaryTitle === undefined || props.kind === 'loading'
        ? <SurfaceStateCardBody {...props} />
        : <SurfaceStateSummary title={summaryTitle} card={props} />;
}

function SurfaceStateSummary(props: Readonly<{ title: string; card: SurfaceStateCardProps }>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const textStyle = React.useContext(SurfaceStateSummaryTextStyleContext) ?? stylesheet.lineText;
    const anchorRef = React.useRef<View>(null);
    const close = React.useCallback(() => setOpen(false), []);
    return (
        <>
            <Pressable
                ref={anchorRef}
                testID={props.card.testID ? `${props.card.testID}-summary` : undefined}
                accessibilityRole="button"
                accessibilityLabel={joinHappierFacts(props.title, props.card.reason)}
                accessibilityState={{ expanded: open }}
                accessibilityLiveRegion={props.card.accessibilitySemantics === 'alert' ? 'assertive' : 'polite'}
                onPress={() => setOpen(value => !value)}
                style={stylesheet.summaryTrigger}
            >
                <Text numberOfLines={1} ellipsizeMode="tail" style={textStyle}>{props.title}</Text>
            </Pressable>
            {open ? (
                <Popover
                    open
                    anchorRef={anchorRef}
                    focusReturnRef={anchorRef}
                    accessibilityLabel={props.title}
                    autoFocusOnOpen
                    placement="top"
                    edgePadding={{ horizontal: 8, vertical: 8 }}
                    maxWidthCap={360}
                    backdrop={false}
                    portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'auto' }}
                    onRequestClose={close}
                >
                    {({ maxHeight }) => (
                        <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme">
                            <View style={stylesheet.summaryDetails}>
                                <SurfaceStateCardBody {...props.card} size="line" />
                            </View>
                        </FloatingOverlay>
                    )}
                </Popover>
            ) : null}
        </>
    );
}

function SurfaceStateCardBody(input: SurfaceStateCardProps): React.ReactElement {
    const containerSize = useSurfaceStateCardSize();
    const compactRoom = React.useContext(HappierSurfaceStateFit) === 'compact';
    // The presenter stays mounted when a provider arrives. Ineligible cards use the responsive owner's
    // disabled mode, so they do not subscribe to Dimensions just to keep their unsized presentation.
    const pageSize = usePageSurfaceStateSize(
        input.replacesContent === true && input.size === undefined && containerSize === undefined,
    );
    // The demo's typed cause has one presentation wherever it lands: "Not in the demo" with Get Happier,
    // in the caller's container and size, without its domain copy or diagnostics.
    const demo = readDemoUnavailableSurfaceCopy(input.diagnosticCode);
    const props: SurfaceStateCardProps = demo ? {
        testID: input.testID, replacesContent: input.replacesContent, size: input.size, layout: input.layout,
        lineDensity: input.lineDensity, accessibilitySemantics: input.accessibilitySemantics, ...demo,
    } : input;
    const { theme } = useUnistyles();
    const size = props.size ?? containerSize
        ?? (props.replacesContent && pageSize === 'phone' ? pageSize : undefined);
    const reportedEmpty = (props.kind === 'empty' || (props.kind === 'unavailable' && size !== 'line')) && props.body === undefined;
    useReportSurfaceStateContent(props.replacesContent === true, reportedEmpty, size === 'line', props.kind === 'loading', props.ownsWidgetAction);
    const failureGlyph = resolveHappierStateFailureGlyph(props.kind);
    const kindIconName = failureGlyph ? resolvePluginUiIconName(failureGlyph) : undefined;
    const animationEnabled = props.animationEnabled !== false;
    // Among rows that reserve a glyph column, a line without a glyph keeps that column empty, so its sentence starts on
    // the rows' titles like a glyph-led line beside it ("No workflows run here yet." under "Workflow starts need…").
    const reservesLeadingColumn = useSectionLeadingColumn(false);

    const accessibilityAnnouncement = [props.title, props.reason, props.detail]
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value))
        .join('. ');
    const lastIosAnnouncementRef = React.useRef<string | null>(null);

    // iOS has no live regions, so the card speaks through the canonical announcer on
    // mount and whenever its semantics or text change; web/Android use the live
    // region the shared composition puts on its root (assertive for alerts, polite for status).
    React.useEffect(() => {
        if (Platform.OS !== 'ios' || !props.accessibilitySemantics) return;
        const transitionKey = `${props.accessibilitySemantics}\u0000${accessibilityAnnouncement}`;
        if (lastIosAnnouncementRef.current === transitionKey) return;
        lastIosAnnouncementRef.current = transitionKey;
        announceAccessibilityMessage(accessibilityAnnouncement);
    }, [accessibilityAnnouncement, props.accessibilitySemantics]);

    const bindings = useSurfaceStateBindings(props.testID, animationEnabled, props.title);
    // A container that never owns its page's primary (a widget card) offers every state's way forward quiet:
    // the shared composition draws a step that is not an invitation in the secondary tone.
    const quietActions = useSurfaceStateQuietActions();
    const action = quietActions && props.action ? { ...props.action, invitation: false } : props.action;
    const shared = {
        testID: props.testID,
        kind: props.kind,
        action,
        secondaryAction: props.secondaryAction,
        diagnosticCode: props.diagnosticCode,
        diagnosticDetail: props.diagnosticDetail,
        accessibilitySemantics: props.accessibilitySemantics,
        bindings,
    } as const;

    if (size === 'line') {
        const lineIconName = props.iconName ?? kindIconName ?? LINE_ICONS[props.kind];
        const lineTone = resolveHappierStateLineGlyphTone(props.kind);
        const lineTint = lineTone === 'danger'
            ? theme.colors.state.danger.foreground
            : lineTone === 'warning'
                ? theme.colors.state.warning.foreground
                : theme.colors.text.tertiary;
        const lineGlyph = props.kind === 'loading' ? (
            <ActivitySpinner
                testID={props.testID ? `${props.testID}-loading-spinner` : undefined}
                size={HAPPIER_STATE_LINE_METRICS.glyphPx - 2}
                color={theme.colors.text.tertiary}
                animationEnabled={animationEnabled}
            />
        ) : props.icon ?? (lineIconName
            ? <Icon name={lineIconName} size={HAPPIER_STATE_LINE_METRICS.glyphPx} color={lineTint} />
            : reservesLeadingColumn ? EMPTY_LINE_GLYPH : undefined);
        const cause = props.lineLayout === 'cause';
        // A title that is already a whole sentence ends itself; the reason follows as the next one.
        const reasonSeparator = /[。！？]$/.test(props.title) ? '' : /[.!?]$/.test(props.title) ? ' ' : ' · ';
        const line = (
            <HappierSurfaceState
                {...shared}
                size="line"
                fillsContainer={props.replacesContent}
                lineDensity={props.lineDensity}
                glyph={cause ? undefined : lineGlyph}
                lineAppearance={cause ? 'cause' : undefined}
                lineText={props.lineLayout === 'notice' || cause
                    ? props.titleContent ?? props.title
                    : <>{props.titleContent ?? props.title}{props.reason ? (props.reasonContent != null ? <>{reasonSeparator}{props.reasonContent}</> : `${reasonSeparator}${props.reason}`) : null}</>}
                lineSubtitle={props.lineLayout === 'notice' || cause ? props.reasonContent ?? props.reason : undefined}
                lineActionGlyph={props.lineLayout === 'notice' ? props.actionGlyph : undefined}
                lineActionPlacement={props.lineLayout === 'after' ? 'after' : undefined}
            />
        );
        // Among a bare page section's rows the line stands on the rows' own text edge (`BareSectionLineEdge`).
        return <BareSectionLineEdge enabled={!props.replacesContent && props.lineDensity === undefined}>{line}</BareSectionLineEdge>;
    }

    const metrics = size ? HAPPIER_STATE_SIZE_METRICS[size] : null;
    const emptyScene = quietActions && reportedEmpty && props.kind === 'empty' && props.replacesContent
        ? 'firstRun' : undefined;
    // The demo's boundary keeps its calm glyph: it is not a failure, so it never draws the failed scene.
    // A failure that replaces the whole body is a surface that could not load at every width: a desktop page's unsized
    // card draws the same failed scene as its phone step, never the offline cloud its kind glyph means (VC p303). A
    // caller's own glyph still wins on an unsized card.
    const wholeSurface = metrics !== null || (props.replacesContent === true && props.iconName === undefined && props.icon === undefined);
    // A one-row card has no room for a picture beside its way forward.
    const pictured = props.icon !== null && !(compactRoom && props.action !== undefined);
    const scene = !pictured ? undefined : props.scene ?? emptyScene ?? (!demo && wholeSurface && props.layout !== 'inline' && (props.kind === 'error' || props.kind === 'unavailable')
        ? HAPPIER_SURFACE_FAILURE_SCENE : undefined);
    const glyphSize = props.layout === 'inline' ? HAPPIER_STATE_LINE_METRICS.glyphPx : metrics?.glyphPx ?? 32;
    // Every kind shares the empty-state anatomy. The glyph stays calm in the secondary colour; the
    // title carries the trouble, so a failure is never a red "!" on a muted card.
    const glyph = props.kind === 'loading' ? (
        <ActivitySpinner
            testID={props.testID ? `${props.testID}-loading-spinner` : undefined}
            size={metrics ? glyphSize - 4 : 28}
            color={theme.colors.text.secondary}
            animationEnabled={animationEnabled}
        />
    ) : !pictured ? null : props.icon !== undefined ? props.icon : (
        <Icon
            name={props.iconName ?? kindIconName ?? DEFAULT_ICONS[props.kind]!}
            size={glyphSize}
            color={theme.colors.text.secondary}
        />
    );
    // A sized loading state narrates a long wait on its own unless the caller says the present.
    const live = props.live
        ?? (props.kind === 'loading' && size && animationEnabled
            ? <SurfaceStateStillWaiting testID={props.testID} size={size} bindings={bindings} />
            : undefined);
    const reason = props.detail ? <Text>
        {props.reasonContent ?? (props.reason ? <Text>{props.reason}</Text> : null)}
        {props.reasonContent != null || props.reason ? '\n' : null}
        <Text testID={props.testID ? `${props.testID}-detail` : undefined} style={stylesheet.detail}>{props.detail}</Text>
    </Text> : props.reasonContent ?? props.reason;
    const tileBindings: HappierSurfaceStateBindings = {
        ...bindings,
        // Core's tile: the canonical EmptyState over the shared info tile, in core typography.
        renderTile: (tile) => tile.layout === 'inline' ? (
            <EmptyState
                layout="inline"
                icon={tile.glyph}
                title={props.title}
                titleContent={props.titleContent}
                subtitle={reason}
                titleTestID={tile.titleTestID}
                subtitleTestID={props.reason != null ? tile.reasonTestID : undefined}
                paddingHorizontal={0}
                paddingVertical={0}
            />
        ) : (
            <EmptyState
                size={metrics ? tile.size : undefined}
                quietTitle={tile.quietTitle}
                icon={tile.glyph}
                scene={scene}
                sceneTestID={props.testID ? `${props.testID}-scene` : undefined}
                animationEnabled={props.animationEnabled}
                title={props.title}
                titleContent={props.titleContent}
                subtitle={reason}
                titleTestID={tile.titleTestID}
                subtitleTestID={props.reason != null ? tile.reasonTestID : undefined}
                paddingHorizontal={metrics ? 0 : undefined}
                action={tile.action}
            />
        ),
    };
    return (
        <HappierSurfaceState
            {...shared}
            size={size}
            layout={props.layout}
            placement={props.placement}
            glyph={glyph}
            live={live}
            body={props.body}
            actionCaption={props.actionCaption}
            note={props.note}
            actionFooter={props.actionFooter}
            learnMore={props.learnMore}
            bindings={tileBindings}
        />
    );
}

/** Core's typography, buttons, spinner and disclosure for the shared state composition. */
function useSurfaceStateBindings(testID: string | undefined, animationEnabled: boolean, title: string): HappierSurfaceStateBindings {
    const { theme } = useUnistyles();
    const disclosure = useCoreDisclosureToggleBinding();
    return React.useMemo<HappierSurfaceStateBindings>(() => ({
        renderText: ({ role, metrics, align, testID: textTestID, onPress, children }) => {
            if (role === 'details') return disclosure.renderLabel(children);
            if (role === 'quietLink') {
                return <Text testID={textTestID} accessibilityRole="link" onPress={onPress} style={stylesheet.quietLink}>{children}</Text>;
            }
            const roleStyle = role === 'lineAction' ? stylesheet.lineAction : role === 'lineTitle' ? stylesheet.lineTitle
                : role === 'causeTitle' ? stylesheet.causeTitle : role === 'quiet' ? stylesheet.quiet
                : role === 'live' ? stylesheet.liveText : stylesheet.lineText;
            return <Text testID={textTestID} style={[roleStyle, metrics, role === 'quiet' && align === 'start' ? { textAlign: 'auto' } : null]}>{children}</Text>;
        },
        renderButton: ({ action, emphasis, tone, compact, fullWidth, testID: buttonTestID }) => (
            <RoundButton
                testID={buttonTestID}
                shortcutCommandId={(action as SurfaceStateAction).shortcutCommandId}
                disabled={action.disabled}
                loading={action.busy}
                // Pointer panes keep a compact action; phone controls keep their touch-sized anatomy,
                // and a column-wide action is a form action, so it takes the form control's height.
                size={compact ? 'mini' : fullWidth ? 'normal' : 'small'}
                display={emphasis === 'secondary' ? 'inverted' : tone === 'filled' ? undefined : 'secondary'}
                textStyle={emphasis === 'secondary' ? Typography.default() : undefined}
                title={action.label}
                accessibilityLabel={action.label}
                style={fullWidth ? stylesheet.fullWidth : undefined}
                action={(event) => Promise.resolve(action.onPress(event))}
            />
        ),
        renderSpinner: (sizePx) => (
            <ActivitySpinner size={sizePx} color={theme.colors.text.secondary} animationEnabled={animationEnabled} />
        ),
        renderTile: () => null,
        // A reason code is a diagnostic: "Technical details" by the disclosure label rule (UI refinements 2026-11-24).
        detailsLabel: t('approvals.technicalDetails'),
        // Quiet disclosure for the raw reason code: collapsed by default so the card leads with human
        // copy, one tap away when someone needs to report or debug.
        renderDetailsCaret: disclosure.renderCaret,
        renderDetailsToggle: props => <SurfaceStateDetailsToggle {...props} title={title} />,
        focusRing: disclosure.focusColor,
        renderDetailsCode: (detail, align = 'center') => (
            <DisclosedCodeText testID={testID ? `${testID}-details-code` : undefined} align={align === 'center' ? 'center' : undefined}>{detail}</DisclosedCodeText>
        ),
        pressedFill: theme.colors.surface.pressed,
        causeFill: theme.colors.state.danger.tint,
        // The notice's round button is an Element on its page: glass over an atmosphere, solid elsewhere.
        renderRoundAction: ({ action, glyph, testID: actionTestID }) => (
            <GlassSurface surfaceGroup="card" nested finishRole={null} style={NOTICE_ROUND_ACTION_WELL_STYLE}>
            <IconButton
                testID={actionTestID}
                shortcutCommandId={(action as SurfaceStateAction).shortcutCommandId}
                size={NOTICE_ROUND_ACTION_PX}
                iconName={glyph === 'retry' ? 'arrow-clockwise' : 'caret-right'}
                accessibilityLabel={action.label}
                tooltip={action.label}
                disabled={action.disabled}
                busy={action.busy}
                onPress={(event) => { void action.onPress(event); }}
            />
            </GlassSurface>
        ),
    }), [animationEnabled, disclosure, testID, theme, title]);
}

/** The shared disclosure owns its state: a press opens it directly, and agents reach the same toggle as a mounted command. */
function SurfaceStateDetailsToggle(props: React.ComponentProps<typeof HappierDisclosureToggle> & Readonly<{ title: string }>) {
    const { title, ...toggleProps } = props;
    const modalId = useModalContentId();
    useCurrentUiContextLocalCommands([{ key: 'toggle', title: `${title}: ${props.label}`, invoke: props.onPress }],
        { foregroundOverlay: modalId !== null });
    return <HappierDisclosureToggle {...toggleProps} />;
}

/**
 * The live "Still waiting · 12 s" line of a sized loading state. A leaf with its own clock, so the tick
 * re-renders only this line; it mounts only while a sized loading state is visible and animated.
 */
function SurfaceStateStillWaiting(props: Readonly<{
    testID?: string;
    size: HappierStateSize;
    bindings: HappierSurfaceStateBindings;
}>): React.ReactElement {
    const elapsedSeconds = useSurfaceStateElapsedSeconds();
    const noticeable = elapsedSeconds >= STILL_WAITING_AFTER_MS / 1_000;
    return (
        <View
            testID={props.testID ? `${props.testID}-live-slot` : undefined}
            accessibilityElementsHidden={!noticeable}
            importantForAccessibility={noticeable ? 'auto' : 'no-hide-descendants'}
            aria-hidden={!noticeable}
        >
            <HappierSurfaceStateLiveLine
                testID={props.testID}
                // Keep the shared text line's height from first paint without announcing a wait early.
                live={{ text: noticeable ? t('surfaceState.stillWaiting', { seconds: elapsedSeconds }) : '\u00a0' }}
                metrics={resolveHappierSurfaceStateQuiet(props.size).metrics}
                bindings={props.bindings}
            />
        </View>
    );
}
