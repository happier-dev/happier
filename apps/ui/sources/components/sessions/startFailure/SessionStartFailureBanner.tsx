import * as React from 'react';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { RuntimeIssueDetails } from '@/components/sessions/transcript/events/RuntimeIssueDetails';
import { t } from '@/text';

import type { SessionStartFailureNotice } from './sessionStartFailureNotice';

/**
 * Says why an inactive Session never started, in one tone: a start failure always needs the person,
 * whether its next step is Retry, an action here, or the step its cause names.
 */
export const SessionStartFailureBanner = React.memo(function SessionStartFailureBanner(props: Readonly<{
    notice: SessionStartFailureNotice;
    retry: Readonly<{ run: () => void; busy: boolean }> | null;
    managePlugin?: () => void;
    chooseModel?: () => void;
    reviewConnection?: () => void;
    /** Opens the Agent's own sign-in for a refused connected account (`createSessionAgentSignInRoute`). */
    signIn?: () => void;
    /** Opens the composer's "Runs through" list, for an Agent that supports connected accounts. */
    chooseAccount?: () => void;
    /** The account chosen since this failure: the Session no longer needs the refused sign-in. */
    chosenAccount?: string | null;
    /**
     * Continues in a Replay fork of this Session, offered when the issue's `action` says the Agent's
     * own conversation is gone; retrying would ask for the same missing conversation again.
     */
    continueWithHistory?: () => void;
}>) {
    const { notice } = props;
    const retry = notice.retryable ? props.retry : null;
    const chosenAccount = props.signIn || notice.recovery === 'choose_account' ? props.chosenAccount : null;
    const signIn = chosenAccount ? undefined : props.signIn;
    const chooseAccount = !chosenAccount && (signIn || notice.recovery === 'choose_account') ? props.chooseAccount : undefined;
    return (
        <ComposerAuxiliaryFrame>
            <WarningActionBanner
                testID="session-start-failure"
                tone="warning"
                title={notice.title ?? t('session.startFailure.title')}
                body={chosenAccount ? t('connectedServices.authChip.armedNote', { source: chosenAccount }) : notice.causeStatedByMessage ? undefined : notice.message}
                // Its one action stays on the title's line, where it is not moved by Technical details opening below.
                actionsPlacement="title"
                // The transcript row for this failure defers to the notice, so its raw cause moves here.
                content={<RuntimeIssueDetails issue={notice.issue} />}
                {...(chooseAccount
                    ? {
                        actionTestID: 'session-start-failure-choose-account',
                        actionLabel: t('session.pendingActivation.actions.chooseAccount'),
                        actionAccessibilityLabel: t('session.pendingActivation.actions.chooseAccount'),
                        onActionPress: chooseAccount,
                        ...(signIn ? { secondaryActions: [{
                            key: 'sign-in',
                            testID: 'session-start-failure-sign-in',
                            label: t('machineAgents.actionSignIn'),
                            accessibilityLabel: t('machineAgents.actionSignIn'),
                            onPress: signIn,
                        }] } : {}),
                    }
                    : signIn
                    ? {
                        actionTestID: 'session-start-failure-sign-in',
                        actionLabel: t('session.agentAuthRequired.action'),
                        actionAccessibilityLabel: t('session.agentAuthRequired.action'),
                        onActionPress: signIn,
                    }
                    : notice.providerRecovery && props.reviewConnection
                    ? {
                        actionTestID: 'session-start-failure-review-connection',
                        actionLabel: t('settingsProviders.errors.actions.reviewConnection'),
                        actionAccessibilityLabel: t('settingsProviders.errors.actions.reviewConnection'),
                        onActionPress: props.reviewConnection,
                    }
                    : notice.code === 'plugin_disabled' && props.managePlugin
                    ? {
                        actionTestID: 'session-start-failure-manage-plugin',
                        actionLabel: t('settingsPlugins.managePlugin'),
                        actionAccessibilityLabel: t('settingsPlugins.managePlugin'),
                        onActionPress: props.managePlugin,
                    }
                    : props.continueWithHistory && notice.continuesWithHistory
                    ? {
                        actionTestID: 'session-start-failure-continue-with-history',
                        actionLabel: t('session.startFailure.continueWithHistory'),
                        actionAccessibilityLabel: t('session.startFailure.continueWithHistory'),
                        onActionPress: props.continueWithHistory,
                    }
                    : notice.recovery === 'choose_model' && props.chooseModel
                    ? {
                        actionTestID: 'session-start-failure-choose-model',
                        actionLabel: t('session.providerBinding.chooseModelAction'),
                        actionAccessibilityLabel: t('session.providerBinding.chooseModelAction'),
                        onActionPress: props.chooseModel,
                    }
                    : retry
                    ? {
                        actionTestID: 'session-start-failure-retry',
                        actionLabel: t('common.retry'),
                        actionAccessibilityLabel: t('common.retry'),
                        actionBusy: retry.busy,
                        disabled: retry.busy,
                        onActionPress: retry.run,
                    }
                    : {})}
            />
        </ComposerAuxiliaryFrame>
    );
});
