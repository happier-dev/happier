import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    readVerifiedMachineInstallationPairingCandidateV1,
    signMachineInstallationBindingV1,
    type MachineInstallationBindingV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { isLegacyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { parseToken } from '@/utils/auth/parseToken';
import { authApproveWithTransport, type AuthApproveResult } from '@/auth/flows/approve';
import type { HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { resolveTerminalProvisioningMaterial } from './resolveProvisioningMaterial';
import { buildTerminalProvisioningV3Response } from './terminalProvisioning';

/** Pairing disclosure and issuance read the persisted mode from the exact target Home. */
export async function resolveTerminalPairingCurrentness(params: Readonly<{
    target: HomeEnrollmentTransport;
    targetCredentials: AuthCredentials;
    signal?: AbortSignal;
}>): Promise<AccountEncryptionCurrentnessResponse> {
    const fetchAt = params.target.createRequest({ credentials: null });
    const currentness = await fetchAccountEncryptionCurrentness(params.targetCredentials, {
        ...(params.signal ? { signal: params.signal } : {}),
        request: async (path, init) => await fetchAt(path, { ...init, ...(params.signal ? { signal: params.signal } : {}) }, { includeAuth: false }),
    });
    return currentness;
}

export async function resolveTerminalPairingStorageMode(
    params: Parameters<typeof resolveTerminalPairingCurrentness>[0],
): Promise<'plain' | 'e2ee'> {
    return (await resolveTerminalPairingCurrentness(params)).mode;
}

/**
 * Only a device holding the active recovery key signs the terminal's installation
 * binding. Other approvers pair the Machine Full. The Home verifies the
 * signature against the Account's enrolled key before it stores it.
 */
function createInstallationBindingSigner(params: Readonly<{
    credentials: AuthCredentials;
    homeId: string;
    pairingSecret: Uint8Array;
    terminalPublicKey: Uint8Array;
}>): ((candidate: unknown) => Promise<MachineInstallationBindingV1 | null>) | undefined {
    const { credentials } = params;
    if (!isLegacyAuthCredentials(credentials) || readAccountE2eeCustody(credentials) !== 'active') return undefined;
    return async (candidate) => {
        const payload = readVerifiedMachineInstallationPairingCandidateV1({
            candidate, pairingSecret: params.pairingSecret, terminalPublicKey: params.terminalPublicKey,
            homeId: params.homeId, accountId: parseToken(credentials.token),
        });
        if (!payload) return null;
        const recoverySecret = decodeBase64(credentials.secret, 'base64url');
        const seed = deriveAccountSigningSeedV2(recoverySecret);
        try {
            return await signMachineInstallationBindingV1({
                payload, recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
            });
        } finally {
            seed.fill(0);
            recoverySecret.fill(0);
        }
    };
}

export async function approveTerminalPairing(params: Readonly<{
    target: HomeEnrollmentTransport;
    requesterPublicKey: Uint8Array;
    pairingContext: Readonly<{ secret: Uint8Array; createdAtMs: number; expiresAtMs: number }>;
    targetCredentials: AuthCredentials;
    supportsTokenOnly: boolean;
    signal?: AbortSignal;
}>): Promise<AuthApproveResult | 'plain_pairing_disabled'> {
    params.signal?.throwIfAborted();
    const currentness = await resolveTerminalPairingCurrentness(params);
    const material = await resolveTerminalProvisioningMaterial(params.targetCredentials, currentness);
    if (material.type === 'tokenOnly') {
        if (!params.supportsTokenOnly) {
            throw new Error('Token-only terminal pairing requires an authenticated compatible reader');
        }
        const [plaintextStorageEnabled, keylessAccountsEnabled] = await Promise.all([
            isRuntimeFeatureEnabled({
                featureId: 'encryption.plaintextStorage',
                scope: { scopeKind: 'spawn' as const, serverId: params.target.homeServerIdentityId },
                force: true,
            }),
            isRuntimeFeatureEnabled({
                featureId: 'e2ee.keylessAccounts',
                scope: { scopeKind: 'spawn' as const, serverId: params.target.homeServerIdentityId },
                force: true,
            }),
        ]);
        if (!plaintextStorageEnabled || !keylessAccountsEnabled) {
            return 'plain_pairing_disabled';
        }
    }
    let sealedResponse: Uint8Array;
    try {
        params.signal?.throwIfAborted();
        sealedResponse = buildTerminalProvisioningV3Response({
            terminalEphemeralPublicKey: params.requesterPublicKey,
            pairingSecret: params.pairingContext.secret,
            createdAtMs: params.pairingContext.createdAtMs,
            expiresAtMs: params.pairingContext.expiresAtMs,
        }, material);
    } finally {
        if (material.type === 'rotatedContent') material.contentRoot.fill(0);
    }

    params.signal?.throwIfAborted();
    return await authApproveWithTransport({
        transport: params.target,
        token: params.targetCredentials.token,
        publicKeyBase64: encodeBase64(params.requesterPublicKey),
        responseBase64: encodeBase64(sealedResponse),
        responseKind: material.type,
        signInstallationBinding: createInstallationBindingSigner({
            credentials: params.targetCredentials,
            homeId: params.target.homeServerIdentityId,
            pairingSecret: params.pairingContext.secret,
            terminalPublicKey: params.requesterPublicKey,
        }),
        signal: params.signal,
    });
}
