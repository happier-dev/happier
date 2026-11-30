import { randomBytes, randomUUID } from "node:crypto";

import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    sealEncryptedDataKeyEnvelopeV1,
    sealSessionDataKeyBundleV0,
} from "@happier-dev/protocol";
import {
    ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
    AccountNoticeArtifactBodyV1Schema,
    AccountNoticeArtifactHeaderV1Schema,
    AccountNoticePushDataV1Schema,
} from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { ArtifactBodyEnvelopeV1Schema } from "@happier-dev/protocol/artifacts/artifactBinaryV1";
import { deriveArtifactStoredKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { PUSH_NOTIFICATION_CATEGORY_IDS } from "@happier-dev/protocol/push/pushNotificationActions";

import { sendAccountExpoPushMessages } from "@/app/activity/accountPushTransport";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";

const source = { kind: "host", topic: "account_sign_in" } as const;
const title = "New sign-in to your Happier account";
const logModule = "account-sign-in-notice";

async function writeAccountSignInNotice(accountId: string, signInId: string): Promise<string | null> {
    const account = await db.account.findUnique({
        where: { id: accountId },
        select: { encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!account) return null;
    const encryption = deriveAccountEncryptionCurrentnessFromRow(account);
    if (encryption.status !== "ready") {
        log({ module: logModule, level: "warn", reason: encryption.reason }, "Sign-in Inbox notice skipped");
        return null;
    }
    const artifactId = randomUUID();
    const body = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source, type: "update", resolved: false, signInId });
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...body, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title, status: "open" });
    const kind = deriveArtifactStoredKindV1(header);
    const bodyEnvelope = ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(body) });
    const plain = encryption.currentness.encryptionMode === "plain";
    const recipient = encryption.currentness.contentPublicKey;
    if (!plain && !recipient) return null;
    const key = plain ? null : new Uint8Array(randomBytes(32));
    try {
        const result = await createArtifact({
            actorUserId: accountId,
            artifactId,
            kind,
            header: key ? await sealSessionDataKeyBundleV0(header, key) : Buffer.from(encodePlainArtifactStoredContent(header), "base64"),
            body: key ? await sealSessionDataKeyBundleV0(bodyEnvelope, key) : Buffer.from(encodePlainArtifactStoredContent(bodyEnvelope), "base64"),
            dataEncryptionKey: key && recipient
                ? sealEncryptedDataKeyEnvelopeV1({ dataKey: key, recipientPublicKey: recipient, randomBytes: length => new Uint8Array(randomBytes(length)) })
                : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
        });
        if (result.ok) return artifactId;
        log({ module: logModule, level: "warn", reason: result.error,
            ...(result.error === "quota_exceeded" ? { budget: result.budget } : {}) }, "Sign-in Inbox notice skipped");
        return null;
    } finally {
        key?.fill(0);
    }
}

/** Commit sign-in first. An Artifact refusal or delivery failure cannot interfere with authentication. */
export async function publishAccountSignInNotice(accountId: string, signInId: string): Promise<void> {
    let artifactId: string | null = null;
    try {
        artifactId = await writeAccountSignInNotice(accountId, signInId);
    } catch {
        log({ module: logModule, level: "warn", reason: "notice_write_failed" }, "Sign-in Inbox notice skipped");
    }
    const phones = await db.accountPushToken.findMany({
        where: { accountId },
        select: { token: true, clientServerUrl: true },
    });
    if (phones.length === 0) return;
    const serverId = artifactId ? await getOrCreateServerIdentityId() : null;
    await sendAccountExpoPushMessages(phones.map(phone => ({
        accountId,
        token: phone.token,
        message: {
            to: phone.token,
            title,
            ...(artifactId && serverId ? {
                categoryId: PUSH_NOTIFICATION_CATEGORY_IDS.accountSignInNoticeV1,
                data: AccountNoticePushDataV1Schema.parse({
                    v: 1, topic: "account_notice", accountId, artifactId, source, serverId,
                    ...(phone.clientServerUrl ? { serverUrl: phone.clientServerUrl } : {}),
                }),
            } : {}),
        },
    })), logModule);
}
