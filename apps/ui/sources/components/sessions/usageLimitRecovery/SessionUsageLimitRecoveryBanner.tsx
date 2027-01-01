import * as React from 'react';
import { ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER } from '@/components/settings/connectedServices/account/accountBlockFormatters';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { formatResetCountdown, readResetCountdownWakeAtMs } from '@/sync/domains/connectedServices/formatResetCountdown';
import { formatLimitReset } from '@/utils/datetime/formatLimitReset';
import { formatMoment } from '@/utils/datetime/formatMoment';

const ALWAYS_FOCUSED = Object.freeze({ get: () => true, subscribe: () => () => {} });
import { HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';
import type { ExecutionRunGetResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { DisclosedCodeText, useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { hasSessionUsageLimitResetElapsed, isSessionProviderCreditExhausted, presentSessionRuntimeIssue, presentSessionStartupFailureCause, type SessionActivationFailureRecovery } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { nowServerMs } from '@/sync/runtime/time';
import { t } from '@/text';
import { useHostActivelyViewed as useViewed } from '@/utils/runtime/useHostActivelyViewed';
import type { SessionUsageLimitRecoveryBannerPresentation } from './sessionUsageLimitRecoveryPresentation';
import { useUsageLimitAccountLabel } from './useUsageLimitAccountLabel';
import { UsageLimitHelpersLine, useUsageLimitHelpersLine } from './UsageLimitHelpersLine';

type Props = React.ComponentProps<typeof WarningActionBanner> & Readonly<{
    temporaryThrottle?: SessionUsageLimitRecoveryBannerPresentation['temporaryThrottle'];
    quotaRetryAtMs?: number | null;
    /** The limit's reset from its presentation; null says the provider gave none, absent says nothing. */
    resetAtMs?: number | null;
    /** Present while a pool waits with no account left, so there is none to switch to. */
    exhaustedPool?: SessionUsageLimitRecoveryBannerPresentation['exhaustedPool'];
    /** The surface's focus, followed by subscription; the countdown ticks only while focused. Absent means focused. */
    surfaceFocus?: Readonly<{ get: () => boolean; subscribe: (listener: () => void) => () => void }>;
    runtimeIssue?: SessionRuntimeIssueV1 | null;
    /** Opens the account picker. */
    onUseAnotherAccount?: () => void;
    /** Moves the limited pool to its next usable account. */
    onSwitchAccountNow?: () => void;
    onManagePool?: () => void;
    hasPinnedPool?: boolean;
    accountRecoveryIsPrimary?: boolean;
    /** The Session waits for the reset; Check now stays offered, and ending the wait is the quiet way out. */
    waiting?: boolean;
    /** The Session presenter's recovery for input blocked behind this limit; the card offers it, not a second line. */
    deliveryRecovery?: SessionActivationFailureRecovery | null;
    /** The window above the card asks what to do now, so the card keeps its sentence and offers nothing beside it. */
    deciding?: boolean;
    /** The limited account's name, said with its reset in the description. */
    accountLabel?: string | null;
}>;

// The clock subscription belongs to this leaf; a tick never rerenders SessionView or its transcript.
export function SessionUsageLimitRecoveryBanner({ temporaryThrottle, quotaRetryAtMs = null, resetAtMs, exhaustedPool, surfaceFocus = ALWAYS_FOCUSED, runtimeIssue, onUseAnotherAccount, onSwitchAccountNow, onManagePool, hasPinnedPool, accountRecoveryIsPrimary, waiting, deliveryRecovery, deciding, accountLabel, ...props }: Props) {
    const issue = presentSessionRuntimeIssue(runtimeIssue);
    // The title owns the limit; a cause line only adds a localized cause, never the runtime's generic preview.
    const localizedCause = !temporaryThrottle && runtimeIssue && runtimeIssue.failureCause?.code !== 'usage_limit'
        ? presentSessionStartupFailureCause(runtimeIssue.code, runtimeIssue) : null;
    const accountRecoveryLabel = issue.recovery
        ?? (hasPinnedPool || onManagePool || deliveryRecovery === 'choose_account'
            ? t('session.pendingActivation.actions.chooseAccount') : null);
    const usageLimit = runtimeIssue?.usageLimit;
    const switchPool = usageLimit?.recoverability === 'switch_account' && usageLimit.connectedService?.groupId && !hasPinnedPool && !onManagePool && !exhaustedPool
        ? onSwitchAccountNow : undefined;
    const disclosure = useCoreDisclosureToggleBinding();
    const [detailsOpen, setDetailsOpen] = React.useState(false);
    const viewed = useViewed();
    const focused = React.useSyncExternalStore(surfaceFocus.subscribe, surfaceFocus.get, surfaceFocus.get);
    const overloadDeadline = temporaryThrottle?.nextCheckAtMs ?? null;
    const deadline = overloadDeadline ?? quotaRetryAtMs;
    const serverOffsetMs = nowServerMs() - Date.now();
    const resetDeadline = resetAtMs ?? null;
    const readNextWake = React.useCallback((localNowMs: number) => {
        const nowMs = localNowMs + serverOffsetMs;
        const resetWake = resetDeadline !== null && !hasSessionUsageLimitResetElapsed(resetDeadline, nowMs) ? resetDeadline : null;
        if (deadline === null || deadline <= nowMs) return resetWake === null ? null : resetWake - serverOffsetMs;
        const retryWake = overloadDeadline !== null
            ? nowMs + ((deadline - nowMs) % 1_000 || 1_000)
            : readResetCountdownWakeAtMs(nowMs, deadline);
        const nextWake = retryWake === null ? resetWake : resetWake === null ? retryWake : Math.min(retryWake, resetWake);
        return nextWake === null ? null : nextWake - serverOffsetMs;
    }, [deadline, overloadDeadline, resetDeadline, serverOffsetMs]);
    const localNowMs = useSessionListRuntimeDeadlineNowMs(readNextWake,
        viewed && focused && readNextWake(Date.now()) !== null);
    const nowMs = localNowMs + serverOffsetMs;
    const resetElapsed = hasSessionUsageLimitResetElapsed(resetDeadline, nowMs);
    const details = [
        resetDeadline !== null && resetElapsed
            ? t('session.usageLimitRecovery.banner.resetAt', { time: formatMoment(resetDeadline, nowMs) }) : null,
        issue.details,
    ].filter(Boolean).join('\n');
    const seconds = overloadDeadline === null ? 0 : Math.max(0, Math.ceil((overloadDeadline - nowMs) / 1_000));
    const attempt = (temporaryThrottle?.attemptCount ?? 0) + (overloadDeadline !== null ? 1 : 0);
    const quotaDuration = quotaRetryAtMs !== null && quotaRetryAtMs > nowMs
        ? formatResetCountdown(nowMs, quotaRetryAtMs, ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER)
        : null;
    const retryBody = quotaRetryAtMs !== null && quotaDuration !== null
        ? t('session.usageLimitRecovery.banner.retryAt', { time: formatMoment(quotaRetryAtMs, nowMs), duration: quotaDuration })
        : props.body;
    const accountCopy = !accountLabel ? null
        : temporaryThrottle?.kind === 'rate_limit' ? t('session.usageLimitRecovery.banner.accountRateLimited', { account: accountLabel })
        : temporaryThrottle || isSessionProviderCreditExhausted(runtimeIssue) ? accountLabel
        : t('session.usageLimitRecovery.banner.accountReached', { account: accountLabel });
    const accountLine = [accountCopy,
        resetAtMs === undefined || resetElapsed ? null : resetAtMs === null ? (quotaDuration === null ? t('usage.board.plans.resetNotGiven') : null)
            : formatLimitReset(resetAtMs, nowMs)]
        .filter(Boolean).join(' · ');
    const body = [localizedCause !== props.title ? localizedCause : null,
        // Without an account the reset starts the line, so it starts with a capital.
        accountLabel ? accountLine : accountLine.charAt(0).toLocaleUpperCase() + accountLine.slice(1), retryBody].filter(Boolean).join('\n');
    // One primary and one secondary: the account recovery when offered, else the first recovery the caller
    // ranked. A running wait adds a quieter Check now or Retry now. The quiet Hide is the composer banner's own dismissal, not a recovery.
    const onAccountAction = switchPool ?? onUseAnotherAccount;
    // Opening the window where another account is chosen is named by what it does; moving a pool on keeps its own words.
    const accountLabelShown = accountRecoveryLabel && !switchPool && !hasPinnedPool && !onManagePool
        ? t('stayInCharge.anotherTitle') : accountRecoveryLabel;
    const accountAction = accountLabelShown && onAccountAction && !accountRecoveryIsPrimary ? {
        key: 'use-another-account', label: accountLabelShown, accessibilityLabel: accountLabelShown, variant: 'raised' as const,
        testID: `${props.testID}-switch-account`, disabled: props.disabled, onPress: onAccountAction,
    } : null;
    const callerActions = props.secondaryActions ?? [];
    // Ending a wait and managing the key stand beside the ranked recovery, whatever it is.
    const cancelAction = callerActions.find(action => action.key === 'cancel');
    const manageKeyAction = callerActions.find(action => action.key === 'manage_key');
    const recoveryActions = callerActions.filter(action => action.key !== 'hide' && action !== cancelAction && action !== manageKeyAction);
    // Beside a pool switch the wait is the other way on; a second switch would only repeat the first.
    const waitAction = recoveryActions.find(action => action.key === 'enable');
    const immediateAction = waiting ? recoveryActions.find(action =>
        action.key === 'check_now' || action.key === 'retry_temporary_throttle') : undefined;
    // No account of the pool is free, so checking comes first and one from elsewhere is the quiet way on.
    const quietAccountAction = exhaustedPool && immediateAction && accountAction ? { ...accountAction, variant: 'quiet' as const } : null;
    const recoveryAction = waitAction ?? (quietAccountAction ? immediateAction : accountAction) ?? (onManagePool ? undefined : recoveryActions[0]);
    // The wait for a reset is already the person's choice, so what they may still want is the other account, or to check
    // now: ending the wait steps back beside it, and the card stays while the wait does.
    const waitsForReset = waiting && !temporaryThrottle;
    const quietPrimary = waitsForReset && props.onActionPress && props.actionLabel && props.actionTestID ? {
        key: 'primary', label: props.actionLabel, accessibilityLabel: props.actionAccessibilityLabel ?? props.actionLabel,
        testID: props.actionTestID, disabled: props.disabled, onPress: props.onActionPress, variant: 'quiet' as const,
    } : null;
    const secondaryActions = [...(waitsForReset ? [] : callerActions.filter(action => action.key === 'hide')),
        ...(quietAccountAction ? [quietAccountAction] : []),
        ...(immediateAction && immediateAction !== recoveryAction ? [{ ...immediateAction, variant: 'quiet' as const }] : []),
        ...(quietPrimary ? [quietPrimary] : []),
        ...(cancelAction ? [{ ...cancelAction, variant: 'quiet' as const }] : []),
        ...(manageKeyAction ? [manageKeyAction] : []),
        ...(onManagePool ? [{ key: 'manage-pool', label: t('multiProviderPools.manage'), accessibilityLabel: t('multiProviderPools.manage'),
            testID: `${props.testID}-manage-pool`, onPress: onManagePool }] : []),
        // Beside the quiet way out, checking now is the ordinary button.
        ...(recoveryAction ? [quietPrimary && recoveryAction === immediateAction ? { ...recoveryAction, variant: 'raised' as const } : recoveryAction] : [])];
    return <WarningActionBanner
        density="comfortable"
        iconName="warning-circle"
        {...props}
        content={<>{props.content}{details ? <>
            <HappierDisclosureToggle testID={`${props.testID}-details-toggle`} label={t('common.details')}
                open={detailsOpen} onPress={() => setDetailsOpen(open => !open)}
                caret={disclosure.renderCaret(detailsOpen)} renderLabel={disclosure.renderLabel} focusColor={disclosure.focusColor} />
            {detailsOpen ? <DisclosedCodeText testID={`${props.testID}-details-code`}>{details}</DisclosedCodeText> : null}
        </> : null}</>}
        onActionPress={deciding || quietPrimary ? undefined : accountRecoveryIsPrimary && !switchPool && onUseAnotherAccount ? onUseAnotherAccount : props.onActionPress}
        secondaryActions={deciding ? undefined : secondaryActions}
        title={props.title && overloadDeadline !== null && seconds > 0
            ? t('session.usageLimitRecovery.retryCountdown', { title: props.title, seconds, attempt })
            : props.title}
        body={temporaryThrottle && seconds === 0 && attempt > 0
            ? `${body} · ${t('session.usageLimitRecovery.overloadAttempt', { attempt })}`
            : body}
    />;
}

/**
 * The card as the Session mounts it: the limited account is named by the shared target presenter here,
 * in the leaf that exists only while the card shows.
 */
export function SessionUsageLimitRecoveryCard({ serverId, viewerOwnsSession = false, runRecoveryTarget, leadAgentId = null, ...props }: Omit<Props, 'accountLabel'> & Readonly<{
    serverId: string | null | undefined;
    viewerOwnsSession?: boolean;
    /** Already scoped to the requester by the exact Run Get. */
    runRecoveryTarget?: ExecutionRunGetResponse['usageLimitRecoveryTarget'];
    /** The Agent that leads this chat; with helpers beside it, the card says who stands still and who goes on. */
    leadAgentId?: string | null;
}>) {
    const helpers = useUsageLimitHelpersLine(leadAgentId);
    const accountLabel = useUsageLimitAccountLabel(props.runtimeIssue, serverId, viewerOwnsSession, runRecoveryTarget);
    return <SessionUsageLimitRecoveryBanner {...props} accountLabel={accountLabel}
        {...(helpers ? { content: <>{props.content}<UsageLimitHelpersLine line={helpers} /></> } : {})} />;
}
