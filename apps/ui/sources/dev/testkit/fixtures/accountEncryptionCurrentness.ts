import { createEmptyActionAutomationIndexHttpResponse } from './actionAutomationIndex';
import { createEmptyAccountMigrationCensusHttpResponse } from './accountBootstrapHttpBoundary';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { isDataKeyAuthCredentials, isLegacyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64 } from '@/encryption/base64';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';

/** Restore fixtures for rows written before Account-scoped V2 activation. */
export const PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

export const PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE = {
    mode: 'plain', material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain' }),
} as const satisfies AccountScopedStorageContext;

export function createE2eeAccountScopedStorageFixture(credentials: AuthCredentials): Extract<AccountScopedStorageContext, { mode: 'e2ee' }> {
    return { mode: 'e2ee', material: resolveAccountScopedCryptoMaterialFromCredentials(credentials, true),
        writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE };
}

/** A supported legacy Account whose advertised identity matches its actual recovery material. */
export function createLegacyAccountEncryptionCurrentnessFixture(input: Readonly<{ secret: Uint8Array }>): AccountEncryptionCurrentnessResponse {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: input.secret } });
    return { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } };
}

/**
 * A legacy Account as a current Home reports it once its X-Wing recipient is signed: own-Account Artifact and
 * Discussion keys seal to that recipient, so a fixture that writes private content on this Home needs it.
 */
export async function createSealingLegacyAccountEncryptionCurrentnessFixture(input: Readonly<{
    secret: Uint8Array;
    /** The Home's server identity, which the signed recipient binding names. */
    homeId: string;
    accountId: string;
}>): Promise<AccountEncryptionCurrentnessResponse> {
    const { makeSignedAccountResourceRecipient } = await import('../harness/accountResourceRecipient');
    const { projection } = await makeSignedAccountResourceRecipient({
        homeId: input.homeId, accountId: input.accountId, recoverySecret: input.secret,
    });
    return { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: input.secret }), ...projection };
}

/** A real data-key Account's currentness, matching the client's actual material. */
export function createDataKeyAccountEncryptionCurrentnessFixture(input: Readonly<{
    machineKey: Uint8Array;
    publicKey: Uint8Array;
}>): AccountEncryptionCurrentnessResponse {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'dataKey', machineKey: input.machineKey }, dataKeyPublicKey: input.publicKey });
    return { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } };
}

/**
 * Canonical plain-Account currentness response for UI boundary harnesses.
 * Plain Accounts intentionally have no recipient encryption envelope.
 */
export function createPlainAccountEncryptionCurrentnessFixture(input: Readonly<{
    version?: number;
    settingsVersion?: number;
    updatedAt?: number;
}> = {}): AccountEncryptionCurrentnessResponse {
    return Object.freeze({
        mode: 'plain',
        version: input.version ?? 1,
        ...(input.settingsVersion === undefined ? {} : { settingsVersion: input.settingsVersion }),
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
        updatedAt: input.updatedAt ?? 1,
        recipientEnvelopeReadiness: Object.freeze({
            status: 'unavailable',
            reason: 'plain_account',
        }),
    });
}

/**
 * The currentness a Home reports for exactly the material these credentials hold.
 * Keyless credentials belong to a plain Account, which has no E2EE material.
 */
export function createAccountEncryptionCurrentnessFixtureForCredentials(
    credentials: AuthCredentials,
): AccountEncryptionCurrentnessResponse {
    if (isLegacyAuthCredentials(credentials)) {
        return createLegacyAccountEncryptionCurrentnessFixture({ secret: decodeBase64(credentials.secret, 'base64url') });
    }
    if (isDataKeyAuthCredentials(credentials)) {
        return createDataKeyAccountEncryptionCurrentnessFixture({
            machineKey: decodeBase64(credentials.encryption.machineKey, 'base64'),
            publicKey: decodeBase64(credentials.encryption.publicKey, 'base64'),
        });
    }
    return createPlainAccountEncryptionCurrentnessFixture();
}

/** Current Home HTTP fixture; the separate legacy /encryption route has a different schema. */
export function createPlainAccountEncryptionCurrentnessHttpResponse(pathname: string): Response | null {
    return pathname === '/v1/account/encryption/currentness'
        ? Response.json(createPlainAccountEncryptionCurrentnessFixture()) : null;
}

/**
 * What every Account External Action is admitted against on a plain Account: its mode, its currentness, its Automation
 * index, the authenticated feature set and the Home reachability probe that precedes scoped dispatch.
 */
export function createPlainAccountActionAdmissionHttpResponse(pathname: string): Response | null {
    if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
    if (pathname === '/v1/auth/ping') return Response.json({ ok: true });
    if (pathname === '/v1/features/authenticated') return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
    return createPlainAccountEncryptionCurrentnessHttpResponse(pathname) ?? createEmptyActionAutomationIndexHttpResponse(pathname);
}

/**
 * Every read a plain Account's Home answers before a surface's own data: admission plus the empty conversion census.
 * The Home's authenticated feature answer and the Pool list are left to the caller, whose subject they usually are.
 */
export function createPlainAccountReadHttpResponse(pathname: string, init?: RequestInit): Response | null {
    if (pathname === '/v1/features/authenticated') return null;
    const admitted = createPlainAccountActionAdmissionHttpResponse(pathname);
    if (admitted) return admitted;
    return pathname === machinePoolActionEndpointPathV1('machines.pools.list')
        ? null : createEmptyAccountMigrationCensusHttpResponse(pathname, init);
}
