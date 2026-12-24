import { isSessionPersonallyTrackedV1 } from '@happier-dev/protocol/sessions/personal/tracking';
import { resolveSessionPersonalEventEligibilityV1, type SessionPersonalEventKindV1, type SessionPersonalEventEligibilityReasonV1 } from '@happier-dev/protocol/sessions/personal/eventEligibility';
import { db } from "@/storage/db";
import { admitSessionBackgroundDeliveryInTx } from "./backgroundDelivery";
import { listActivelyFollowingAccountIdsInTx, projectSessionFollowFacts, resolveSessionFollowFactsForAccountsInTx, type SessionFollowCandidates } from "./followFacts";
import { resolveSessionPersonalFollowEventV1 } from '@happier-dev/protocol/sessions/personal/eventEligibility';
import { matchesPersonalFollowOnceOccurrenceV1, normalizeSessionFollowDefaultRulesV1, projectSessionFinishedPersonFollowV1, projectSessionFollowDefaultRelationshipsV1, resolveEffectiveAccountFollowPolicyV1, type PersonalFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveFollowDeliveryV1, type FollowEventV1, type FollowPolicyV1, type ResolveFollowDeliveryV1Params } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { readAccountDeliveryMutedForRecipientsInTx } from '@/app/session/follow/sessionDeliveryMuteService';
import type { Tx } from '@/storage/inTx';
import { acceptAccountSessionFollowOnceDeliveryInTx } from '@/app/session/follow/accountFollowService';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readSessionManagerFinishedPersonRouteInTx } from '@/app/session/follow/sessionManagerService';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

export type SessionPersonalEventRecipientsInput = Readonly<{
    sessionId: string;
    event: SessionPersonalEventKindV1;
    targetAccountIds?: readonly string[];
    onceOccurrence?: PersonalFollowOnceOccurrenceV1;
    followEvent?: FollowEventV1;
    settledFinished?: true;
}>;
export type SessionPersonalEventRecipient = Readonly<{
    accountId: string;
    reason: SessionPersonalEventEligibilityReasonV1;
    follow?: ResolveFollowDeliveryV1Params;
    once?: Readonly<{ expectedOnce: string; occurrence: PersonalFollowOnceOccurrenceV1 }>;
}>;

/**
 * Call only with an event and targets established by the committed semantic
 * mutation owner.
 *
 * Admission is the ordinary credential-qualified access decision taken with the
 * evidence background delivery actually has — none — so a recipient whose only
 * arm is a restricted Team is admitted only while that Team qualifies without
 * evidence. Owner, direct and inherited-authentication arms are unaffected.
 */
export async function listSessionPersonalEventRecipients(params: SessionPersonalEventRecipientsInput,
    options?: SessionPersonalEventRecipientOptions): Promise<readonly SessionPersonalEventRecipient[]> {
    return listSessionPersonalEventRecipientsInTx(db, params, options);
}

/**
 * Whether an untargeted, Follow-routed event (no one-shot occurrence, no assignment rules) can select
 * any of its candidates at all: the owner and the active followers. Recipients are a subset of the
 * Accounts whose effective Follow policy selects the event, so `false` means nobody can be reached
 * and the recipient census can be skipped. A streamed agent line (`message`) selects only an
 * `everything` or custom Follow, never the owner's default `important`.
 */
export function canSessionFollowEventSelectAnyCandidate(params: Readonly<{
    event: SessionPersonalEventKindV1;
    followEvent?: FollowEventV1;
    candidates: SessionFollowCandidates;
}>): boolean {
    const event = params.followEvent ?? resolveSessionPersonalFollowEventV1(params.event);
    if (!event) return true;
    const { ownerAccountId, activelyFollowingAccountIds, factsByAccountId } = params.candidates;
    return [ownerAccountId, ...activelyFollowingAccountIds].some(accountId => {
        const policy = resolveEffectiveAccountFollowPolicyV1({
            facts: factsByAccountId.get(accountId) ?? projectSessionFollowFacts(null),
            isSessionOwner: accountId === ownerAccountId,
        });
        return policy !== null && resolveFollowDeliveryV1({ policies: [policy], event }).selected;
    });
}

export type SessionPersonalEventRecipientOptions = Readonly<{
    /**
     * A delivery leg that can reach only some candidates (for example, Accounts
     * with a push device) narrows them before any per-recipient policy, mute or
     * access read. Only for a leg whose recipients have no other effect.
     */
    narrowCandidates?: (accountIds: readonly string[]) => Promise<readonly string[]>;
}>;

