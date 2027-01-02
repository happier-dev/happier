import * as React from 'react';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { View, type LayoutChangeEvent } from 'react-native';
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';

import { INSTRUMENT_DURATIONS, staggerDelayForIndex, useMotionPreferences } from '@/components/instrument';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { WORK_STATUS_WORKING_SPINNER_VARIANT } from '@/components/work/status/workStatusTreatment';
import { formatTranscriptNavigationDuration } from '@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateSummaryTextStyleContext } from '@/components/ui/surfaces/surfaceStateSize';
import { ACCESSIBILITY_TEXT_GROWTH_FROM } from '@/constants/Typography';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import type { Metadata } from '@happier-dev/session-core/state';
import type { CurrentSessionRunnerProcessIdentity } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { useSetting } from '@/sync/domains/state/storage';
import type { ConnectedServiceQuotaGaugeViewModel } from '@/sync/domains/connectedServices/connectedServiceQuotaGauge';
import { t } from '@/text';
import { RetryStatusText } from '../../presentation/RetryStatusText';

import type { AgentInputStatusBadge as AgentInputStatusBadgeDescriptor, AgentInputStatusRegion } from '../agentInputContracts';
import { AgentInputStatusBadge } from '../status/AgentInputStatusBadge';

const EMPTY_STATUS_BADGES: ReadonlyArray<AgentInputStatusBadgeDescriptor> = Object.freeze([]);
import { AgentInputContentPopover } from '../components/AgentInputContentPopover';
import { getContextWarning } from '../contextWarning';
import { resolveContextWarningWindowTokens } from '../resolveContextWarningWindowTokens';
import { ContextGaugeInstrument } from './ContextGaugeInstrument';
import { GitDeltaInstrument } from './GitDeltaInstrument';
import { QuotaRingInstrument } from './QuotaRingInstrument';
import { GuardCountdown } from '@/components/machines/guard/GuardCountdown';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { createHoverPreviewScope } from '@/components/ui/popover/useHoverPreviewPopover';

import { instrumentStripStyles } from './instrumentStripStyles';
import { useInstrumentStripModel } from './useInstrumentStripModel';
import { InstrumentFrame } from './InstrumentFrame';
import { shouldCompactStatusRowActions, StatusRowCompactActionsContext } from './statusRowTrailingActions';
import { HAPPIER_COMPOSER_STATUS_BADGE_METRICS, HappierPressable, resolveHappierRowTextGrowth, useHappierHostFontScale } from '@happier-dev/plugin-ui/presentation';

/** Below this available width, instruments drop their labels/icons to icon-only. */
const COMPACT_WIDTH = 360;
/** Below this available width, the cluster collapses behind a "•••" popover. */
const COLLAPSE_WIDTH = 300;
/** About four letters and an ellipsis: with less, the status says nothing and takes the strip's first row instead. */
const READABLE_STATUS_WIDTH = 48;
/** About a dozen letters: a goal or workflow beside the status that has less room for its words loses its meaning. */
const READABLE_BADGE_WORDS_WIDTH = 72;
/** Less than any label's letters take on average, so a badge that shows its whole label never counts as cut. Its caret is slack too. */
const NARROWEST_LETTER_WIDTH = 5;

/** A work item this short ("Goal complete") shows its whole label; a longer one may shorten to `READABLE_BADGE_WORDS_WIDTH`. */
const WHOLE_BADGE_LABEL_LENGTH = 16;

/** The width under which a badge beside the status no longer says its words; a quiet note or a question may shorten. */
function readableBadgeWidth(badge: AgentInputStatusBadgeDescriptor): number {
    if (badge.emphasis === 'quiet' || badge.dismiss) return 0;
    const { paddingLeft, paddingRight, gap, iconSize } = HAPPIER_COMPOSER_STATUS_BADGE_METRICS;
    return paddingLeft + paddingRight + (badge.icon ? iconSize + gap : 0)
        + Math.min(READABLE_BADGE_WORDS_WIDTH, badge.label.length * NARROWEST_LETTER_WIDTH);
}

/** Two lines of the status text. A sentence that wraps further beside others takes the strip's first row. */
const STATUS_BESIDE_OTHERS_MAX_HEIGHT = 40;

/**
 * One item of the collapsible cluster. A narrow strip takes its width back from the items that
 * `yield` first (plain values and quiet notes) and leaves the rest whole: a
 * prominent badge keeps its label, a gauge its readout.
 */
type StripInstrument = Readonly<{ node: React.ReactNode; yields: boolean; presentsImmediately?: true }>;

