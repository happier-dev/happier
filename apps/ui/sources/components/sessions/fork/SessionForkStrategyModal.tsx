import type { ImperativeRouter } from 'expo-router';
import * as React from 'react';
import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { CustomModalInjectedProps } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { showActionFailureDetails, type ActionFailureContext } from '@/utils/errors/alertActionFailure';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import type {
    SessionForkNativeUnavailableReason,
    SessionForkStrategyAvailability,
} from '@/sync/domains/sessionFork/forkUiSupport';
import type { SessionForkOperationRoute } from '@/sync/domains/sessionFork/sessionForkStrategy';
import {
    useSessionForkStrategyFlow,
    type SessionForkStrategyFailure,
    type SessionForkStrategyRequest,
} from '@/sync/domains/sessionFork/useSessionForkStrategyFlow';

export const SESSION_FORK_STRATEGY_MODAL_TEST_ID = 'session-fork-strategy-modal';

const SOURCE_PREVIEW_MAX_CHARS = 120;

/** A choice names what happens next, so a long translation wraps before it is cut. */
const CHOICE_TITLE_MAX_LINES = 2;

export type SessionForkStrategyModalProps = CustomModalInjectedProps & Readonly<{
    request: SessionForkStrategyRequest;
    availability: SessionForkStrategyAvailability;
    machineName?: string | null;
    /** Short quotation of the message this fork branches from, when there is one. */
    sourcePreview?: string | null;
    navigate: (childSessionId: string, options?: Readonly<{ serverId?: string }>) => void | Promise<void>;
    navigation: Pick<ImperativeRouter, 'push'>;
    /**
     * Leaves for the canonical New Session screen with this fork point attached,
     * or `null` when source-context continuation is not offered for this Session.
     */
    onConfigureNewSession: (() => void) | null;
}>;

/** Collapses and clamps a transcript quotation to one bounded body line. */
export function truncateForkSourcePreview(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const collapsed = value.replace(/\s+/g, ' ').trim();
    if (collapsed.length === 0) return null;
    if (collapsed.length <= SOURCE_PREVIEW_MAX_CHARS) return collapsed;
    return `${collapsed.slice(0, SOURCE_PREVIEW_MAX_CHARS - 1).trimEnd()}…`;
}

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        paddingBottom: theme.space.s12,
        gap: theme.space.s4,
    },
    sourcePreview: {
        marginHorizontal: theme.space.s16,
        marginBottom: theme.space.s8,
        paddingLeft: theme.space.s10,
        borderLeftWidth: 2,
        borderLeftColor: theme.colors.border.default,
    },
    sourcePreviewText: {
        ...Typography.default(),
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
    notice: {
        marginTop: theme.space.s8,
        marginHorizontal: theme.space.s16,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
    },
    noticeCopy: {
        flex: 1,
        gap: theme.space.s2,
    },
    noticeTitle: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    noticeBody: {
        ...Typography.default(),
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
    failureDetails: { alignSelf: 'flex-start' },
    noticeActions: {
        marginTop: theme.space.s12,
        marginHorizontal: theme.space.s16,
        flexDirection: 'row',
        justifyContent: 'flex-end',
    },
    // Tighter than `noticeActions` on purpose: this one is a footnote to the
    // group directly above it rather than the modal's closing action, so it sits
    // symmetrically between the two groups instead of hanging off the last one.
    replaySettingsAction: {
        marginTop: theme.space.s4,
        marginBottom: theme.space.s4,
        marginHorizontal: theme.space.s16,
        flexDirection: 'row',
        justifyContent: 'flex-end',
    },
}));

/**
 * The one-line explanation a disabled Native card carries.
 *
 * An exhaustive switch over the closed reason set the availability owner
 * resolves — deliberately not a registry, a capability-explanation service or a
 * per-Agent copy catalog. Adding an Agent adds no copy here; adding a *reason*
 * is a compiler error until it has one.
 */
