import {
    HappierPresenceCapsule,
    type HappierPresenceCapsuleCopy,
    type HappierPresenceCapsulePlacement,
    type HappierPresenceCapsuleProps,
    type HappierPresenceEnded,
} from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { CORE_CAPSULE_HOST, useCoreCapsuleColors } from '@/components/ui/status/capsuleHost';
import { useRemoteViewerHandBackOffer } from '@/components/stream/RemoteViewerControlBar';
import type { BrowserAgentActivity, BrowserCopresence } from '@/sync/domains/browser/automation/copresence';
import { t } from '@/text';

const ACTIVITY_KEY: Record<BrowserAgentActivity, Parameters<typeof t>[0]> = {
    click: 'browserPresence.doing.click',
    type: 'browserPresence.doing.type',
    fill: 'browserPresence.doing.fill',
    scroll: 'browserPresence.doing.scroll',
    navigate: 'browserPresence.doing.navigate',
    history: 'browserPresence.doing.history',
    reload: 'browserPresence.doing.reload',
    press: 'browserPresence.doing.press',
    select: 'browserPresence.doing.select',
    drag: 'browserPresence.doing.drag',
    upload: 'browserPresence.doing.upload',
    look: 'browserPresence.doing.look',
    other: 'browserPresence.doing.other',
};

export type BrowserPresenceAgent = Readonly<{
    /** Catalog agent id for the mark; omitted when the host cannot name the agent. */
    agentId?: string | null;
    /** The agent's display name ("Claude"). */
    name: string;
}>;

export type BrowserPresenceCapsuleProps = Readonly<{
    presence: BrowserCopresence;
    agent: BrowserPresenceAgent;
    /** The browser itself ended (its Chrome tab closed or disconnected): said instead of who controls it. */
    ended?: HappierPresenceEnded;
    /** Absent when this surface has no route to take control. */
    onTakeControl?: HappierPresenceCapsuleProps['onTakeControl'];
    /** Absent when the owner offers no hand back from this surface. */
    onHandBack?: () => void;
    /**
     * A fresh look at the surface, which is what confirms an unconfirmed stop (computer use). Absent
     * where the owner has no unconfirmed state.
     */
    onCheckAgain?: () => void;
    /** The fresh look is in flight. */
    checking?: boolean;
    /**
     * What the agent is doing, said for this surface ("Claude is browsing"). Other streamed
     * surfaces (the desktop) pass their own; the browser's is the default.
     */
    agentTitle?: string;
    /** Phone and narrow panes: the capsule spans the frame in thumb reach. */
    compact?: boolean;
    /** The width its container gives it; narrower than its words need, it recomposes rather than clip (see `HappierPresenceCapsule`). */
    availableWidth?: number;
    /**
     * `dock` (default) floats it over the surface it narrates; `inline` sits in flow, for the
     * session-wide line that says who is using a shared window wherever the person is in the session.
     */
    placement?: HappierPresenceCapsulePlacement;
    /** The agent's line when no activity is known ("on MacBook Pro"). */
    agentDetail?: string;
    /**
     * A standing fact about this surface that the person must read instead of the narration
     * ("Mouse and keyboard control aren't allowed"): it takes the agent's line while it holds.
     */
    agentNote?: string;
    /** This surface's words for the person's control ("Claude is paused · You have control of Safari"). */
    humanTitle?: string;
    humanDetail?: string;
    /** This surface's words for what is being let go while the agent stops ("Releasing the mouse…"). */
    stoppingDetail?: string;
    /** A key that takes control too ("Esc"), shown in the button where there is a keyboard. */
    takeControlKey?: string;
    /** The takeover control's label where the surface says it differently ("Stop" in the session strip). */
    takeControlLabel?: string;
    /** Opens the surface this capsule narrates (the session-wide line's Watch). */
    onWatch?: () => void;
    watchDisabledReason?: string | null;
    testID: string;
}>;

/** The agent's narration for its current action ("Clicking “Sign in”"), or the surface's own line. */
function resolveAgentDetail(presence: BrowserCopresence, fallback: string | undefined): string | null {
    if (presence.kind !== 'agent') return null;
    if (!presence.activity) return fallback ?? null;
    const label = presence.target?.label;
    if (presence.activity === 'click' && label) return t('browserPresence.clickTarget', { target: label });
    return label ? `${t(ACTIVITY_KEY[presence.activity])} · ${label}` : t(ACTIVITY_KEY[presence.activity]);
}

/** What the interrupted action was, while it settles ("Finishing “Clicking Sign in”"), or the surface's own line. */
function resolveStoppingDetail(presence: BrowserCopresence, fallback: string | undefined): string {
    if (fallback) return fallback;
    if (presence.kind !== 'stopping' || !presence.activity) return t('browserPresence.stoppingDetail');
    const label = presence.target?.label;
    if (presence.activity === 'click' && label) return t('browserPresence.finishingClick', { target: label });
    const doing = t(ACTIVITY_KEY[presence.activity]);
    return t('browserPresence.finishingAction', { action: label ? `${doing} · ${label}` : doing });
}