/** One action ending the composer's status line, drawn by the shared text link. */
export type SessionInstrumentStripLineAction = Readonly<{
    label: string;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
    /** The label is a name (an account's) that gives way first, with an ellipsis, so the line stays one line. */
    truncates?: boolean;
}>;

export type SessionInstrumentStripConnectionStatus = Readonly<{
    text: string;
    /** Why, in quiet ink on the lines under `text`. */
    reason?: string;
    /** Where a wrapping line stops growing over the page behind it; its host then offers the whole words (`secondaryAction`, `detailsAction`). */
    maxLines?: number;
    color: string;
    dotColor: string;
    isPulsing?: boolean;
    /** Keep the full explanation visible when it describes the consequence of the action. */
    wrapText?: boolean;
    /** On a phone a long action goes below the sentence instead of squeezing it into a narrow column. */
    wrapAction?: boolean;
    action?: SessionInstrumentStripLineAction;
    /** A second way forward after the action (Sign in beside a connected account's one-tap switch); quiet. */
    secondaryAction?: SessionInstrumentStripLineAction;
    /** Technical details after the recovery choices. */
    detailsAction?: SessionInstrumentStripLineAction;
    /** The longer explanation behind a short line: the shared tooltip on hover/focus, and read with the line. */
    detail?: string;
    /** A coming stop (plan 50 G3-5): the text is followed by a countdown that ticks in its own leaf. */
    countdownTo?: number;
    nextRetryAtMs?: number;
    retryStatusSuffix?: string;
    /**
     * The Agent works: the turning ring takes the dot's place. `word` opens `text`; the turn's time, when its start is
     * known, follows it in its own ticking leaf ("Working · 1m 12s · 2 queued").
     */
    working?: Readonly<{ word: string; sinceMs: number | null }>;
    /** The line's moment (the guard's warning, stopped, waking); a change cross-fades the line (plan 50 GM). */
    transitionKey?: string;
}>;

/** The turn's length after the working word; nothing in its first second. */
function WorkingTime(props: Readonly<{ sinceMs: number }>) {
    const duration = formatTranscriptNavigationDuration(useElapsedTime(props.sinceMs) * 1_000);
    return duration === null ? null : <>{` · ${duration}`}</>;
}

/** A line with a detail keeps its short text in place and offers the detail through the shared tooltip. */
function wrapConnectionDetail(line: React.ReactElement, status: SessionInstrumentStripConnectionStatus): React.ReactElement {
    if (!status.detail) return line;
    return (
        <Tooltip testID="agent-input-connection-detail" label={status.detail}
            accessibilityLabel={`${status.text}. ${status.detail}`}
            style={status.action?.truncates ? instrumentStripStyles.connectionTextKept : instrumentStripStyles.connectionTextHost}>
            {line}
        </Tooltip>
    );
}

export type SessionInstrumentStripPermission = Readonly<{
    label: string;
    color: string;
}>;

export type SessionInstrumentStripQuota = Readonly<{
    viewModel: ConnectedServiceQuotaGaugeViewModel;
    onRecoveryCreditPress?: () => void;
    recoveryCreditPending?: boolean;
}> | Readonly<{
    /** The first quota read failed (the usage owner's `quotaReadFailed`): never drawn as "no quota". */
    readFailed: true;
    /** The owner's next read, where it has one. */
    onRetry?: (() => void) | null;
}>;

export type SessionInstrumentStripProps = Readonly<{
    serverId?: string;
    sessionId?: string;
    agentId?: string | null;
    agentTargetKey?: string | null;
    metadata?: Metadata | null;
    sessionActive?: boolean;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    connectionStatus?: SessionInstrumentStripConnectionStatus | null;
    permission?: SessionInstrumentStripPermission | null;
    quota?: SessionInstrumentStripQuota | null;
    statusBadges?: ReadonlyArray<AgentInputStatusBadgeDescriptor>;
    /** Admitted Composer regions; their surfaces own public ComposerStatusBadge items. */
    statusRegions?: readonly AgentInputStatusRegion[];
    statusTrailingActions?: React.ReactNode;
    activeStatusBadgeKey?: string | null;
    onActiveStatusBadgeKeyChange?: (key: string | null) => void;
    onGitPress?: () => void;
    /**
     * With nothing to show, take no height instead of reserving the row. A host that places the
     * composer in a page (Home) uses it so the card sits on the section's edge; `/new` and sessions
     * keep the reserved row so status arriving later does not move the card.
     */
    collapseWhenEmpty?: boolean;
    /**
     * The card's content inset when the host draws its composer narrower than the strip's own (a phone's card puts
     * its content on 28): the line keeps starting over the field's first letter and the chips' first glyph.
     */
    contentInsetX?: number;
}>;

