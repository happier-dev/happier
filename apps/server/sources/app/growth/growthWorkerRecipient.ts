import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_DRAFT11_SEED_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { ScheduledMediaWorkerRecipientTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createXWingDraft11Recipient, readXWingDraft11PublicKeyBase64 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { XWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingBoxV1';

export interface GrowthWorkerRecipientPublic {
    workerIdentity: 'growth_worker';
    recipientKeyId: string;
    publicKey: string;
}

export type GrowthWorkerRecipientSecret = GrowthWorkerRecipientPublic & Readonly<{
    tag: typeof ENCRYPTED_DATA_KEY_OTHER_TAG;
    recipient: XWingDraft11Recipient;
}>;

function decodeConfiguredKey(encoded: string | undefined, length: number): Uint8Array | null {
    if (!encoded) return null;
    try {
        const bytes = decodeBase64(encoded);
        return bytes.byteLength === length && encodeBase64(bytes) === encoded ? bytes : null;
    } catch {
        return null;
    }
}

function readPublicRecipient(env: NodeJS.ProcessEnv): GrowthWorkerRecipientPublic | null {
    const bytes = readXWingDraft11PublicKeyBase64(env.HAPPIER_GROWTH_WORKER_XWING_PUBLIC_KEY ?? '');
    return bytes ? { workerIdentity: 'growth_worker',
        recipientKeyId: computeSha256HexDigest(bytes), publicKey: encodeBase64(bytes) } : null;
}

/** Home projects the recipient for new writes only after normal Account authentication. */
export function readConfiguredGrowthWorkerRecipientPublic(env: NodeJS.ProcessEnv = process.env): GrowthWorkerRecipientPublic | null {
    return readPublicRecipient(env);
}

/** The worker loads custody for the current post-quantum envelope suite. */
export async function readConfiguredGrowthWorkerRecipientSecret(tag: ScheduledMediaWorkerRecipientTag,
    env: NodeJS.ProcessEnv = process.env): Promise<GrowthWorkerRecipientSecret | null> {
    if (tag !== ENCRYPTED_DATA_KEY_OTHER_TAG) return null;
    const publicRecipient = readPublicRecipient(env);
    if (!publicRecipient) return null;
    const seed = decodeConfiguredKey(env.HAPPIER_GROWTH_WORKER_XWING_SEED, XWING_DRAFT11_SEED_BYTES);
    if (!seed) return null;
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        if (encodeBase64(recipient.publicKey) === publicRecipient.publicKey) {
            return { ...publicRecipient, tag, recipient };
        }
        recipient.secretKey.fill(0);
        return null;
    } finally {
        seed.fill(0);
    }
}
