import { isDeepStrictEqual } from "node:util";
import { afterTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { notifySessionHumanPresenceAccessChanged } from "@/app/session/humanPresence/sessionHumanPresenceService";
import { markAccountsChanged, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { acquireSessionAccountCursorLocksInTx, type SessionAccountCursorLockOptions } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { tombstoneSessionDraftsForLifecycleInTx } from "@/app/account/sessionDrafts/sessionDraftService";
import { removeAccountSessionFollowsOnAccessLossInTx } from "@/app/session/follow/accountFollowService";
import { removeUnsafeSessionFollowEdgesForAccessChangeInTx } from "@/app/session/follow/sessionFollowEdgeService";
import { removeUnsafeSessionManagerEdgesForAccessChangeInTx } from "@/app/session/follow/sessionManagerService";
import { hasSessionFollowSessionSource } from '@/app/session/follow/sessionFollowSourceIdentity';
import { projectSessionEffectiveAccessV1, type EffectiveSessionAccess } from "./sessionAccess";
import { clearSessionResponsibilityIfNoReadAccessInTx } from "./sessionResponsibilityService";
import { SESSION_METADATA_PRIVACY_UPGRADE_SOURCE_WHERE } from "../metadata/sessionMetadataRecipientProjection";

export interface SessionAccessTransitionEffects {
    readonly changedAccountIds: readonly string[];
    readonly grantedAccountIds: readonly string[];
    readonly revokedAccountIds: readonly string[];
    readonly accountCursors: ReadonlyMap<string, AccountChangePublication>;
}

function readTranscript(access: EffectiveSessionAccess | null): boolean {
    return access?.capabilities.readTranscript === true;
}

function sameEffectiveAccessLevelAndCapabilities(
    left: EffectiveSessionAccess | null,
    right: EffectiveSessionAccess | null,
): boolean {
    if (left === right) return true;
    if (left === null || right === null) return false;
    return left.level === right.level && isDeepStrictEqual(left.capabilities, right.capabilities);
}

export async function resolveAccessTransitionProjectionSessionIdsInTx(tx: Tx, sessionIds: readonly string[]): Promise<string[]> {
    const ids = [...new Set(sessionIds)];
    if (ids.length === 0) return [];
    const projectionIds = new Set<string>(ids);
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 2, fixedBindings: 1 })) {
        const chunkIds = [...chunk];
        const edges = await tx.sessionFollowEdge.findMany({
            where: { OR: [{ sourceSessionId: { in: chunkIds } }, { destinationSessionId: { in: chunkIds } }] },
            select: { relation: true, sourceSessionId: true, destinationSessionId: true },
        });
        for (const edge of edges) {
            projectionIds.add(edge.destinationSessionId);
            if (edge.relation === "manager" && hasSessionFollowSessionSource(edge)) {
                projectionIds.add(edge.sourceSessionId);
            }
        }
    }
    return [...projectionIds];
}