/**
 * The session "instrument strip": connection status on the left, a right-aligned
 * cluster of live instruments (context gauge · quota ring · git ± · extension
 * badges · permission chip). Subscribes to the store directly (F-UI-11): usage
 * ticks re-render only this strip, never the memoized composer.
 */
export const SessionInstrumentStrip = React.memo(function SessionInstrumentStrip(props: SessionInstrumentStripProps) {
    const { theme } = useUnistyles();
    const motion = useMotionPreferences();
    const alwaysShowContextSize = useSetting('alwaysShowContextSize') === true;
    const showUsageLabels = useSetting('sessionUsageGaugeLabels') === true;
    // The in-app size times the system size a native host adds. At the accessibility sizes the status line stacks
    // above the instruments and wraps, rather than giving way to them letter by letter ("Ready" read "F…").
    const uiFontScale = useLocalSetting('uiFontScale');
    const lineStacks = resolveHappierRowTextGrowth(uiFontScale, useHappierHostFontScale(uiFontScale)) > ACCESSIBILITY_TEXT_GROWTH_FROM;
    const accountScopeResolution = useServerCredentialAccountScopeResolution(props.serverId);
    const accountScope = props.serverId === undefined ? undefined
        : accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null;

    const model = useInstrumentStripModel({
        accountScope,
        sessionId: props.sessionId,
        serverId: props.serverId,
        agentId: props.agentId,
        agentTargetKey: props.agentTargetKey,
        metadata: props.metadata,
        sessionActive: props.sessionActive,
        currentRunnerProcessIdentity: props.currentRunnerProcessIdentity,
    });

    const [usagePopoverScope] = React.useState(() => createHoverPreviewScope(motionTokens.overlay.popover.hoverOpenDelayMs));
    React.useEffect(() => () => usagePopoverScope.dispose(), [usagePopoverScope]);

    // Measured available width drives the overflow modes (never guessed).
    const [availableWidth, setAvailableWidth] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        setAvailableWidth((previous) => (previous !== null && Math.abs(previous - width) < 1 ? previous : width));
    }, []);
    const isCompact = availableWidth !== null && availableWidth < COMPACT_WIDTH;
    const isPhoneRow = availableWidth !== null && shouldCompactStatusRowActions(availableWidth);
    const wrapsAction = props.connectionStatus?.wrapAction === true && isPhoneRow;
    // Two ways on never fit beside a phone's sentence: together they take the line under it.
    const actionsBelow = props.connectionStatus?.detailsAction !== undefined
        || (wrapsAction && props.connectionStatus?.secondaryAction !== undefined);
    const isCollapsed = availableWidth !== null && availableWidth < COLLAPSE_WIDTH;
    const recovery = props.connectionStatus?.action;
    const connectionActions = recovery ? (
        <>
            <View style={recovery.truncates || wrapsAction ? instrumentStripStyles.connectionActionHost : undefined}>
                <TextLinkButton testID={recovery.testID ?? 'agent-input-connection-recovery'}
                    tone="strong" size="meta" label={recovery.label} onPress={recovery.onPress} disabled={recovery.disabled} />
            </View>
            {[props.connectionStatus?.secondaryAction, props.connectionStatus?.detailsAction].map(action => action ? (
                <View key={action.testID ?? action.label}>
                    <TextLinkButton testID={action.testID ?? 'agent-input-connection-secondary'}
                        tone="quiet" size="meta" label={action.label} onPress={action.onPress} disabled={action.disabled} />
                </View>
            ) : null)}
        </>
    ) : null;

    // Status-badge popover state (moved verbatim from the composer status container).
    const statusBadgeAnchorRef = React.useRef<any>(null);
    const stripRowRef = React.useRef<any>(null);
    const [uncontrolledActiveKey, setUncontrolledActiveKey] = React.useState<string | null>(null);
    const activeStatusBadgeKey = props.activeStatusBadgeKey !== undefined
        ? props.activeStatusBadgeKey
        : uncontrolledActiveKey;
    const setActiveStatusBadgeKey = props.onActiveStatusBadgeKeyChange ?? setUncontrolledActiveKey;
    const closeStatusBadgePopover = React.useCallback(
        () => setActiveStatusBadgeKey(null),
        [setActiveStatusBadgeKey],
    );
    const activeStatusBadge = React.useMemo(
        () => (activeStatusBadgeKey
            ? props.statusBadges?.find((badge) => badge.key === activeStatusBadgeKey) ?? null
            : null),
        [activeStatusBadgeKey, props.statusBadges],
    );

    const contextGaugeStyle = motion.contextGaugeStyle;
    const isStreaming = props.connectionStatus?.isPulsing === true;

    // Legacy "text" context style: render today's colored warning line.
    const contextTextWarning = React.useMemo(() => {
        if (contextGaugeStyle !== 'text' || !props.agentId) return null;
        const windowTokens = resolveContextWarningWindowTokens({
            accountScope,
            agentId: props.agentId,
            agentTargetKey: props.agentTargetKey,
            metadata: props.metadata ?? null,
            sessionActive: props.sessionActive,
            currentRunnerProcessIdentity: props.currentRunnerProcessIdentity,
            usageData: model.context
                ? {
                    contextSize: model.context.usedTokens,
                    ...(typeof model.context.windowTokens === 'number'
                        ? { contextWindowTokens: model.context.windowTokens }
                        : {}),
                }
                : undefined,
        });
        return getContextWarning({
            contextPercentUsed: model.context?.usedPct ?? 0,
            contextSize: model.context?.usedTokens ?? 0,
            contextWindowTokens: windowTokens,
            baselineTokens: model.context?.baselineTokens,
            contextSnapshotStale: model.context?.stale ?? false,
            alwaysShow: alwaysShowContextSize,
            theme,
        });
    }, [
        accountScope,
        alwaysShowContextSize,
        contextGaugeStyle,
        model.context,
        props.agentId,
        props.agentTargetKey,
        props.metadata,
        props.currentRunnerProcessIdentity,
        props.sessionActive,
        theme,
    ]);

    const showContextGauge = contextGaugeStyle === 'gauge' && model.context !== null;
    // T3.1 gate: visible whenever the session is a repo (useHasMeaningfulScmStatus
    // semantics — summary !== null); a clean repo renders the lone branch icon.
    const showGit = model.git !== null;
    const showQuota = props.quota != null;
    const allBadges = props.statusBadges ?? EMPTY_STATUS_BADGES;
    // On a phone's row a quiet note stands beside the status like a work item, so it shortens to its mark before
    // the sentence or its action loses a letter. A strip narrow enough for the "•••" chip keeps it there.
    const notesYieldToStatus = props.connectionStatus != null && isPhoneRow && !isCollapsed;
    const standsWithStatus = (badge: AgentInputStatusBadgeDescriptor) =>
        badge.placement === 'withStatus' || (notesYieldToStatus && badge.emphasis === 'quiet');
    const badges = allBadges.filter((badge) => !standsWithStatus(badge));
    const workBadges = allBadges.filter(standsWithStatus);

    // Badges that stay whole can leave the sentence, or the goal beside it, no room at all. Measured once per content
    // and width, so the row the sentence then gets for itself does not send it back.
    const rowContent = JSON.stringify([availableWidth, props.connectionStatus?.text, props.connectionStatus?.reason, props.connectionStatus?.action?.label,
        allBadges.map((badge) => badge.label)]);
    const [crowdedRowContent, setCrowdedRowContent] = React.useState<string | null>(null);
    const statusTakesRow = lineStacks || crowdedRowContent === rowContent;
    // On a phone that row is the sentence's alone: its action and the work items open the next one, beside the instruments.
    const othersTakeNextRow = statusTakesRow && isPhoneRow && !actionsBelow && props.connectionStatus?.wrapText === true;
    // The changed lines give way before the words of the goal or workflow beside the status, once per content and width.
    // Their digits decide that width, so an Agent's next edit does not bring them back to be measured again.
    const git = model.git;
    const countsContent = `${rowContent}:${[git?.linesAdded, git?.linesRemoved, git?.changedFiles].map((count) => count ? String(count).length : 0)}`;
    const [crowdedCountsContent, setCrowdedCountsContent] = React.useState<string | null>(null);
    const countsCanGiveWay = git !== null && (git.hasLineChanges || git.hasAnyChanges) && availableWidth !== null && !isCollapsed
        && !statusTakesRow && workBadges.some((badge) => readableBadgeWidth(badge) > 0);
    const countsGiveWay = countsCanGiveWay && crowdedCountsContent === countsContent;
    const staysWhole = availableWidth !== null && !isCollapsed && !statusTakesRow
        && workBadges.some((badge) => readableBadgeWidth(badge) > 0 && badge.label.length <= WHOLE_BADGE_LABEL_LENGTH);
    // "Runs on …" must stay fully visible, so it never gives the sentence room, and sizes reported before the strip's own
    // new width are not reported again: beside it the sentence is measured anew per content and width. Every other badge
    // shortens its own label; beside those a few letters and the action are enough, as the row stays one line (owner 2026-11-11).
    // A sentence that wraps has no such end: nothing beside it gives way, so it is measured anew too.
    const measuresStatusAnew = props.connectionStatus?.wrapText === true || allBadges.some((badge) => badge.labelNumberOfLines === 0);
    // A word of up to eight letters ("Ready") is narrower than that by itself.
    const giveCrampedStatusItsRow = ({ width, height }: Readonly<{ width: number; height: number }>) => {
        if ((width < READABLE_STATUS_WIDTH && (props.connectionStatus?.text.length ?? 0) > 8)
            || (props.connectionStatus?.wrapText === true && height > STATUS_BESIDE_OTHERS_MAX_HEIGHT)) setCrowdedRowContent(rowContent);
    };
    // The first measurement of the text can arrive before the strip's own width, and an unchanged one is not reported
    // again. A narrow strip then shortens its actions and badges, which measures the text anew.
    const statusTextBeforeWidth = React.useRef<Readonly<{ width: number; height: number }> | null>(null);
    const onStatusTextLayout = (event: LayoutChangeEvent) => {
        if (availableWidth === null) statusTextBeforeWidth.current = event.nativeEvent.layout;
        else giveCrampedStatusItsRow(event.nativeEvent.layout);
    };
    React.useLayoutEffect(() => {
        if (availableWidth === null || statusTextBeforeWidth.current === null) return;
        if (!shouldCompactStatusRowActions(availableWidth)) giveCrampedStatusItsRow(statusTextBeforeWidth.current);
        statusTextBeforeWidth.current = null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the strip learns its width
    }, [availableWidth]);

    const entranceEnabled = motion.entrance.kind === 'travel' && !motion.reduceMotion;

    // The collapsible instruments (context/quota/git/badges). Permission never
    // collapses. Built per compactness so the <300px overflow popover can list
    // the FULL-SIZE variants while the inline row uses the measured compactness.
    const renderBadge = (badge: AgentInputStatusBadgeDescriptor): React.ReactElement => {
        const { key, renderPopover, onPress, placement: _placement, ...rest } = badge;
        return (
            <AgentInputStatusBadge
                key={`badge-${key}`}
                anchorRef={renderPopover && activeStatusBadgeKey === key ? statusBadgeAnchorRef : undefined}
                onPress={renderPopover
                    ? () => {
                        setActiveStatusBadgeKey(activeStatusBadgeKey === key ? null : key);
                        onPress?.();
                    }
                    : onPress}
                renderPopover={renderPopover}
                // The strip owns whether a badge's popover is open, so it announces that to assistive tech.
                accessibilityState={renderPopover ? { expanded: activeStatusBadgeKey === key } : undefined}
                {...rest}
            />
        );
    };
    const buildCollapsibleInstruments = (compact: boolean): StripInstrument[] => {
        const instruments: StripInstrument[] = [];
        if (showContextGauge && model.context) {
            instruments.push({
                yields: false,
                node: (
                    <ContextGaugeInstrument
                        key="context"
                        model={model.context}
                        showPercentText={!compact}
                        showLabel={showUsageLabels}
                        isStreaming={isStreaming}
                        onRefresh={model.refreshContextUsage}
                        popoverScope={usagePopoverScope}
                    />
                ),
            });
        } else if (contextGaugeStyle === 'text' && contextTextWarning) {
            instruments.push({
                yields: true,
                node: (
                    <Text
                        key="context-text"
                        style={[instrumentStripStyles.instrumentValueText, { color: contextTextWarning.color }]}
                        numberOfLines={1}
                    >
                        {contextTextWarning.text}
                    </Text>
                ),
            });
        }
        if (showQuota && props.quota) {
            const quota = props.quota;
            const ringProps = 'readFailed' in quota
                ? { viewModel: null, onRetry: quota.onRetry }
                : quota;
            instruments.push({
                yields: false,
                node: (
                    <QuotaRingInstrument
                        key="quota"
                        {...ringProps}
                        metadata={props.metadata}
                        agentId={props.agentId}
                        showProviderGlyph={!compact}
                        showLabels={showUsageLabels}
                        popoverScope={usagePopoverScope}
                    />
                ),
            });
        }
        if (showGit && model.git) {
            instruments.push({
                yields: false,
                node: (
                    <GitDeltaInstrument
                        key="git"
                        git={model.git}
                        compact={compact}
                        markOnly={countsGiveWay}
                        onPress={props.onGitPress}
                    />
                ),
            });
        }
        for (const badge of badges) {
            instruments.push({ yields: badge.emphasis === 'quiet', node: renderBadge(badge) });
        }
        // A region may contain a full status card. Its first visible frame must be the first one that takes space.
        for (const region of props.statusRegions ?? []) {
            instruments.push({ yields: region.emphasis === 'quiet', node: region.node, presentsImmediately: true });
        }
        return instruments;
    };
    const collapsibleInstruments = buildCollapsibleInstruments(isCompact);

    const permissionChip = props.permission ? (
        <View style={[instrumentStripStyles.permissionChip, collapsibleInstruments.length > 0 ? instrumentStripStyles.instrumentSpaced : null]}>
            <Text style={[instrumentStripStyles.permissionText, { color: props.permission.color }]} numberOfLines={1}>
                {props.permission.label}
            </Text>
        </View>
    ) : null;

    // The guard's moments (warning ↔ stopped ↔ waking ↔ ordinary) cross-fade the line; the first line a
    // strip shows simply appears, and reduced motion changes the text at once.
    const lineKey = props.connectionStatus?.transitionKey ?? 'status';
    const firstLineKey = React.useRef(lineKey);
    const lineChanged = React.useRef(false);
    if (lineKey !== firstLineKey.current) lineChanged.current = true;
    const reducedMotion = motion.reduceMotion;
    const contentInsetStyle = React.useMemo(() => props.contentInsetX === undefined ? null : { paddingHorizontal: props.contentInsetX },
        [props.contentInsetX]);
    const connectionStatusColor = props.connectionStatus?.color;
    const connectionTextStyle = React.useMemo(() => [
        instrumentStripStyles.connectionText,
        connectionStatusColor === undefined ? null : { color: connectionStatusColor },
    ], [connectionStatusColor]);
    // A plugin's failure is a sentence, not a gauge: beside the Session's own status it takes two fifths of the line at most.
    const failureSummaryMaxWidth = props.connectionStatus && availableWidth !== null ? Math.round(availableWidth * 0.4) : undefined;
    const failureSummaryTextStyle = React.useMemo(() => failureSummaryMaxWidth === undefined ? connectionTextStyle
        : [connectionTextStyle, { maxWidth: failureSummaryMaxWidth }], [connectionTextStyle, failureSummaryMaxWidth]);
    const hasStatus = props.connectionStatus
        || workBadges.length > 0
        || collapsibleInstruments.length > 0
        || permissionChip !== null;
    const hasAnything = hasStatus || props.statusTrailingActions != null;
    if (!hasAnything) {
        // Keep a measuring host so overflow can resolve once content appears.
        return (
            <View
                style={[instrumentStripStyles.root, contentInsetStyle, props.collapseWhenEmpty ? instrumentStripStyles.rootCollapsed : null]}
                onLayout={onLayout}
            />
        );
    }

    // Work items stand beside the status they qualify (0.2); the gauges keep the right. They give way
    // before the sentence, so a long side question never squeezes the Session's own status.
    const workItems = workBadges.map((badge) => (
        // A layout is reported once per size: mounted anew when the strip learns its width, so it is judged with it.
        <View key={`work-${badge.key}-${availableWidth === null ? 'first' : countsGiveWay ? 'alone' : 'sized'}`}
            onLayout={(event) => {
                if (event.nativeEvent.layout.width >= readableBadgeWidth(badge)) return;
                if (countsCanGiveWay && !countsGiveWay) setCrowdedCountsContent(countsContent);
                else setCrowdedRowContent(rowContent);
            }}
            style={[instrumentStripStyles.connectionWorkItem, badge.dismiss ? instrumentStripStyles.connectionWorkItemDismissible : null]}>
            {renderBadge(badge)}
        </View>
    ));

    return (
        // The host's actions alone (a closed keyboard's accessory draws nothing) take only the height they draw.
        <View ref={stripRowRef} onLayout={onLayout}
            style={[instrumentStripStyles.root, contentInsetStyle, props.collapseWhenEmpty && !hasStatus ? instrumentStripStyles.rootCollapsed : null]}>
            {props.connectionStatus ? (
                <Animated.View key={lineKey} testID="agent-input-connection-line"
                    style={[instrumentStripStyles.connectionGroup, statusTakesRow ? instrumentStripStyles.connectionGroupStacked : null,
                        (wrapsAction || actionsBelow) ? instrumentStripStyles.connectionGroupWrapping : null]}
                    entering={lineChanged.current && !reducedMotion ? FadeIn.duration(motionTokens.guardMoment.lineCrossFadeMs) : undefined}>
                    {props.connectionStatus.working ? (
                        <ActivitySpinner size={12} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} color={props.connectionStatus.color} />
                    ) : (
                        <StatusDot
                            color={props.connectionStatus.dotColor}
                            isPulsing={props.connectionStatus.isPulsing}
                            size={6}
                            style={props.connectionStatus.reason ? instrumentStripStyles.connectionDotAtFirstLine : instrumentStripStyles.connectionDot}
                        />
                    )}
                    {wrapConnectionDetail(
                        <Text
                            key={measuresStatusAnew ? rowContent : 'status'}
                            testID="agent-input-connection-status-text"
                            onLayout={onStatusTextLayout}
                            style={[
                                connectionTextStyle,
                                props.connectionStatus.action?.truncates ? instrumentStripStyles.connectionTextKept : null,
                                wrapsAction ? instrumentStripStyles.connectionTextWrapping : null,
                                props.connectionStatus.wrapText ? instrumentStripStyles.connectionTextLines : null,
                            ]}
                            // The status row stays one line (owner 2026-11-11): the sentence gives way with an ellipsis,
                            // its action and the instruments keep their width; its full words stay its accessible text.
                            // Stacked at accessibility sizes or when the action needs its full explanation, let it wrap.
                            numberOfLines={props.connectionStatus.maxLines ?? (lineStacks || props.connectionStatus.wrapText ? undefined : 1)}
                        >
                            {props.connectionStatus.working && props.connectionStatus.working.sinceMs !== null ? (
                                <>
                                    {props.connectionStatus.working.word}
                                    <WorkingTime sinceMs={props.connectionStatus.working.sinceMs} />
                                    {props.connectionStatus.text.slice(props.connectionStatus.working.word.length)}
                                </>
                            ) : props.connectionStatus.nextRetryAtMs === undefined ? props.connectionStatus.text : (
                                <RetryStatusText nextRetryAtMs={props.connectionStatus.nextRetryAtMs}
                                    fallback={props.connectionStatus.text} suffix={props.connectionStatus.retryStatusSuffix} />
                            )}
                            {props.connectionStatus.reason ? (
                                <Text style={instrumentStripStyles.connectionReason}>{`\n${props.connectionStatus.reason}`}</Text>
                            ) : null}
                            {props.connectionStatus.countdownTo !== undefined ? (
                                <>
                                    {' '}
                                    <GuardCountdown testID="agent-input-connection-countdown" stopAt={props.connectionStatus.countdownTo}
                                        style={instrumentStripStyles.connectionCountdown} format={remaining => remaining} />
                                </>
                            ) : null}
                        </Text>,
                        props.connectionStatus,
                    )}
                    {/* The status line's one recovery ends its sentence (lab `b-ask E`), drawn by the shared text link. */}
                    {actionsBelow ? (
                        <View style={[instrumentStripStyles.connectionActions, wrapsAction && badges.length > 0 ? instrumentStripStyles.connectionActionsAboveBadges : null]}>
                            {connectionActions}
                        </View>
                    ) : othersTakeNextRow ? null : connectionActions}
                    {othersTakeNextRow ? null : workItems}
                    {/* The line's free room: with none left, a work item is losing letters. */}
                    {(countsCanGiveWay && !countsGiveWay) || staysWhole ? (
                        <View key={`room:${countsContent}:${countsGiveWay}`} style={instrumentStripStyles.connectionFreeRoom}
                            onLayout={(event) => {
                                if (event.nativeEvent.layout.width >= 0.5) return;
                                if (countsCanGiveWay && !countsGiveWay) setCrowdedCountsContent(countsContent);
                                else setCrowdedRowContent(rowContent);
                            }} />
                    ) : null}
                </Animated.View>
            ) : workBadges.length > 0 ? (
                <View style={instrumentStripStyles.connectionGroup}>{workBadges.map(renderBadge)}</View>
            ) : null}

            {othersTakeNextRow && (connectionActions || workItems.length > 0) ? (
                <View style={[instrumentStripStyles.connectionNextRow, props.connectionStatus?.working ? instrumentStripStyles.connectionNextRowWorking : null]}>
                    {connectionActions}
                    {workItems}
                </View>
            ) : null}

            <View style={[instrumentStripStyles.spacer, props.connectionStatus || workBadges.length > 0 ? instrumentStripStyles.spacerBesideLine : null]} />

            <View style={[instrumentStripStyles.cluster,
                statusTakesRow && (collapsibleInstruments.length > 0 || permissionChip) ? instrumentStripStyles.clusterOnOwnRow : null]}>
                <SurfaceStateSummaryTextStyleContext.Provider value={failureSummaryTextStyle}>
                    {isCollapsed && collapsibleInstruments.length > 0 ? (
                        <CollapsedInstrumentsChip instruments={buildCollapsibleInstruments(false)} />
                    ) : (
                        collapsibleInstruments.map(({ node, yields, presentsImmediately }, index) => (
                            <InstrumentEntrance key={(node as React.ReactElement).key ?? index} index={index}
                                enabled={entranceEnabled && !presentsImmediately} yields={yields} leading={index === 0}>
                                {node}
                            </InstrumentEntrance>
                        ))
                    )}
                </SurfaceStateSummaryTextStyleContext.Provider>
                {permissionChip}
            </View>
            {/* The host's own actions are a separate item, so a narrow strip recomposes rather than
                overflowing: they wrap beneath the status, which keeps its own row (lab `m-pick-Aprogp`). */}
            {props.statusTrailingActions != null ? (
                <View style={instrumentStripStyles.trailingActions}>
                    <StatusRowCompactActionsContext.Provider value={availableWidth === null ? null : shouldCompactStatusRowActions(availableWidth)}>
                        {props.statusTrailingActions}
                    </StatusRowCompactActionsContext.Provider>
                </View>
            ) : null}

            {activeStatusBadge?.renderPopover?.({
                open: true,
                anchorRef: statusBadgeAnchorRef,
                rowRef: stripRowRef,
                onRequestClose: closeStatusBadgePopover,
            })}
        </View>
    );
});

