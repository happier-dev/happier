import { randomBytes } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { deriveApprovalArtifactQueryHintsV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { decodeArtifactKindV1, resolveArtifactDataKeyPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createArtifactTx } from '@/app/artifacts/artifactWriteService';
import type { AccountSealRecipient } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { sealDataKeyForAccountRecipient } from '@/app/encryption/sealToAccountRecipient';
import type { Tx } from '@/storage/inTx';

/** The caller holds the Account publication lock and has read the current recipient in this transaction. */
export async function sealHomeAccountArtifact(tx: Tx, input: Readonly<{
    accountId: string; artifactId: string; kind: string; header: Readonly<Record<string, unknown>>; body: unknown;
    recipient: Exclude<AccountSealRecipient, { kind: 'unavailable' }>;
    allowAccountBudgetOverflow?: boolean;
}>) {
    const { recipient, kind, header, body } = input;
    const key = recipient.kind === 'plain' ? null : randomBytes(32);
    try {
        return await createArtifactTx(tx, {
            actorUserId: input.accountId,
            artifactId: input.artifactId,
            kind,
            ...deriveApprovalArtifactQueryHintsV1(header),
            homeSealedArtifact: true,
            ...(input.allowAccountBudgetOverflow ? { allowAccountBudgetOverflow: true } : {}),
            header: key ? await sealSessionDataKeyBundleV0(header, key) : Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
            body: key ? await sealSessionDataKeyBundleV0(body, key) : Buffer.from(encodePlainArtifactStoredContent(body), 'base64'),
            dataEncryptionKey: key && recipient.kind !== 'plain'
                ? await sealDataKeyForAccountRecipient({ recipient, purpose: resolveArtifactDataKeyPurposeV1(decodeArtifactKindV1(kind).kindHint), dataKey: key })
                : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
        });
    } finally {
        key?.fill(0);
    }
}
