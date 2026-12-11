import tweetnacl from "tweetnacl";

import { SavedSecretResourceEnvelopeCensusRecipientV1Schema } from "@happier-dev/protocol/account/settings/savedSecretCatalogV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

export const SAVED_SECRET_FIXTURE_DATA_KEY = new Uint8Array(32).fill(7);

export async function createSavedSecretWriteRecipient(seed: number, existingAccountId?: string) {
    const rotated = await createRotatedE2eeAccount({ seed, existingAccountId });
    const classical = rotated?.retiredContent ?? tweetnacl.box.keyPair();
    const accountId = rotated?.accountId ?? await createClassicalAccount(classical.publicKey, existingAccountId);
    const current = rotated
        ? await inTx(async tx => (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId))
        : undefined;
    if (rotated && !current) throw new Error("Fixture Account has no verified current recipient");
    const classicalFingerprint = computeContentPublicKeyFingerprint(classical.publicKey);
    const recipient = current
        ? { kind: "other" as const, recipient: current.recipient }
        : { kind: "legacy" as const, recipientAccountId: accountId, contentPublicKey: classical.publicKey, contentPublicKeyFingerprint: classicalFingerprint };
    return {
        id: accountId,
        rotated,
        classical,
        presetCensus: SavedSecretResourceEnvelopeCensusRecipientV1Schema.parse({
            account: { kind: "account", accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
            readiness: {
                status: "available",
                contentPublicKey: Buffer.from(classical.publicKey).toString("base64"),
                contentPublicKeyFingerprint: classicalFingerprint,
            },
            ...(current && { signedXWingRecipient: current.signedXWingRecipient, recipientEd25519Pk: current.recipientEd25519Pk }),
            envelopeStatus: "missing",
        }),
        homeId: current?.signedXWingRecipient.binding.homeId ?? null,
        async seal(dataKey: Uint8Array = SAVED_SECRET_FIXTURE_DATA_KEY) {
            const sealed = await sealAccountRecipientDataKey({
                recipient, purpose: "saved-secret", dataKey, randomBytes: tweetnacl.randomBytes,
            });
            return {
                recipientAccountId: accountId,
                encryptedDataKey: Buffer.from(sealed.encryptedDataKey, "base64"),
                recipientContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint,
            };
        },
    };
}

async function createClassicalAccount(contentPublicKey: Uint8Array, existingAccountId: string | undefined) {
    const data = { encryptionMode: "e2ee", ...createSignedAccountContentBinding(contentPublicKey) };
    const account = existingAccountId
        ? await db.account.update({ where: { id: existingAccountId }, data, select: { id: true } })
        : await db.account.create({ data, select: { id: true } });
    return account.id;
}