/**
 * One-shot fade + 4px rise entrance, staggered per index via kit tokens (T5.1). Leaving fades over the same
 * duration, so a badge whose work ends (a created machine joining) settles instead of blinking out (lab af-create).
 */
const InstrumentEntrance = React.memo(function InstrumentEntrance(props: Readonly<{ index: number; enabled: boolean; yields: boolean; leading: boolean; children: React.ReactNode }>) {
    const progress = useSharedValue(props.enabled ? 0 : 1);
    // An instrument that renders nothing (an empty plugin region) measures zero wide and drops its gap.
    const [hasContent, setHasContent] = React.useState(true);
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.width > 0.5;
        setHasContent((current) => (current === next ? current : next));
    }, []);
    React.useEffect(() => {
        if (props.enabled) {
            progress.value = withDelay(
                staggerDelayForIndex(props.index),
                withTiming(1, { duration: INSTRUMENT_DURATIONS.entrance }),
            );
        } else {
            progress.value = 1;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const style = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ translateY: (1 - progress.value) * 4 }],
    }), [progress]);
    const exiting = React.useMemo(
        () => (props.enabled ? FadeOut.duration(INSTRUMENT_DURATIONS.entrance) : undefined),
        [props.enabled],
    );
    const frameStyle = React.useMemo(
        () => [
            props.yields ? instrumentStripStyles.instrumentEntranceYielding : instrumentStripStyles.instrumentEntrance,
            !props.leading && hasContent ? instrumentStripStyles.instrumentSpaced : null,
            style,
        ],
        [hasContent, props.leading, props.yields, style],
    );
    return (
        <InstrumentFrame onLayout={handleLayout} style={frameStyle} exiting={exiting}>
            {props.children}
        </InstrumentFrame>
    );
});

