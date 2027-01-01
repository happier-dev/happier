import { parseActionExecuteFailure, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PendingDeliveryBlockedReason } from '@happier-dev/protocol';
import { isPendingDeliveryProviderEffectPossibleV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { assertSessionInputAdmissionReceiptForAuthorityV1, readSessionInputAuthority,
    type SessionInputResultGetResultV1, type SessionInputResultV1,
    type SessionInputRefusalDispositionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readUnsentDirectShareWithdrawalV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1,
    type SessionMessageNotDeliveredV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import type { SessionMessageRefV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageRefV1';
import type { SessionMessageReplyReadResultV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { TranscriptMessageLookupResult } from './sessionInputOriginal.js';
import { readAssistantTurnOutcomeAfterCurrentUserTurn, readExecutionRunInputTranscriptOutcome, resultFromAssistantTurnOutcome,
    type AssistantTurnTranscriptReader } from './assistantTurnOutcome.js';

type InputResultFailure = Extract<SessionInputResultGetResultV1, { ok: false }>;
type OriginalLookup =
    | Readonly<{ type: 'found'; message: TranscriptMessageLookupResult }>
    | Readonly<{ type: 'not_found'; inputDisposition?: SessionInputRefusalDispositionV1['result']; error?: unknown }>
    | Readonly<{ type: 'auth_failed' | 'unhealthy' | 'protocol_error'; error: unknown }>;

type InputResultReadPorts = Readonly<{
    resolveSession: (openTranscript: boolean) => Promise<InputResultFailure | Readonly<{
        ok: true; address: SessionMessageRefV1['session']; transcript?: AssistantTurnTranscriptReader;
    }>>;
    readOriginal: (sessionId: string, localId: string) => Promise<OriginalLookup>;
    readReply: (sessionId: string, localId: string) => Promise<SessionMessageReplyReadResultV1>;
}>;

export function formatBlockedPromptDeliveryFailure(reason: PendingDeliveryBlockedReason, issue?: SessionRuntimeIssueV1): string {
    if (reason === 'session_input_target_unavailable' && issue?.code === 'execution_run_not_found') {
        return 'This Run was not found in this Session. The message wasn’t sent.';
    }
    if (reason === 'delivery_outcome_uncertain' && issue?.source === 'agent_process_exit') {
        const code = issue.failureCause?.providerErrorCode;
        return typeof code === 'number'
            ? `The agent process exited with code ${code}. The input’s effect is unknown.`
            : 'The agent process exited. The input’s effect is unknown.';
    }
    if (reason === 'team_access_removed' && readUnsentDirectShareWithdrawalV1(issue)) {
        return 'Access to this shared model was withdrawn. The message wasn’t sent. Choose another model, then send it again.';
    }
    if (reason === 'team_access_removed') return 'Team access was withdrawn before Home published the Turn. The native Agent may have acted on the input.';
    if (reason === 'session_input_target_unavailable') return 'The message wasn’t delivered. Its Session couldn’t be started or reached.';
    if (reason === 'runtime_config_blocked') return 'The message wasn’t delivered. Its Session couldn’t be started with these settings or couldn’t apply them.';
    return `Current input delivery blocked (${reason})`;
}

export function projectBlockedInputResult(reason: PendingDeliveryBlockedReason, issue?: SessionRuntimeIssueV1): SessionInputResultV1 {
    return !issue && isPendingDeliveryProviderEffectPossibleV1({ status: 'blocked', reason })
        ? { kind: 'pending' }
        : { kind: 'failed', message: formatBlockedPromptDeliveryFailure(reason, issue), ...(issue ? { runtimeIssueV1: issue } : {}) };
}

function projectWithdrawnInputResult({ reason, runtimeIssueV1 }: SessionMessageNotDeliveredV1): SessionInputResultV1 {
    if (reason === SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1) {
        return { kind: 'cancelled', message: 'Input moved to a new Session' };
    }
    if (!reason && !runtimeIssueV1) return { kind: 'cancelled', message: 'Input withdrawn before delivery' };
    return { kind: 'failed', message: reason ? `Input was not delivered (${reason})` : 'Input was not delivered',
        ...(runtimeIssueV1 ? { runtimeIssueV1 } : {}) };
}

/** Read one admitted original. A Session grant alone supplies no proof of plugin authorship. */
export async function readSessionInputResult(params: Readonly<{
    localId: string; projection?: 'reply'; callerPluginId?: string; signal?: AbortSignal;
    onTurnAnswer?: Parameters<typeof readAssistantTurnOutcomeAfterCurrentUserTurn>[0]['onTurnAnswer'];
}>, ports: InputResultReadPorts): Promise<SessionInputResultGetResultV1> {
    const localId = readPendingLocalId(params.localId);
    if (!localId) return { ok: false, code: 'invalid_local_id' };
    try {
        const needsTranscript = params.projection !== 'reply' || Boolean(params.callerPluginId);
        const target = await ports.resolveSession(needsTranscript);
        if (!target.ok) return target;
        const { sessionId } = target.address;
        const readReply = async (): Promise<SessionInputResultGetResultV1> => {
            const reply = await ports.readReply(sessionId, localId);
            params.signal?.throwIfAborted();
            return { ok: true, sessionId, localId, projection: 'reply', reply };
        };
        if (!needsTranscript) return await readReply();
        if (!target.transcript) return { ok: false, code: 'encryption_material_unavailable' };
        const lookup = await ports.readOriginal(sessionId, localId);
        params.signal?.throwIfAborted();
        if (lookup.type === 'not_found') {
            if (!params.callerPluginId) {
                if (lookup.inputDisposition) return { ok: false, code: lookup.inputDisposition.code };
                if (lookup.error !== undefined) throw lookup.error;
            }
            return { ok: false, code: 'result_read_failed' };
        }
        if (lookup.type !== 'found') throw lookup.error;
        const message = lookup.message;
        if (message.localId !== localId) return { ok: false, code: 'result_read_failed' };
        const { sidechainId, acceptedTurnId, turn, inputDeliveryIssue, notDelivered } = message;
        if (sidechainId && (message.messageRole !== 'user' || (!acceptedTurnId && !inputDeliveryIssue && !notDelivered))) {
            return { ok: false, code: 'result_read_failed' };
        }
        if (params.callerPluginId) {
            try {
                const opened = await target.transcript.openContent(message.content);
                const meta = opened && typeof opened === 'object' && 'meta' in opened ? opened.meta : null;
                const authority = readSessionInputAuthority(meta, 'stored');
                if (authority?.producer !== 'pluginSession' || authority.caller?.kind !== 'plugin'
                    || authority.caller.pluginId !== params.callerPluginId) return { ok: false, code: 'result_read_failed' };
                assertSessionInputAdmissionReceiptForAuthorityV1({ authority, inputAdmissionReceipt: message.inputAdmissionReceipt });
            } catch {
                // An unproven plugin caller receives no details about the stored original.
                return { ok: false, code: 'result_read_failed' };
            }
        }
        if (params.projection === 'reply') return await readReply();
        if (message.turn && message.turn.turnId !== (message.turnStartWitnessId ?? message.acceptedTurnId)) {
            return { ok: false, code: 'result_read_failed' };
        }
        const transcriptRead = { localId, materializedSeq: message.seq, transcript: target.transcript,
            ...(params.signal ? { signal: params.signal } : {}) };
        const result = !turn && inputDeliveryIssue ? projectBlockedInputResult('team_access_removed', inputDeliveryIssue)
            : !turn && notDelivered ? projectWithdrawnInputResult(notDelivered)
            : resultFromAssistantTurnOutcome(turn
                ? await readAssistantTurnOutcomeAfterCurrentUserTurn({
                    ...transcriptRead, materializedContent: message.content, hostTurn: turn, onTurnAnswer: params.onTurnAnswer,
                })
                : sidechainId && acceptedTurnId ? await readExecutionRunInputTranscriptOutcome({ ...transcriptRead, sidechainId, acceptedTurnId })
                : { kind: 'missing' }, target.address);
        params.signal?.throwIfAborted();
        return { ok: true, sessionId, localId,
            ...(message.acceptedTurnId ? { acceptedTurnId: message.acceptedTurnId } : {}),
            ...(message.turnStartWitnessId ? { turnStartWitnessId: message.turnStartWitnessId } : {}),
            ...(message.turn ? { turnStatus: message.turn.status } : {}),
            ...(message.followDeliveryProjection ? { followDeliveryProjection: message.followDeliveryProjection } : {}),
            result,
        };
    } catch (error) {
        if (params.signal?.aborted) return { ok: false, code: 'cancelled' };
        if (parseActionExecuteFailure(error)) throw error;
        return { ok: false, code: 'result_read_failed', failureCause: projectActionFailureCauseV1(error, 'session.input.result.get') };
    }
}
