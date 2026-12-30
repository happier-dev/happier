import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import { hasIndependentRequest, readOwnedSessionScope, type InboxAccountCause } from '@/activity/presentation/inboxSharedCauses';
import { isSessionRuntimeIssueSignInFailure } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionListPresentationRuntime } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { isSessionStoppedOrArchived } from '@/sync/domains/session/control/sessionStopHold';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';

type Affected = InboxAccountCause['affected'][number];
export const EMPTY_INBOX_ACCOUNT_CAUSES: readonly InboxAccountCause[] = Object.freeze([]);

/** The sign-in that ended this Session's latest Turn, only while its failure names the account. */
function readSignInFailure(turn: ReturnType<typeof readTurn>) {
    const { latestTurnId: turnId, latestTurnStatus, lastRuntimeIssue: issue } = turn;
    // The same fact the computer names the account for: any Agent's own words and codes stay out of it.
    if (!turnId || latestTurnStatus !== 'failed' || !issue || !isSessionRuntimeIssueSignInFailure(issue)) return null;
    const account = issue.usageLimit?.connectedService;
    const serviceId = account?.profileId ? resolveQualifiedConnectedAccountServiceKey(account.serviceId) : null;
    return account?.profileId && serviceId
        ? { turnId, serviceId, profileId: account.profileId, groupId: account.groupId, atMs: issue.occurredAt,
            // Its computer may still renew an expired sign-in, or move on to another account of the pool.
            certain: issue.failureCause?.failureReason === 'authentication_required' } : null;
}

function readTurn({ presentationSource, session }: SessionActivityAttention) {
    return presentationSource ? readSessionListPresentationRuntime(presentationSource) : session;
}

function standingAfter(candidate: SessionActivityAttention, before: Affected): Affected['standing'] {
    const { latestTurnId, latestTurnStatus } = readTurn(candidate);
    if (hasIndependentRequest({ candidate })) return 'needs_you';
    if (latestTurnStatus === 'failed' || latestTurnStatus === 'cancelled') return 'stopped';
    return latestTurnId && latestTurnId !== before.turnId && (latestTurnStatus === 'in_progress' || latestTurnStatus === 'completed')
        ? 'resumed' : before.standing;
}

/** One account's row, also where only the account itself is at hand. */
export function inboxAccountCauseKey(scope: ServerAccountScope, serviceId: string, profileId: string): string {
    return serverAccountScopedResourceKey(scope, 'signed-out-account', serviceId, profileId);
}

/**
 * The viewer's Sessions by the signed-out account that ended their latest Turn. Two make a row, and it stays until
 * the last of them has gone on; the next Turn of a Session is what takes it out of the ones that wait.
 * A sign-in that ran out counts once its account is among the `signedOut`, whose sign-in only the person can renew.
 */
export function projectInboxAccountCauses(
    candidates: readonly SessionActivityAttention[],
    audience: ReadonlyMap<string, ServerAccountScope>,
    signedOut: ReadonlySet<string>,
    previous: readonly InboxAccountCause[],
): readonly InboxAccountCause[] {
    const owned = new Map<string, SessionActivityAttention>();
    const causes = new Map<string, { cause: Omit<InboxAccountCause, 'affected'>; affected: Map<string, Affected> }>();
    // Who was shown stays in its place while the others go on.
    for (const { affected, ...cause } of previous) causes.set(cause.key, { cause, affected: new Map(affected.map(entry => [entry.itemKey, { ...entry, held: false }])) });
    for (const candidate of candidates) {
        const { address } = candidate;
        const scope = readOwnedSessionScope(candidate, audience);
        // A sign-in never starts again what a person stopped.
        if (!address || !scope || isSessionStoppedOrArchived(candidate.session)) continue;
        const itemKey = sessionAddressKey(address);
        owned.set(itemKey, candidate);
        const failure = readSignInFailure(readTurn(candidate));
        if (!failure) continue;
        const { serviceId, profileId, groupId, turnId, atMs } = failure;
        const key = inboxAccountCauseKey(scope, serviceId, profileId);
        let entry = causes.get(key);
        if (!failure.certain && !signedOut.has(key) && entry?.affected.get(itemKey)?.turnId !== turnId) continue;
        if (!entry) {
            entry = { cause: { kind: 'account', key, serverId: address.serverId, serviceId, profileId, sinceMs: atMs }, affected: new Map() };
            causes.set(key, entry);
        }
        entry.affected.set(itemKey, {
            itemKey, address: { kind: 'session', serverId: address.serverId, id: address.sessionId }, titleSource: address,
            standing: hasIndependentRequest({ candidate }) ? 'needs_you' : 'waiting', turnId, groupId, held: true,
        });
    }
    const shown = new Set(previous.map(({ key }) => key));
    const rows = [...causes.values()].flatMap(({ cause, affected }) => {
        const held = [...affected.values()].filter(entry => entry.held).length;
        if (held < (shown.has(cause.key) ? 1 : 2)) return [];
        return [{ ...cause, affected: [...affected.values()].flatMap(entry => {
            const candidate = owned.get(entry.itemKey);
            if (!candidate) return [];
            return [entry.held ? entry : { ...entry, standing: standingAfter(candidate, entry) }];
        }) }];
    });
    return retainKeyedRows(previous, rows, row => row.key);
}
