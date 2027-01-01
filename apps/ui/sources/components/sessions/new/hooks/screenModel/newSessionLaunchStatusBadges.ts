import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { buildRequesterDisclosureStatusBadge } from '@/components/machines/managed/managedComposerBadges';
import type { RequesterDisclosureModel } from '@/components/machines/managed/RequesterDisclosure';
import type { AgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { pendingActivationLineCopy } from '@/components/sessions/pending/pendingActivationLineCopy';
import { t } from '@/text';
import type { NewSessionLaunchPresentation } from '../../modules/newSessionLaunchPresentation';

type NewSessionLaunchStatusParams = Readonly<{
    isCreating: boolean;
    /** The canonical launch presentation already carries progress when active. */
    launchPresentation?: NewSessionLaunchPresentation;
    /** The person stops the creation, and its own card says so. */
    stopping?: boolean;
    disabledReason?: string | null;
    disabledReasonWraps?: boolean;
    /** What this start does that the person should know before it; it never holds the start up. */
    note?: string | null;
    /** The chosen agent cannot start on the chosen machine: that cause leads the line, with its own actions. */
    agentStartBlock?: (AgentSessionStartBlockLine & { wrapText?: boolean }) | null;
    requesterDisclosure?: RequesterDisclosureModel;
    /** What an unresolved start is doing (`describeNewSessionStart`). */
    startingText: string;
}>;

/**
 * The launch's one cause, said on the composer's status line above the card (left), the same line a
 * session uses for its status (0.2 anatomy). `blocked` needs the person; `starting` needs nothing.
 */
export type NewSessionLaunchStatusLine = Readonly<{
    kind: 'blocked' | 'starting';
    text: string;
    detail?: string;
    wrapText?: boolean;
    action?: AgentSessionStartBlockLine['action'];
    secondaryAction?: AgentSessionStartBlockLine['secondaryAction'];
}>;

export type NewSessionLaunchStatus = Readonly<{
    line: NewSessionLaunchStatusLine | null;
    /** Said before Start: quiet on a line of its own, or under what the line already says. */
    note?: string;
    /** Right-aligned badges keep only facts with their own detail (the requester disclosure). */
    badges: ReadonlyArray<AgentInputStatusBadge>;
}>;

/** What an unresolved start is doing: waking the sleeping computer it was sent to, then starting the Session there. */
export function describeNewSessionStart(wakingMachineName: string | null): string {
    return wakingMachineName === null ? t('newSession.startingSession') : pendingActivationLineCopy('waking', wakingMachineName).text;
}

export function buildNewSessionLaunchStatus(params: NewSessionLaunchStatusParams): NewSessionLaunchStatus {
    const badges: ReadonlyArray<AgentInputStatusBadge> = params.requesterDisclosure
        ? [buildRequesterDisclosureStatusBadge(params.requesterDisclosure)] : [];
    if (params.isCreating) {
        return { line: params.stopping || params.launchPresentation && params.launchPresentation !== 'none'
            ? null : { kind: 'starting', text: params.startingText }, badges };
    }
    const note = params.note ? { note: params.note } : {};
    // One cause, one line: the agent's own start block (with its actions) says why the launch is disabled.
    if (params.agentStartBlock) return { line: { kind: 'blocked', ...params.agentStartBlock }, badges, ...note };
    return { line: params.disabledReason ? { kind: 'blocked', text: params.disabledReason,
        ...(params.disabledReasonWraps ? { wrapText: true } : {}) } : null, badges, ...note };
}
