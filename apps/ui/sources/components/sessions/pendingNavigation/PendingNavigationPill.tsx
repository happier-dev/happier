import * as React from 'react';
import { Animated, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useDetailsTabHeaderActionsCompact } from '@/components/appShell/panes/details/header/DetailsTabHeader';

import { InboxSummaryBoundary, useSharedInboxSummary, useInboxSessionNeedsYou } from '@/hooks/inbox/useInboxSummary';
import { InboxModelBoundary, useInboxModel } from '@/hooks/inbox/useInboxModel';
import { selectInboxItemsForView } from '@/components/inbox/inboxItems';
import { useActionOperationTitle } from '@/components/inbox/actionOperations/useActionOperationTitle';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { hasRequestBesidesSessionAnswers, invokeNextPendingRequest, useOffscreenWaitingPlan, usePendingNavigationLanding, useSessionPendingAnswerToken } from '@/activity/source/pendingNavigationRuntime';
import { SessionNavigationPill } from '@/components/navigation/SessionNavigationPill';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { TitleText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { resolveOverlayMotionPreset, useOverlayMotionAnimation, useOverlayPresence } from '@/components/ui/overlays/motion/overlayMotion';
import { Typography } from '@/constants/Typography';
import { splitKeybindingLabel, useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useOpenApprovalArtifactsForSession } from '@/sync/store/hooks';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';
import type { ComposerTextStore } from '@/components/sessions/agentInput/composerTextStore';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';

export type PendingNavigationPillProps = Readonly<{
    address: SessionAddress | null;
    presentation: 'header' | 'composer' | 'phone';
    /** The composer the Next capsule stands on: typing there means you stayed, so the offer leaves. */
    composerText?: ComposerTextStore;
    /** What this composer still asks: Next is offered only when none of it waits any more. */
    openRequests?: readonly SessionPendingRequest[];
    /** Tells a bar that sizes itself around the pill whether it shows, before the frame is painted. */
    onShownChange?: (shown: boolean) => void;
}>;

/** The Next pill rises off the composer edge it stands on (the docked-capsule motion). */
const RISE_MOTION = resolveOverlayMotionPreset({ kind: 'popover', direction: 'top' });

export type NextTarget = Readonly<{ title: string; reason: string | null; address?: SessionAddress }>;

/**
 * Next (⌘⇧J) in its three places (Find lab `fnext`):
 * - `header`: "● 2 need you ⌘⇧J", an amber pill in the session header, while other Inbox work waits;
 * - `phone`: the amber count capsule in the session nav;
 *   while the Inbox is read for the first time both say that something waits, without a number that would keep growing;
 * - `composer`: after you answer or Settle, the Next capsule rises above the composer, naming where Next goes.
 */
export const PendingNavigationPill = React.memo(function PendingNavigationPill(props: PendingNavigationPillProps) {
    return <InboxSummaryBoundary><PendingNavigationPillContent {...props} /></InboxSummaryBoundary>;
});

function PendingNavigationPillContent(props: PendingNavigationPillProps) {
    // Behind another tab the pill shows nothing the person can see: its pending projection parks until shown.
    const presented = useLayoutPresentationActive();
    const phoneDevice = useDeviceType() === 'phone';
    const showsCount = props.address !== null && props.presentation !== 'composer'
        && (props.presentation !== 'header' || !phoneDevice);
    const summary = useSharedInboxSummary(presented, { exactArtifactCounts: showsCount });
    const currentNeedsYou = useInboxSessionNeedsYou(props.address, presented);
    // An approval asked in this Session is its own Inbox row, but this Session already shows it.
    const onScreenApprovals = useOpenApprovalArtifactsForSession(presented && showsCount ? props.address : null);
    const offscreenWaitingPlan = useOffscreenWaitingPlan(presented && showsCount ? props.address : null);
    const count = Math.max(offscreenWaitingPlan ? 1 : 0,
        (summary.needsYouCount ?? 0) - (currentNeedsYou && !offscreenWaitingPlan ? 1 : 0) - onScreenApprovals.length);
    const serverId = props.address?.serverId;
    const sessionId = props.address?.sessionId;
    const answerToken = useSessionPendingAnswerToken(props.address);
    const landing = usePendingNavigationLanding(props.address);
    const shortcut = useKeyboardShortcutLabel('session.pending.next');
    // A tight session header keeps the title readable: the pill says only its count there.
    const compactHeader = useDetailsTabHeaderActionsCompact() && props.presentation === 'header';
    const onPress = React.useCallback(() => {
        if (!serverId || !sessionId) return;
        return invokeNextPendingRequest({ excluding: { serverId, sessionId } });
    }, [serverId, sessionId]);

    // One count on a phone: the session nav capsule says it, so the header does not repeat it.
    const showsPill = props.address !== null && showsCount && count > 0;
    const { onShownChange } = props;
    React.useLayoutEffect(() => {
        if (!showsPill || !onShownChange) return undefined;
        onShownChange(true);
        return () => onShownChange(false);
    }, [onShownChange, showsPill]);
    const offered = props.presentation === 'composer' && (answerToken !== null || landing?.state === 'settled')
        && !(props.address && props.openRequests && hasRequestBesidesSessionAnswers(props.address, props.openRequests));

    if (!serverId || !sessionId) return null;
    if (props.presentation === 'composer') {
        return (
            <PendingNavigationComposerOffer
                // The pill belongs to one answer: a later answer (or a settled landing) offers Next again.
                key={`${answerToken ?? 'none'}:${landing?.state === 'settled' ? landing.token : 'open'}`}
                address={props.address!}
                offered={offered}
                presented={presented}
                shortcut={shortcut}
                onGo={onPress}
                composerText={props.composerText}
            />
        );
    }
    if (!showsPill) return null;
    return <PendingAttentionPill count={summary.needsYouLoading ? null : count} phone={props.presentation === 'phone'} compact={compactHeader}
        shortcut={shortcut} onPress={onPress} />;
}

function PendingNavigationComposerOffer(props: Readonly<{
    address: SessionAddress; offered: boolean; presented: boolean; shortcut: string | undefined; onGo: () => unknown; composerText?: ComposerTextStore;
}>) {
    const [dismissed, setDismissed] = React.useState(false);
    const [target, setTarget] = React.useState<NextTarget | null>(null);
    const dismiss = React.useCallback(() => setDismissed(true), []);
    const reading = props.offered && !dismissed && props.presented;
    return <>
        {reading ? <InboxModelBoundary hydratePendingRequests={false}><PendingNavigationComposerTarget address={props.address} publish={setTarget} /></InboxModelBoundary> : null}
        <NextComposerPill target={reading ? target : null} shortcut={props.shortcut} onGo={props.onGo}
            composerText={props.composerText} onDismiss={dismiss} />
    </>;
}

function PendingNavigationComposerTarget({ address, publish }: Readonly<{ address: SessionAddress; publish: (target: NextTarget | null) => void }>) {
    const model = useInboxModel();
    const onScreenApprovals = useOpenApprovalArtifactsForSession(address);
    const operationTitle = useActionOperationTitle(model.actionOperationEntries[0]?.operation.snapshot);
    const target = React.useMemo((): NextTarget | null => {
        const items = selectInboxItemsForView(model.items, 'needs_you', address,
            new Set(onScreenApprovals.map(entry => entry.artifact.id)));
        const count = items.length + model.actionOperationEntries.length;
        if (count === 0) return null;
        const first = items[0];
        // While a source is first read the number only grows, so the offer names where Next goes instead.
        if (!model.needsYouLoading && (!first || count > 1)) return { title: t('pendingNavigation.nextWithCount', { count }), reason: null };
        if (!first) return operationTitle ? { title: operationTitle, reason: null } : null;
        return { title: first.title, reason: first.focus.kind === 'session'
            ? first.type === 'approval' ? t('pendingNavigation.waitsForPermission')
                : first.type === 'decision' ? t('pendingNavigation.waitsForInput') : null : null,
            ...(first.focus.kind === 'session' ? { address: { serverId: first.focus.serverId, sessionId: first.focus.id } } : {}) };
    }, [model.items, model.actionOperationEntries, model.needsYouLoading, operationTitle, address.serverId, address.sessionId, onScreenApprovals]);
    React.useEffect(() => { publish(target); }, [publish, target]);
    return null;
}

const PHONE_CAPSULE_HIT_REACH = { left: 0, right: 0 } as const;

/** "● 2 need you ⌘⇧J" in the header; "● 2" in the phone session nav. Without a count yet: "● Next ⌘⇧J" and "●". */
export function PendingAttentionPill(props: Readonly<{ count: number | null; phone: boolean; compact?: boolean; shortcut: string | undefined; onPress: () => unknown }>) {
    const { theme } = useUnistyles();
    const { count, phone } = props;
    // Compact (a tight header) draws the phone capsule's count, keeping the header's identity and full label for assistive tech.
    const countOnly = phone || props.compact === true;
    const shortcut = countOnly ? undefined : props.shortcut;
    const ink = theme.colors.state.attention.foreground;
    const testID = `pending-navigation-${phone ? 'phone' : 'header'}`;
    const next = t('pendingNavigation.next');
    const label = count === null ? next : t('pendingNavigation.nextWithCount', { count });
    const text = countOnly ? count === null ? null : String(count) : label;
    return (
        <HappierPressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={count === null ? next : `${next}: ${label}`}
            onPress={props.onPress}
            // The phone capsule sits flush between two session nav tabs: its hit area grows up and down, never into them.
            {...(phone ? { hitReach: PHONE_CAPSULE_HIT_REACH } : {})}
            style={({ hovered, pressed }) => [
                styles.attention,
                countOnly ? styles.attentionPhone : shortcut ? styles.attentionWithKeys : null,
                { backgroundColor: theme.colors.state.attention.background, opacity: pressed ? 0.8 : hovered ? 0.92 : 1 },
            ]}
        >
            <StatusDot color={ink} size={countOnly ? 6 : 7} />
            {text === null ? null : <Text testID={`${testID}-count`} style={[styles.attentionLabel, { color: theme.colors.state.attention.textForeground }]} numberOfLines={1}>
                {text}
            </Text>}
            {!countOnly && shortcut ? (
                <View style={styles.keys}>
                    {splitKeybindingLabel(shortcut).map((key, index) => (
                        <KeyHint key={`${key}-${index}`} label={key} tone="attention" />
                    ))}
                </View>
            ) : null}
        </HappierPressable>
    );
}

/** The post-answer capsule: "● Next  Craft pass lab  wants your permission  [Go ⌘⇧J]  ×" (phone: two lines + Go). */
export function NextComposerPill(props: Readonly<{
    /** Where Next goes, or null when nothing is offered. */
    target: NextTarget | null;
    shortcut: string | undefined;
    onGo: () => unknown;
    composerText?: ComposerTextStore;
    onDismiss?: () => void;
}>) {
    const { theme } = useUnistyles();
    const isSessionVisible = useSessionRecordingVisibility();
    const phone = useDeviceType() === 'phone';
    const [dismissed, setDismissed] = React.useState(false);
    const visible = props.target !== null && !dismissed;
    // Typing here means you stayed: the offer leaves by itself (Find lab `fnext` N1a). The subscription lives
    // only while the capsule is offered and renders nothing per keystroke; it dismisses once.
    const composerText = props.composerText;
    React.useEffect(() => {
        if (!visible || !composerText) return undefined;
        const offeredWith = composerText.getPrompt();
        return composerText.subscribe(() => {
            if (composerText.getPrompt() !== offeredWith) { setDismissed(true); props.onDismiss?.(); }
        });
    }, [composerText, visible, props.onDismiss]);
    const elementRef = React.useRef<React.ComponentRef<typeof View>>(null);
    const motion = useOverlayMotionAnimation({ visible, preset: RISE_MOTION, elementRef });
    const { present } = useOverlayPresence(visible, motion.exitMs);
    // A leaving capsule keeps its last words while it settles out.
    const lastTargetRef = React.useRef<NextTarget | null>(null);
    if (props.target && visible) lastTargetRef.current = props.target;
    const heldTarget = lastTargetRef.current;
    const target = heldTarget?.address && !isSessionVisible(heldTarget.address)
        ? { ...heldTarget, title: t('message.provenanceSession') } : heldTarget;
    if (!present || !target) return null;

    const ink = theme.colors.state.attention.foreground;
    const go = () => {
        setDismissed(true);
        props.onDismiss?.();
        return props.onGo();
    };
    // A leaving capsule is no longer an offer: it keeps its look for the exit but drops its handles.
    const leaving = !visible;
    const goLabel = `${t('pendingNavigation.next')}: ${target.title}`;
    const dismissButton = (
        <HappierPressable
            testID="pending-navigation-composer-dismiss"
            accessibilityRole="button"
            accessibilityLabel={t('pendingNavigation.dismiss')}
            onPress={() => { setDismissed(true); props.onDismiss?.(); }}
            style={({ hovered }) => [styles.dismiss, phone ? styles.dismissPhone : null,
                hovered ? { backgroundColor: theme.colors.surface.selected } : null]}
        >
            <Icon name="x" size={phone ? 16 : 14} color={theme.colors.text.tertiary} />
        </HappierPressable>
    );

    return (
        <Animated.View
            ref={elementRef}
            style={[styles.composer, phone ? styles.composerPhone : null, motion.style]}
            pointerEvents={leaving ? 'none' : 'box-none'}
            aria-hidden={leaving ? true : undefined}
        >
            {phone ? (
                // The whole capsule is Go; Not now sits beside it, as on the wide capsule.
                <SessionNavigationPill radius={18} shadowLevel={3} rowStyle={styles.phoneRow}>
                    <HappierPressable testID={leaving ? undefined : 'pending-navigation-composer'} accessibilityRole="button"
                        accessibilityLabel={goLabel} onPress={go} style={styles.phoneGo}>
                        <StatusDot color={ink} size={8} />
                        <View style={styles.phoneText}>
                            <TitleText style={styles.title} numberOfLines={1}>{`${t('pendingNavigation.next')} · ${target.title}`}</TitleText>
                            {target.reason ? <Text style={styles.reasonPhone} numberOfLines={1}>{target.reason}</Text> : null}
                        </View>
                        <View style={[styles.go, styles.goPhone, { backgroundColor: ink }]}>
                            <Text style={[styles.goLabel, styles.goLabelPhone]}>{t('pendingNavigation.go')}</Text>
                        </View>
                    </HappierPressable>
                    {dismissButton}
                </SessionNavigationPill>
            ) : (
                <SessionNavigationPill radius={22} shadowLevel={3} rowStyle={styles.row} frameStyle={styles.frame}>
                    <StatusDot color={ink} size={8} />
                    <Text style={styles.kicker}>{t('pendingNavigation.next')}</Text>
                    <TitleText style={[styles.title, target.reason ? styles.titleBesideReason : null]} numberOfLines={1}>{target.title}</TitleText>
                    {target.reason ? <Text style={styles.reason} numberOfLines={1}>{target.reason}</Text> : null}
                    <HappierPressable
                        testID={leaving ? undefined : 'pending-navigation-composer'}
                        accessibilityRole="button"
                        accessibilityLabel={goLabel}
                        onPress={go}
                        style={({ hovered, pressed }) => [styles.go, { backgroundColor: ink, opacity: pressed ? 0.8 : hovered ? 0.92 : 1 }]}
                    >
                        <Text style={styles.goLabel}>{t('pendingNavigation.go')}</Text>
                        {props.shortcut ? <View style={styles.keys}>{splitKeybindingLabel(props.shortcut).map((key, index) => (
                            <KeyHint key={`${key}-${index}`} label={key} tone="onFill" />
                        ))}</View> : null}
                    </HappierPressable>
                    {dismissButton}
                </SessionNavigationPill>
            )}
        </Animated.View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Header and phone: the amber attention pill (Find lab `.fd-ny`, `.fd-pnav-ny`).
    attention: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        height: 28,
        borderRadius: 14,
        paddingLeft: theme.space.s8,
        paddingRight: theme.space.s10,
    },
    attentionWithKeys: { paddingRight: theme.space.s6 },
    // As wide as with one digit, so the number that follows the lone dot moves nothing.
    attentionPhone: { minWidth: 34, justifyContent: 'center', height: 26, borderRadius: 13, gap: theme.space.s4, paddingLeft: theme.space.s8, paddingRight: theme.space.s8 },
    attentionLabel: { ...Typography.variant('meta'), ...Typography.default('semiBold'), ...Typography.tabular() },
    keys: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 },
    // Composer: the Next capsule (Find lab `.fd-next`, phone `.fd-pnext`).
    composer: { alignItems: 'center', paddingBottom: theme.space.s12, paddingHorizontal: theme.space.s12 },
    composerPhone: { alignItems: 'stretch', paddingHorizontal: theme.space.s12 },
    // The capsule hugs its words up to the column; a long title or reason gives way first, never Go.
    frame: { maxWidth: '100%' },
    row: { minHeight: 44, gap: theme.space.s10, paddingLeft: 14, paddingRight: theme.space.s6, justifyContent: 'flex-start', maxWidth: 640, minWidth: 0 },
    phoneRow: { minHeight: 52, gap: theme.space.s10, paddingLeft: 14, paddingRight: theme.space.s6, paddingVertical: theme.space.s6, justifyContent: 'flex-start' },
    phoneGo: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    phoneText: { flex: 1, minWidth: 0 },
    kicker: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
    title: { ...Typography.variant('meta'), flexShrink: 1, color: theme.colors.text.primary, ...Typography.default('semiBold') },
    // The session's name keeps its width (up to a cap); the reason gives way first.
    titleBesideReason: { flexShrink: 0, maxWidth: 260 },
    reason: { ...Typography.variant('meta'), flexShrink: 1, maxWidth: 300, color: theme.colors.text.secondary },
    reasonPhone: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    go: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 32, borderRadius: 16, paddingHorizontal: theme.space.s12, flexShrink: 0 },
    goPhone: { height: 38, borderRadius: 19, paddingHorizontal: 14 },
    // The fill is the attention ink; its label is knocked out in the surface colour (AA in every profile).
    goLabel: { ...Typography.variant('meta'), color: theme.colors.surface.base, ...Typography.default('semiBold') },
    goLabelPhone: { ...Typography.variant('label', 'semiBold') },
    dismiss: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    // A finger's Not now: as tall as Go beside it.
    dismissPhone: { width: 38, height: 38, borderRadius: 19 },
}));
