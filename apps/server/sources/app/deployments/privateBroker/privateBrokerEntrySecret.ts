import { randomBytes } from 'node:crypto';

import { createBrokerEntrySealContextV1, type BrokerEntryHeaderV1, type BrokerScopedEntryHeaderV1, type BrokerSealedSecretV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { openXWingBoxV1WithPortableKem, sealXWingBoxV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { z } from 'zod/mini';

export type BrokerEntryWrappingKey = PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;
export type BrokerEntryKeyring = Readonly<{ key: BrokerEntryWrappingKey; previousKeys?: readonly BrokerEntryWrappingKey[] }>;

export function readBrokerEntryWrappingKey({ key, previousKeys }: BrokerEntryKeyring, keyId: string): BrokerEntryWrappingKey | undefined {
    return key.keyId === keyId ? key : previousKeys?.find(previous => previous.keyId === keyId);
}

export function openBrokerStoredEntrySecret<T extends z.ZodMiniType>(
    keys: BrokerEntryKeyring, scope: BrokerEntryHeaderV1 | BrokerScopedEntryHeaderV1, envelope: BrokerSealedSecretV1 | null, schema: T,
): Promise<z.output<T> | null> {
    const key = envelope && readBrokerEntryWrappingKey(keys, envelope.keyId);
    return key ? openBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId), envelope, schema) : Promise.resolve(null);
}

export const brokerSavedSecretValue = z.string().check(z.minLength(1));
export const brokerEntrySecretValues = z.record(z.string(), z.nullable(z.string()));
export const brokerEntrySecret = z.strictObject({ credentialValues: brokerEntrySecretValues, configurationValues: brokerEntrySecretValues });
const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();

export async function sealBrokerEntrySecret(key: BrokerEntryWrappingKey, context: Uint8Array, value: unknown): Promise<BrokerSealedSecretV1> {
    const kem = await loadXWingDraft11();
    const plaintext = encoder.encode(createCanonicalJsonSigningInput(value));
    try {
        const ciphertext = sealXWingBoxV1({ plaintext, recipientPublicKey: key.publicKey,
            purpose: 'private-deployment-broker', context, kem, randomBytes });
        return { keyId: key.keyId, ciphertext: encodeBase64(ciphertext, 'base64url') };
    } finally {
        plaintext.fill(0);
    }
}

export async function openBrokerEntrySecret<T extends z.ZodMiniType>(key: BrokerEntryWrappingKey,
    context: Uint8Array, envelope: BrokerSealedSecretV1 | null, schema: T): Promise<z.output<T> | null> {
    if (envelope?.keyId !== key.keyId) return null;
    const plaintext = await openXWingBoxV1WithPortableKem({
        envelope: decodeBase64(envelope.ciphertext, 'base64url'),
        recipient: { publicKey: key.publicKey, secretKey: key.privateKey },
        purpose: 'private-deployment-broker', context,
    });
    if (!plaintext) return null;
    try {
        const parsed = schema.safeParse(JSON.parse(decoder.decode(plaintext)));
        return parsed.success ? parsed.data as z.output<T> : null;
    } catch {
        return null;
    } finally {
        plaintext.fill(0);
    }
}
