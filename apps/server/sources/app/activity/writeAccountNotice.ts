import { randomBytes, randomUUID } from 'node:crypto';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    sealEncryptedDataKeyEnvelopeV1,
    sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import {
    ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
    AccountNoticeArtifactBodyV1Schema,
    AccountNoticeArtifactHeaderV1Schema,
} from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';

/** Seal server-originated Inbox items to the recipient through the ordinary Artifact writer. */
export async function writeAccountNotice(input: Readonly<{
    accountId: string; title: string; body: ReturnType<typeof AccountNoticeArtifactBodyV1Schema.parse>; logModule: string;
}>): Promise<string | null> {
    const { accountId, title, body, logModule } = input;
    const account = await db.account.findUnique({
        where: { id: accountId },
        select: { encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!account) return null;
    const encryption = deriveAccountEncryptionCurrentnessFromRow(account);
    if (encryption.status !== 'ready') {
        log({ module: logModule, level: 'warn', reason: encryption.reason }, 'Inbox notice skipped');
        return null;
    }

    const artifactId = randomUUID();
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...body, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title, status: 'open' });
    const kind = deriveArtifactStoredKindV1(header);
    const bodyEnvelope = ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(body) });
    const plain = encryption.currentness.encryptionMode === 'plain';
    const recipient = encryption.currentness.contentPublicKey;
    if (!plain && !recipient) return null;
    const key = plain ? null : new Uint8Array(randomBytes(32));
    try {
        const result = await createArtifact({
            actorUserId: accountId,
            artifactId,
            kind,
            header: key ? await sealSessionDataKeyBundleV0(header, key) : Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
            body: key ? await sealSessionDataKeyBundleV0(bodyEnvelope, key) : Buffer.from(encodePlainArtifactStoredContent(bodyEnvelope), 'base64'),
            dataEncryptionKey: key && recipient
                ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'account-sign-in-notice', suite: 'legacy', dataKey: key, recipientPublicKey: recipient, randomBytes: length => new Uint8Array(randomBytes(length)) })
                : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
        });
        if (result.ok) return artifactId;
        log({ module: logModule, level: 'warn', reason: result.error,
            ...(result.error === 'quota_exceeded' ? { budget: result.budget } : {}) }, 'Inbox notice skipped');
        return null;
    } finally {
        key?.fill(0);
    }
}
