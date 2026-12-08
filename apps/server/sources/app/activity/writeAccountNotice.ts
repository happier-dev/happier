import { randomBytes, randomUUID } from 'node:crypto';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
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
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { sealDataKeyForAccountRecipient } from '@/app/encryption/sealToAccountRecipient';
import { inReadSnapshot } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

/** Seal server-originated Inbox items to the recipient through the ordinary Artifact writer. */
export async function writeAccountNotice(input: Readonly<{
    accountId: string; title: string; body: ReturnType<typeof AccountNoticeArtifactBodyV1Schema.parse>; logModule: string;
}>): Promise<string | null> {
    const { accountId, title, body, logModule } = input;
    const recipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, accountId));
    if (recipient.kind === 'unavailable') {
        log({ module: logModule, level: 'warn', reason: recipient.reason }, 'Inbox notice skipped');
        return null;
    }

    const artifactId = randomUUID();
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...body, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title, status: 'open' });
    const kind = deriveArtifactStoredKindV1(header);
    const bodyEnvelope = ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(body) });
    const key = recipient.kind === 'plain' ? null : new Uint8Array(randomBytes(32));
    try {
        const result = await createArtifact({
            actorUserId: accountId,
            artifactId,
            kind,
            header: key ? await sealSessionDataKeyBundleV0(header, key) : Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
            body: key ? await sealSessionDataKeyBundleV0(bodyEnvelope, key) : Buffer.from(encodePlainArtifactStoredContent(bodyEnvelope), 'base64'),
            dataEncryptionKey: key && recipient.kind !== 'plain'
                ? await sealDataKeyForAccountRecipient({ recipient, purpose: 'account-notice', dataKey: key })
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
