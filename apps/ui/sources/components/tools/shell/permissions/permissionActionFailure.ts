import { useSyncExternalStore } from 'react';
import { log } from '@/log';
import { t } from '@/text';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { readActionApprovalRequestCreatedError } from '@/sync/ops/actions/actionResult';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

export type PermissionActionFailureKind =
    | 'approve'
    | 'approve_all_edits'
    | 'approve_for_session'
    | 'approve_for_session_subcommand'
    | 'approve_for_session_command'
    | 'approve_execpolicy'
    | 'deny'
    | 'stop';

/**
 * `failed`: the response is known not to have been applied, so answering again is safe.
 * `outcomeUnknown`: the response was dispatched but its result was lost, so it may already be applied.
 * `awaitingApproval`: the answer is kept as a request of its own and applies once that is approved.
 * `demoUnavailable`: the Demo does not run this; it explains itself with its own notice.
 */
export type PermissionActionDisposition = 'failed' | 'outcomeUnknown' | 'awaitingApproval' | 'demoUnavailable';

export type PermissionActionFailureState = Readonly<{
    action: PermissionActionFailureKind;
    disposition: PermissionActionDisposition;
    sequence: number;
}>;

type PermissionAnswerUnconfirmedReason = 'outcomeUnknown' | 'submissionUnconfirmed';

/** The Action front door rethrows the typed RPC code on `code`; a raw RPC rejection carries `rpcErrorCode`. */
function readPermissionAnswerUnconfirmedReason(error: unknown): PermissionAnswerUnconfirmedReason | null {
    const code = readRpcErrorCode(error) ?? readErrorRecordValue(error, 'code');
    if (code === 'STRUCTURED_QUESTION_SUBMISSION_UNCONFIRMED') return 'submissionUnconfirmed';
    return isActionOutcomeUnknownErrorCodeV1(code) ? 'outcomeUnknown' : null;
}

export function readPermissionActionDisposition(error: unknown): PermissionActionDisposition {
    if (isDemoUnavailable(error)) return 'demoUnavailable';
    if (readActionApprovalRequestCreatedError(error)) return 'awaitingApproval';
    return readPermissionAnswerUnconfirmedReason(error) ? 'outcomeUnknown' : 'failed';
}

/** What a given answer waits for: an Embed's visitor waits for the owner. */
export function describeAnswerAwaitingApproval(): string {
    return t(isEmbedWindowContext() ? 'status.waitingForOwner' : 'approvals.status.open');
}

function readErrorRecordValue(error: unknown, key: string): unknown {
    if (!error || typeof error !== 'object') return undefined;
    return (error as Record<string, unknown>)[key];
}

function summarizePermissionActionFailure(error: unknown): string {
    const code = readErrorRecordValue(error, 'code');
    if (typeof code === 'string' && code.length > 0) {
        return `code=${code}`;
    }

    const status = readErrorRecordValue(error, 'status');
    if (typeof status === 'number' && Number.isFinite(status)) {
        return `status=${status}`;
    }

    if (error instanceof Error && error.name.length > 0) {
        return `name=${error.name}`;
    }

    return `type=${typeof error}`;
}

export function recordPermissionActionFailure(
    action: PermissionActionFailureKind,
    error: unknown,
    previousFailure: PermissionActionFailureState | null,
): PermissionActionFailureState {
    log.log(`[PermissionFooter] permission action failed: action=${action} ${summarizePermissionActionFailure(error)}`);
    return {
        action,
        disposition: readPermissionActionDisposition(error),
        sequence: (previousFailure?.sequence ?? 0) + 1,
    };
}

/**
 * Requests whose answer was sent but not confirmed. Every footer that shows the same request reads this
 * one map, so neither the transcript card nor the prompt tray offers a second answer while it is unconfirmed.
 * A pending re-read releases transport uncertainty, but cannot disprove a provider submission.
 */
const unconfirmedAnswers = new Map<string, PermissionAnswerUnconfirmedReason>();

/** The key one request has in the unconfirmed map, however many cards show it. */
export function permissionAnswerRequestKey(identity: Readonly<{
    originId: string;
    serverId?: string | null;
    permissionId: string;
    turnId?: string;
    accountId?: string;
    requestCreatedAt?: number | null;
}>): string {
    return [identity.originId, identity.serverId ?? '', identity.permissionId, identity.turnId ?? '',
        identity.accountId ?? '', identity.requestCreatedAt ?? ''].join('\u0000');
}
const unconfirmedListeners = new Set<() => void>();

function setPermissionAnswerUnconfirmed(requestKey: string, reason: PermissionAnswerUnconfirmedReason | null): void {
    if ((unconfirmedAnswers.get(requestKey) ?? null) === reason) return;
    if (reason) unconfirmedAnswers.set(requestKey, reason);
    else unconfirmedAnswers.delete(requestKey);
    unconfirmedListeners.forEach((listener) => listener());
}

export const isPermissionAnswerUnconfirmed = (requestKey: string) => unconfirmedAnswers.has(requestKey);
export const markPermissionAnswerUnconfirmed = (requestKey: string, error?: unknown) =>
    setPermissionAnswerUnconfirmed(requestKey, readPermissionAnswerUnconfirmedReason(error) ?? 'outcomeUnknown');
export const clearPermissionAnswerUnconfirmed = (requestKey: string) => setPermissionAnswerUnconfirmed(requestKey, null);
export function clearPermissionAnswerUnconfirmedAfterPendingRead(requestKey: string): void {
    if (unconfirmedAnswers.get(requestKey) === 'outcomeUnknown') clearPermissionAnswerUnconfirmed(requestKey);
}

const subscribeToUnconfirmedAnswers = (listener: () => void) => {
    unconfirmedListeners.add(listener);
    return () => { unconfirmedListeners.delete(listener); };
};
const subscribeToNoAnswers = () => () => {};

export function usePermissionAnswerUnconfirmed(requestKey: string | null): boolean {
    return useSyncExternalStore(requestKey === null ? subscribeToNoAnswers : subscribeToUnconfirmedAnswers,
        () => requestKey !== null && unconfirmedAnswers.has(requestKey), () => false);
}
