import { HOME_READABLE_ITEM_RECIPIENTS_V1 } from "@happier-dev/protocol/teams/itemShareRecordV1";
import {
    PrivateLabelStoredV1Schema,
    sealPrivateLabelV1,
    serializePrivateLabelStoredV1,
    type PrivateLabelBindingV1,
    type PrivateLabelStoredV1,
} from "@happier-dev/protocol/crypto/privateLabelV1";
import {
    sealSavedSecretResourceRecipientEnvelopesV1,
} from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { prepareLegacySavedSecretResourceRecipientEnvelopesFixtureV1 } from "@happier-dev/protocol/testing/savedSecretResourceRecipientEnvelopeFixture";
import tweetnacl from "tweetnacl";

import {
    readPrivateLabelRecipientEnvelopeCensusInTx,
    readSavedSecretAudienceRecipientEnvelopeCensusInTx,
} from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";

/** A protocol-shaped plain label for fixtures whose owner Account is explicitly plain. */
export function plainPrivateLabel(value: string): PrivateLabelStoredV1 {
    return PrivateLabelStoredV1Schema.parse({
        content: { t: "plain", v: value },
        recipients: [],
    });
}

/** Serialized Plain label for direct database fixtures. */
export function storedPlainPrivateLabel(value: string): string {
    return serializePrivateLabelStoredV1(plainPrivateLabel(value));
}

/**
 * Existing token fixtures that predate private labels use bare Accounts without
 * client content keys. Make that fixture state explicitly plain before using a
 * typed plain label; a keyed E2EE Account must instead exercise the real seal
 * path.
 */
export async function preparePlainAccountApiTokenLabel(accountId: string, value: string): Promise<PrivateLabelStoredV1> {
    const account = await db.account.findUniqueOrThrow({
        where: { id: accountId },
        select: { encryptionMode: true, contentPublicKey: true },
    });
    if (account.encryptionMode === "e2ee" && account.contentPublicKey !== null) {
        throw new Error("A keyed E2EE Account fixture must seal its API-token label");
    }
    if (account.encryptionMode !== "plain") {
        await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
    }
    return plainPrivateLabel(value);
}

/** Builds historical Account labels with the classical recipient envelope. */
export async function prepareE2eePrivateLabelForAccount(
    accountId: string,
    binding: PrivateLabelBindingV1,
    value: string,
    audience: Pick<Parameters<typeof readSavedSecretAudienceRecipientEnvelopeCensusInTx>[1], "accountIds" | "teamIds" | "groupIds"> = {},
): Promise<PrivateLabelStoredV1> {
    const { recipients } = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
        ownerAccountId: accountId,
        ...audience,
    }, "classical"), { readOnly: true });
    return sealE2eeFixtureLabel(binding, value, async dataKey => prepareLegacySavedSecretResourceRecipientEnvelopesFixtureV1({
        recipients,
        resourceDataKey: dataKey,
        randomBytes: tweetnacl.randomBytes,
    }));
}

/** Builds a label accepted by current Home write admission for an enrolled Account. */
export async function prepareCurrentE2eePrivateLabelForAccount(
    accountId: string,
    binding: PrivateLabelBindingV1,
    value: string,
    audience: Pick<Parameters<typeof readPrivateLabelRecipientEnvelopeCensusInTx>[1], "accountIds" | "teamIds" | "groupIds"> = {},
): Promise<PrivateLabelStoredV1> {
    const { recipients, homeId } = await inTx(async tx => ({
        recipients: await readPrivateLabelRecipientEnvelopeCensusInTx(tx, { ownerAccountId: accountId, ...audience, purpose: "seal" }),
        homeId: await readCurrentServerIdentityId(process.env, tx),
    }), { readOnly: true });
    return sealE2eeFixtureLabel(binding, value, dataKey => sealSavedSecretResourceRecipientEnvelopesV1({
        recipients,
        resourceDataKey: dataKey,
        purpose: "private-label",
        homeId,
        actor: null,
        admits: HOME_READABLE_ITEM_RECIPIENTS_V1,
        freshKey: true,
        randomBytes: tweetnacl.randomBytes,
    }));
}

/** Seals for exactly the recipients the Home's census route answered, as an App does. */
export async function sealE2eePrivateLabelForCensus(
    recipients: Parameters<typeof sealSavedSecretResourceRecipientEnvelopesV1>[0]["recipients"],
    binding: PrivateLabelBindingV1,
    value: string,
): Promise<PrivateLabelStoredV1> {
    const homeId = await inTx(tx => readCurrentServerIdentityId(process.env, tx), { readOnly: true });
    return sealE2eeFixtureLabel(binding, value, dataKey => sealSavedSecretResourceRecipientEnvelopesV1({
        recipients, resourceDataKey: dataKey, purpose: "private-label", homeId, actor: null,
        admits: HOME_READABLE_ITEM_RECIPIENTS_V1, freshKey: true, randomBytes: tweetnacl.randomBytes,
    }));
}

async function sealE2eeFixtureLabel(
    binding: PrivateLabelBindingV1,
    value: string,
    sealRecipients: (dataKey: Uint8Array) => ReturnType<typeof sealSavedSecretResourceRecipientEnvelopesV1>,
): Promise<PrivateLabelStoredV1> {
    const dataKey = tweetnacl.randomBytes(32);
    try {
        const prepared = await sealRecipients(dataKey);
        return sealPrivateLabelV1({
            mode: "e2ee",
            binding,
            value,
            dataKey,
            recipients: prepared.map(recipient => ({
                accountId: recipient.recipientAccountId,
                envelope: {
                    encryptedDataKey: recipient.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                },
            })),
            randomBytes: tweetnacl.randomBytes,
        });
    } finally {
        dataKey.fill(0);
    }
}

export function prepareE2eeAccountApiTokenLabel(
    accountId: string,
    tokenId: string,
    value: string,
): Promise<PrivateLabelStoredV1> {
    return prepareE2eePrivateLabelForAccount(accountId, {
        entity: "account_api_token",
        field: "label",
        id: tokenId,
    }, value);
}

export function prepareCurrentE2eeAccountApiTokenLabel(
    accountId: string,
    tokenId: string,
    value: string,
): Promise<PrivateLabelStoredV1> {
    return prepareCurrentE2eePrivateLabelForAccount(accountId, {
        entity: "account_api_token",
        field: "label",
        id: tokenId,
    }, value);
}