/** Same pure admission under the committed source writer's existing transaction. */
export async function listSessionPersonalEventRecipientsInTx(tx: Tx, params: SessionPersonalEventRecipientsInput,
    options?: SessionPersonalEventRecipientOptions,
): Promise<readonly SessionPersonalEventRecipient[]> {
    const session = await tx.session.findUnique({ where: { id: params.sessionId },
        select: { accountId: true, archivedAt: true, responsibleAccountId: true, originKind: true } });
    if (!session || session.archivedAt) return [];
    const targets = new Set(params.targetAccountIds ?? []);
    const following = await listActivelyFollowingAccountIdsInTx(tx, { sessionId: params.sessionId });
    const allCandidateIds = [...new Set([session.accountId, ...following, ...targets])];
    const candidateIds = options?.narrowCandidates ? await options.narrowCandidates(allCandidateIds) : allCandidateIds;
    if (candidateIds.length === 0) return [];
    const readAccountChunk = (ids: readonly string[]) => tx.account.findMany({
        where: { id: { in: [...ids] }, status: "active" },
        select: {
            id: true, sessionAutoFollowAssigned: true, sessionAutoFollowDirect: true,
            sessionAutoFollowTeam: true, sessionAutoFollowGroup: true,
        },
    });
    const accounts: Awaited<ReturnType<typeof readAccountChunk>> = [];
    for (const ids of portableQueryChunks({ values: candidateIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        accounts.push(...await readAccountChunk(ids));
    }
    // Only the committed targeted assignment uses operational defaults here.
    // Ongoing source occurrences remain with the authorized daemon/client rule
    // evaluator, which alone opens private arbitrary rule definitions.
    const assignmentServerId = params.event === 'assigned' && targets.size > 0
        ? await readCurrentServerIdentityId(process.env, tx) : null;
    const mutedByAccountId = await readAccountDeliveryMutedForRecipientsInTx(tx, {
        accountIds: accounts.map(row => row.id),
        candidate: { senderSessionId: params.sessionId, source: { kind: 'session', sessionId: params.sessionId } },
    });
    const accesses = await admitSessionBackgroundDeliveryInTx(tx, {
        sessionId: params.sessionId,
        accountIds: accounts.map((row) => row.id),
    });
    const followFactsByAccountId = await resolveSessionFollowFactsForAccountsInTx(tx, {
        sessionId: params.sessionId,
        accountIds: accounts.map((row) => row.id),
    });
    const manager = params.settledFinished ? await readSessionManagerFinishedPersonRouteInTx(tx, params.sessionId) : undefined;
    type PreliminaryRecipient = Readonly<{
        accountId: string;
        reason: SessionPersonalEventEligibilityReasonV1;
        follow?: ResolveFollowDeliveryV1Params;
        needsOnceWitness: boolean;
    }>;
    const preliminaryRecipients: PreliminaryRecipient[] = [];
    const onceCandidateAccountIds: string[] = [];
    for (const account of accounts) {
        // Receiver/source mute suppresses personal routing, without changing
        // the Follow relation or the underlying source's Work visibility.
        if (mutedByAccountId.get(account.id) !== false) continue;
        const access = accesses.get(account.id);
        if (!access) continue;
        const followFacts = followFactsByAccountId.get(account.id)!;
        const rulePolicies = assignmentServerId && targets.has(account.id) && session.responsibleAccountId === account.id
            ? normalizeSessionFollowDefaultRulesV1({
                serverId: assignmentServerId,
                preferences: { assigned: account.sessionAutoFollowAssigned, direct: account.sessionAutoFollowDirect,
                    team: account.sessionAutoFollowTeam, group: account.sessionAutoFollowGroup },
                relationships: projectSessionFollowDefaultRelationshipsV1({
                    responsibleForMe: true, relationshipKinds: access.relationshipKinds,
                }),
                hasPersistentFollow: followFacts.notificationLevel !== null,
            }).rules.map(rule => rule.definition.policy)
            : [];
        const eligibility = resolveSessionPersonalEventEligibilityV1({
            event: params.event, isSessionOwner: session.accountId === account.id,
            accessible: true, accountSuspended: false, archived: false,
            responsible: session.responsibleAccountId === account.id,
            tracked: isSessionPersonallyTrackedV1({ ownerAccountId: session.accountId, viewerAccountId: account.id, followFacts }) || rulePolicies.length > 0,
            targeted: targets.has(account.id), followFacts,
            admittedRulePolicies: rulePolicies,
            onceOccurrence: params.onceOccurrence,
            followEvent: params.followEvent,
            capabilities: { canSubmitAgentInput: access.capabilities.submitAgentInput, canApprovePermissions: access.capabilities.approveRuntimePermissions },
        });
        if (!eligibility.eligible || !eligibility.reason) continue;
        const event = params.followEvent ?? resolveSessionPersonalFollowEventV1(params.event);
        const persistent = resolveEffectiveAccountFollowPolicyV1({ facts: followFacts, isSessionOwner: session.accountId === account.id });
        const policies: FollowPolicyV1[] = [...(persistent ? [persistent] : []), ...rulePolicies];
        const needsOnceWitness = Boolean(
            params.onceOccurrence
            && followFacts.once
            && followFacts.onceAfterAgentStateVersion !== undefined
            && matchesPersonalFollowOnceOccurrenceV1({
                once: followFacts.once,
                baseline: { agentStateVersion: followFacts.onceAfterAgentStateVersion },
                occurrence: params.onceOccurrence,
            }),
        );
        if (needsOnceWitness) onceCandidateAccountIds.push(account.id);
        const settledSessionPerson = params.settledFinished ? projectSessionFinishedPersonFollowV1({
            originKind: session.originKind, isSessionOwner: session.accountId === account.id, manager,
        }) : undefined;
        preliminaryRecipients.push({
            accountId: account.id,
            reason: eligibility.reason,
            ...(event && policies.length ? { follow: { event, policies, settledSessionPerson } } : {}),
            needsOnceWitness,
        });
    }
    const notifyOnceByAccountId = new Map<string, string>();
    if (onceCandidateAccountIds.length > 0) {
        for (const chunk of portableQueryChunks({ values: onceCandidateAccountIds, bindingsPerValue: 1 })) {
            const rows = await tx.accountSessionFollow.findMany({
                where: {
                    sessionId: params.sessionId,
                    accountId: { in: [...chunk] },
                    notifyOnce: { not: null },
                },
                select: { accountId: true, notifyOnce: true },
            });
            for (const row of rows) {
                if (row.notifyOnce) notifyOnceByAccountId.set(row.accountId, row.notifyOnce);
            }
        }
    }
    return preliminaryRecipients.map((recipient) => {
        const expectedOnce = recipient.needsOnceWitness ? notifyOnceByAccountId.get(recipient.accountId) : undefined;
        return {
            accountId: recipient.accountId,
            reason: recipient.reason,
            ...(recipient.follow ? { follow: recipient.follow } : {}),
            ...(expectedOnce && params.onceOccurrence ? { once: { expectedOnce, occurrence: params.onceOccurrence } } : {}),
        };
    });
}

/**
 * Called only by the original committed source writer, while its exact occurrence
 * witness is current. Persisting the source reference is the accepted Inbox
 * effect; returned winners are ephemeral transport input, never replay proof.
 */
export async function acceptSessionPersonalEventOnceInTx(
    tx: Tx,
    params: SessionPersonalEventRecipientsInput,
): Promise<readonly string[]> {
    if (!await isServerFeatureEnabledForHome('sessions.following', { tx })) return [];
    const occurrence = params.onceOccurrence;
    if (!occurrence) return [];
    // Only an Account holding a notify-once witness can be armed: with none, nobody is;
    // otherwise narrow to those before any per-recipient policy, mute or access read.
    const witnesses = new Set((await tx.accountSessionFollow.findMany({
        where: { sessionId: params.sessionId, notifyOnce: { not: null } }, select: { accountId: true },
    })).map(row => row.accountId));
    if (witnesses.size === 0) return [];
    const candidates = await listSessionPersonalEventRecipientsInTx(tx, params, {
        narrowCandidates: async accountIds => accountIds.filter(accountId => witnesses.has(accountId)),
    });
    const armed = candidates.filter(candidate => candidate.once !== undefined);
    if (!armed.length) return [];
    await acquireAccountChangePublicationLocksInTx(tx, armed.map(candidate => candidate.accountId), { includeSingleAccount: true });
    const accepted: string[] = [];
    for (const candidate of armed) {
        if (candidate.once && await acceptAccountSessionFollowOnceDeliveryInTx(tx, {
            accountId: candidate.accountId, sessionId: params.sessionId, ...candidate.once,
        })) accepted.push(candidate.accountId);
    }
    return accepted;
}
