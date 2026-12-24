import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { projectAccountEncryptionIdentity, sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { fetchAccountEncryptionCurrentness, fetchBorrowedAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { AccountSettingsStoredContentUnavailableError } from '@/sync/domains/settings/accountSettingsNormalization';
import { captureEncryptionGenerationCurrentness, type Encryption } from '@/sync/encryption/encryption';
import { onlyAdvancedEncryptionSetup } from '@/sync/encryption/scopedAccountEncryption';
import type { ServerFetch } from '@/sync/http/client';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { readObservedAccountSettingsHeadVersion } from './accountSettingsRawSnapshot';

type AccountSettingsMaterial = Readonly<{
    identity: AccountEncryptionIdentity;
    writePolicy: AdmittedAccountWritePolicy;
    settingsVersion: number | undefined;
    material: AccountScopedContentCryptoMaterial | null;
    assertCurrent: () => void;
}>;

type AccountSettingsMaterialRequest = Readonly<{
    credentials: AuthCredentials;
    encryption: Encryption | null;
    request: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    signal?: AbortSignal;
}>;

type AccountSettingsMaterialExpectation = Readonly<{
    expectedIdentity?: AccountEncryptionIdentity;
    expectedMode?: 'plain' | 'e2ee';
    admittedWriteCurrentness?: AccountEncryptionCurrentnessResponse;
}>;

/** Exact Settings writers admit material and the CAS head at a fresh authority point. */
export function readAccountSettingsWriteMaterial(
    params: AccountSettingsMaterialRequest & AccountSettingsMaterialExpectation,
): Promise<AccountSettingsMaterial> {
    return readAccountSettingsMaterial(params);
}

/** Opening uses the held encryption witness and the independently observed Settings head. */
export function readAccountSettingsOpeningMaterial(
    params: AccountSettingsMaterialRequest,
    scope: AccountSettingsScope,
): Promise<AccountSettingsMaterial> {
    return readAccountSettingsMaterial(params, scope);
}

async function readAccountSettingsMaterial(
    params: AccountSettingsMaterialRequest & AccountSettingsMaterialExpectation,
    openingScope?: AccountSettingsScope,
): Promise<AccountSettingsMaterial> {
    const lifetime = captureEncryptionGenerationCurrentness(params.encryption);
    const unavailable = () => new AccountSettingsStoredContentUnavailableError(
        'account_settings_encryption_material_unavailable',
        'Account settings material does not match the current Account identity',
    );
    const options = { request: params.request, signal: params.signal };
    const observed = openingScope && readAccountEncryptionObservationBinding(params.request, params.credentials);
    const currentness = params.admittedWriteCurrentness ?? (openingScope
        ? await fetchBorrowedAccountEncryptionCurrentness(params.credentials, { ...options, readTransport: params.readTransport })
        : await fetchAccountEncryptionCurrentness(params.credentials, options));
    const identity = projectAccountEncryptionIdentity(currentness);
    // Encryption invalidation and Settings publication are independent push facts.
    const settingsVersion = observed && openingScope
        ? readObservedAccountSettingsHeadVersion(openingScope, params) ?? undefined
        : currentness.settingsVersion;
    const assertCurrent = () => {
        if (identity.mode === 'e2ee' && (!params.encryption || !lifetime.isCurrent())) throw unavailable();
    };
    assertCurrent();
    const writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
    const expected = params.expectedIdentity;
    // The initial write switch changes the cipher policy without changing the
    // admitted Account key. Keep all other identity checks on a retried write.
    const expectedIdentity = expected && expected.accountScopedWriteV2At == null && writePolicy.writeRule === 'current'
        ? { ...expected, accountScopedWriteV2At: currentness.accountScopedWriteV2At }
        : expected;
    if ((expectedIdentity && !sameAccountEncryptionIdentity(identity, expectedIdentity)
        && !(expected && onlyAdvancedEncryptionSetup(expected, identity)))
        || (params.expectedMode && identity.mode !== params.expectedMode)) throw unavailable();
    if (identity.mode === 'plain') return { identity, writePolicy, settingsVersion, material: null, assertCurrent };
    if (identity.rotatedContentKeyFingerprint) {
        if (writePolicy.writeRule !== 'current') throw unavailable();
        const contentRoot = await params.encryption?.borrowAdmittedRotatedContentRoot(identity.rotatedContentKeyFingerprint);
        assertCurrent();
        params.signal?.throwIfAborted();
        if (!contentRoot) throw unavailable();
        return { identity, writePolicy, settingsVersion, material: { type: 'contentRoot', contentRoot }, assertCurrent };
    }
    const snapshot = resolveCurrentAccountScopedCryptoMaterialSnapshot({
        credentials: params.credentials,
        accountCurrentness: identity,
        includeContentRoot: writePolicy.writeRule === 'current',
    });
    if (!snapshot) throw unavailable();
    return { identity, writePolicy, settingsVersion, material: snapshot.material, assertCurrent };
}