function resolveNativeUnavailableCopy(
    reason: SessionForkNativeUnavailableReason | null,
    machine: string | null | undefined,
): string | null {
    switch (reason) {
        case 'agent_unsupported':
            return t('session.forking.strategy.unavailable.nativeAgent');
        case 'agent_conversation_only':
            return t('session.forking.strategy.unavailable.nativeFromMessage');
        case 'provider_bound':
            return t('session.forking.strategy.unavailable.nativeProviderBound');
        case 'goes_on_from_recap':
            return t('sessionHandoff.goesOnFromRecap', { machine: machine ?? t('status.unknown') });
        case 'imported_history':
        case null:
            return null;
    }
}

/**
 * A definite failure's one sentence and its Technical details. The shared Action failure presenter
 * owns both; this surface adds no reason taxonomy of its own. A creator refusal already carries its
 * refused-start sentence from the flow.
 */
function presentSessionForkFailure(failure: SessionForkStrategyFailure, saidOnRow: string | null = null): Readonly<{
    sentence: string;
    technicalDetails: Readonly<{ code: string; context: ActionFailureContext }> | null;
}> {
    if (failure.kind === 'update_required') {
        return { sentence: t('session.forking.strategy.failure.updateRequired'), technicalDetails: null };
    }
    const action = failure.actionFailure;
    const presented = action ? presentActionFailureOutcome(action, undefined, saidOnRow ?? failure.message ?? undefined) : null;
    const offline = action?.errorCode === 'machine_offline';
    return {
        sentence: offline ? `${t('newSession.machineOfflineInlineTitle')}\n${t('newSession.machineOfflineInlineBody')}`
            : (failure.errorDetail ? failure.message : null) || presented?.reason || failure.message
                || t('session.forking.strategy.failure.generic'),
        technicalDetails: action && presented ? { code: action.errorCode, context: Object.fromEntries(presented.technicalDetails
            .filter(line => line.key !== 'failure-code').map(line => [line.label, line.value])) } : null,
    };
}

