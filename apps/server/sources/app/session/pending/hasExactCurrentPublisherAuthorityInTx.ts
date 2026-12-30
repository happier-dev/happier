import { hasCurrentSessionScopedMachineAccessInTx } from "@/app/api/socket/sessionScopedBinding";
import type { CurrentSessionPublisherAuthority } from "@/app/presence/sessionPublisherPresence";
import { readStoredCommittedSessionInputMachineTarget, type HomeSessionRuntimePlacement } from "@/app/session/messages/sessionInputAdmission";
import { getTransactionContext, type Tx } from "@/storage/inTx";
import {
    acquireSessionAccountCursorLocksInTx,
    sessionAccountCursorLocksHoldSessionRows,
} from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";

type CurrentSessionPublisherReadAuthority =
    | CurrentSessionPublisherAuthority
    | (Omit<CurrentSessionPublisherAuthority, "committedFence"> & Readonly<{ publisherGeneration: bigint }>);

type PublisherAuthorityReadOptions = Readonly<{
    lockMachineAuthority?: boolean;
    /** Original input admission already decided access; only its publisher lifetime remains. */
    admittedWork?: true;
}>;

export type HomeSessionPublisherAuthority = HomeSessionRuntimePlacement & Readonly<{ publisherGeneration: bigint }>;

type PublisherPlacementRow = Parameters<typeof readStoredCommittedSessionInputMachineTarget>[0]
    & Readonly<{ encryptionMode: string }>;

type PublisherPlacementAuthority = HomeSessionPublisherAuthority | CurrentSessionPublisherReadAuthority;

function matchesPublisherPlacement(session: PublisherPlacementRow, authority: PublisherPlacementAuthority): boolean {
    const placement = readStoredCommittedSessionInputMachineTarget(session);
    if ('kind' in authority) {
        return placement != null && 'kind' in placement && placement.homeId === authority.homeId
            && session.encryptionMode === 'plain';
    }
    return placement === undefined || (placement !== null && 'machineId' in placement);
}

/** Reads the current fence from the same registration, or proves an exact heartbeat when one is required. */
export async function readExactCurrentPublisherAuthorityInTx(
    tx: Tx,
    authority: CurrentSessionPublisherReadAuthority,
    actorUserId: string,
    sessionId: string,
    expectedRuntimeActivityRevision?: number,
    options?: PublisherAuthorityReadOptions,
): Promise<CurrentSessionPublisherAuthority | null> {
    const publisher = await readExactCurrentPublisherSessionInTx(
        tx, authority, actorUserId, sessionId, expectedRuntimeActivityRevision, options,
    );
    return publisher ? {
        accountId: authority.accountId, machineId: authority.machineId, sessionId, committedFence: publisher.session.lastActiveAt,
    } : null;
}

/** The exact-authority read, with the Session facts its caller decides from in the same read. */
export async function readExactCurrentPublisherSessionInTx(
    tx: Tx,
    authority: PublisherPlacementAuthority,
    actorUserId: string,
    sessionId: string,
    expectedRuntimeActivityRevision?: number,
    options?: PublisherAuthorityReadOptions,
): Promise<Readonly<{ session: Readonly<{ accountId: string; encryptionMode: string; currentStorageState: string; lastActiveAt: Date; publisherGeneration: bigint }> }> | null> {
    if (authority.accountId !== actorUserId || authority.sessionId !== sessionId) return null;
    if (!options?.admittedWork && ('kind' in authority
        || !await hasCurrentSessionScopedMachineAccessInTx({ tx, ...authority, lockAuthority: options?.lockMachineAuthority }))) return null;
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { accountId: true, encryptionMode: true, currentStorageState: true, active: true, archivedAt: true, lastActiveAt: true, runtimeActivityRevision: true,
            runtimeMachineTarget: true, publisherGeneration: true, publisherGenerationLastActiveAt: true },
    });
    if (
        !session
        || session.accountId !== actorUserId
        || session.active !== true
        || session.archivedAt !== null
        || ("committedFence" in authority
            ? session.lastActiveAt.getTime() !== authority.committedFence.getTime()
            : session.publisherGeneration !== authority.publisherGeneration
                || session.publisherGenerationLastActiveAt?.getTime() !== session.lastActiveAt.getTime())
        || (expectedRuntimeActivityRevision !== undefined
            && session.runtimeActivityRevision !== BigInt(expectedRuntimeActivityRevision))
        || !matchesPublisherPlacement({ id: sessionId, ...session }, authority)
    ) return null;
    return { session };
}

