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

export function hasInboxAccountSignInFailure(candidate: SessionActivityAttention): boolean {
    return readSignInFailure(readTurn(candidate)) !== null;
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
 * A signed-out account speaks for itself when no Session speaks for it. Groups follow their Sessions until
 * they go on, then keep the same key if the account itself still needs sign-in.
 */
export function projectInboxAccountCauses(
    candidates: Iterable<SessionActivityAttention>,
    audience: ReadonlyMap<string, ServerAccountScope>,
    signedOut: ReadonlyMap<string, Omit<InboxAccountCause, 'affected'>>,
    previous: readonly InboxAccountCause[],
    readCandidate?: (key: string) => SessionActivityAttention | undefined,
): readonly InboxAccountCause[] {
    const owned = new Map<string, SessionActivityAttention>();
    const causes = new Map<string, { cause: Omit<InboxAccountCause, 'affected'>; affected: Map<string, Affected> }>();
    // Who was shown stays in its place while the others go on.
    for (const { affected, ...cause } of previous) {
        if (affected.length > 0) causes.set(cause.key, { cause,
            affected: new Map(affected.map(entry => [entry.itemKey, { ...entry, held: false }])) });
    }
    for (const [key, cause] of signedOut) {
        const previousGroup = causes.get(key);
        causes.set(key, { cause, affected: previousGroup?.affected ?? new Map() });
    }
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
    const shown = new Set(previous.filter(({ affected }) => affected.length > 0).map(({ key }) => key));
    const rows = [...causes.values()].flatMap(({ cause, affected }) => {
        const sessions = [...affected.values()].flatMap(entry => {
            const candidate = owned.get(entry.itemKey) ?? readCandidate?.(entry.itemKey);
            if (!candidate || !readOwnedSessionScope(candidate, audience) || isSessionStoppedOrArchived(candidate.session)) return [];
            return [entry.held ? entry : { ...entry, standing: standingAfter(candidate, entry) }];
        });
        const held = sessions.filter(entry => entry.held).length;
        if (held === 0) return signedOut.has(cause.key) ? [{ ...cause, affected: [] }] : [];
        if (held < 2 && !shown.has(cause.key)) return [];
        return [{ ...cause, affected: sessions }];
    }).sort((left, right) => (right.sinceMs ?? -Infinity) - (left.sinceMs ?? -Infinity));
    return retainKeyedRows(previous, rows, row => row.key);
}
