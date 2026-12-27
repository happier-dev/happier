import {
    ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1,
    ACCOUNT_AVATAR_MAX_SOURCE_PIXELS_V1,
    ACCOUNT_AVATAR_PUBLISHED_EDGE_V1,
    decodeAccountAvatarSourceV1,
    type AccountAvatarSourceV1,
    type AccountAvatarUpdateErrorV1,
    type AccountAvatarUpdateResponseV1,
} from "@happier-dev/protocol/account/profile";

import { acquireAccountChangePublicationLocksInTx, enqueueAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { buildUpdateAccountUpdate, eventRouter } from "@/app/events/eventRouter";
import {
    deletePublicFile,
    projectPublicImageRef,
    writePublicFile,
    type ImageRef,
} from "@/storage/blob/files";
import { tryProcessImage } from "@/storage/blob/processImage";
import { db } from "@/storage/db";
import { afterTx, inTx, transactionResult, type Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { randomKey } from "@/utils/keys/randomKey";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { log } from "@/utils/logging/log";

export type AccountAvatarError = AccountAvatarUpdateErrorV1["error"];

export type AccountAvatarMutationResult =
    | Readonly<{ ok: true; response: AccountAvatarUpdateResponseV1 }>
    | Readonly<{ ok: false; error: AccountAvatarError }>;

/**
 * A provider may prepare remote avatar bytes before its identity transaction,
 * but only this owner decides whether they become an Account avatar.
 */
export type PreparedAccountAvatarBootstrap = Readonly<{
    persistIfMissingInTx: (tx: Tx) => Promise<void>;
    discardUncommitted: () => Promise<void>;
}>;

/**
 * The Account-qualified public avatar prefix. The path is always derived here
 * from the authenticated Account ID, never accepted from a caller.
 */
export function accountAvatarObjectPrefix(accountId: string): string {
    return `public/users/${accountId}/avatars/`;
}

export function isAccountAvatarObjectPath(accountId: string, path: string): boolean {
    return path.startsWith(accountAvatarObjectPrefix(accountId));
}

function readStoredAvatarPath(avatar: unknown): string | null {
    if (!avatar || typeof avatar !== "object" || Array.isArray(avatar)) return null;
    const path = (avatar as { path?: unknown }).path;
    return typeof path === "string" && path.length > 0 ? path : null;
}

async function deleteOwnedAvatarObject(accountId: string, path: string): Promise<void> {
    if (!isAccountAvatarObjectPath(accountId, path)) return;
    try {
        await deletePublicFile(path);
    } catch {
        log({ module: "account-avatar", level: "warn" }, "Could not delete the owned avatar file");
    }
}

function processAccountAvatar(bytes: Buffer, expectedSourceMimeType?: AccountAvatarSourceV1["mimeType"]) {
    return tryProcessImage(bytes, {
        fit: "cover",
        maxEdge: ACCOUNT_AVATAR_PUBLISHED_EDGE_V1,
        maxInputPixels: ACCOUNT_AVATAR_MAX_SOURCE_PIXELS_V1,
        allowedSourceMimeTypes: ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1,
        ...(expectedSourceMimeType ? { expectedSourceMimeType } : {}),
    });
}

/**
 * Checks whether an identity provider may prepare an initial avatar. A missing
 * Account is the fresh-account admission path; the transaction rechecks this
 * decision before persisting its bytes.
 */
export async function canBootstrapAccountAvatar(accountId: string): Promise<boolean> {
    const account = await db.account.findUnique({
        where: { id: accountId },
        select: { avatar: true },
    });
    return account === null || account.avatar === null;
}

/**
 * Re-encodes provider bytes into the Account-owned avatar namespace. The
 * caller only composes this prepared result into its identity transaction;
 * this owner keeps the no-overwrite decision and blob lifecycle.
 */
export async function prepareAccountAvatarBootstrap(input: Readonly<{
    accountId: string;
    bytes: Buffer;
}>): Promise<PreparedAccountAvatarBootstrap | null> {
    const processed = await processAccountAvatar(input.bytes);
    if (!processed.ok) return null;

    const path = `${accountAvatarObjectPrefix(input.accountId)}${randomKey("avatar")}.${processed.image.extension}`;
    try {
        await writePublicFile(path, processed.image.bytes);
    } catch (error) {
        await deleteOwnedAvatarObject(input.accountId, path);
        throw error;
    }
    const avatar: ImageRef = {
        path,
        width: processed.image.width,
        height: processed.image.height,
        thumbhash: processed.image.thumbhash,
    };

    let mayHavePersisted = false;
    let committed = false;
    return {
        persistIfMissingInTx: async (tx) => {
            const current = await tx.account.findUniqueOrThrow({
                where: { id: input.accountId },
                select: { avatar: true },
            });
            if (current.avatar !== null) return;
            await tx.uploadedFile.create({
                data: {
                    accountId: input.accountId,
                    path,
                    width: processed.image.width,
                    height: processed.image.height,
                    thumbhash: processed.image.thumbhash,
                    storedSizeBytes: BigInt(processed.image.bytes.byteLength),
                },
                select: { id: true },
            });
            await tx.account.update({
                where: { id: input.accountId },
                data: { avatar },
                select: { id: true },
            });
            mayHavePersisted = true;
            afterTx(tx, () => { committed = true; });
        },
        discardUncommitted: async () => {
            if (committed) return;
            if (mayHavePersisted) {
                // A failed commit acknowledgment can leave a committed inventory row.
                try {
                    const owned = await db.uploadedFile.findUnique({
                        where: { accountId_path: { accountId: input.accountId, path } },
                        select: { id: true },
                    });
                    if (owned) return;
                } catch {
                    log({ module: "account-avatar", level: "warn" }, "Could not verify the prepared avatar inventory");
                    return;
                }
            }
            await deleteOwnedAvatarObject(input.accountId, path);
        },
    };
}

/**
 * Validates, re-encodes, and publishes a new Account avatar under the
 * authenticated Account's prefix, displacing any prior owned avatar blob and
 * `UploadedFile` row.
 */
export async function setAccountAvatar(input: Readonly<{
    accountId: string;
    image: AccountAvatarSourceV1;
}>): Promise<AccountAvatarMutationResult> {
    const decoded = decodeAccountAvatarSourceV1(input.image);
    if (decoded.status !== "ok") {
        return {
            ok: false,
            error: decoded.reason === "too_large" ? "avatar-too-large" : "invalid-avatar",
        };
    }

    const processed = await processAccountAvatar(Buffer.from(decoded.bytes), decoded.mimeType);
    if (!processed.ok) {
        if (processed.reason === "unsupported_format" || processed.reason === "source_mime_mismatch") {
            return { ok: false, error: "unsupported-avatar-format" };
        }
        if (processed.reason === "too_many_pixels") {
            return { ok: false, error: "avatar-too-large" };
        }
        return { ok: false, error: "invalid-avatar" };
    }

    const path = `${accountAvatarObjectPrefix(input.accountId)}${randomKey("avatar")}.${processed.image.extension}`;
    try {
        await writePublicFile(path, processed.image.bytes);
    } catch (error) {
        if (error instanceof Error && error.name === "PublicStorageUnavailableError") {
            return { ok: false, error: "avatar-storage-unavailable" };
        }
        throw error;
    }

    const nextAvatar: ImageRef = {
        path,
        width: processed.image.width,
        height: processed.image.height,
        thumbhash: processed.image.thumbhash,
    };

    let displacedPath: string | null = null;
    try {
        await inTx(async (tx) => {
            await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
            enqueueAccountChangePublication(tx, [input.accountId], async (publicationTx) => {
                const current = await publicationTx.account.findUniqueOrThrow({
                    where: { id: input.accountId },
                    select: { avatar: true },
                });
                const previousPath = readStoredAvatarPath(current.avatar);
                if (previousPath && previousPath !== path && isAccountAvatarObjectPath(input.accountId, previousPath)) {
                    displacedPath = previousPath;
                    await publicationTx.uploadedFile.deleteMany({
                        where: { accountId: input.accountId, path: previousPath },
                    });
                }
                await publicationTx.uploadedFile.create({
                    data: {
                        accountId: input.accountId,
                        path,
                        width: processed.image.width,
                        height: processed.image.height,
                        thumbhash: processed.image.thumbhash,
                        storedSizeBytes: BigInt(processed.image.bytes.byteLength),
                    },
                    select: { id: true },
                });
                await publicationTx.account.update({
                    where: { id: input.accountId },
                    data: { avatar: nextAvatar },
                    select: { id: true },
                });
                const cursor = await markAccountChanged(publicationTx, {
                    accountId: input.accountId,
                    kind: "account",
                    entityId: "self",
                    hint: { avatar: true },
                });
                afterTx(publicationTx, () => eventRouter.emitUpdate({
                    userId: input.accountId,
                    payload: buildUpdateAccountUpdate(
                        input.accountId,
                        { avatar: nextAvatar },
                        cursor.resolveCursor(),
                        randomKeyNaked(12),
                    ),
                    recipientFilter: { type: "user-scoped-only" },
                }));
            });
            return transactionResult(() => undefined);
        });
    } catch (error) {
        await deleteOwnedAvatarObject(input.accountId, path);
        throw error;
    }

    if (displacedPath !== null && displacedPath !== path) {
        await deleteOwnedAvatarObject(input.accountId, displacedPath);
    }

    return {
        ok: true,
        response: {
            avatar: projectPublicImageRef(nextAvatar),
            timestamp: Date.now(),
        },
    };
}

/**
 * Removes the authenticated Account's avatar idempotently, deleting any
 * Account-owned displaced avatar blob and `UploadedFile` row.
 */
export async function removeAccountAvatar(input: Readonly<{
    accountId: string;
}>): Promise<Extract<AccountAvatarMutationResult, { ok: true }>> {
    let displacedPath: string | null = null;

    await inTx(async (tx) => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        enqueueAccountChangePublication(tx, [input.accountId], async (publicationTx) => {
            const current = await publicationTx.account.findUniqueOrThrow({
                where: { id: input.accountId },
                select: { avatar: true },
            });
            if (current.avatar === null) return;
            const previousPath = readStoredAvatarPath(current.avatar);
            if (previousPath && isAccountAvatarObjectPath(input.accountId, previousPath)) {
                displacedPath = previousPath;
                await publicationTx.uploadedFile.deleteMany({
                    where: { accountId: input.accountId, path: previousPath },
                });
            }
            await publicationTx.account.update({
                where: { id: input.accountId },
                data: { avatar: getActivePrismaRuntime().DbNull },
                select: { id: true },
            });
            const cursor = await markAccountChanged(publicationTx, {
                accountId: input.accountId,
                kind: "account",
                entityId: "self",
                hint: { avatar: true },
            });
            afterTx(publicationTx, () => eventRouter.emitUpdate({
                userId: input.accountId,
                payload: buildUpdateAccountUpdate(
                    input.accountId,
                    { avatar: null },
                    cursor.resolveCursor(),
                    randomKeyNaked(12),
                ),
                recipientFilter: { type: "user-scoped-only" },
            }));
        });
        return transactionResult(() => undefined);
    });

    if (displacedPath !== null) {
        await deleteOwnedAvatarObject(input.accountId, displacedPath);
    }

    return {
        ok: true,
        response: {
            avatar: null,
            timestamp: Date.now(),
        },
    };
}