/** Overflow collapse (<300px): a "•••" chip opening a full-size instrument list. */
function CollapsedInstrumentsChip(props: Readonly<{ instruments: StripInstrument[] }>) {
    const { theme } = useUnistyles();
    const anchorRef = React.useRef(null);
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <View ref={anchorRef}>
                <HappierPressable
                    testID="session-instrument-overflow-chip"
                    accessibilityRole="button"
                    accessibilityLabel={t('instrument.strip.moreLabel')}
                    onPress={() => setOpen((previous) => !previous)}
                    style={[instrumentStripStyles.overflowChip, { backgroundColor: theme.colors.surface.pressedOverlay }]}
                >
                    <Text style={instrumentStripStyles.overflowChipText}>•••</Text>
                </HappierPressable>
            </View>
            <AgentInputContentPopover
                open={open}
                anchorRef={anchorRef}
                onRequestClose={() => setOpen(false)}
                maxWidthCap={280}
                scrollEnabled={false}
                testID="session-instrument-overflow-popover"
                content={(
                    <View style={instrumentStripStyles.overflowPopover}>
                        {props.instruments.map(({ node }, index) => (
                            <View key={index} style={instrumentStripStyles.overflowPopoverRow}>
                                {node}
                            </View>
                        ))}
                    </View>
                )}
            />
        </>
    );
}
