import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { readDeviceLocalStorageString, writeDeviceLocalStorageString } from '@/auth/storage/deviceLocalStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { digest } from '@/platform/digest';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

const plainSignerEnrollment = createScopedResolutionSingleFlight<string>();

export async function plainInstalledBrokerSignerKey(homeId: string, accountId: string): Promise<string> {
    const scope = await digest('SHA-256', new TextEncoder().encode(JSON.stringify([homeId, accountId])));
    // Preserve the on-device key used by existing private data view bindings.
    return `private-data-view-signer-v1.${encodeBase64(scope, 'base64url')}`;
}

function signerUnavailable(): WorkflowActionError {
    return new WorkflowActionError({ rawCode: 'broker_signer_unavailable', message: 'broker_signer_unavailable' });
}

function decodeSeed(encoded: string): Uint8Array {
    const seed = decodeCanonicalBase64UrlFixedLength(encoded, 32);
    if (!seed) throw signerUnavailable();
    return seed;
}

export async function readPlainInstalledBrokerSigningSeed(storageKey: string): Promise<Uint8Array | null> {
    if (readInstalledBrokerClient() === null) return null;
    const encoded = await readDeviceLocalStorageString(storageKey);
    return encoded === null ? null : decodeSeed(encoded);
}

/** Turning encryption off gives the Plain Account a new signer. The one before it has handed everything on already. */
export async function renewPlainInstalledBrokerSigningSeed(storageKey: string): Promise<Uint8Array | null> {
    if (readInstalledBrokerClient() === null) return null;
    const seed = getRandomBytes(32);
    await writeDeviceLocalStorageString(storageKey, encodeBase64(seed, 'base64url'));
    return seed;
}

export async function enrollPlainInstalledBrokerSigningSeed(storageKey: string, signal?: AbortSignal): Promise<Uint8Array> {
    if (readInstalledBrokerClient() === null) throw signerUnavailable();
    const encoded = await plainSignerEnrollment.run(storageKey, async pending => {
        const existing = await readDeviceLocalStorageString(storageKey);
        if (existing !== null) return existing;
        const seed = getRandomBytes(32);
        try {
            const encoded = encodeBase64(seed, 'base64url');
            pending.throwIfAborted();
            await writeDeviceLocalStorageString(storageKey, encoded);
            return encoded;
        } finally {
            seed.fill(0);
        }
    }, { signal });
    return decodeSeed(encoded);
}
