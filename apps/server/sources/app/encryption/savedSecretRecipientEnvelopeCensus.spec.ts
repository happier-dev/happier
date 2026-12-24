import { describe, expect, it } from "vitest";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import tweetnacl from "tweetnacl";

import {
    projectSavedSecretRecipientEnvelopeCensusRecipientsV1,
    resolveSavedSecretAudienceAccountIdsInTx,
    readRequiredResourceRecipientEnvelopeRejectionV1,
    readTargetOwnerRecipientEnvelopeRejectionV1,
    type ResourceRecipientAccountRow,
    type ResourceRecipientEnvelopeRow,
} from "./savedSecretRecipientEnvelopeCensus";

/** An Account as the audience owner reads it after attaching its current signed recipient. */
async function recipient(id: string) {
    const recoverySecret = tweetnacl.randomBytes(32);
    const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
    const content = tweetnacl.box.keyPair();
    const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        accountId: id, homeId: "srv_census_home", recoverySecret, randomBytes: tweetnacl.randomBytes,
    });
    return {
        id,
        name: id,
        firstName: null,
        lastName: null,
        username: null,
        avatar: null,
        publicKey: Buffer.from(signing.publicKey).toString("hex"),
        encryptionMode: "e2ee",
        contentPublicKey: new Uint8Array(content.publicKey),
        contentPublicKeySig: signAccountContentKeyBindingV1({
            accountSigningSecretKey: signing.secretKey,
            contentPublicKey: content.publicKey,
        }),
        currentRecipient: {
            recipientEd25519Pk: Buffer.from(signing.publicKey).toString("base64url"),
            signedXWingRecipient: enrollment,
            recipient: projectVerifiedOtherResourceRecipientV1(enrollment.binding),
        },
    } satisfies ResourceRecipientAccountRow;
}

async function envelopeFor({ currentRecipient }: Awaited<ReturnType<typeof recipient>>): Promise<ResourceRecipientEnvelopeRow> {
    const sealed = await sealAccountRecipientDataKey({
        recipient: { kind: "other", recipient: currentRecipient.recipient },
        purpose: "saved-secret",
        dataKey: tweetnacl.randomBytes(32),
        randomBytes: tweetnacl.randomBytes,
    });
    return {
        accountId: currentRecipient.recipient.recipientAccountId,
        encryptedDataKey: new Uint8Array(Buffer.from(sealed.encryptedDataKey, "base64")),
        recipientContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint,
    };
}

describe("Saved Secret recipient envelope census", () => {
    it("supports a Team-only automated writer without inventing an author Account recipient", async () => {
        const tx = {
            teamMembership: {
                findMany: async () => [{ teamId: "team-1", accountId: "team-member", role: "member" }],
            },
            teamGroupMembership: {
                findMany: async () => [],
            },
        };

        await expect(resolveSavedSecretAudienceAccountIdsInTx(tx as never, {
            ownerAccountId: undefined,
            accountIds: [],
            teamIds: ["team-1"],
            groupIds: [],
        })).resolves.toEqual(["team-member"]);
    });

    it("projects readiness and refuses a partial or stale required Team recipient set", async () => {
        const owner = await recipient("owner");
        const member = await recipient("member");
        const ownerEnvelope = await envelopeFor(owner);
        const memberEnvelope = await envelopeFor(member);
        const recipientsById = new Map([
            [owner.id, owner],
            [member.id, member],
        ]);

        expect(projectSavedSecretRecipientEnvelopeCensusRecipientsV1({
            accounts: [owner, member],
            envelopes: [ownerEnvelope, memberEnvelope],
            supporterEnabled: false,
        }).map(({ account, readiness, envelopeStatus }) => ({
            accountId: account.accountId,
            readiness: readiness.status,
            envelopeStatus,
        }))).toEqual([
            { accountId: "owner", readiness: "available", envelopeStatus: "prepared" },
            { accountId: "member", readiness: "available", envelopeStatus: "prepared" },
        ]);

        expect(readRequiredResourceRecipientEnvelopeRejectionV1({
            expectedRecipientAccountIds: [owner.id, member.id],
            envelopes: [ownerEnvelope],
            recipientsById,
        })).toBe("recipient_set_mismatch");

        expect(readRequiredResourceRecipientEnvelopeRejectionV1({
            expectedRecipientAccountIds: [owner.id, member.id],
            envelopes: [ownerEnvelope, {
                ...memberEnvelope,
                recipientContentPublicKeyFingerprint: "content-public-key-sha256:stale",
            }],
            recipientsById,
        })).toBe("fingerprint_mismatch");
    });

    it("refuses a transition target envelope unless it is exactly the verified owner envelope", async () => {
        const owner = await recipient("owner");
        const other = await recipient("other");
        const ownerEnvelope = await envelopeFor(owner);
        const otherEnvelope = await envelopeFor(other);

        expect(readTargetOwnerRecipientEnvelopeRejectionV1({
            ownerAccountId: owner.id,
            ownerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            targetRecipient: owner.currentRecipient.recipient,
            envelopes: [ownerEnvelope],
        })).toBeNull();
        expect(readTargetOwnerRecipientEnvelopeRejectionV1({
            ownerAccountId: owner.id,
            ownerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            targetRecipient: owner.currentRecipient.recipient,
            envelopes: [ownerEnvelope, otherEnvelope],
        })).toBe("recipient_set_mismatch");
        expect(readTargetOwnerRecipientEnvelopeRejectionV1({
            ownerAccountId: owner.id,
            ownerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            targetRecipient: owner.currentRecipient.recipient,
            envelopes: [{ ...otherEnvelope, recipientContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint }],
        })).toBe("owner_recipient_mismatch");
        expect(readTargetOwnerRecipientEnvelopeRejectionV1({
            ownerAccountId: owner.id,
            ownerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            targetRecipient: owner.currentRecipient.recipient,
            envelopes: [{ ...ownerEnvelope, recipientContentPublicKeyFingerprint: "content-public-key-sha256:stale" }],
        })).toBe("fingerprint_mismatch");
        expect(readTargetOwnerRecipientEnvelopeRejectionV1({
            ownerAccountId: owner.id,
            ownerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            targetRecipient: owner.currentRecipient.recipient,
            envelopes: [{ ...ownerEnvelope, encryptedDataKey: new Uint8Array([1, 2, 3]) }],
        })).toBe("malformed_envelope");
    });
});
