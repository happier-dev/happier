import { describeSessionListDropReason } from '@/components/sessions/shell/dropPreview/sessionListDropPresentation';
import { buildSessionOrganizationSessionKey, sessionOrganizationTupleKeyBelongsToServer } from '@/sync/domains/session/organization/keys';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';

import { describeManagerRefusal, putSessionUnderLead, type PutSessionUnderLeadRefusal } from '../work/putSessionUnderLead';
import { readPutUnderSessionRestriction } from '../work/putUnderCandidates';
import { readSessionRelationRecord } from '../work/reportSubtree';

/** The folder view supplies this address; the coordinator entry supplies the ready lead. */
export type SessionFolderLeadIntent = Readonly<{ folderId: string; serverId: string; accountId: string }>;
export type ReadyFolderLead = Readonly<{ serverId: string; sessionId: string }>;
type AdoptionRow =
    | Readonly<{ kind: 'applied' | 'canceled'; sessionId: string }>
    | Readonly<{ kind: 'refused'; sessionId: string; refusal: PutSessionUnderLeadRefusal }>;
export type SessionFolderAdoptionResult =
    | Readonly<{ kind: 'finished'; rows: readonly AdoptionRow[] }>
    | Readonly<{ kind: 'canceled' | 'unavailable' }>;

export function describeFolderLeadRefusal(refusal: PutSessionUnderLeadRefusal): string {
    return refusal.kind === 'eligibility' ? describeSessionListDropReason(refusal.reason).message
        : describeManagerRefusal(refusal.code);
}

/** Run after a folder command picks or starts its lead. Subsequent presses read the Home's current relations. */
export async function adoptSessionFolderUnderLead(
    intent: SessionFolderLeadIntent,
    chooseLead: () => Promise<ReadyFolderLead | null>,
    signal?: AbortSignal,
    options?: Readonly<{ unmanagedOnly: true }>,
): Promise<SessionFolderAdoptionResult> {
    const account = await captureActionAccountTransport(intent, signal).catch(() => null);
    if (!account) return { kind: 'unavailable' };
    try {
        const lead = await chooseLead();
        if (!lead || signal?.aborted) return { kind: 'canceled' };
        const { scope } = account.accountLifetime;
        if (!account.accountLifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(lead.serverId, scope.serverId)) {
            return { kind: 'unavailable' };
        }
        const serverId = resolveServerProfileScopeIdForIdentifier(scope.serverId);
        const { sessions, sessionListRowsByServerId, sessionOrganizationFolderAssignmentsBySessionKey } = getStorage().getState();
        const members: string[] = [];
        for (const [key, assignment] of Object.entries(sessionOrganizationFolderAssignmentsBySessionKey)) {
            if (assignment.folderId !== intent.folderId || assignment.sessionId === lead.sessionId
                || !sessionOrganizationTupleKeyBelongsToServer(key, serverId)) continue;
            const session = readSessionRelationRecord(sessions, assignment.sessionId, serverId, sessionListRowsByServerId);
            const restriction = readPutUnderSessionRestriction(session);
            if (restriction !== 'archived' && !(options?.unmanagedOnly && restriction === 'read')) members.push(assignment.sessionId);
        }
        const rows: AdoptionRow[] = [];
        for (const sessionId of members) {
            if (!account.accountLifetime.isCurrent() || signal?.aborted) break;
            const key = buildSessionOrganizationSessionKey(serverId, sessionId);
            const outcome = await putSessionUnderLead({
                serverId, sessionId, managerSessionId: lead.sessionId, accountId: scope.accountId, signal,
                unmanagedOnly: options?.unmanagedOnly,
                isStillSelected: () => account.accountLifetime.isCurrent()
                    && getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[key]?.folderId === intent.folderId,
                onRefusal: refusal => {
                    if (refusal.kind !== 'eligibility' || refusal.reason !== 'already_under') {
                        rows.push({ kind: 'refused', sessionId, refusal });
                    }
                },
            });
            if (outcome === 'applied' || outcome === 'canceled') rows.push({ kind: outcome, sessionId });
        }
        return account.accountLifetime.isCurrent() && !signal?.aborted
            ? { kind: 'finished', rows } : { kind: 'canceled' };
    } finally {
        account.dispose();
    }
}