export async function hasExactCurrentPublisherAuthorityInTx(
    tx: Tx,
    authority: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority,
    actorUserId: string,
    sessionId: string,
    expectedRuntimeActivityRevision?: number,
    options?: PublisherAuthorityReadOptions,
): Promise<boolean> {
    return (await readExactCurrentPublisherSessionInTx(tx, authority, actorUserId,
        sessionId, expectedRuntimeActivityRevision, options)) !== null;
}

/**
 * Takes the Session row's publisher-replacement lock without changing any
 * user-visible Session timestamp: the audience cursor locks hold the row on
 * PostgreSQL/MySQL; on SQLite a guarded no-op update takes the writer lock. The updatedAt equality is part of the CAS so
 * the preserved value cannot overwrite a concurrent semantic update.
 * Metadata commits use the stable registration generation; exact-heartbeat
 * callers (including historical takeover) retain their timestamp precondition.
 */
type CurrentSessionPublisherCommitAuthority =
    | HomeSessionPublisherAuthority
    | (CurrentSessionPublisherAuthority & Readonly<{ publisherGeneration?: bigint }>)
    | (Omit<CurrentSessionPublisherAuthority, "committedFence"> & Readonly<{ publisherGeneration: bigint }>);

export async function fenceExactCurrentPublisherAuthorityInTx(
    tx: Tx,
    authority: CurrentSessionPublisherCommitAuthority,
    actorUserId: string,
    sessionId: string,
    options?: PublisherAuthorityReadOptions,
): Promise<boolean> {
    if (authority.accountId !== actorUserId || authority.sessionId !== sessionId) return false;
    await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
    if ("kind" in authority) {
        if (!options?.admittedWork) return false;
    } else if (!options?.admittedWork && !await hasCurrentSessionScopedMachineAccessInTx({ tx, ...authority })) return false;
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
            accountId: true,
            encryptionMode: true,
            runtimeMachineTarget: true,
            active: true,
            archivedAt: true,
            lastActiveAt: true,
            updatedAt: true,
            publisherGeneration: true,
            publisherGenerationLastActiveAt: true,
        },
    });
    if (
        !session
        || session.accountId !== actorUserId
        || session.active !== true
        || session.archivedAt !== null
        || ("committedFence" in authority
            && session.lastActiveAt.getTime() !== authority.committedFence.getTime())
        || (authority.publisherGeneration !== undefined
            && (session.publisherGeneration !== authority.publisherGeneration
                || session.publisherGenerationLastActiveAt?.getTime() !== session.lastActiveAt.getTime()))
    ) {
        return false;
    }
    if (!matchesPublisherPlacement({ id: sessionId, ...session }, authority)) return false;
    // The cursor locks above already hold this Session row where the dialect has row
    // locks, so the read is the fence. On SQLite, a write inTx() already opens with
    // BEGIN IMMEDIATE and owns the single-writer lock without a no-op UPDATE.
    const txContext = getTransactionContext(tx, { optional: true });
    if (sessionAccountCursorLocksHoldSessionRows() || (txContext && !txContext.readOnly)) return true;
    const fenced = await tx.session.updateMany({
        where: {
            id: sessionId,
            active: true,
            archivedAt: null,
            lastActiveAt: session.lastActiveAt,
            updatedAt: session.updatedAt,
            ...(authority.publisherGeneration === undefined ? {} : {
                publisherGeneration: authority.publisherGeneration,
                publisherGenerationLastActiveAt: session.lastActiveAt,
            }),
        },
        data: {
            lastActiveAt: session.lastActiveAt,
            updatedAt: session.updatedAt,
        },
    });
    return fenced.count === 1;
}
