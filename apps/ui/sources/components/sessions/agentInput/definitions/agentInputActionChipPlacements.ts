import { t } from '@/text';
import type { AgentInputControlPlacement } from '../controls/agentInputControlTypes';

export const SESSION_SOURCE_CONTEXT_CHIP_KEY = 'session-source-context';

export function getLinkedFilesActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'linkedFiles', title: t('navigationPlacement.linkedFiles'), icon: 'at', defaultPlacement: 'overflow', menu: { disclosure: false } };
}

/** `@` leads a Discussion composer's toolbar beside "+" (work-loop R3 comment boxes); a person can still move it. */
export function getMentionActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'shortcuts:mention', title: t('session.collaboration.discussion.composer.mention'), icon: 'at', defaultPlacement: 'pinned' };
}

export function getSessionSourceContextActionChipPlacement(): AgentInputControlPlacement {
    return { id: `shortcuts:${SESSION_SOURCE_CONTEXT_CHIP_KEY}`, title: t('session.sourceContext.detailTitle'), icon: 'git-branch', defaultPlacement: 'overflow' };
}

export function getTemporaryComputerTeamAccessActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'sessionAccess:new-session-temporary-computer-team-access', title: t('newSession.temporaryComputer.teamAccess.title'), icon: 'shield-check', defaultPlacement: 'overflow' };
}

export function getConnectedServicesAuthActionChipPlacement(params: Readonly<{ scoped?: boolean }> = {}): AgentInputControlPlacement {
    // Its default placement is the registry's (`agentInputControlRegistry`), decided once there.
    return { id: params.scoped ? 'connectedServices:new-session-connected-services-auth' : 'connectedServices', title: t('connectedServices.authChip.popoverTitle'), icon: 'path' };
}

/** What counts for this start, beside "Runs through" in the new Session's +. */
export function getNewSessionOptionsActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'options', title: t('leveledSettings.start.options'), icon: 'gear' };
}

export function getReviewCommentsActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'reviewComments:review-comments', title: t('files.reviewComments.durable.headerTitle'), icon: 'chat-dots', defaultPlacement: 'overflow' };
}

/** Publish the checkout this Session works in: opens Deploy an app on it. */
export function getPublishActionChipPlacement() {
    return { id: 'shortcuts:publish', title: t('newApp.publish'), icon: 'rocket-launch', defaultPlacement: 'overflow' } as const satisfies AgentInputControlPlacement;
}

export function getBrowserContextActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'shortcuts:browser-context', title: t('actionFamilies.browser_context'), icon: 'globe', defaultPlacement: 'overflow' };
}

export type AgentInputRecipientPlacementContext = 'session' | 'discussion';

export function getRecipientActionChipPlacement(context: AgentInputRecipientPlacementContext = 'session'): AgentInputControlPlacement {
    return { id: 'recipient', title: t('session.participants.sendToTitle'), icon: 'navigation-arrow',
        ...(context === 'discussion' ? { defaultPlacement: 'pinned', line: 'header' } : { defaultPlacement: 'overflow' }) };
}

export function getAgentInputResetStartPlacement(): AgentInputControlPlacement {
    return { id: 'delivery:resetStart', title: t('usage.board.plans.sendAtReset'), icon: 'clock', pending: false,
        menu: { disclosure: true } };
}

export function getExecutionRunRequestedActionChipPlacement(): AgentInputControlPlacement {
    return { id: 'delivery:execution-run-requested-action', title: t('runs.delivery.title'), icon: 'sliders-horizontal', defaultPlacement: 'overflow' };
}

