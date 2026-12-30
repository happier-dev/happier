import {
    resolveSessionAccessForAccountsInTx,
    type EffectiveSessionAccess,
} from "@/app/session/access/sessionAccess";
import { teamReachAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import type { Tx } from "@/storage/inTx";

/**
 * The one admission every background delivery leg takes.
 *
 * Both alert pushes and content-free wakes disclose that the Session changed.
 * They share the current access decision, where a Team counts for its active
 * members under the Team reach authentication context.
 *
 * One event reaches every recipient of one Session, so the decision is taken
 * set-oriented: the access row is read once for a bounded batch of recipients
 * and the Team qualification once for the credential context they share.
 */
export async function admitSessionBackgroundDeliveryInTx(
    tx: Tx,
    params: Readonly<{ sessionId: string; accountIds: readonly string[] }>,
): Promise<ReadonlyMap<string, EffectiveSessionAccess>> {
    const accesses = await resolveSessionAccessForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: params.accountIds,
        authentication: teamReachAuthentication(),
    });
    const admitted = new Map<string, EffectiveSessionAccess>();
    for (const [accountId, access] of accesses) {
        if (access.capabilities.readTranscript) admitted.set(accountId, access);
    }
    return admitted;
}
