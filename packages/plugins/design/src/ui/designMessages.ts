import { buildQualifiedPluginContributionKey, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1, isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult, type ActionExecuteResult } from '@happier-dev/plugin-sdk/actions';
import { readSessionComposerMessageAdmission, SessionInputHandoffResultV1Schema, type SessionInputHandoffResultV1, type ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { isActionOutcomeUnknownErrorCodeV1, isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { presentActionFailure, type PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { say } from './designText.js';

const DESIGN_BUILD_RECORD_KIND = buildQualifiedPluginContributionKey({ pluginId: DESIGN_PLUGIN_ID, localId: 'design-build' });

export const designBuildRecord = (artifactId: string) => ({ kind: DESIGN_BUILD_RECORD_KIND, id: artifactId });

/** What a browser says when a request never reached the Home. It isn't words for a person. */
const BROWSER_NETWORK_FAILURE = /^(?:TypeError: )?(?:Failed to fetch|Load failed|fetch failed|Network request failed|NetworkError when attempting to fetch resource)\.?$/u;

/** The request got no answer from the Home, or the host knew that it wouldn't (the browser is offline) and sent nothing. */
const HOME_NOT_REACHED = new Set<unknown>(['network_error', 'server_unreachable', 'home_unreachable', 'endpoint_offline', 'transport_unavailable']);
const HOME_UNAVAILABLE_MESSAGE = 'This Home didn’t answer. Check that it’s running and reachable from this device.';

function isUnreachableAccountStorage(cause: PluginError): boolean {
    return cause.code === 'plugin_account_storage_unavailable' && cause.data.retryable === true;
}

const MACHINE_NOT_REACHED = new Set<unknown>(['machine_offline', 'machine_unreachable']);

/** The repository action preserves the Machine's reason when its source becomes unavailable. */
export function isDesignCheckoutOffline(cause: unknown): boolean {
    return isPluginError(cause) && MACHINE_NOT_REACHED.has(
        cause.code === 'source_unavailable' ? cause.data.failureCause?.errorCode : cause.code);
}

export function isRestrictedDesignCheckout(error: unknown): boolean {
    const cause = isPluginError(error) ? error.data.failureCause : undefined;
    return !!cause && 'nativeErrorReason' in cause && cause.nativeErrorReason === 'restricted_machine';
}

export function designCheckoutOfflineMessage(machineName?: string): string {
    return machineName
        ? say('plugins.design.ui.checkoutMachineOfflineNamed', '{machineName} is offline.', { machineName })
        : say('plugins.design.ui.checkoutMachineOffline', 'This Machine is offline.');
}

export function isDesignNetworkFailure(cause: unknown): boolean {
    if (isPluginError(cause)) return HOME_NOT_REACHED.has(cause.code) || (cause.code === 'action_failed'
        && (HOME_NOT_REACHED.has(cause.data.failureCause?.errorCode) || HOME_NOT_REACHED.has(cause.data.message)
            || BROWSER_NETWORK_FAILURE.test(cause.data.message ?? '')));
    return cause instanceof TypeError && BROWSER_NETWORK_FAILURE.test(cause.message);
}

/** A message a person can read: never `internal_error` or a bare error code (a PluginError without its own message). */
export function readableDesignMessage(message: string | undefined) {
    return message && !BROWSER_NETWORK_FAILURE.test(message) && !/\binternal_error\b|^[a-z][a-z0-9_]*(?:[_.-][a-z0-9_]+)*$/u.test(message) ? message : undefined;
}

/** How to ask the host for its words for a refused Action, for the screens that get its error without a host. */
const askHost = new WeakMap<Error, () => Promise<string | undefined>>();

/** Design's own sentences are plain Errors; a runtime or schema error (TypeError, ZodError) has no words for a person. */
export function errorMessage(error: unknown, fallback: string) {
    if (isPluginError(error) && isUnreachableAccountStorage(error)) return HOME_UNAVAILABLE_MESSAGE;
    return (error instanceof Error && (error.name === 'Error' || isPluginError(error)) ? readableDesignMessage(error.message) : undefined) ?? fallback;
}

/** The host's words for a refused Action. */
export type PresentDesignFailure = (error: PluginError, signal: AbortSignal) => Promise<string | undefined>;

type DesignActionFailure = PluginError | Parameters<typeof presentActionFailure>[1];

type HandoffFailure = Extract<ActionExecuteResult, { ok: false }>;
type FailureHost = Partial<Parameters<typeof presentActionFailure>[0]>;

export function presentDesignActionFailure(
    hostApi: FailureHost, cause: DesignActionFailure, signal: AbortSignal,
) {
    if (typeof hostApi.presentActionFailure !== 'function' || typeof hostApi.version !== 'function') return;
    let failure: Parameters<typeof presentActionFailure>[1];
    if (isPluginError(cause)) {
        const accountStorageUnreachable = isUnreachableAccountStorage(cause);
        const message = accountStorageUnreachable ? undefined : readableDesignMessage(cause.data.message);
        const requestId = readPluginErrorRequestIdV1(cause);
        failure = {
            ok: false,
            errorCode: accountStorageUnreachable || (cause.code === 'action_failed' && isDesignNetworkFailure(cause)) ? 'network_error' : cause.code,
            ...(message === undefined ? {} : { message }),
            ...(requestId === undefined ? {} : { requestId }),
            ...(cause.details === undefined ? {} : { details: cause.details }),
            ...(cause.data.remediation === undefined ? {} : { remediation: cause.data.remediation }),
            ...(cause.data.failureCause === undefined ? {} : { failureCause: cause.data.failureCause }),
        };
    } else {
        failure = cause;
    }
    return presentActionFailure({
        version: hostApi.version.bind(hostApi),
        presentActionFailure: hostApi.presentActionFailure.bind(hostApi),
    }, failure, { signal });
}

/** The host's reason and next step for a refused Design Action. */
export async function designActionFailureWords(hostApi: FailureHost, error: DesignActionFailure, signal: AbortSignal) {
    const result = await presentDesignActionFailure(hostApi, error, signal);
    if (!result) return undefined;
    const messages = new Set([readableDesignMessage(result.reason), readableDesignMessage(result.nextStep ?? undefined)].filter(Boolean));
    return messages.size > 0 ? [...messages].join(' ') : undefined;
}

/** Lets `refusalText` ask the host about a refused Action; the error is thrown at once and as it is. */
export function sayRefusedDesignActions<Args extends readonly unknown[], Result>(executeAction: (...args: Args) => Promise<Result>,
    presentFailure: PresentDesignFailure, signal: AbortSignal): (...args: Args) => Promise<Result> {
    return async (...args) => {
        try { return await executeAction(...args); } catch (error) {
            if (isPluginError(error)) askHost.set(error, () => presentFailure(error, signal));
            throw error;
        }
    };
}

/** Why a step failed, where no host is at hand: the host's words for a refused Action, else its own or the step's sentence. */
export async function refusalText(error: unknown, fallback: string) {
    const words = error instanceof Error ? await askHost.get(error)?.().catch(() => undefined) : undefined;
    return words ?? errorMessage(error, fallback);
}

export function designBuildPictureFailureText(error: unknown) {
    return refusalText(error, say('plugins.design.built.pictureNotAdded', 'The picture couldn’t be added.'));
}

export function isDesignCommentOutcomeUnknown(error: unknown) {
    return isPluginError(error) && isActionOutcomeUnknownErrorCodeV1(error.code);
}

/** Why a step failed: the host's words for a refused Action, else the step's own sentence. `button` posts the comment again. */
export async function failureText(error: unknown, fallback: string, presentFailure: PresentDesignFailure | undefined,
    signal: AbortSignal, itemComment?: 'comment' | 'pinnedCreate' | 'plainReply',
    button = say('plugins.design.ui.postComment', 'Post comment')) {
    if (itemComment && isDesignCommentOutcomeUnknown(error)) {
        return say('plugins.design.ui.commentPostingNotConfirmed', 'Posting wasn’t confirmed. Press “{button}” again. Your message won’t be posted twice.', { button });
    }
    if (itemComment && isPluginError(error) && error.code === 'discussion_encryption_mode_mismatch'
        && error.data.failureCause?.httpStatus === 400) {
        const { phase } = error.data.failureCause;
        if (itemComment === 'plainReply' && phase === 'discussion.reply') {
            return say('plugins.design.ui.replyModeChanged', 'This item is encrypted now. Start a new comment here; your text is kept.');
        }
        if (itemComment === 'pinnedCreate' && phase === 'discussion.create') {
            return say('plugins.design.ui.commentModeChanged', 'This item’s encryption changed. Reopen it and start a new comment; your text is kept.');
        }
    }
    const words = isPluginError(error) ? await presentFailure?.(error, signal).catch(() => undefined) : undefined;
    return words ?? errorMessage(error, fallback);
}

/** Why a variant or round failed: its own sentence, else the host's words for its code. A bare code is never shown. */
export async function designFailureWords(cause: Readonly<{ code: string; message?: string }>, presentFailure: PresentDesignFailure | undefined, signal: AbortSignal) {
    return readableDesignMessage(cause.message) ?? readableDesignMessage(cause.code)
        // The variant or round failed inside a Workflow step, so the host reads its Agent's causes too.
        ?? (await failureText(new PluginError({ code: cause.code, failureCause: {
            phase: 'workflow.step', errorClass: 'Error', errorCode: cause.code, httpStatus: null } }), '', presentFailure, signal) || undefined);
}

/** What a Session handoff (`session.input.handoff`) did, in words, and the Session it reached when it reached one. */
export type DesignHandoff = Readonly<{ outcome: string; delivered: boolean; session?: ActionSessionAddressV1;
    newDraftOpened?: true; retractionFailure?: unknown; approvalPending?: ActionApprovalRequestCreatedResult;
    failure?: Extract<SessionInputHandoffResultV1, { kind: 'failed' }>['failure'];
    sendResult?: Extract<SessionInputHandoffResultV1, { kind: 'sendResult' }>['result'] }>;

/** Reads the handoff's typed result once; a shape the schema refuses is reported as not sent, never guessed. */
export function readDesignHandoff(result: unknown): DesignHandoff {
    if (result && typeof result === 'object' && 'handoff' in result && 'retractionFailure' in result) {
        return { ...readDesignHandoff(result.handoff), retractionFailure: result.retractionFailure };
    }
    if (isPluginActionApprovalRequestCreated(result)) return { delivered: false, approvalPending: result, outcome: say('plugins.design.ui.waitingForApprovalBeforeIt', 'Waiting for approval before it is sent.') };
    const parsed = SessionInputHandoffResultV1Schema.safeParse(result);
    if (!parsed.success) return { delivered: false, outcome: say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.') };
    const handoff = parsed.data;
    switch (handoff.kind) {
        case 'sendResult': {
            const admission = readSessionComposerMessageAdmission(handoff.result);
            if (admission.kind === 'unaccepted') return { delivered: false, sendResult: handoff.result,
                outcome: 'status' in handoff.result && handoff.result.status === 'outcomeUnknown'
                    ? say('plugins.design.ui.deliveryCouldNotBeConfirmed', 'Delivery could not be confirmed. Check your Session before retrying.')
                    : say('plugins.design.ui.thisSessionCouldNotAccept', 'This Session could not accept the request.') };
            const { receipt } = admission;
            return { delivered: true, outcome: receipt.status === 'held' ? say('plugins.design.ui.waitingInYourSession', 'Waiting in your Session.')
                : receipt.status === 'failed' && receipt.code === 'resume_failed'
                    ? say('plugins.design.ui.waitingInYourSessionIt', 'Waiting in your Session; it could not resume.') : say('plugins.design.ui.sentToYourSession', 'Sent to your Session.'),
                session: handoff.session, sendResult: handoff.result };
        }
        case 'composed': return {
            delivered: true,
            outcome: say('plugins.design.ui.readyInTheComposerSend', 'Ready in the composer; send it when you are.'),
            ...(handoff.destination.kind === 'existing' ? { session: handoff.destination.session } : {}),
        };
        // The destination owner returns this arm only for failed birth; successful birth
        // continues to composed/sendResult (runSessionInputHandoffV1). The wire union is wider.
        case 'creationResult': return { delivered: false, outcome: say('plugins.design.ui.aNewSessionCouldNot', 'A new Session could not be opened for this request.') };
        case 'authoringResult':
            // Only the ordinary new-Session composer receipt proves an editable draft opened.
            return handoff.result.kind === 'opened'
                ? { delivered: true, newDraftOpened: true, outcome: say('plugins.design.ui.openedForYouToFinish', 'Opened for you to finish and send.') }
                : { delivered: handoff.result.kind === 'browser_tab_handoff_opened', outcome: handoff.result.kind === 'browser_tab_handoff_opened'
                    ? say('plugins.design.ui.openedInYourBrowser', 'Opened in your browser.') : say('plugins.design.ui.aNewSessionCouldNot', 'A new Session could not be opened for this request.') };
        case 'approvalPending': return { delivered: false, approvalPending: handoff.result, outcome: say('plugins.design.ui.waitingForApprovalBeforeIt', 'Waiting for approval before it is sent.') };
        case 'selectionRequired': return { delivered: false, outcome: say('plugins.design.ui.chooseWhereToSendIt', 'Choose where to send it.') };
        case 'cancelled': return { delivered: false, outcome: say('plugins.design.ui.notSent', 'Not sent.') };
        case 'unavailable': return { delivered: false, outcome: say('plugins.design.ui.noSessionCanTakeThis', 'No Session can take this request right now.') };
        case 'failed': return refusedDesignHandoff(handoff.failure);
    }
}

function refusedDesignHandoff(failure: HandoffFailure): DesignHandoff {
    const outcome = isActionOutcomeUnknownErrorCodeV1(failure.errorCode)
        ? say('plugins.design.ui.deliveryCouldNotBeConfirmed', 'Delivery could not be confirmed. Check your Session before retrying.')
        : failure.errorCode === 'attachment_too_large' ? say('plugins.design.ui.theMarkedImageExceedsYour', 'The marked image exceeds your attachment size limit. Draw a smaller area and try again.')
        : failure.errorCode === 'approval_rejected' ? say('plugins.design.ui.approvalWasDeclined', 'Approval was declined.')
        : failure.errorCode === 'approval_canceled' ? say('plugins.design.ui.theApprovalRequestWasCanceled', 'The approval request was canceled.')
        : readableDesignMessage(failure.error) ?? say('plugins.design.ui.theRequestCouldNotBe', 'The request could not be sent.');
    return { delivered: false, failure, outcome };
}

/** Keep the owner's refusal alongside its mounted presentation. */
export async function presentDesignHandoff(host: FailureHost | undefined, handoff: DesignHandoff, signal: AbortSignal): Promise<DesignHandoff> {
    if (!host || !handoff.failure || handoff.failure.errorCode === 'attachment_too_large'
        || isActionOutcomeUnknownErrorCodeV1(handoff.failure.errorCode)) return handoff;
    const words = await designActionFailureWords(host, handoff.failure, signal).catch(() => undefined);
    return words ? { ...handoff, outcome: words } : handoff;
}

/** Present the exact thrown Action refusal alongside the draft feedback. */
export async function presentDesignMarkupFailure(host: FailureHost | undefined, error: unknown, fallback: string,
    signal: AbortSignal, presentFailure?: PresentDesignFailure): Promise<DesignHandoff> {
    if (!isPluginError(error)) return { delivered: false, outcome: errorMessage(error, fallback) };
    const requestId = readPluginErrorRequestIdV1(error);
    const failure: HandoffFailure = { ok: false, errorCode: error.code, error: error.message,
        ...(requestId ? { requestId } : {}),
        ...(error.details === undefined ? {} : { details: error.details }),
        ...(error.data.failureCause === undefined ? {} : { failureCause: error.data.failureCause }),
        ...(error.data.effectAttempted === undefined ? {} : { effectAttempted: error.data.effectAttempted }),
    };
    const handoff = refusedDesignHandoff(failure);
    if (failure.errorCode === 'attachment_too_large' || isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) return handoff;
    const words = host ? await designActionFailureWords(host, error, signal).catch(() => undefined) : undefined;
    return { ...handoff, outcome: words ?? await failureText(error, fallback, presentFailure, signal) };
}

export type DesignMarkupApprovalObservation = Readonly<{ settled: boolean; handoff: DesignHandoff }>;

export const DESIGN_MARKUP_APPROVAL_INBOX = say('plugins.design.ui.checkInboxForThePending', 'Check Inbox for the pending request.');

export function designMarkupApprovalInbox(outcome?: string): string {
    return outcome && outcome !== DESIGN_MARKUP_APPROVAL_INBOX
        ? `${outcome} ${DESIGN_MARKUP_APPROVAL_INBOX}` : DESIGN_MARKUP_APPROVAL_INBOX;
}

export function readDesignHandoffApproval(
    observation: unknown, actionId: string, destination?: ActionSessionAddressV1,
): DesignMarkupApprovalObservation {
    if (typeof observation !== 'object' || observation === null || !('settled' in observation)
        || typeof observation.settled !== 'boolean' || !('result' in observation)) {
        return { settled: false, handoff: { delivered: false, outcome: DESIGN_MARKUP_APPROVAL_INBOX } };
    }
    const { settled, result } = observation;
    if (typeof result === 'object' && result !== null && 'ok' in result && result.ok === true && 'result' in result) {
        const handoff = destination && actionId !== SESSION_INPUT_HANDOFF_ACTION_ID_V1
            ? { kind: 'sendResult', session: destination, result: result.result }
            : result.result;
        return { settled, handoff: readDesignHandoff(handoff) };
    }
    return { settled, handoff: readDesignHandoff({ kind: 'failed', phase: 'compose', failure: result }) };
}