export function SessionForkStrategyModal(props: SessionForkStrategyModalProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;

    const flow = useSessionForkStrategyFlow({
        request: props.request,
        navigate: props.navigate,
        onNavigated: props.onClose,
    });
    const { phase, failure, nativePointRefusal } = flow;

    const { onClose, onConfigureNewSession } = props;
    const handleConfigureNewSession = React.useCallback(() => {
        if (!onConfigureNewSession) return;
        // New Session owns its own create/send progress from here on, so this
        // surface leaves rather than showing a second progress story.
        onClose();
        onConfigureNewSession();
    }, [onClose, onConfigureNewSession]);

    const busyRoute = phase.type === 'submitting'
        ? phase.route
        : phase.type === 'opening' && !phase.stalled
            ? phase.route
            : null;
    // Every choice is inert while an effect is in flight, and once the outcome is
    // unknown the fork must not be reissued at all: a second attempt is exactly
    // how a duplicate provider-side fork gets created.
    const choicesDisabled = !flow.ready || flow.isBusy || phase.type === 'unknown' || phase.type === 'opening' || phase.type === 'navigated';

    const submit = React.useCallback((route: SessionForkOperationRoute) => {
        fireAndForget(flow.submit(route), { tag: 'SessionForkStrategyModal.submit' });
    }, [flow]);

    const { firstPrompt, replay: replayAvailable } = props.availability;
    const nativeAvailable = props.availability.native && !nativePointRefusal;
    const showNative = props.availability.nativeUnavailableReason !== 'imported_history';
    const recommendNative = nativeAvailable && replayAvailable;
    const recommendReplay = (!showNative || nativePointRefusal !== null) && replayAvailable;
    const recommendedLabel = t('session.forking.strategy.recommended');

    // For the visible routes, explain why a disabled option cannot be used.
    const nativePointRefusalSentence = nativePointRefusal ? t(replayAvailable
        ? 'session.forking.strategy.unavailable.nativePoint'
        : 'session.forking.strategy.unavailable.nativePointWithoutReplay') : null;
    const nativeSubtitle = nativeAvailable
        ? t('session.forking.strategy.native.subtitle')
        : nativePointRefusalSentence ?? resolveNativeUnavailableCopy(props.availability.nativeUnavailableReason, props.machineName)
            ?? t('session.forking.strategy.native.subtitle');
    const replaySubtitle = replayAvailable
        ? t('session.forking.strategy.replay.subtitle')
        : t('session.forking.strategy.unavailable.replayOff');

    // Replay has exactly one closable cause, and it is the reader's own setting.
    // Settings owns that toggle, so this leaves for it rather than growing a
    // second place to flip it.
    const handleOpenReplaySettings = React.useCallback(() => {
        onClose();
        props.navigation.push('/(app)/settings/session/resume');
    }, [onClose, props.navigation]);

    // The quotation identifies the branch point, but it is user content of
    // unbounded length. The card's shared subtitle has no line clamp, so at 200%
    // dynamic type an unclamped quotation there pushes every strategy below the
    // fold. It lives in the body, collapsed and clamped, instead.
    const sourcePreview = truncateForkSourcePreview(props.sourcePreview);

    const statusLine = resolveStatusLine(phase);

    // A live region on the visible node is Android/web only, so on iOS the
    // states a blind user most needs — an effect in flight, a definite failure,
    // an unconfirmed outcome — would be silent. Route every transition through
    // the one canonical announcer instead of publishing a second, partial
    // announcement channel next to it.
    const failurePresentation = failure && phase.type === 'choosing' ? presentSessionForkFailure(failure) : null;
    // The row says a point refusal itself, so only its Technical details stand below the choices.
    const technicalDetails = (failurePresentation ?? (nativePointRefusal && phase.type === 'choosing'
        ? presentSessionForkFailure(nativePointRefusal, nativePointRefusalSentence) : null))?.technicalDetails ?? null;
    const failureAnnouncement = failurePresentation?.sentence ?? (phase.type === 'choosing' ? nativePointRefusalSentence : null);
    const announcement = failureAnnouncement
        ?? (phase.type === 'awaiting_approval' ? t('approvals.status.open')
            : statusLine ? [statusLine.title, statusLine.body].filter(Boolean).join('. ') : null);
    React.useEffect(() => {
        if (!announcement) return;
        announceAccessibilityMessage(announcement);
    }, [announcement]);

    const checkForFork = () => fireAndForget(flow.checkForFork(), { tag: 'SessionForkStrategyModal.checkForFork' });
    const retryOpen = () => fireAndForget(flow.retryOpen(), { tag: 'SessionForkStrategyModal.retryOpen' });
    const openFailureDetails = () => {
        if (technicalDetails) showActionFailureDetails(technicalDetails);
    };
    useCurrentUiContextLocalCommands([
        ...(onConfigureNewSession && !choicesDisabled ? [{ key: 'configure', title: t('session.forking.strategy.configure.title'), invoke: handleConfigureNewSession }] : []),
        ...(!firstPrompt && !replayAvailable && !choicesDisabled ? [{ key: 'replay-settings', title: t('session.forking.strategy.unavailable.replaySettingsAction'), invoke: handleOpenReplaySettings }] : []),
        ...(technicalDetails ? [{ key: 'details', title: t('approvals.technicalDetails'), invoke: openFailureDetails }] : []),
        ...(phase.type === 'unknown' && !phase.checking ? [{ key: 'check', title: t('session.forking.strategy.unknown.checkAction'), invoke: checkForFork }] : []),
        ...(phase.type === 'opening' && phase.stalled ? [{ key: 'open', title: t('session.forking.strategy.progress.openAction'), invoke: retryOpen }] : []),
    ], { foregroundOverlay: true });

    const failureDetailsButton = (
        <RoundButton size="small" display="inverted" style={styles.failureDetails} testID="session-fork-strategy-failure-details"
            title={t('approvals.technicalDetails')} onPress={openFailureDetails} />
    );

    return (
        <View style={styles.body} testID={`${SESSION_FORK_STRATEGY_MODAL_TEST_ID}-body`}>
            {sourcePreview ? (
                <View style={styles.sourcePreview}>
                    <Text
                        testID="session-fork-strategy-source-preview"
                        style={styles.sourcePreviewText}
                        numberOfLines={2}
                    >
                        {sourcePreview}
                    </Text>
                </View>
            ) : null}

            {firstPrompt ? (
                <ItemGroup>
                    <Item
                        testID="session-fork-strategy-first-prompt"
                        title={t('session.forking.forkFromMessageA11y')}
                        icon={<Icon name="git-branch" size={20} color={theme.colors.text.secondary} />}
                        showChevron
                        loading={busyRoute === FIRST_PROMPT_FORK_STRATEGY}
                        disabled={choicesDisabled && busyRoute !== FIRST_PROMPT_FORK_STRATEGY}
                        onPress={() => submit(FIRST_PROMPT_FORK_STRATEGY)}
                    />
                </ItemGroup>
            ) : <ItemGroup accessibilityLabel={t('session.forking.strategy.title')}>
                {showNative ? <Item
                    testID="session-fork-strategy-native"
                    title={t('session.forking.strategy.native.title')}
                    subtitle={nativeSubtitle}
                    subtitleLines={0}
                    icon={<Icon name="git-branch" size={20} color={theme.colors.text.secondary} />}
                    titleLines={CHOICE_TITLE_MAX_LINES}
                    titleAccessory={recommendNative
                        ? <StatusPill variant="neutral" hideDot label={recommendedLabel} />
                        : undefined}
                    accessibilityLabel={recommendNative
                        ? `${t('session.forking.strategy.native.title')}. ${recommendedLabel}. ${nativeSubtitle}`
                        : undefined}
                    // The chevron is the promise of forward motion, so only a
                    // route that can actually be taken keeps one.
                    showChevron={nativeAvailable}
                    loading={busyRoute === 'native'}
                    disabled={!nativeAvailable || (choicesDisabled && busyRoute !== 'native')}
                    onPress={() => submit('native')}
                /> : null}
                <Item
                    testID="session-fork-strategy-replay"
                    title={t('session.forking.strategy.replay.title')}
                    titleLines={CHOICE_TITLE_MAX_LINES}
                    subtitle={replaySubtitle}
                    subtitleLines={0}
                    titleAccessory={recommendReplay
                        ? <StatusPill variant="neutral" hideDot label={recommendedLabel} />
                        : undefined}
                    accessibilityLabel={recommendReplay
                        ? `${t('session.forking.strategy.replay.title')}. ${recommendedLabel}. ${replaySubtitle}`
                        : undefined}
                    icon={<Icon name="clock-counter-clockwise" size={20} color={theme.colors.text.secondary} />}
                    showChevron={replayAvailable}
                    loading={busyRoute === 'replay'}
                    disabled={!replayAvailable || (choicesDisabled && busyRoute !== 'replay')}
                    onPress={() => submit('replay')}
                />
            </ItemGroup>}

            {!firstPrompt && !replayAvailable ? (
                <View style={styles.replaySettingsAction}>
                    <RoundButton
                        size="small"
                        display="inverted"
                        testID="session-fork-strategy-replay-settings"
                        title={t('session.forking.strategy.unavailable.replaySettingsAction')}
                        disabled={choicesDisabled}
                        onPress={handleOpenReplaySettings}
                    />
                </View>
            ) : null}

            {onConfigureNewSession ? (
                <ItemGroup>
                    <Item
                        testID="session-fork-strategy-configure"
                        title={t('session.forking.strategy.configure.title')}
                        titleLines={CHOICE_TITLE_MAX_LINES}
                        subtitle={t('session.forking.strategy.configure.subtitle')}
                        subtitleLines={0}
                        icon={<Icon name="sliders-horizontal" size={20} color={theme.colors.text.secondary} />}
                        disabled={choicesDisabled}
                        onPress={handleConfigureNewSession}
                    />
                </ItemGroup>
            ) : null}

            {failurePresentation ? (
                <View style={styles.notice} testID="session-fork-strategy-failure">
                    <Icon name="warning" size={16} color={theme.colors.state.danger.foreground} />
                    <View style={styles.noticeCopy}>
                        <Text style={styles.noticeBody}>{failurePresentation.sentence}</Text>
                        {technicalDetails ? failureDetailsButton : null}
                    </View>
                </View>
            ) : technicalDetails ? (
                <View style={styles.replaySettingsAction}>{failureDetailsButton}</View>
            ) : null}

            {statusLine ? (
                <View style={styles.notice} testID="session-fork-strategy-status">
                    {statusLine.tone === 'warning' ? (
                        <Icon name="warning" size={16} color={theme.colors.state.warning.foreground} />
                    ) : null}
                    <View style={styles.noticeCopy}>
                        {statusLine.title ? (
                            <Text style={styles.noticeTitle}>{statusLine.title}</Text>
                        ) : null}
                        <Text style={styles.noticeBody}>{statusLine.body}</Text>
                    </View>
                </View>
            ) : null}

            {phase.type === 'awaiting_approval' ? (
                <ActionApprovalPendingNotice
                    testID="session-fork-strategy-approval"
                    message={t('approvals.status.open')}
                    onOpenApproval={() => {
                        onClose();
                        props.navigation.push(`/inbox/approvals/${encodeURIComponent(phase.artifactId)}${props.request.serverId
                            ? `?serverId=${encodeURIComponent(props.request.serverId)}` : ''}`);
                    }}
                />
            ) : null}

            {phase.type === 'unknown' ? (
                <View style={styles.noticeActions}>
                    <RoundButton
                        size="small"
                        testID="session-fork-strategy-check"
                        title={t('session.forking.strategy.unknown.checkAction')}
                        loading={phase.checking}
                        disabled={phase.checking}
                        onPress={checkForFork}
                    />
                </View>
            ) : null}

            {phase.type === 'opening' && phase.stalled ? (
                <View style={styles.noticeActions}>
                    <RoundButton
                        size="small"
                        testID="session-fork-strategy-open"
                        title={t('session.forking.strategy.progress.openAction')}
                        onPress={retryOpen}
                    />
                </View>
            ) : null}
        </View>
    );
}

