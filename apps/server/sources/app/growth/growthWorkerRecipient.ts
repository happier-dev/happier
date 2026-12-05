import { createHash } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { isValidBoxBundlePublicKey } from '@happier-dev/protocol/crypto/boxBundle';

export interface GrowthWorkerRecipientPublic {
    workerIdentity: 'growth_worker';
    recipientKeyId: string;
    publicKey: string;
}

function configuredPublicKey(env: NodeJS.ProcessEnv): Uint8Array | null {
    const encoded = env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY;
    if (!encoded) return null;
    try {
        const bytes = decodeBase64(encoded);
        return bytes.byteLength === 32 && encodeBase64(bytes) === encoded && isValidBoxBundlePublicKey(bytes)
            ? bytes : null;
    } catch { return null; }
}

/** Home projects this public recipient only after normal Account authentication. */
export function readConfiguredGrowthWorkerRecipientPublic(env: NodeJS.ProcessEnv = process.env): GrowthWorkerRecipientPublic | null {
    const bytes = configuredPublicKey(env);
    return bytes ? { workerIdentity: 'growth_worker',
        recipientKeyId: createHash('sha256').update(bytes).digest('hex'), publicKey: encodeBase64(bytes) } : null;
}

/** Call at growth_worker startup; a mismatched deployment key cannot open admitted media. */
export function readConfiguredGrowthWorkerRecipientSecret(env: NodeJS.ProcessEnv = process.env):
    (GrowthWorkerRecipientPublic & Readonly<{ secretKey: Uint8Array }>) | null {
    const publicRecipient = readConfiguredGrowthWorkerRecipientPublic(env);
    const encoded = env.HAPPIER_GROWTH_WORKER_RECIPIENT_SECRET_KEY;
    if (!publicRecipient || !encoded) return null;
    try {
        const secretKey = decodeBase64(encoded);
        if (secretKey.byteLength !== 32 || encodeBase64(secretKey) !== encoded
            || encodeBase64(tweetnacl.box.keyPair.fromSecretKey(secretKey).publicKey) !== publicRecipient.publicKey) return null;
        return { ...publicRecipient, secretKey };
    } catch { return null; }
}
