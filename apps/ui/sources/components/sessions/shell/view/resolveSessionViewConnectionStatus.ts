import type { SessionConnectedServicesAuthSwitchRestartState } from '@/components/sessions/agentInput/hooks/useSessionConnectedServicesAuthSwitch';
import type { SessionInstrumentStripConnectionStatus, SessionInstrumentStripLineAction } from '@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip';
import type { SessionAwarenessPresentationStateV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { readSessionStopHoldAdmission } from '@/sync/domains/session/control/sessionStopHold';

import type { SessionGuardComposerState } from './resolveSessionGuardComposerState';

export type SessionViewConnectionStatus = Pick<SessionInstrumentStripConnectionStatus, 'nextRetryAtMs' | 'retryStatusSuffix'> & Readonly<{
    text: string;
    color: string;
    dotColor: string;
    isPulsing: boolean;
    action?: SessionInstrumentStripLineAction;
    /** A guard stop is coming: the row counts down to it (a leaf ticks, not the screen). */
    countdownTo?: number;
    /** The one action the row offers for the guard's warning. */
    guardAction?: 'keep_running';
    /** Which guard moment the line shows; a change cross-fades the line (plan 50 GM). */
    transitionKey?: 'warning' | 'stopped' | 'waking';
    /** The longer explanation behind a short line, read on hover/focus and by assistive tech. */
    detail?: string;
    /** The Agent works on a turn: the word that opens `text`, and when the turn started where that is known. */
    working?: Readonly<{ word: string; sinceMs: number | null }>;
    /** The line carries a reason the person must read whole: it wraps instead of cutting off. */
    wrapText?: boolean;
    wrapAction?: boolean;
    /** The Provider binding's recovery, including beside a current request, when the viewer can take it. */
    providerBindingAction?: SessionViewProviderBindingAction;
    /** The message whose refusal this is: the line and its recovery are said under that message, not here. */
    pendingRowId?: string;
    /** The pending queue's one recovery, when its waiting state won the line. */
    pendingQueueAction?: SessionViewPendingQueueAction;
    /** Recovery for an inactive Session, even when there is no queued input. */
    inactiveAction?: 'resume' | 'stop';
    /** The Account is signed out of this Session's Home: the line's one way forward is to sign in again. */
    accountAction?: 'sign_in';
    /** This Session's Home can't be used: the line offers the Home notice's own way out. */
    homeAction?: 'recover';
    /** Recovery for the Machine this Session uses. */
    machineAction?: 'start' | 'pair_again' | 'open';
    /** The running answer keeps its earlier rights: the line offers the composer's own Stop. */
    turnAction?: 'stop';
}>;

export type SessionViewPendingQueueAction = 'resume' | 'retry' | 'process_when_online' | 'keep_queued'
    /** The machine's Start waits for the person: open that exact approval. */
    | 'review_start'
    /** A refused account's recoveries (`presentSessionActivationFailure`). */
    | 'choose_account' | 'sign_in_again' | 'new_session' | 'continue_with_history' | 'agent_setup' | 'review_connection' | 'choose_model'
    /** The Session has to open again first: restart it while it runs, or start it with the message it held. */
    | 'restart' | 'deliver_and_resume';

/**
 * Queued input waiting on this Session to start (`resolvePendingActivationBanner` keeps the fact; the
 * composer's line owns how it reads). Its offline kinds already name the machine, so it outranks the
 * machine-cannot-serve line.
 */
export type SessionViewPendingQueueLine = Readonly<{
    text: string;
    detail?: string;
    wrapText?: boolean;
    wrapAction?: boolean;
    /** Null when the queue offers no recovery the viewer can take. */
    action: SessionViewPendingQueueAction | null;
    /** The message in this transcript that carries the cause, where one does. */
    rowId?: string;
    machineAction?: 'pair_again' | 'open';
    color: string;
}>;

export type SessionViewProviderBindingAction = 'restart' | 'choose-model' | 'review-connection' | 'retry';

/** The session's Provider binding no longer matches what it runs on (changed, unavailable, refused, unreachable). */
export type SessionViewProviderBindingLine = Readonly<{
    text: string;
    detail?: string;
    wrapText?: boolean;
    wrapAction?: boolean;
    /** The text is why the last turn failed, so a failed Session says it instead of only that it failed. */
    statesFailure?: boolean;
    /** The message under "Not sent" this connection refused, where there is one. */
    rowId?: string;
    /** Null when the viewer cannot take the recovery (view-only, or a turn is running). */
    action: SessionViewProviderBindingAction | null;
    /** "Needs you": the attention ink. */
    color: string;
}>;

/**
 * Whether a permission request waits on the person, decided once from the Session's status and its
 * open requests: `card` (the approval card shows it), `unreachable` (one waits while the
 * machine is offline or asleep: its card takes the answer, and the line says what the agent still needs), `owner` (somebody else answers it: the
 * ordinary status line says so), `answered` (the Home keeps every answer until the machine is back:
 * only the machine is waited for) or `none` (nothing to answer).
 * The composer's card and this line both read it, so they never disagree.
 */
export type PermissionRequestWait = 'card' | 'unreachable' | 'owner' | 'answered' | 'none';

export function resolvePermissionRequestWait(input: Readonly<{
    /** The presented Session state is `permission_required` (`presentSessionAwarenessV1`). */
    statusSaysPermission: boolean;
    /** Permission requests that still wait for this person while the machine is away and the status went quiet with it. */
    openRequestCount?: number;
    /** Permission requests the transcript source can present as a card. */
    presentedRequestCount: number;
    /** The Home keeps an answer to every request the Session still holds; the two counts leave those out. */
    requestsAnswered?: boolean;
    /** The machine running the Session answers now. */
    machineReachable: boolean;
    /** Only the owner (or an approver) may answer it, not this person (`waitsForOwner`). */
    waitsForOwner?: boolean;
}>): PermissionRequestWait {
    if ((input.openRequestCount ?? 0) > 0 && !input.machineReachable) return 'unreachable';
    if (input.presentedRequestCount > 0) return 'card';
    if (input.requestsAnswered) return 'answered';
    if (input.statusSaysPermission && input.waitsForOwner) return 'owner';
    return input.statusSaysPermission && !input.machineReachable ? 'unreachable' : 'none';
}

export type SessionComposerNotice = 'blocking_question' | 'start_failure' | 'footer';

export function resolveSessionComposerNotice(input: Readonly<{
    blockingQuestionTrayShown: boolean;
    startFailureNoticeShown: boolean;
    footerNoticeShown: boolean;
}>): SessionComposerNotice | null {
    if (input.blockingQuestionTrayShown) return 'blocking_question';
    if (input.startFailureNoticeShown) return 'start_failure';
    if (input.footerNoticeShown) return 'footer';
    return null;
}

export function resolveSessionViewConnectionStatus(input: Readonly<{
    connectedServicesRestartState: SessionConnectedServicesAuthSwitchRestartState;
    /**
     * This Session's Home no longer accepts the Account (`resolveSessionAuthSurfaceState`). Nothing
     * else on the line can work until the person signs in again, so it outranks every other cause.
     */
    accountSignedOut?: Readonly<{ text: string; detail: string; color: string }> | null;
    /**
     * This Session's Home can't be used (`useSessionHomeUnusableNotice`): nothing here is current and no message
     * leaves, so only a sign-out outranks it.
     */
    homeUnavailable?: Readonly<{ text: string; detail?: string; color: string }> | null;
    restartingText: string;
    switchFailedText: string;
    inactiveStatusText: string | null;
    endedReasonText?: string | null;
    /** Current write, native-resume and reachable-machine facts from the Session owner. */
    inactiveResumeAvailable?: boolean;
    /** Given only where this person's next message starts the Session (`nextMessageStartsSession`). */
    inactiveStop?: Readonly<{
        session: Parameters<typeof readSessionStopHoldAdmission>[0];
        wakeOnMessageText: string;
        canStop: boolean;
    }>;
    /** Why the Session is inactive and what to do, read on the line rather than in a card beside it. */
    inactiveDetail?: string | null;
    sessionStatusResuming: boolean;
    /** The canonical presented Session state (`presentSessionAwarenessV1`). */
    sessionStatusState: SessionAwarenessPresentationStateV1;
    sessionStatusText: string;
    /** When the turn in progress started (`readSessionTurnStartedAtMs`), the fact every elapsed clock reads. */
    turnStartedAtMs?: number | null;
    /** The running answer still works with freer rights than the person has chosen since (`activeTurnPermissionV1`). */
    earlierRights?: Readonly<{ text: string; canStop: boolean }> | null;
    nextRetryAtMs?: number;
    /** Recovery for the Cloud reading refusal shown by the working status. */
    cloudSignInAction?: SessionInstrumentStripLineAction & Readonly<{ detail?: string }>;
    /** A Run's setup wait speaks in the line independently of transcript permission cards. */
    waitingForRunSetupAnswer?: true | undefined;
    /** The last turn failed while the Session works on (`describeSessionLastTurnFailure`); said beside the work. */
    lastTurnFailureText?: string | null;
    sessionStatusColor: string;
    sessionStatusDotColor: string;
    sessionStatusPulsing: boolean;
    /** The guard's word for this Session (warning, stopped, waking), with the attention and quiet inks. */
    guard?: Readonly<{ state: SessionGuardComposerState | null; idleStopShownInTranscript?: boolean; attentionColor: string; quietColor: string }>;
    /** The machine or runtime cannot serve this Session (`isAskHappierStatusOfferState`); that cause outranks the binding. */
    sessionUnservable?: boolean;
    /** The Machine this Session runs on is known to be offline: nothing there answers now. */
    machineOfflineText?: string | null;
    machinePairingText?: string | null;
    /** The person's Stop holds this Session: nothing answers until they resume it. */
    stoppedByPersonText?: string | null;
    providerBinding?: SessionViewProviderBindingLine | null;
    /** A colleague's Session (`useSessionPeerWake`): what sending does while it is stopped, and who pays. */
    peerWake?: Readonly<{ running: boolean; effect: string; payer: string | null }> | null;
    /**
     * The transcript's queued input, stated here rather than as a header over the queue: its waiting
     * state as the line, or its size ("2 queued") after an ordinary status.
     */
    pendingQueue?: Readonly<{ line: SessionViewPendingQueueLine | null; countText: string | null }> | null;
    /** The usage-limit recovery card is on screen and already states the limit and its recovery. */
    usageLimitRecoveryCardShown?: boolean;
    /** Whether a permission request waits (`resolvePermissionRequestWait`); its card or this line says it, once. */
    permissionRequest?: PermissionRequestWait;
    /** An Action approval ask is open in the composer's approval cards (their own source); its card says it. */
    approvalAskWaiting?: boolean;
    /** The line when a request waits while its machine is away, with that machine's start when it sleeps. */
    permissionUnreachableLine?: Readonly<{ text: string; detail?: string; wrapText?: boolean; machineAction?: 'start' }>;
    composerNotice?: SessionComposerNotice | null;
    /** A new Session's first message states its launch outcome (starting, failed or unresolved). */
    launchOutcomeShown?: boolean;
}>): SessionViewConnectionStatus | null {
    const signedOut = input.accountSignedOut ?? null;
    if (signedOut) {
        return { text: signedOut.text, detail: signedOut.detail, color: signedOut.color, dotColor: signedOut.color,
            isPulsing: false, accountAction: 'sign_in' };
    }
    if (input.homeUnavailable) {
        const { text, detail, color } = input.homeUnavailable;
        return { text, ...(detail ? { detail } : {}), color, dotColor: color, isPulsing: false, homeAction: 'recover' };
    }
    if (input.endedReasonText) return { text: input.endedReasonText, color: input.sessionStatusColor,
        dotColor: input.sessionStatusDotColor, isPulsing: false,
        ...(input.inactiveResumeAvailable ? { inactiveAction: 'resume' as const } : {}) };
    if (input.composerNotice === 'blocking_question' || input.composerNotice === 'footer') return null;
    const guard = input.guard?.state ?? null;
    // A restart or a failed account switch is the more urgent fact; otherwise the guard's word leads.
    const restartActive = input.connectedServicesRestartState?.status === 'restarting'
        || input.connectedServicesRestartState?.status === 'pending_confirmation'
        || input.connectedServicesRestartState?.status === 'failed';
    // The usage-limit card is the one place the limit and its recovery are said while it shows; queued
    // input blocked behind that limit adds only its count, never a second failure line.
    // A refused start's notice says why the Session is not running, with its Retry (the same Resume): a queue line
    // that only says it is stopped, or offers that Resume again, defers to it. A different cause with its own step speaks.
    const queueLineStatedByStartFailure = input.composerNotice === 'start_failure'
        && !input.pendingQueue?.line?.machineAction
        && (input.pendingQueue?.line?.action == null || input.pendingQueue.line.action === 'resume' || input.pendingQueue.line.action === 'retry');
    const queueLine = input.usageLimitRecoveryCardShown === true || queueLineStatedByStartFailure ? null : input.pendingQueue?.line ?? null;
    // A message that waits says so, with its recovery: it outranks the promise that a message wakes the Session.
    const guardYieldsToQueue = guard?.kind === 'stopped' && queueLine !== null;
    if (guard && input.guard && !restartActive && !guardYieldsToQueue) {
        if (guard.kind === 'warning') {
            return { text: guard.text, color: input.guard.attentionColor, dotColor: input.guard.attentionColor, isPulsing: false,
                countdownTo: guard.countdownTo, guardAction: guard.action, transitionKey: 'warning' };
        }
        if (guard.kind === 'stopped') {
            if (input.guard.idleStopShownInTranscript) return null;
            return { text: guard.text, color: input.sessionStatusColor, dotColor: input.guard.quietColor, isPulsing: false, transitionKey: 'stopped' };
        }
        return { text: guard.text, color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: true, transitionKey: 'waking' };
    }
    const restartPending = input.connectedServicesRestartState?.status === 'restarting'
        || input.connectedServicesRestartState?.status === 'pending_confirmation';
    if (queueLine && !restartActive && !input.sessionStatusResuming) {
        return {
            text: queueLine.text,
            ...(queueLine.detail ? { detail: queueLine.detail } : {}),
            ...(queueLine.wrapText ? { wrapText: true } : {}),
            ...(queueLine.wrapAction ? { wrapAction: true } : {}),
            color: queueLine.color,
            dotColor: queueLine.color,
            isPulsing: false,
            ...(queueLine.rowId ? { pendingRowId: queueLine.rowId } : {}),
            ...(queueLine.action ? { pendingQueueAction: queueLine.action } : {}),
            ...(queueLine.machineAction ? { machineAction: queueLine.machineAction } : {}),
        };
    }
    const queueCountText = input.pendingQueue?.countText ?? null;
    if (input.usageLimitRecoveryCardShown === true && input.pendingQueue?.line && !restartActive && !input.sessionStatusResuming) {
        return queueCountText
            ? { text: queueCountText, color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: false }
            : null;
    }
    // The start-failure notice or launch-owned first message already states why the Session did not
    // start. Neither is an ordinary inactive Session to resume.
    if ((input.composerNotice === 'start_failure' || input.launchOutcomeShown === true) && !restartActive && !input.sessionStatusResuming) {
        return queueCountText
            ? { text: queueCountText, color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: false }
            : null;
    }
    // One line, highest-priority cause first: a restart or failed switch, the guard, resuming, queued
    // input waiting on this Session to start (above), a Session the machine cannot serve and a request waiting on the person right now all outrank the
    // binding; the binding outranks inactive and ordinary status, and speaks even before the runtime
    // has been observed.
    const binding = input.providerBinding ?? null;
    const statusNamesRequest = input.sessionStatusState === 'permission_required'
        || input.sessionStatusState === 'action_required';
    // The status still names a request whose answer the Home keeps: the machine is waited for, not the person.
    const requestAnswered = statusNamesRequest && input.permissionRequest === 'answered' && !input.waitingForRunSetupAnswer;
    const sessionNeedsPersonNow = statusNamesRequest && !requestAnswered;
    const sessionFailed = input.sessionStatusState === 'failed';
    if (binding && !restartActive && !input.sessionStatusResuming && input.sessionUnservable !== true && !sessionNeedsPersonNow && !sessionFailed) {
        return {
            text: binding.text,
            ...(binding.detail ? { detail: binding.detail } : {}),
            ...(binding.wrapText ? { wrapText: true } : {}),
            ...(binding.wrapAction ? { wrapAction: true } : {}),
            color: binding.color,
            dotColor: binding.color,
            isPulsing: false,
            ...(binding.rowId ? { pendingRowId: binding.rowId } : {}),
            ...(binding.action ? { providerBindingAction: binding.action } : {}),
        };
    }
    // A request that waits while its machine is away: the line says both, with the attention ink; its card takes the answer.
    if ((input.sessionStatusState === 'permission_required' || input.sessionStatusState === 'disconnected' || input.sessionStatusState === 'unknown')
        && input.permissionRequest === 'unreachable'
        && input.permissionUnreachableLine && !restartActive && !input.sessionStatusResuming) {
        return { ...input.permissionUnreachableLine,
            color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: false };
    }
    // The recovery card above the composer is the one place the usage limit is said while it shows,
    // and the approval card the one place a permission request or Action ask is; with no request waiting, none is said.
    if (((input.sessionStatusState === 'usage_limited' && input.usageLimitRecoveryCardShown === true)
        || (input.sessionStatusState === 'permission_required'
            && !input.waitingForRunSetupAnswer
            && (input.permissionRequest === 'card' || input.permissionRequest === 'none'))
        || (requestAnswered && !input.inactiveStatusText && !input.machineOfflineText && !input.stoppedByPersonText)
        // "Ready" would read as nothing waiting while an approval card asks the person.
        || (input.sessionStatusState === 'ready' && input.approvalAskWaiting === true))
        && !restartActive && !input.sessionStatusResuming) {
        return queueCountText
            ? { text: queueCountText, color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: false }
            : null;
    }
    // A stopped Session's own words would only say that it is stopped; this says what sending does about it, with an
    // offline computer beside it. A request and a failure still speak for themselves. A running one keeps its status, with who pays.
    const stoppedPeer = input.peerWake?.running === false && !sessionNeedsPersonNow && !sessionFailed
        ? input.peerWake : null;
    if (stoppedPeer && !restartActive && !input.sessionStatusResuming) {
        return { text: [stoppedPeer.effect, stoppedPeer.payer, queueCountText].filter(Boolean).join(' · '), wrapText: true,
            ...(input.machineOfflineText ? { detail: input.machineOfflineText } : {}),
            color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: false };
    }
    const peerPayer = input.peerWake?.running ? input.peerWake.payer : null;
    if (input.machinePairingText && !restartActive && !input.sessionStatusResuming
        && (input.sessionStatusState === 'disconnected' || input.sessionStatusState === 'unknown'
            || input.sessionStatusState === 'ready' || input.sessionStatusState === 'waiting')) {
        const color = input.guard?.attentionColor ?? input.sessionStatusColor;
        return { text: [input.machinePairingText, queueCountText].filter(Boolean).join(' · '),
            color, dotColor: color, isPulsing: false, wrapText: true, machineAction: 'pair_again' };
    }
    // Inactive recovery wording explains missing reachability; it must not replace the
    // canonical presenter's more specific failure, current request or process-terminal fact.
    const inactiveStatusText = input.sessionStatusState === 'disconnected' || input.sessionStatusState === 'unknown' || requestAnswered
        ? input.inactiveStatusText : null;
    // "Ready" and "Online" promise an answer now, which an offline Machine or a stopped Session can't give.
    const notAnsweringText = input.sessionStatusState === 'ready' || input.sessionStatusState === 'waiting' || requestAnswered
        ? input.machineOfflineText || input.stoppedByPersonText : null;
    // Before the runtime has been observed there is no status to state: the line stays empty
    // rather than reading "unknown". A restart, a failed switch, an inactive Session or queued
    // input is a real fact and still speaks.
    if (
        input.sessionStatusState === 'unknown'
        && !restartPending
        && input.connectedServicesRestartState?.status !== 'failed'
        && !inactiveStatusText
    ) {
        // A colleague's Session runs before its status is known here; that much is said.
        const known = [input.peerWake?.running ? input.peerWake.effect : null, peerPayer, queueCountText].filter(Boolean).join(' · ');
        return known
            ? { text: known, color: input.sessionStatusColor, dotColor: input.sessionStatusDotColor, isPulsing: false, ...(peerPayer ? { wrapText: true } : {}) }
            : null;
    }
    const showsInactive = !restartPending
        && input.connectedServicesRestartState?.status !== 'failed'
        && !input.sessionStatusResuming
        && Boolean(inactiveStatusText);
    const inactiveRecoveryAvailable = !restartActive && !input.sessionStatusResuming && !sessionNeedsPersonNow
        && input.inactiveResumeAvailable && input.usageLimitRecoveryCardShown !== true;
    const inactiveStop = (showsInactive || input.sessionStatusState === 'stopped' || (notAnsweringText && !input.machineOfflineText))
        && inactiveRecoveryAvailable && input.inactiveStop ? input.inactiveStop : null;
    const stopAdmission = inactiveStop && readSessionStopHoldAdmission(inactiveStop.session);
    const unheldStop = stopAdmission === 'eligible' ? inactiveStop : null;
    // The owner's message also starts a Session they stopped; only the action differs, since a held one is already kept stopped.
    const wakeOnMessageText = unheldStop || stopAdmission === 'held_by_person' ? inactiveStop?.wakeOnMessageText : null;
    const failureText = sessionFailed && binding?.statesFailure && !restartActive && !input.sessionStatusResuming ? binding.text : null;
    const statusText = restartPending
        ? input.restartingText
        : input.connectedServicesRestartState?.status === 'failed'
            ? input.switchFailedText
            : input.sessionStatusResuming
                ? input.sessionStatusText
                : (failureText || wakeOnMessageText || inactiveStatusText || notAnsweringText || input.sessionStatusText);
    const lastTurnFailureText = input.sessionStatusState === 'background_active' || input.sessionStatusState === 'thinking'
        ? input.lastTurnFailureText : null;
    const retryCountdown = input.nextRetryAtMs !== undefined && !restartActive && !input.sessionStatusResuming
        && !wakeOnMessageText && !inactiveStatusText && !notAnsweringText;
    const statusDetails = [lastTurnFailureText, queueCountText, peerPayer].filter(Boolean);
    // Only the ordinary working status turns the ring; a restart, a countdown or a missing sign-in keeps its own line.
    const works = input.sessionStatusState === 'thinking' && statusText === input.sessionStatusText && !restartActive
        && !input.sessionStatusResuming && !retryCountdown && !input.cloudSignInAction;
    // It takes the ordinary working words' place while it holds, so the line itself never comes or goes.
    const earlierRights = works ? input.earlierRights ?? null : null;
    const sinceMs = works && !earlierRights ? input.turnStartedAtMs ?? null : null;
    // "Working…" reads "Working · 1m 12s" once the time follows it.
    const leadText = earlierRights ? earlierRights.text : sinceMs === null ? statusText : statusText.replace(/\s*(?:…|\.{3})$/u, '');
    return {
        ...(works ? { working: { word: leadText, sinceMs } } : {}),
        // The queue's size rides the ordinary status. A restart or failed switch keeps its own words,
        // and resuming speaks alone: the resume is what delivers the queue.
        text: restartActive || input.sessionStatusResuming ? statusText
            : [leadText, ...statusDetails].filter(Boolean).join(' · '),
        ...(retryCountdown ? {
            nextRetryAtMs: input.nextRetryAtMs,
            ...(statusDetails.length ? { retryStatusSuffix: ` · ${statusDetails.join(' · ')}` } : {}),
        } : {}),
        ...(earlierRights?.canStop ? { turnAction: 'stop' as const } : {}),
        ...((earlierRights || failureText || lastTurnFailureText || wakeOnMessageText || peerPayer) && !restartActive && !input.sessionStatusResuming ? { wrapText: true } : {}),
        ...(failureText && binding?.wrapAction ? { wrapAction: true } : {}),
        ...(!restartActive && input.sessionStatusState === 'thinking' && input.cloudSignInAction
            ? { action: input.cloudSignInAction, ...(input.cloudSignInAction.detail ? { detail: input.cloudSignInAction.detail } : {}) }
            : {}),
        ...(showsInactive && input.inactiveDetail ? { detail: input.inactiveDetail } : {}),
        // A failed turn keeps its news, with the binding's specific recovery beside it. Generic
        // help eligibility for `failed` must not hide that recovery; offline states still win.
        ...(!restartActive && !input.sessionStatusResuming && (sessionFailed || (input.sessionUnservable !== true && sessionNeedsPersonNow)) && binding?.action
            ? { providerBindingAction: binding.action, ...(failureText ? {} : { detail: binding.detail ?? binding.text }) } : {}),
        // The usage-limit card owns resuming while it shows; the line offers no second Resume.
        ...(inactiveRecoveryAvailable ? { inactiveAction: unheldStop?.canStop ? 'stop' as const : 'resume' as const } : {}),
        // An answered request's status keeps the attention ink, which this line no longer asks for.
        color: requestAnswered ? input.guard?.quietColor ?? input.sessionStatusColor : input.sessionStatusColor,
        dotColor: requestAnswered ? input.guard?.quietColor ?? input.sessionStatusDotColor : input.sessionStatusDotColor,
        isPulsing: restartPending
            || input.sessionStatusPulsing,
    };
}
