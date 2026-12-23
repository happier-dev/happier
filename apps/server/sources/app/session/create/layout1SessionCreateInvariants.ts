import {
    deriveAccountEncryptionCurrentnessFromRow,
    type AccountEncryptionCurrentnessResult,
} from "@/app/encryption/accountContentKeyAdmission";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import type { Tx } from "@/storage/inTx";
import type { Prisma } from "@prisma/client";
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';

import {
    resolveEffectiveLayout1SessionEncryptionMode,
    validateLayout1SessionStoredContentForMode,
    type Layout1SessionCreateRejection,
    type PreparedLayout1SessionCreate,
} from "./prepareLayout1SessionCreate";

const ACCOUNT_ENCRYPTION_CURRENTNESS_SELECTION = {
    id: true,
    status: true,
    publicKey: true,
    encryptionMode: true,
    contentPublicKey: true,
    contentPublicKeySig: true,
    accountScopedWriteV2At: true,
    pqRecoveryRotationProofV1: true,
} as const;

export type SessionCreatorOwnerAccountRow = Prisma.AccountGetPayload<{
    select: typeof ACCOUNT_ENCRYPTION_CURRENTNESS_SELECTION;
}>;

export type SessionCreatorCurrentnessResult =
    | (Extract<AccountEncryptionCurrentnessResult, { status: "ready" }> & Readonly<{ ownerAccount: SessionCreatorOwnerAccountRow }>)
    | Exclude<AccountEncryptionCurrentnessResult, { status: "ready" }>
    | Readonly<{ status: "inactive" }>;

export type Layout1SessionCreateInvariants =
    | Readonly<{
        ok: true;
        accountEncryptionMode: "e2ee" | "plain";
        effectiveEncryptionMode: "e2ee" | "plain";
        ownerAccount: SessionCreatorOwnerAccountRow;
    }>
    | Readonly<{ ok: false; rejection: Layout1SessionCreateRejection }>;

/**
 * Reads the Account row every Session creation path admits against.
 *
 * Callers pass `db` for the request-time read and the transaction client for the
 * authoritative read taken behind the owner-metadata fence.
 */
export async function readSessionCreatorCurrentness(
    client: Tx,
    accountId: string,
): Promise<SessionCreatorCurrentnessResult | null> {
    const account = await client.account.findUnique({
        where: { id: accountId },
        select: ACCOUNT_ENCRYPTION_CURRENTNESS_SELECTION,
    });
    if (!account) return null;
    if (!isActiveHomeAccountStatus(account.status)) return { status: "inactive" };
    const derived = deriveAccountEncryptionCurrentnessFromRow(account);
    return derived.status === "ready" ? { ...derived, ownerAccount: account } : derived;
}

/**
 * Establishes the durable Layout-1 creation invariants inside the transaction:
 * the Account owner-metadata fence, an active Account with current content-key
 * material, the persisted Account mode as the sole mode authority, and strict
 * stored content for the resolved Session mode.
 */
export async function ensureLayout1SessionCreateInvariantsInTx(
    tx: Tx,
    prepared: PreparedLayout1SessionCreate,
): Promise<Layout1SessionCreateInvariants> {
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, prepared.accountId, "content");
    const currentness = await readSessionCreatorCurrentness(tx, prepared.accountId);
    if (currentness?.status === "inactive") {
        return { ok: false, rejection: { reason: "account-disabled" } };
    }
    if (prepared.hostedCloudHomeId !== undefined && currentness?.status === "inconsistent") {
        return { ok: false, rejection: { reason: "encryption_material_unavailable" } };
    }
    if (currentness === null || currentness.status !== "ready") {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }

    const accountEncryptionMode = currentness.currentness.encryptionMode;
    const effectiveEncryptionMode = resolveEffectiveLayout1SessionEncryptionMode({
        storagePolicy: prepared.storagePolicy,
        defaultAccountMode: prepared.defaultAccountMode,
        requestedEncryptionMode: prepared.requestedEncryptionMode,
        accountEncryptionMode,
    });

    if (prepared.hostedCloudHomeId !== undefined) {
        if (effectiveEncryptionMode !== "plain") {
            return { ok: false, rejection: { reason: "encryption_material_unavailable" } };
        }
        if (prepared.restrictedSpawnBirth || prepared.requestedStorageState === "machine_only") {
            return { ok: false, rejection: { reason: "invalid-params" } };
        }
    }

    if (!validateLayout1SessionStoredContentForMode({
        accountEncryptionMode,
        recordAssociationKey: prepared.recordAssociationKey,
        effectiveEncryptionMode,
        hostedCloudHomeId: prepared.hostedCloudHomeId,
        ownerMetadata: prepared.ownerMetadata,
        metadata: prepared.metadata,
        agentState: prepared.agentState,
    })) {
        return { ok: false, rejection: { reason: "invalid-params" } };
    }

    return { ok: true, accountEncryptionMode, effectiveEncryptionMode, ownerAccount: currentness.ownerAccount };
}
