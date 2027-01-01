import { Modal } from '@/modal';
import { getStorage } from '@/sync/domains/state/storage';
import { setSessionManager } from '@/sync/ops/relations/setSessionManager';
import { loadSessionManagerEligibility } from '@/sync/ops/relations/sessionManagerEligibility';
import { t } from '@/text';

import { resolvePutUnderEligibility, type PutUnderReason } from './putUnderCandidates';
import { readSessionRelationRecord } from './reportSubtree';
import { describeManagerRefusal, isManagerRefusal } from './putUnderPresentation';
export { describeManagerRefusal } from './putUnderPresentation';

export type PutSessionUnderLeadResult = 'applied' | 'canceled' | 'not-eligible' | 'refused' | 'unknown';
export type PutSessionUnderLeadRefusal =
    | Readonly<{ kind: 'eligibility'; reason: PutUnderReason }>
    | Readonly<{ kind: 'manager'; code: string }>
    | Readonly<{ kind: 'unknown'; code?: string }>;

/**
 * The Sessions-list drop "put this Session under that one" (R-03). Re-checks the drop against the
 * latest store (the list kept moving while the person dragged), sends the one
 * `session.manager.set` Action with the Home read's lead as the expected current lead,
 * and says a refusal in words. The server's fence and compare-and-set decide.
 */
export async function putSessionUnderLead(input: Readonly<{
    serverId: string | null;
    sessionId: string;
    managerSessionId: string;
    signal?: AbortSignal;
    accountId?: string;
    isStillSelected?: () => boolean;
    unmanagedOnly?: true;
    onRefusal?: (refusal: PutSessionUnderLeadRefusal) => void;
}>): Promise<PutSessionUnderLeadResult> {
    const readPair = () => {
        const { sessions, sessionListRowsByServerId } = getStorage().getState();
        return {
            [input.sessionId]: readSessionRelationRecord(sessions, input.sessionId, input.serverId, sessionListRowsByServerId),
            [input.managerSessionId]: readSessionRelationRecord(sessions, input.managerSessionId, input.serverId, sessionListRowsByServerId),
        };
    };
    const initial = readPair();
    if (input.isStillSelected?.() === false) return 'not-eligible';
    if (!input.serverId || !initial[input.sessionId] || !initial[input.managerSessionId]) {
        input.onRefusal?.({ kind: 'eligibility', reason: 'unavailable' });
        return 'not-eligible';
    }
    const facts = await loadSessionManagerEligibility({
        serverId: input.serverId, sessionId: input.sessionId, candidateSessionIds: [input.managerSessionId], accountId: input.accountId, signal: input.signal,
    });
    if (input.isStillSelected?.() === false) {
        facts?.dispose();
        return 'not-eligible';
    }
    const eligibility = resolvePutUnderEligibility(readPair(), input.sessionId, input.managerSessionId, facts, {
        serverId: input.serverId, ...(input.accountId ? { accountId: input.accountId } : {}),
    });
    if (!eligibility.allowed) {
        facts?.dispose();
        input.onRefusal?.({ kind: 'eligibility', reason: eligibility.reason });
        return 'not-eligible';
    }
    if (input.unmanagedOnly && eligibility.expectedManagerSessionId !== null) {
        facts?.dispose();
        return 'not-eligible';
    }
    let errorCode: string | undefined;
    try {
        const result = await setSessionManager({
            sessionId: input.sessionId,
            managerSessionId: input.managerSessionId,
            expectedManagerSessionId: eligibility.expectedManagerSessionId,
            serverId: input.serverId,
            signal: input.signal,
            expectedAccountId: facts?.accountId,
        });
        if (result.ok) return 'applied';
        errorCode = result.errorCode;
    } catch {
        errorCode = undefined;
    } finally {
        facts?.dispose();
    }
    if (errorCode === 'approval_canceled') return 'canceled';
    // A lost response or malformed/transport failure cannot prove that no edge was written.
    if (errorCode === undefined || !isManagerRefusal(errorCode)) {
        input.onRefusal?.({ kind: 'unknown', ...(errorCode === undefined ? {} : { code: errorCode }) });
        return 'unknown';
    }
    if (input.onRefusal) input.onRefusal({ kind: 'manager', code: errorCode });
    else Modal.alert(t('sessionWork.putUnder.title'), describeManagerRefusal(errorCode));
    return 'refused';
}
