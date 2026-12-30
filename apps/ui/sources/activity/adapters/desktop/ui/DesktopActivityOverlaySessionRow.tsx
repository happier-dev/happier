import * as React from 'react';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import type { SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveDesktopActivityOverlayPanelInsets } from './desktopActivityOverlayPanelInsets';

import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { WorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';

import { createDesktopActivityOverlayFocusRingStyle } from './DesktopActivityOverlayChrome';
import { composeDesktopActivityOverlayAccessibilityLabel } from './desktopActivityOverlayAccessibilityLabel';
import type { DesktopActivityOverlayPressableInteractionState } from './DesktopActivityOverlayPressableInteractionState';
import type { DesktopActivityOverlayVisualModeForTestID as DesktopActivityOverlayVisualMode } from './shared/desktopActivityOverlaySelectors';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { DesktopActivityOverlayConversationLiftContext } from './conversation/conversationLift';
import { DesktopActivityOverlayNeedsYouMark } from './DesktopActivityOverlayNeedsYouMark';
import { NotchWaitTimer } from './forms/NotchActivityForms';
import { formatActivitySentence } from '@/activity/presentation/activityItemForm';

/** A Bot face leading a row, at the Session list's compact row size. */
const IDENTITY_MARK_SIZE = 16;
/** The Agent mark on the island: rows and the side stack (owner 2026-11-18: 14, a step quieter than the list's). */
export const DESKTOP_ACTIVITY_OVERLAY_AGENT_MARK_SIZE = 14;
/** The Agent mark inside a Bot header's context line, at the meta type's size (lab `ntask` `.nt-ctx`). */
const CONTEXT_MARK_SIZE = 12;
/**
 * The row's leading slot: a Bot's face at the panel size, or an Agent mark centred in the same width,
 * so every title in the opened list starts on one edge (lab ntdock-T).
 */
export const DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE = 24;

/**
 * How much of its trailing end the panel's first row keeps clear: the open panel's pin stands over it
 * (lab `ntshape` O). Only the panel's first item provides it; every other row reads 0.
 */
export const DesktopActivityOverlayLeadRowClearance = React.createContext(0);

/**
 * Where an asker runs: its Agent mark (when the mark does not already lead its row) and its Session's
 * context line (project · machine). It stays in view while the asker asks (owner ruling 13).
 */
export function DesktopActivityOverlayContextLine(props: Readonly<{
    testID?: string;
    agentId?: string | null;
    machineId?: string | null;
    serverId?: string | null;
    text: string | null;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <View testID={props.testID} style={styles.detailLine}>
            {props.agentId ? (
                <SessionAgentCatalogIdentityIcon
                    agentId={props.agentId}
                    machineId={props.machineId ?? null}
                    serverId={props.serverId ?? null}
                    color={theme.colors.text.secondary}
                    size={CONTEXT_MARK_SIZE}
                />
            ) : null}
            <Text variant="meta" numberOfLines={1} style={styles.detail}>{props.text}</Text>
        </View>
    );
}

/**
 * One Session (or item) on the island, in the Session list's anatomy: the mark leads, then two lines — the name,
 * and the state word beside what it is about. The word is ink unless the work failed: amber is only the dot on the
 * mark and the wait at the end of the first line (Quiet forms). While something waits on you, a whisper line above
 * the title says whose it is, so the title can be the ask.
 */
export function DesktopActivityOverlaySessionRow(props: Readonly<{
    testID?: string;
    visualMode: DesktopActivityOverlayVisualMode;
    title: string;
    subtitle: string | null;
    statusText: string | null;
    previewText: string | null;
    tone?: WorkStatusTone;
    agentId?: string | null;
    machineId?: string | null;
    serverId?: string | null;
    botFace?: SessionBotFaceFacts | null;
    /** A Bot row's own leading mark (`BotFaceMarker` at the panel's face slot), replacing the Agent mark. */
    leading?: React.ReactNode;
    /** The right-aligned tabular meta column (a Bot row's age). */
    meta?: string | null;
    /** The small line above the title while the title is an ask: the work's name and its measure in words. */
    whisper?: string | null;
    /** The name when the ask already occupies the title. */
    accessibilityIdentity?: string | null;
    /** When the ask began: the amber wait ends the title's line, in place of the meta. */
    waitSinceMs?: number | null;
    /** A form drawn under the lines, on the title's edge (an Execution run's branch). */
    under?: React.ReactNode;
    /** A compact form that ends the title's line at rest, in the meta column (a Review's seal, a Triage queue). */
    trailing?: React.ReactNode;
    /**
     * This row heads its own asks (lab `ntask`): it says who asks and where (the context line, never the
     * preview, which the asks now carry), and how many asks wait when more than one does.
     */
    asking?: Readonly<{ count: number; settled?: boolean }> | null;
    pressableRef?: React.Ref<View>;
    /** Absent, the row is a heading (the pinned conversation's): it reads the same and takes no press. */
    onPress?: () => void;
    /** The Session this row opens: a press records where the row stood, so its conversation lifts from here. */
    liftKey?: string;
    onContextMenu?: (event: unknown) => void;
    onKeyDown?: (key: string, event: unknown) => boolean;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const clearance = React.useContext(DesktopActivityOverlayLeadRowClearance);
    const lift = React.useContext(DesktopActivityOverlayConversationLiftContext);
    const { liftKey, onPress } = props;
    const press = React.useCallback((event?: { currentTarget?: unknown }) => {
        if (liftKey) lift?.capture(liftKey, event?.currentTarget);
        onPress?.();
    }, [lift, liftKey, onPress]);
    const tone = props.tone ?? 'neutral';
    const asking = props.asking ?? null;
    const detail = props.previewText ?? props.subtitle;
    // Identity and state only: the preview repeats agent/session content and stays out of the name.
    const accessibilityLabel = composeDesktopActivityOverlayAccessibilityLabel([
        props.accessibilityIdentity,
        props.title,
        props.subtitle,
        props.statusText,
    ]);

    return (
        <Pressable
            ref={props.pressableRef}
            testID={props.testID}
            accessibilityRole={onPress ? 'button' : undefined}
            accessibilityLabel={accessibilityLabel}
            disabled={!onPress}
            onPress={onPress ? press : undefined}
            {...(props.onContextMenu || props.onKeyDown ? {
                onContextMenu: props.onContextMenu,
                onKeyDown: props.onKeyDown
                    ? (event: { key?: string; nativeEvent?: { key?: string }; preventDefault?: () => void }) => {
                        const key = event.key ?? event.nativeEvent?.key ?? '';
                        if (props.onKeyDown?.(key, event)) event.preventDefault?.();
                    }
                    : undefined,
            } as Record<string, unknown> : null)}
            style={(state) => {
                const { pressed } = state;
                const interaction = state as DesktopActivityOverlayPressableInteractionState;

                return [
                    styles.container,
                    clearance > theme.space.s8 ? { paddingRight: clearance } : null,
                    onPress && interaction.hovered === true ? styles.hovered : null,
                    pressed ? { opacity: motionTokens.press.opacitySubtle } : null,
                    createDesktopActivityOverlayFocusRingStyle(theme, interaction.focused),
                ];
            }}
        >
            {props.leading ? (
                <View style={styles.leading}>{props.leading}</View>
            ) : (
                // The island's one needs-you mark (R2 N2): the same slot and dot as the rest marks and Bot rows.
                <DesktopActivityOverlayNeedsYouMark
                    testID={props.testID ? `${props.testID}-mark` : undefined}
                    slotSize={DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE}
                    // Once its asks are answered the asker no longer waits on the person: the dot leaves on settle.
                    needsYou={(tone === 'attention' || asking !== null) && asking?.settled !== true}
                >
                    {props.botFace ? (
                        <SessionBotFace facts={props.botFace} size={IDENTITY_MARK_SIZE} />
                    ) : props.agentId ? (
                        <SessionAgentCatalogIdentityIcon
                            agentId={props.agentId}
                            machineId={props.machineId ?? null}
                            serverId={props.serverId ?? null}
                            color={theme.colors.text.secondary}
                            size={DESKTOP_ACTIVITY_OVERLAY_AGENT_MARK_SIZE}
                            testID={props.testID ? `${props.testID}-identity` : undefined}
                        />
                    ) : null}
                </DesktopActivityOverlayNeedsYouMark>
            )}
            <View style={styles.textWrap}>
                {props.whisper ? (
                    <Text testID={props.testID ? `${props.testID}-whisper` : undefined} variant="meta" numberOfLines={1} style={styles.detail}>
                        {props.whisper}
                    </Text>
                ) : null}
                {asking && !props.leading ? (
                    // The asker's row is the whisper over its asks: whose ask it is and where, so the ask can lead.
                    <View style={styles.titleLine}>
                        <Text testID={props.testID ? `${props.testID}-whisper` : undefined} variant="meta" numberOfLines={1} style={styles.whisperLine}>
                            {formatActivitySentence([props.title, props.subtitle])}
                        </Text>
                        {asking.count > 1 ? (
                            <Text testID={props.testID ? `${props.testID}-ask-count` : undefined} variant="meta" numberOfLines={1} style={styles.meta}>
                                {t('settingsDesktop.overlay.notchAskCount', { count: asking.count })}
                            </Text>
                        ) : null}
                    </View>
                ) : null}
                {/* The quiet meta ends the first line, on the name's baseline (DESIGN: meta closes line 1). */}
                {asking && !props.leading ? null : <View style={styles.titleLine}>
                    <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.title}>
                        {props.title}
                    </Text>
                    {asking && asking.count > 1 ? (
                        <Text
                            testID={props.testID ? `${props.testID}-ask-count` : undefined}
                            variant="meta"
                            numberOfLines={1}
                            style={styles.askCount}
                        >
                            {t('settingsDesktop.overlay.notchAskCount', { count: asking.count })}
                        </Text>
                    ) : props.waitSinceMs != null ? (
                        <NotchWaitTimer testID={props.testID ? `${props.testID}-wait` : undefined} sinceMs={props.waitSinceMs} />
                    ) : props.trailing ? (
                        <View style={styles.trailing}>{props.trailing}</View>
                    ) : props.meta ? (
                        <Text variant="meta" numberOfLines={1} style={styles.meta}>
                            {props.meta}
                        </Text>
                    ) : null}
                </View>}
                {asking && !props.leading ? null : asking ? (
                    props.subtitle ? (
                        <DesktopActivityOverlayContextLine
                            // A Bot's face leads, so its header names the Agent beside the context instead.
                            agentId={props.leading ? props.agentId : null}
                            machineId={props.machineId}
                            serverId={props.serverId}
                            text={props.subtitle}
                        />
                    ) : null
                ) : props.statusText || detail ? (
                    <Text variant="meta" numberOfLines={1} style={styles.detail}>
                        {props.statusText ? (
                            // Quiet forms: the word stays ink while it needs you (the dot and the wait say it); rose means failed.
                            <Text variant="meta" style={workStatusWordStyle(tone === 'attention' ? 'neutral' : tone)}>{props.statusText}</Text>
                        ) : null}
                        {props.statusText && detail ? ' · ' : null}
                        {detail}
                    </Text>
                ) : null}
                {props.under ? <View style={styles.under}>{props.under}</View> : null}
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
        // From the hover plate to the mark: the mark column is the panel's content edge.
        paddingHorizontal: resolveDesktopActivityOverlayPanelInsets(theme).content,
        paddingVertical: theme.space.s6,
        // Carried on the base row so the hover wash and the keyboard focus outline share one shape.
        borderRadius: theme.borderRadius.md,
    },
    hovered: {
        backgroundColor: theme.colors.surface.hover,
    },
    leading: {
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    meta: {
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
        flexShrink: 0,
    },
    textWrap: {
        flex: 1,
        minWidth: 0,
    },
    titleLine: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: theme.space.s8,
        minWidth: 0,
    },
    title: {
        color: theme.colors.text.primary,
        flexShrink: 1,
        flexGrow: 1,
    },
    detailLine: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        minWidth: 0,
    },
    detail: {
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
    whisperLine: {
        color: theme.colors.text.secondary,
        flexShrink: 1,
        flexGrow: 1,
    },
    under: {
        marginTop: theme.space.s4,
    },
    // A drawn form has no baseline: it centres on the title's line instead of pushing the line down.
    trailing: {
        alignSelf: 'center',
        flexShrink: 0,
    },
    askCount: {
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
        flexShrink: 0,
    },
}));
