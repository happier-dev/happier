import { randomBytes } from 'node:crypto';
import { isInitialAccountPqBindingProof, verifyAccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';

import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    computeAccountPqEnrollmentPredecessorInstallationId,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    buildMachineContentRootUpgradePathV1,
    computeMachineContentRootRequestIdV1,
    createMachineContentRootAccountKeyProofV1,
    createMachineContentRootAcknowledgementInputV1,
    createMachineContentRootDirectAcknowledgementInputV1,
    decodeMachineContentRootCapsuleV1,
    readMachineContentRootUpgradeStateV1,
    signMachineContentRootRequestV1,
    type MachineContentRootUpgradeDirectAckV1,
    type MachineContentRootUpgradeOperationV1,
    type MachineContentRootUpgradeRequestV1,
} from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { openMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';

import { readAccountIdFromToken, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
    commitMachineContentRootToCredentials,
    commitMachineRecoverySignIn,
    hasStoredSessionCredentialProvenance,
    preserveStoredCredentialsHostContext,
    readAccountE2eeCustody,
    type AccountEncryptionCredentials,
    type StoredCredentials,
} from '@/persistence';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { logger } from '@/utils/logger';
import type { CurrentMachineInstallation } from './currentMachineInstallation';
import { hasPairedInstallationBinding, keepMissingPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { readInstallationMlDsa65PublicKey } from './readInstallationMlDsa65PublicKey';
import { readInstallationXWingPublicKey } from './readInstallationXWingPublicKey';
import { readOrCreateInstallationXWingSeed } from './store';

type UpgradeScope = Readonly<{
    serverHttpBaseUrl: string;
    serverId: string;
    homeId: string;
    credentials: StoredCredentials;
    signal: AbortSignal;
}>;

function createTransport(scope: UpgradeScope, machineId: string) {
    const path = buildMachineContentRootUpgradePathV1(machineId);
    const url = `${scope.serverHttpBaseUrl}${path}`;
    const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${scope.credentials.token}` };
    const options = { timeout: configuration.sessionControlHttpTimeoutMs, signal: scope.signal };
    return {
        async read(installation?: CurrentMachineInstallation) {
            const proof = installation && signPluginInstallationPublisherHeader({ ...installation, method: 'GET', path, body: null });
            const response = await axios.get<unknown>(url, {
                ...options, headers: proof ? { ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof } : headers,
                validateStatus: status => status === 200 || status === 403 || status === 409 || status === 404,
            });
            return response.status === 200 ? readMachineContentRootUpgradeStateV1(response.data) : null;
        },
        async write(operation: MachineContentRootUpgradeOperationV1) {
            const response = await axios.post(url, operation, { ...options, headers,
                validateStatus: status => status === 200 || status === 403 || status === 409 });
            return response.status;
        },
    };
}

function deriveLocalRecoveryLocator(secret: Uint8Array): string {
    const keyPair = deriveEd25519KeyPair(secret);
    try {
        return encodeBase64(keyPair.publicKey, 'base64url');
    } finally {
        keyPair.secretKey.fill(0);
    }
}

async function deriveCredentialRecipientKey(encryption: AccountEncryptionCredentials): Promise<string | null> {
    const root = encryption.type === 'legacy' ? deriveAccountContentRootV2(encryption.secret) : encryption.contentRoot;
    if (!root) return null;
    const seed = deriveAccountXWingSeedV1(root);
    try {
        const recipient = await createXWingDraft11Recipient(seed);
        try {
            return encodeBase64(recipient.publicKey, 'base64url');
        } finally {
            recipient.secretKey.fill(0);
        }
    } finally {
        seed.fill(0);
        if (encryption.type === 'legacy') root.fill(0);
    }
}

/**
 * Consume an exact enrolled-Account wake. All credentials and installation keys are local to the daemon.
 * Publish the installation binding when the Account key is saved. The fresh daemon still confirms key custody
 * before the Home hands it work.
 * Returns whether the Home has this computer's confirmation.
 */
export async function upgradeOwnMachineContentRoot(scope: UpgradeScope & Readonly<{
    installation: CurrentMachineInstallation;
    /** A recovery-key login may supply its live proof after registering this exact installation. */
    recovery?: Readonly<{ secret: Uint8Array; locator?: Uint8Array }>;
}>): Promise<boolean> {
    const { credentials, installation, signal } = scope;
    if (!hasStoredSessionCredentialProvenance(credentials) || readAccountE2eeCustody(credentials) !== 'active') return false;
    if (!credentials.encryption) return false;
    const accountId = readAccountIdFromToken(credentials.token);
    if (!accountId) return false;
    let signInId = readAccountSignInIdFromToken(credentials.token);
    if ((scope.recovery || credentials.encryption.type === 'rotatedContent') && !signInId) return false;
    let transport = createTransport(scope, installation.machineId);
    let matchingLocalRecipient = false;
    const state = await transport.read(installation);
    if (!state) return false;
    const { enrollment, signedInstallationBinding } = state;
    const needsBinding = signedInstallationBinding !== undefined
        && !await hasPairedInstallationBinding(installation.machineId, scope.serverId);
    if (state.slot?.phase === 'ready' && !needsBinding) return true;
    const secret = scope.recovery?.secret ?? (credentials.encryption.type === 'legacy' ? credentials.encryption.secret : null);
    const legacySecret = credentials.encryption.type === 'dataKey' ? credentials.encryption.machineKey : null;
    const recoveryLocator = scope.recovery?.locator
        ?? (credentials.encryption.type === 'dataKey' ? undefined : credentials.encryption.recoveryLocator);
    const pinnedLocator = recoveryLocator ? encodeBase64(recoveryLocator, 'base64url') : secret
        ? deriveLocalRecoveryLocator(secret)
        : enrollment.binding.ed25519Pk;
    const expectedAccount = { homeId: scope.homeId, accountId, ed25519Pk: pinnedLocator };
    if (!await verifyAccountPqCurrentBinding(enrollment, expectedAccount)) return false;
    if (credentials.encryption.type === 'rotatedContent' && enrollment.binding.v !== 2) return false;
    if (needsBinding) {
        matchingLocalRecipient = await deriveCredentialRecipientKey(credentials.encryption) === enrollment.binding.xWingDraft11Pk;
        if (matchingLocalRecipient && await verifyMachineInstallationBindingV1({
            binding: signedInstallationBinding, accountMlDsa65Pk: enrollment.binding.mlDsa65Pk,
            expected: { v: 1, homeId: scope.homeId, accountId, machineId: installation.machineId,
                installationId: installation.identity.installationId,
                installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation.identity),
                installationXWingPk: await readInstallationXWingPublicKey(installation.identity) },
        })) {
            await keepMissingPairedInstallationBinding({ binding: signedInstallationBinding, serverId: scope.serverId, signal });
        }
    }
    if (state.slot?.phase === 'ready') return true;
    const installationPublicKey = decodeBase64(installation.identity.publicKey, 'base64url');
    if (!signInId) {
        if (enrollment.binding.v !== 1 || !enrollment.binding.predecessorInstallations.includes(
            computeAccountPqEnrollmentPredecessorInstallationId(installation.machineId, installationPublicKey),
        )) return false;
        if (secret && !recoveryLocator) {
            // Validate local recipient custody before replacing the incumbent terminal bearer.
            matchingLocalRecipient = await deriveCredentialRecipientKey(credentials.encryption) === enrollment.binding.xWingDraft11Pk;
            if (!matchingLocalRecipient) return false;
            const { authenticateExistingAccountWithLegacySecret } = await import('@/cli/commands/auth/nativeEmail');
            const token = await runWithServerHttpBaseUrl(scope.serverHttpBaseUrl, () =>
                authenticateExistingAccountWithLegacySecret({ secret, expectedAccountId: accountId,
                    serverApiUrl: scope.serverHttpBaseUrl, serverIdentityId: scope.homeId, signal }));
            signInId = readAccountSignInIdFromToken(token);
            if (!signInId || readAccountIdFromToken(token) !== accountId
                || !await commitMachineRecoverySignIn(scope.serverId, credentials, token, signal)) return false;
            signal.throwIfAborted();
            const updated = { ...credentials, token };
            const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
            await registerMachineWithAuthenticatedHomeRuntime({ credentials: updated, runtimeOrigin: scope.serverHttpBaseUrl,
                rePair: { serverId: scope.serverId, accountId, machineId: installation.machineId, installation: installation.identity } });
            transport = createTransport({ ...scope, credentials: updated }, installation.machineId);
        } else if (!legacySecret) {
            return false;
        }
    }
    if (signInId && credentials.encryption.type === 'dataKey' && !credentials.encryption.contentRoot) return false;

    signal.throwIfAborted();
    const installationXWingSeed = await readOrCreateInstallationXWingSeed(installation.identity);
    const installationSecret = decodeBase64(installation.identity.privateKey, 'base64url');
    try {
        const recipient = await createXWingDraft11Recipient(installationXWingSeed);
        recipient.secretKey.fill(0);
        const request: MachineContentRootUpgradeRequestV1 = {
            v: 1, homeId: scope.homeId, accountId, machineId: installation.machineId,
            installationId: installation.identity.installationId,
            installationEd25519Pk: installation.identity.publicKey,
            signInId, xwingPk: encodeBase64(recipient.publicKey, 'base64url'),
        };
        const proposal = { op: 'request' as const, request, installationSignature: signMachineContentRootRequestV1(request, installationSecret) };
        signal.throwIfAborted();
        if (signInId) {
            const ack: MachineContentRootUpgradeDirectAckV1 = {
                v: 1, requestId: computeMachineContentRootRequestIdV1(request), accountXWingPk: enrollment.binding.xWingDraft11Pk,
                source: secret ? 'local-recovery' : 'paired',
            };
            // The local key must independently match the admitted recipient before asserting custody.
            if (!matchingLocalRecipient && await deriveCredentialRecipientKey(credentials.encryption) !== ack.accountXWingPk) return false;
            const message = createMachineContentRootDirectAcknowledgementInputV1(ack);
            const installationSignature = encodeBase64(signEd25519Message(message, installationSecret), 'base64url');
            const signingSeed = secret ? deriveAccountSigningSeedV2(secret) : undefined;
            try {
                const accountSignature = signingSeed && encodeBase64(await signAccountMlDsa65(message, signingSeed, randomBytes), 'base64url');
                const status = await transport.write({ op: 'acknowledge', request: proposal, ack, installationSignature,
                    ...(accountSignature ? { accountSignature } : {}) });
                if (scope.recovery && status !== 200) {
                    logger.warnLocalFile('[AUTH] Machine content-root acknowledgment refused', { status });
                }
                return status === 200;
            } finally {
                signingSeed?.fill(0);
            }
        }
        if (!isInitialAccountPqBindingProof(enrollment) || !legacySecret) return false;
        // A trusted device answers only a computer that proves it holds the Account's 0.2 content key.
        const accountKeyProof = createMachineContentRootAccountKeyProofV1(request, legacySecret);
        if (!state.slot || (state.slot.phase === 'pending' && state.slot.request.accountKeyProof !== accountKeyProof)) {
            await transport.write({ ...proposal, accountKeyProof });
            return false;
        }
        if (state.slot.phase !== 'delivered'
            || computeMachineContentRootRequestIdV1(state.slot.request.request) !== computeMachineContentRootRequestIdV1(request)) return false;
        const capsule = decodeMachineContentRootCapsuleV1(state.slot.sealed.capsule);
        if (!capsule) return false;
        const root = await openMachineContentRootDeliveryV1({
            operation: state.slot.request, enrollment, expectedAccount,
            installed: { machineId: installation.machineId, installationId: installation.identity.installationId, publicKey: installationPublicKey },
            sealed: { ...state.slot.sealed, capsule }, installationXWingSeed, legacySecret,
        });
        if (!root) return false;
        try {
            signal.throwIfAborted();
            if (!await commitMachineContentRootToCredentials(scope.serverId, credentials, root)) return false;
            const encryption = credentials.encryption;
            if (encryption.type === 'dataKey' && !encryption.contentRoot) {
                try {
                    signal.throwIfAborted();
                    await runWithServerHttpBaseUrl(scope.serverHttpBaseUrl, async () => {
                        const { ApiClient } = await import('@/api/api');
                        const api = await ApiClient.create(preserveStoredCredentialsHostContext(credentials, {
                            ...credentials, encryption: { ...encryption, contentRoot: root },
                        }));
                        await api.getOrCreateMachine({ machineId: installation.machineId,
                            receivedKeyFor: { homeId: scope.homeId, installation: installation.identity },
                            timeoutMs: configuration.sessionControlHttpTimeoutMs });
                    });
                } catch {
                    logger.warnLocalFile('[AUTH] Machine installation binding was not refreshed after receiving the Account key');
                }
                return false;
            }
            const delivery = state.slot.sealed.delivery;
            return await transport.write({ op: 'acknowledge', delivery,
                installationSignature: encodeBase64(signEd25519Message(
                    createMachineContentRootAcknowledgementInputV1(delivery), installationSecret,
                ), 'base64url') }) === 200;
        } finally {
            root.fill(0);
        }
    } finally {
        installationSecret.fill(0);
        installationXWingSeed.fill(0);
    }
}
