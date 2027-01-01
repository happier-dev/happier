import { bytesToHex } from '@noble/hashes/utils.js';
import * as z from 'zod/mini';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { computeAccountPqBindingDigest, type AccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { isValidBoxBundlePublicKey, openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { requireAccountSealCurrentnessProofV1, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import type { ManagedForegroundPairingV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import {
    MachineInstallationPairingCandidateV1Schema,
    readVerifiedMachineInstallationPairingCandidateV1,
    sealMachineInstallationKeySelfBindingV1,
    signMachineInstallationBindingV1,
    type MachineInstallationBindingPayloadV1,
    type MachineInstallationBindingV1,
} from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { isLegacyAuthCredentials, readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { parseToken } from '@/utils/auth/parseToken';
import { authApproveWithTransport, TerminalApprovalRefusal, type AdmittedTerminalAuthRequest, type AuthApproveOutcome, type AuthApproveResult } from '@/auth/flows/approve';
import type { HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { readAccountResourceSealCurrentness } from '@/sync/api/account/readAccountResourceSealRecipient';
import { resolveRuntimeFeatureDecisionOrThrow } from '@/sync/domains/features/featureDecisionInputs';
import { isInstalledBrokerOAuthPin, loadAppConfig } from '@/sync/runtime/appConfig';
import { openContextualXWingBox } from '@/sync/encryption/nativeCryptoWorker/openContextualXWingBox';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { requireRestrictedTerminalPairingAccount, resolveTerminalProvisioningMaterial } from './resolveProvisioningMaterial';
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

/**
 * Only a device holding the active recovery key signs the terminal's installation
 * binding. Other approvers pair the Machine Full. The Home verifies the
 * signature against the Account's enrolled key before it stores it.
 * A restricted answer also seals which keys the person's devices may trust for that computer.
 */
function prepareInstallationApproval(params: Readonly<{
    credentials: AuthCredentials;
    homeId: string;
    pairingSecret: Uint8Array;
    terminalPublicKey: Uint8Array;
    onVerifiedFull?: (payload: MachineInstallationBindingPayloadV1) => void;
    restricted?: Readonly<{ contentRoot: Uint8Array; accountMlDsa65Pk: string }>;
    expectedInstallation?: Readonly<Pick<ManagedForegroundPairingV1, 'installationId' | 'machineId'>>;
}>): ((candidate: unknown) => Promise<Readonly<{
    installationBinding: MachineInstallationBindingV1;
    accountMlDsa65PublicKey?: Uint8Array;
    installationKeySelfBindingV1?: string;
}> | null>) | undefined {
    const { credentials } = params;
    const canProvideBinding = isLegacyAuthCredentials(credentials) && readAccountE2eeCustody(credentials) === 'active';
    if (!canProvideBinding && !params.onVerifiedFull) return undefined;
    return async (candidate) => {
        const payload = readVerifiedMachineInstallationPairingCandidateV1({
            candidate, pairingSecret: params.pairingSecret, terminalPublicKey: params.terminalPublicKey,
            homeId: params.homeId, accountId: parseToken(credentials.token),
        });
        if (!payload) return null;
        const { expectedInstallation } = params;
        if (expectedInstallation && (payload.machineId !== expectedInstallation.machineId
            || payload.installationId !== expectedInstallation.installationId
            || MachineInstallationPairingCandidateV1Schema.parse(candidate).supportsRestrictedMachine !== true)) return null;
        params.onVerifiedFull?.(payload);
        if (!canProvideBinding) return null;
        const recoverySecret = decodeBase64(credentials.secret, 'base64url');
        const seed = deriveAccountSigningSeedV2(recoverySecret);
        try {
            const publicKey = await deriveAccountMlDsa65PublicKey(seed);
            const installationBinding = await signMachineInstallationBindingV1({
                payload, recoverySecret, randomBytes: getRandomBytes,
                accountMlDsa65Pk: encodeBase64(publicKey, 'base64url'),
            });
            if (!installationBinding) return null;
            const { restricted } = params;
            if (restricted) {
                // The computer accepts the keys named in the sealed answer: they have to be this device's own.
                if (restricted.accountMlDsa65Pk !== encodeBase64(publicKey, 'base64url')) return null;
                return { installationBinding, installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
                    contentRoot: restricted.contentRoot, randomBytes: getRandomBytes, restricted: true,
                    target: { homeId: payload.homeId, accountId: payload.accountId, machineId: payload.machineId,
                        installationId: payload.installationId,
                        installationMlDsa65PublicKey: decodeBase64(payload.installationMlDsa65Pk, 'base64url'),
                        installationXWingPublicKey: decodeBase64(payload.installationXWingPk, 'base64url') } }) };
            }
            const advertisesPin = MachineInstallationPairingCandidateV1Schema.parse(candidate).supportsAccountSigningKeyPin === true;
            return { installationBinding, ...(advertisesPin ? { accountMlDsa65PublicKey: publicKey } : {}) };
        } finally {
            seed.fill(0);
            recoverySecret.fill(0);
        }
    };
}

const hostedPairingContentSchema = z.strictObject({
    homeId: z.string(), accountId: z.string(), managedId: z.string(),
    requestId: z.string(), terminalAuthRequestId: z.string(), installationId: z.string(), machineId: z.string(),
    publicKeyHex: z.string(), publicKey: z.string(), secret: z.string(),
    createdAtMs: z.int().check(z.nonnegative()), expiresAtMs: z.int(),
});

type HostedPairingMaterial = Exclude<Awaited<ReturnType<typeof resolveTerminalProvisioningMaterial>>, { type: 'tokenOnly' }>;

async function openHostedPairingContent(
    pairing: ManagedForegroundPairingV1,
    material: HostedPairingMaterial,
    signal?: AbortSignal,
) {
    const { sealedPairing } = pairing;
    const envelope = decodeBase64(sealedPairing.c);
    if (sealedPairing.t === 'encrypted') {
        return material.type === 'dataKey' ? openBoxBundleWithSecretKey({ bundle: envelope, recipientSecretKey: material.key }) : null;
    }
    const seed = deriveAccountXWingSeedV1(material.contentRoot);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        try {
            return await openContextualXWingBox({ envelope, recipient, purpose: 'managed-foreground-pairing', context: new Uint8Array(0) }, signal);
        } finally { recipient.secretKey.fill(0); }
    } finally { seed.fill(0); }
}

/** Answers the Home-correlated rental with only the Restricted installation's signed provisioning. */
export async function approveHostedManagedTerminalPairing<Target extends Pick<HomeEnrollmentTransport, 'homeServerIdentityId' | 'createRequest'>>(params: Readonly<{
    target: Target;
    targetCredentials: AuthCredentials;
    accountId: string;
    managedId: string;
    pairing: ManagedForegroundPairingV1;
    signal?: AbortSignal;
}>): Promise<AuthApproveOutcome> {
    const { target, targetCredentials, accountId, managedId, pairing, signal } = params;
    const homeId = target.homeServerIdentityId;
    const { requestId, terminalAuthRequestId, installationId, machineId, publicKeyHex } = pairing;
    if (parseToken(targetCredentials.token) !== accountId
        || deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId }) !== machineId) {
        throw new TerminalApprovalRefusal('resource_mismatch');
    }
    signal?.throwIfAborted();
    const fetchAt = target.createRequest({ credentials: null });
    const currentness = await readAccountResourceSealCurrentness({ homeId, accountId, signal, request: (path, init) => {
        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${targetCredentials.token}`);
        return fetchAt(path, { ...init, headers }, { includeAuth: false });
    } });
    const material = await resolveTerminalProvisioningMaterial(targetCredentials, currentness);
    if (material.type === 'tokenOnly') throw new TerminalApprovalRefusal('account_mode_mismatch');
    try {
        const restrictedAccount = await requireRestrictedTerminalPairingAccount({
            credentials: targetCredentials, homeId, currentness, contentRoot: material.contentRoot,
        });
        const plaintext = await openHostedPairingContent(pairing, material, signal);
        if (!plaintext) {
            signal?.throwIfAborted();
            throw new TerminalApprovalRefusal('content_unavailable');
        }
        let content: z.infer<typeof hostedPairingContentSchema>;
        try {
            content = hostedPairingContentSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)));
        } catch {
            throw new TerminalApprovalRefusal('content_unavailable');
        } finally { plaintext.fill(0); }
        signal?.throwIfAborted();
        if (content.homeId !== homeId || content.accountId !== accountId || content.managedId !== managedId
            || content.requestId !== requestId || content.terminalAuthRequestId !== terminalAuthRequestId
            || content.installationId !== installationId || content.machineId !== machineId || content.publicKeyHex !== publicKeyHex) {
            throw new TerminalApprovalRefusal('resource_mismatch');
        }
        const terminalPublicKey = decodeBase64(content.publicKey);
        const pairingSecret = decodeBase64(content.secret, 'base64url');
        try {
            if (!isValidBoxBundlePublicKey(terminalPublicKey) || bytesToHex(terminalPublicKey) !== publicKeyHex
                || encodeBase64(terminalPublicKey) !== content.publicKey || pairingSecret.length !== 32
                || encodeBase64(pairingSecret, 'base64url') !== content.secret || content.expiresAtMs <= content.createdAtMs) {
                throw new TerminalApprovalRefusal('content_unavailable');
            }
            if (Date.now() >= content.expiresAtMs) return { status: 'not_found' };
            return await authApproveWithTransport({
                transport: target, token: targetCredentials.token, publicKeyBase64: content.publicKey, signal,
                responseKind: 'restricted',
                foregroundManagedPairing: { managedId, requestId, terminalAuthRequestId },
                prepareInstallationApproval: prepareInstallationApproval({
                    credentials: targetCredentials, homeId, pairingSecret, terminalPublicKey,
                    restricted: { contentRoot: material.contentRoot, accountMlDsa65Pk: restrictedAccount.mlDsa65Pk },
                    expectedInstallation: { installationId, machineId },
                }),
                responseBase64: () => encodeBase64(buildTerminalProvisioningV3Response({
                    terminalEphemeralPublicKey: terminalPublicKey, pairingSecret,
                    createdAtMs: content.createdAtMs, expiresAtMs: content.expiresAtMs,
                }, { type: 'restricted', accountPqBindingDigest: computeAccountPqBindingDigest(restrictedAccount) })),
            });
        } finally { pairingSecret.fill(0); }
    } finally {
        material.contentRoot.fill(0);
        if (material.type === 'dataKey') material.key.fill(0);
        else material.recoveryLocator.fill(0);
    }
}

type ApproveTerminalPairingParams = Readonly<{
    target: HomeEnrollmentTransport;
    requesterPublicKey: Uint8Array;
    pairingContext: Readonly<{ secret: Uint8Array; createdAtMs: number; expiresAtMs: number }>;
    targetCredentials: AuthCredentials;
    supportsTokenOnly: boolean;
    /** Home relayed the terminal key and pairing secret, so Home could have chosen them. */
    relayedByHome?: true;
    admittedManagedMachine?: Readonly<{ homeId: string; managedId: string }>;
    /** A computer somebody else manages: an encrypted Account signs it in restricted, without its key. A plain Account has no key. */
    restrictedManagedMachine?: Readonly<{ homeId: string; managedId: string }>;
    signal?: AbortSignal;
}>;

export function approveTerminalPairing(params: ApproveTerminalPairingParams & {
    admittedRequest: AdmittedTerminalAuthRequest;
    currentness: AccountEncryptionCurrentnessResponse;
}): Promise<AuthApproveOutcome | 'plain_pairing_disabled'>;
export function approveTerminalPairing(params: ApproveTerminalPairingParams): Promise<AuthApproveResult | 'plain_pairing_disabled'>;
export async function approveTerminalPairing(params: ApproveTerminalPairingParams & (
    | { admittedRequest: AdmittedTerminalAuthRequest; currentness: AccountEncryptionCurrentnessResponse }
    | { admittedRequest?: undefined }
)): Promise<AuthApproveOutcome | AuthApproveResult | 'plain_pairing_disabled'> {
    params.signal?.throwIfAborted();
    const currentness = params.admittedRequest ? params.currentness : await resolveTerminalPairingCurrentness(params);
    const material = await resolveTerminalProvisioningMaterial(params.targetCredentials, currentness);
    // Encrypted Account material is sealed only to a key the approver received without Home in between.
    if (params.relayedByHome && material.type !== 'tokenOnly') {
        if (material.type === 'rotatedContent') material.contentRoot.fill(0);
        throw new TerminalApprovalRefusal('account_mode_mismatch');
    }
    if (material.type === 'tokenOnly') {
        if (!params.supportsTokenOnly) {
            throw new Error('Token-only terminal pairing requires an authenticated compatible reader');
        }
        const plaintextStorage = await resolveRuntimeFeatureDecisionOrThrow({
            featureId: 'encryption.plaintextStorage',
            scope: { scopeKind: 'spawn', serverId: params.target.homeServerIdentityId },
            signal: params.signal,
        });
        if (plaintextStorage.state !== 'enabled') {
            return 'plain_pairing_disabled';
        }
    }
    const restrictedManagedMachine = material.type === 'tokenOnly' ? undefined : params.restrictedManagedMachine;
    const provisioningContext = {
        terminalEphemeralPublicKey: params.requesterPublicKey,
        pairingSecret: params.pairingContext.secret,
        createdAtMs: params.pairingContext.createdAtMs,
        expiresAtMs: params.pairingContext.expiresAtMs,
    };
    try {
        params.signal?.throwIfAborted();
        let restrictedAccount: AccountPqCurrentBinding | undefined;
        if (restrictedManagedMachine && material.type !== 'tokenOnly') {
            const signedXWingRecipient = requireAccountSealCurrentnessProofV1(currentness);
            await requireOwnAccountSealRecipientV1({ homeId: params.target.homeServerIdentityId, signedXWingRecipient,
                own: { accountId: parseToken(params.targetCredentials.token),
                    xWingPublicKey: await deriveAccountXWingDraft11PublicKey(material.contentRoot) } });
            restrictedAccount = signedXWingRecipient.binding;
        }
        const pin = loadAppConfig().happierCloudBrokerPin;
        const enrollBrokerPermission = !params.restrictedManagedMachine && !params.admittedManagedMachine
            && isInstalledBrokerOAuthPin(pin) && pin.homeId === params.target.homeServerIdentityId
            && new URL(pin.homeOrigin).origin === new URL(params.target.canonicalServerUrl).origin;
        const verified: { payload?: MachineInstallationBindingPayloadV1 } = {};
        const result = await authApproveWithTransport({
            transport: params.target,
            token: params.targetCredentials.token,
            publicKeyBase64: encodeBase64(params.requesterPublicKey),
            responseBase64: accountMlDsa65PublicKey => {
                try {
                    if (restrictedAccount) return encodeBase64(buildTerminalProvisioningV3Response(provisioningContext,
                        { type: 'restricted', accountPqBindingDigest: computeAccountPqBindingDigest(restrictedAccount) }));
                    return encodeBase64(buildTerminalProvisioningV3Response(provisioningContext, { ...material, accountMlDsa65PublicKey }));
                } finally {
                    if (material.type === 'rotatedContent') material.contentRoot.fill(0);
                }
            },
            responseKind: restrictedAccount ? 'restricted' : material.type,
            prepareInstallationApproval: prepareInstallationApproval({
                credentials: params.targetCredentials,
                homeId: params.target.homeServerIdentityId,
                pairingSecret: params.pairingContext.secret,
                terminalPublicKey: params.requesterPublicKey,
                ...(enrollBrokerPermission ? { onVerifiedFull: payload => { verified.payload = payload; } } : {}),
                ...(restrictedAccount && material.type !== 'tokenOnly'
                    ? { restricted: { contentRoot: material.contentRoot, accountMlDsa65Pk: restrictedAccount.mlDsa65Pk } } : {}),
            }),
            signal: params.signal,
            ...(params.admittedRequest ? { admittedRequest: params.admittedRequest } : {}),
            ...(restrictedManagedMachine || params.admittedManagedMachine
                ? { admittedManagedMachine: restrictedManagedMachine ?? params.admittedManagedMachine } : {}),
        });
        if (verified.payload && (result.status === 'approved' || result.status === 'approved_without_team_access')
            && (!result.machineId || result.machineId === verified.payload.machineId)) {
            try {
                const { enrollUiPairedComputerBrokerPermissions } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
                await enrollUiPairedComputerBrokerPermissions(verified.payload, params.signal);
            } catch {
                // Pairing succeeded. A later explicit connected-account confirmation can grant permission.
                console.info('[broker] Connected account permissions unavailable after pairing');
            }
        }
        return params.admittedRequest ? result : result.status;
    } finally {
        if (material.type === 'rotatedContent') material.contentRoot.fill(0);
    }

}