/**
 * Happier core's binding of the one presence capsule (`HappierPresenceCapsule` in
 * `@happier-dev/plugin-ui/presentation`, the same owner plugins draw): who is driving the page or the
 * shared window, the narration, and the one control (Take control → Stopping → You have control ·
 * Hand back, or Couldn't confirm the stop · Check again). This binding supplies only what the app
 * owns: the copy in the app's locale, the agent's catalog mark, the app's leaves (glass, type roles,
 * round button, step transition, overlay motion) and its colour tokens. Takeover itself stays with the
 * controller owner the caller wires `onTakeControl` / `onHandBack` to.
 */
export function BrowserPresenceCapsule(props: BrowserPresenceCapsuleProps): React.ReactElement | null {
    const colors = useCoreCapsuleColors();
    const agentName = props.agent.name;
    const copy: HappierPresenceCapsuleCopy = {
        agentTitle: props.agentTitle ?? t('browserPresence.agentBrowsing', { agent: agentName }),
        agentDetail: props.presence.kind === 'agent' && props.agentNote
            ? props.agentNote
            : resolveAgentDetail(props.presence, props.agentDetail),
        stopping: t('browserPresence.stopping', { agent: agentName }),
        stoppingDetail: resolveStoppingDetail(props.presence, props.stoppingDetail),
        humanTitle: props.humanTitle ?? t('browserPresence.youHaveControl'),
        humanDetail: props.humanDetail ?? null,
        pausedUntilHandBack: t('browserPresence.pausedUntilHandBack', { agent: agentName }),
        stopUnconfirmed: t('browserPresence.stopUnconfirmed'),
        lastActionMayHaveLanded: t('browserPresence.lastActionMayHaveLanded'),
        takeControl: props.takeControlLabel ?? t('browserPresence.takeControl'),
        handBack: t('browserPresence.handBack'),
        checkAgain: t('browserPresence.checkAgain'),
        watch: t('browserTool.watch'),
    };
    const agentId = props.agent.agentId;
    const renderAgentMark = React.useMemo(
        () => (agentId ? (size: number) => <AgentIcon agentId={agentId} size={size} /> : undefined),
        [agentId],
    );
    return (
        <HappierPresenceCapsule
            presence={props.presence}
            ended={props.ended}
            copy={copy}
            renderAgentMark={renderAgentMark}
            onTakeControl={props.onTakeControl}
            takeControlKeyHint={props.takeControlKey ? <KeyboardShortcutHint label={props.takeControlKey} /> : undefined}
            onHandBack={props.onHandBack}
            onCheckAgain={props.onCheckAgain}
            checking={props.checking}
            onWatch={props.onWatch}
            watchDisabledReason={props.watchDisabledReason}
            compact={props.compact}
            availableWidth={props.availableWidth}
            placement={props.placement}
            colors={colors}
            host={CORE_CAPSULE_HOST}
            testID={props.testID}
        />
    );
}

const footerStyles = StyleSheet.create((theme) => ({
    footer: {
        flexShrink: 0,
        padding: theme.space.s12,
        backgroundColor: theme.colors.surface.inset,
    },
}));

/**
 * The capsule in flow below the picture or page it narrates (the Computer viewer and the Browser
 * pane). It reserves its own height there, so it never sits over the stream's input controls
 * (Escape, the keyboard toggle) along the picture's bottom edge. Nobody acting draws no band.
 */
export function BrowserPresenceFooter(
    props: Omit<BrowserPresenceCapsuleProps, 'placement'> & Readonly<{ frameTestID: string }>,
): React.ReactElement | null {
    const { frameTestID, ...capsule } = props;
    const compact = useIsMobileLayoutWidth();
    // While this viewer controls the picture with a finger, its touch bar carries "You have control · Hand back";
    // the footer then draws no second band under it.
    const lendHandBack = capsule.presence.kind === 'human'
        && capsule.presence.interruptedCompletion !== 'unknown' && !capsule.ended;
    const { onHandBack, humanTitle } = capsule;
    const offer = React.useMemo(() => (lendHandBack && onHandBack ? {
        title: humanTitle ?? t('browserPresence.youHaveControl'), label: t('browserPresence.handBack'), onPress: onHandBack,
    } : null), [lendHandBack, humanTitle, onHandBack]);
    const barHolds = useRemoteViewerHandBackOffer(offer);
    if (!capsule.ended && (capsule.presence.kind === 'idle' || barHolds)) return null;
    return (
        <FloatingChromeClearedFrame enabled={Platform.OS === 'web' && !compact}>
            <View style={footerStyles.footer} testID={frameTestID}>
                <BrowserPresenceCapsule {...capsule} placement="inline" />
            </View>
        </FloatingChromeClearedFrame>
    );
}