type StatusLine = Readonly<{ tone: 'progress' | 'warning'; title: string | null; body: string }>;

/**
 * Every line here names a locally observable milestone — the request promise or
 * real child hydration. There is no percentage and no internal daemon phase,
 * because the client cannot know either.
 */
function resolveStatusLine(
    phase: ReturnType<typeof useSessionForkStrategyFlow>['phase'],
): StatusLine | null {
    switch (phase.type) {
        case 'choosing':
        case 'navigated':
        case 'awaiting_approval':
            return null;
        case 'submitting':
            return {
                tone: 'progress',
                title: null,
                body: t(phase.route === FIRST_PROMPT_FORK_STRATEGY ? 'session.forking.strategy.progress.opening'
                    : phase.route === 'native' ? 'session.forking.strategy.progress.creatingNative'
                    : 'session.forking.strategy.progress.creatingReplay'),
            };
        case 'opening':
            return phase.stalled
                ? {
                    tone: 'warning',
                    title: t('session.forking.strategy.progress.stalledTitle'),
                    body: t('session.forking.strategy.progress.stalledBody'),
                }
                : { tone: 'progress', title: null, body: t('session.forking.strategy.progress.opening') };
        case 'unknown': {
            if (phase.checking) {
                return { tone: 'warning', title: null, body: t('session.forking.strategy.unknown.checking') };
            }
            if (phase.lastCheck === 'ambiguous') {
                return {
                    tone: 'warning',
                    title: t('session.forking.strategy.unknown.title'),
                    body: t('session.forking.strategy.unknown.ambiguous'),
                };
            }
            if (phase.lastCheck === 'none') {
                return {
                    tone: 'warning',
                    title: t('session.forking.strategy.unknown.title'),
                    body: t('session.forking.strategy.unknown.noneFound'),
                };
            }
            return {
                tone: 'warning',
                title: t('session.forking.strategy.unknown.title'),
                body: t('session.forking.strategy.unknown.body'),
            };
        }
    }
}

export default SessionForkStrategyModal;