/** Fence access cleanup's complete relation audience before native or grant writes. */
export async function acquireSessionAccessTransitionCursorLocksInTx(
    tx: Tx,
    sessionIds: readonly string[],
    additionalAccountIds: readonly string[] = [],
    options?: SessionAccountCursorLockOptions,
): Promise<readonly string[]> {
    const projectionSessionIds = await resolveAccessTransitionProjectionSessionIdsInTx(tx, sessionIds);
    const accountIds = await acquireSessionAccountCursorLocksInTx(tx, projectionSessionIds, additionalAccountIds, options);
    const captured = new Set(projectionSessionIds);
    const current = await resolveAccessTransitionProjectionSessionIdsInTx(tx, sessionIds);
    if (current.some(sessionId => !captured.has(sessionId))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    return accountIds;
}

/** Shared effective-access lifecycle effects for grant and native membership mutations. */
export async function applySessionAccessTransitionEffectsInTx(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        before: ReadonlyMap<string, EffectiveSessionAccess | null>;
        after: ReadonlyMap<string, EffectiveSessionAccess | null>;
        /** A changed direct projection needs refresh even when stronger access survives. */
        directGrantChangedAccountId?: string;
        /** Accounts receiving a later roster projection in this same transition. */
        additionalPublicationAccountIds?: readonly string[];
        /** The caller already fenced the complete access-transition audience in this transaction. */
        audienceFenced?: true;
    }>,
): Promise<SessionAccessTransitionEffects> {
    const changedAccountIds: string[] = [];
    const grantedAccountIds: string[] = [];
    const revokedAccountIds: string[] = [];
    const accountCursors = new Map<string, AccountChangePublication>();
    let anyEffectiveAccessChanged = false;
    // Presence qualifies each socket against the source that grants it, so a
    // source change can revoke one credential's view while the structural
    // level/capabilities stay equal (Direct View removed, restricted Team View
    // left). Any real projection change therefore rechecks the room.
    let anyAccessProjectionChanged = false;

    for (const [accountId, beforeAccess] of params.before) {
        const afterAccess = params.after.get(accountId) ?? null;
        // A weaker Group grant may disappear while stronger Direct authority
        // survives. Refresh the ordinary projection so its old context cannot
        // outlive that membership.
        const projectionChanged = beforeAccess === afterAccess
            ? false
            : beforeAccess === null || afterAccess === null
                ? true
                : !isDeepStrictEqual(
                    projectSessionEffectiveAccessV1(beforeAccess),
                    projectSessionEffectiveAccessV1(afterAccess),
                );
        if (!projectionChanged && accountId !== params.directGrantChangedAccountId) continue;
        if (!sameEffectiveAccessLevelAndCapabilities(beforeAccess, afterAccess)) anyEffectiveAccessChanged = true;
        if (projectionChanged) anyAccessProjectionChanged = true;

        changedAccountIds.push(accountId);
        if (!readTranscript(beforeAccess) && readTranscript(afterAccess)) {
            grantedAccountIds.push(accountId);
        }
        if (readTranscript(beforeAccess) && !readTranscript(afterAccess)) {
            revokedAccountIds.push(accountId);
        }
    }

    if (changedAccountIds.length === 0 && !anyEffectiveAccessChanged && !anyAccessProjectionChanged) {
        return { changedAccountIds, grantedAccountIds, revokedAccountIds, accountCursors };
    }

    if (!params.audienceFenced) {
        await acquireSessionAccessTransitionCursorLocksInTx(tx, [params.sessionId],
            [...changedAccountIds, ...(params.additionalPublicationAccountIds ?? [])]);
    }
    if (grantedAccountIds.length > 0) {
        // Membership and Account-status transitions can grow a Session's audience
        // without changing its owner's own access projection. The owner holds the
        // work this creates: a retained layout-0 upgrade, or recipient keys for an
        // E2EE Session. The wake names no recipient; the audience census decides.
        // The existing Session audience fence already includes that owner.
        const candidate = await tx.session.findFirst({
            where: { id: params.sessionId, OR: [SESSION_METADATA_PRIVACY_UPGRADE_SOURCE_WHERE, { encryptionMode: "e2ee" }] },
            select: { accountId: true },
        });
        if (candidate && grantedAccountIds.some(accountId => accountId !== candidate.accountId)
            && !params.additionalPublicationAccountIds?.includes(candidate.accountId)) {
            for (const publication of await markAccountsChanged(tx, {
                accountIds: [candidate.accountId], kind: "share", entityId: params.sessionId,
            })) accountCursors.set(publication.accountId, publication);
        }
    }
    // Only final read-access loss retires the person's own draft; Edit-to-View
    // keeps it. Draft and Session cursors share the complete transition fence.
    if (revokedAccountIds.length > 0) {
        await tombstoneSessionDraftsForLifecycleInTx(tx, { accountIds: revokedAccountIds, sessionId: params.sessionId });
    }
    for (const publication of await markAccountsChanged(tx, { accountIds: changedAccountIds, kind: "session", entityId: params.sessionId })) {
        accountCursors.set(publication.accountId, publication);
    }

    if (revokedAccountIds.length > 0) {
        await removeAccountSessionFollowsOnAccessLossInTx(tx, {
            sessionId: params.sessionId,
            accountIds: revokedAccountIds,
        });
    }

    // A changed Session may be either side of a Follow edge. Re-evaluate the
    // complete pair after the mutation: source-access loss by any destination
    // audience member and destination-audience broadening are both unsafe,
    // while an atomic audience contraction that leaves the final pair safe is
    // retained. The Follow service delegates this to Lane 04's one pair owner.
    if (anyEffectiveAccessChanged) {
        await removeUnsafeSessionFollowEdgesForAccessChangeInTx(tx, {
            sessionId: params.sessionId,
        });
        await removeUnsafeSessionManagerEdgesForAccessChangeInTx(tx, { sessionId: params.sessionId });
    }

    // Responsibility is a workflow fact layered on current access, so this one
    // transaction also maintains its invariant. The helper re-evaluates every
    // remaining source itself: losing one overlapping grant keeps the assignment,
    // and only a final loss of read access clears it.
    if (revokedAccountIds.length > 0) {
        await clearSessionResponsibilityIfNoReadAccessInTx({ tx, sessionId: params.sessionId });
    }
    if (anyAccessProjectionChanged) {
        // Presence rechecks the whole room itself, so only the Session identity is
        // meaningful at this seam.
        afterTx(tx, () => notifySessionHumanPresenceAccessChanged({ sessionId: params.sessionId }));
    }

    return { changedAccountIds, grantedAccountIds, revokedAccountIds, accountCursors };
}
