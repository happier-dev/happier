import {
    AccountEncryptionMaterialUnavailableError,
    createEncryptionFromAuthCredentials,
    readKeptRotatedAccountBinding,
} from '@/auth/encryption/createEncryptionFromAuthCredentials';
import {
    areCredentialsEqual,
    isDataKeyAuthCredentials,
    isLegacyAuthCredentials,
    isRotatedContentAuthCredentials,
    readAccountE2eeCustody,
    type AuthCredentials,
} from '@/auth/storage/tokenStorage';
import { readOriginalRecoveryContentKey } from '@/auth/encryption/readOriginalRecoveryContentKey';
import { decodeBase64 } from '@/encryption/base64';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { captureHomeCredentialRecovery, retainsObservedHomeCredential, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import { homeAdmissionCarrierVerdict, readHomeAdmissionExplicitRefusal, readHomeAdmissionRequestRejection, type HomeAdmissionReadObservation } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { parseToken } from '@/utils/auth/parseToken';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { createCapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { bindAccountEncryptionObservation, captureAccountEncryptionObservationForHome,
    matchesAccountEncryptionObservationCredentials } from '@/sync/http/accountEncryptionObservationBinding';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';

import type { Encryption } from './encryption';
import { createScopedRecoveryHistoryReader } from './readScopedRecoveryHistory';

/** Opens Session content. It carries no Account sealing or Account-scoped operation. */
export type SessionContentReader = Pick<Encryption,
    | 'decryptEncryptionKey' | 'decryptEncryptionKeys'
    | 'initializeSessions' | 'getSessionEncryption' | 'removeSessionEncryption'
    | 'getCurrentEncryptionGenerationScope' | 'isCurrentEncryptionGenerationScope'
    | 'borrowAdmittedRotatedContentRoot' | 'beginSessionRecoveryHistoryRead' | 'createAccountContentHistoryReader'
    | 'readAdmittedAccountResealHistory'>;

type AccountEncryptionOwner = {
    serverId: string;
    serverUrl: string;
    credentials: AuthCredentials;
    material: AuthCredentials;
    requestCredentials: AuthCredentials;
    credentialScopeKey: string;
    identity: AccountEncryptionIdentity | null;
    encryption: Encryption | null;
    /** A plain Account's kept keys, restricted to reading the encrypted Sessions they still open. */
    historicalReader: Encryption | null;
    pending: Promise<Encryption | null>;
    identityInvalidated: boolean;
    checkingIdentity: Promise<Encryption | null> | null;
    readIdentity: ((
        onAdmission?: HomeAdmissionReadObservation,
        seedSocketBootWitness?: true,
        preparedTransport?: PreparedAccountEncryptionReadTransport,
    ) => Promise<AccountEncryptionIdentity>) | null;
    unsubscribeMode: () => void;
};

export type PreparedAccountEncryptionReadTransport = Readonly<{
    endpointUrl: string;
    runtimeOrigin?: string;
    carrier?: 'https' | 'iroh';
    homeCarrier?: HomeCarrier | null;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    generation: number;
    isCurrent?: () => boolean;
}>;

// Retain the Account's existing Encryption owner, not a second envelope/key cache.
// Every Machine/Session read still admits its own fresh row and access identity.
const owners = new Map<string, AccountEncryptionOwner>();

/**
 * The Account finished its encryption setup or switched to its newer write rule, and nothing else changed: same
 * mode and every key. This device keeps the keys it already opened, so the App keeps its open screens, what is
 * being typed and what is being sent. Every write reads the current rule itself.
 */
export function onlyAdvancedEncryptionSetup(previous: AccountEncryptionIdentity, next: AccountEncryptionIdentity): boolean {
    const finished = previous.pqEnrollmentAvailable !== true && next.pqEnrollmentAvailable === true;
    const switchedWriteRule = (previous.accountScopedWriteV2At ?? null) === null && (next.accountScopedWriteV2At ?? null) !== null;
    return (finished || switchedWriteRule) && next.mode === 'e2ee' && !next.rotatedContentKeyFingerprint
        && sameAccountEncryptionIdentity({ ...previous,
            ...(finished ? { pqEnrollmentAvailable: true as const } : {}),
            ...(switchedWriteRule ? { accountScopedWriteV2At: next.accountScopedWriteV2At } : {}) }, next);
}

function isOwnerCurrent(owner: AccountEncryptionOwner): boolean {
    return owners.get(owner.serverId) === owner
        && areCredentialsEqual(owner.material, owner.credentials);
}

function retireOwner(owner: AccountEncryptionOwner): void {
    if (owners.get(owner.serverId) === owner) owners.delete(owner.serverId);
    owner.unsubscribeMode();
    owner.encryption?.retireAccountMaterial();
    owner.historicalReader?.retireAccountMaterial();
}

subscribeHomeCredentialChange((event, { accountLeft }) => {
    for (const owner of owners.values()) {
        if (!areServerProfileIdentifiersEquivalent(owner.serverId, event.serverId)) continue;
        const next = event.credentials;
        if (event.kind === 'credentials_set' && next && isOwnerCurrent(owner)) {
            if (areCredentialsEqual(owner.requestCredentials, next)) continue;
            if (!accountLeft && retainsObservedHomeCredential(owner.requestCredentials, event)) {
                if (event.previousCredentials && areCredentialsEqual(owner.requestCredentials, event.previousCredentials)) {
                    owner.requestCredentials = next;
                    owner.credentialScopeKey = resolveAuthCredentialsScopeKey(next);
                }
                continue;
            }
        }
        retireOwner(owner);
    }
});

/** Read material already admitted for this Home without acquiring another read. */
export function readScopedAccountEncryption(serverId: string): Encryption | null {
    const owner = owners.get(resolveServerProfileScopeIdForIdentifier(serverId));
    return owner && isOwnerCurrent(owner) ? owner.encryption : null;
}

/**
 * The reader for one Home's Session content: the Account's own material or, once the Account is
 * plain, the keys this device kept as history. Never an Account cipher and never a mode verdict.
 */
export function resolveSessionContentReader<TAccountReader extends object>(encryption: TAccountReader | null,
    serverId: string | null | undefined): TAccountReader | SessionContentReader | null {
    if (encryption || !serverId) return encryption;
    const owner = owners.get(resolveServerProfileScopeIdForIdentifier(serverId));
    return owner && isOwnerCurrent(owner) ? owner.historicalReader : null;
}

export function resolveKeptSavedSecretOwnerKeys(serverId: string, credentials: AuthCredentials, signal?: AbortSignal) {
    const owner = owners.get(resolveServerProfileScopeIdForIdentifier(serverId));
    if (!owner || !isOwnerCurrent(owner) || owner.credentialScopeKey !== resolveAuthCredentialsScopeKey(credentials)) return;
    return owner.historicalReader?.readSavedSecretOwnerKeys(signal);
}

/** Enrollment borrows the admitted identity for this sign-in and key material. */
export function readScopedAccountEncryptionIdentity(serverId: string, credentials: AuthCredentials): AccountEncryptionIdentity | null {
    const owner = owners.get(resolveServerProfileScopeIdForIdentifier(serverId));
    if (!owner || owner.identityInvalidated || !isOwnerCurrent(owner)
        || owner.credentialScopeKey !== resolveAuthCredentialsScopeKey(credentials)) return null;
    return owner.identity;
}

/** Historical keys can convert an owned Machine without becoming an active plain-Account cipher. */
export async function resolveScopedMachineContentKeyPreparation(params: Parameters<typeof resolveScopedAccountEncryption>[0]): Promise<Readonly<{
    accountMode: AccountEncryptionIdentity['mode'];
    prepare: (input: Omit<Parameters<Encryption['prepareMachineContentKey']>[0], 'readAccountMode' | 'accountE2eeCustody'>) => ReturnType<Encryption['prepareMachineContentKey']>;
}> | null> {
    await resolveScopedAccountEncryption(params);
    const owner = owners.get(resolveServerProfileScopeIdForIdentifier(params.serverId));
    if (!owner?.identity || !isOwnerCurrent(owner)) return null;
    const accountMode = owner.identity.mode;
    return {
        accountMode,
        prepare: async input => {
            if (!isOwnerCurrent(owner)) throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
            // The identity reader already refused an unconfirmed active-custody downgrade.
            // Only this finite conversion may open admitted historical plain-Account material.
            const encryption = owner.encryption ?? await createEncryptionFromAuthCredentials(owner.material);
            const transient = encryption !== owner.encryption;
            if (transient) encryption.bindAccountMaterialCurrentness(() => isOwnerCurrent(owner));
            try {
                return await encryption.prepareMachineContentKey({ ...input,
                    isCurrent: () => isOwnerCurrent(owner) && input.isCurrent(),
                    accountE2eeCustody: readAccountE2eeCustody(owner.material),
                    readAccountMode: async () => accountMode,
                });
            } finally {
                if (transient) encryption.retireAccountMaterial();
            }
        },
    };
}

/** One current Account material owner per Home, shared by mounted and finite readers. */
export async function resolveScopedAccountEncryption(params: Readonly<{
    serverId: string;
    serverUrl: string;
    credentials: AuthCredentials;
    onAdmission?: HomeAdmissionReadObservation;
    observedIdentity?: AccountEncryptionIdentity;
    /** Already-verified active Home transport handed on by syncInit so boot avoids re-probing. */
    preparedTransport?: PreparedAccountEncryptionReadTransport;
    /** Opt-in for active socket-boot connection attempts (syncInit / switchServer) immediately followed by apiSocket.initialize. */
    seedSocketBootWitness?: true;
}>): Promise<Encryption | null> {
    const serverId = resolveServerProfileScopeIdForIdentifier(params.serverId);
    const serverUrl = canonicalizeServerUrl(params.serverUrl);
    const credentialScopeKey = resolveAuthCredentialsScopeKey(params.credentials);
    const previous = owners.get(serverId);
    if (previous) {
        if (previous.serverUrl === serverUrl && isOwnerCurrent(previous)
            && previous.credentialScopeKey === credentialScopeKey) {
            if (previous.checkingIdentity || !previous.identityInvalidated) {
                const encryption = await (previous.checkingIdentity ?? previous.pending);
                if (!params.observedIdentity || previous.identity
                    && sameAccountEncryptionIdentity(previous.identity, params.observedIdentity)) return encryption;
                if (owners.get(serverId) !== previous) return await resolveScopedAccountEncryption(params);
            }
            previous.checkingIdentity = previous.pending.then(async encryption => {
                previous.identityInvalidated = false;
                if (!previous.readIdentity) throw new AccountEncryptionMaterialUnavailableError();
                const identity = await previous.readIdentity(params.onAdmission, params.seedSocketBootWitness, params.preparedTransport);
                if (!isOwnerCurrent(previous)) {
                    throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
                }
                if (previous.identity && onlyAdvancedEncryptionSetup(previous.identity, identity)) previous.identity = identity;
                if (!previous.identity || !sameAccountEncryptionIdentity(identity, previous.identity)) {
                    retireOwner(previous);
                    return await resolveScopedAccountEncryption({ ...params, observedIdentity: identity });
                }
                return encryption;
            }).catch(error => {
                // Failure withdraws this resolve, not already admitted material.
                // A later demand may retry through the same canonical reader.
                previous.identityInvalidated = true;
                throw error;
            }).finally(() => { previous.checkingIdentity = null; });
            return await previous.checkingIdentity;
        }
        retireOwner(previous);
    }
    // The original custody object remains part of the witness: an equal recapture
    // cannot revive an owner after that original object's material was mutated.
    const credentials = params.credentials;
    const material: AuthCredentials | null = isDataKeyAuthCredentials(credentials)
        ? { ...credentials, encryption: { ...credentials.encryption } }
        : isRotatedContentAuthCredentials(credentials) ? { ...credentials, rotatedContent: { ...credentials.rotatedContent } }
        : isLegacyAuthCredentials(credentials) ? { ...credentials } : null;
    if (!material) return null;
    let owner: AccountEncryptionOwner;
    // Defer construction until its pending owner has been installed, so concurrent
    // acquisitions share initialization as well as completed pure envelope work.
    const pending = Promise.resolve().then(async () => {
        try {
            // Load after owner installation: the canonical identity reader also reaches Sync.
            const { fetchAccountEncryptionIdentity,
                subscribeAccountEncryptionModeCacheInvalidation } = await import('@/sync/api/account/apiAccountEncryptionMode');
            if (!isOwnerCurrent(owner)) {
                throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
            }
            owner.unsubscribeMode = subscribeAccountEncryptionModeCacheInvalidation(event => {
                // Observation withdrawal is not a persisted-identity change. Compare
                // the publisher's admitted value without another identity read.
                if (event.reason === 'transport-withdrawal') return;
                if (event.observation) {
                    if (!matchesAccountEncryptionObservationCredentials(event.observation, owner.requestCredentials)) return;
                    const identity = event.observation.peek();
                    if (identity && owner.identity) {
                        if (onlyAdvancedEncryptionSetup(owner.identity, identity)) owner.identity = identity;
                        if (!sameAccountEncryptionIdentity(identity, owner.identity)) retireOwner(owner);
                        else owner.identityInvalidated = false;
                    } else {
                        owner.identityInvalidated = true;
                    }
                    return;
                }
                // A feed/migration invalidation has no admitted identity value.
                // Re-admit on demand; invalidation alone cannot retire material.
                owner.identityInvalidated = true;
            }, serverId);
            owner.readIdentity = async (onAdmission, seedSocketBootWitness, preparedTransport) => {
                // Material survives access renewal. Use the current bearer for each demanded identity read.
                const credentials = owner.requestCredentials;
                const observation = captureAccountEncryptionObservationForHome({ serverId, endpointUrl: serverUrl, credentials });
                let publishedTerminalRefusal = false;
                const onAuthenticationRefusal = onAdmission
                    ? async (response: Response) => {
                        const refusal = await readHomeAdmissionExplicitRefusal(response);
                        if (refusal && !publishedTerminalRefusal) {
                            publishedTerminalRefusal = true;
                            onAdmission.publish(refusal);
                        }
                    }
                    : undefined;
                const usePrepared = preparedTransport && preparedTransport.isCurrent?.() !== false;
                const transport = usePrepared
                    ? (() => {
                        const { readCurrentCredentials, onRecoveredCredentials } = captureHomeCredentialRecovery(serverId, credentials, false);
                        const isReadCurrent = () => (onAdmission?.isCurrent() ?? true) && (preparedTransport.isCurrent?.() ?? true);
                        const requestFn = createServerFetchAtEndpoint({
                            endpointUrl: preparedTransport.endpointUrl,
                            runtimeOrigin: preparedTransport.runtimeOrigin,
                            serverId,
                            credentials,
                            readCurrentCredentials,
                            onRecoveredCredentials,
                            accountEncryptionObservation: observation,
                            recoverStoredCredentials: true,
                            isCurrent: isReadCurrent,
                            ...(onAuthenticationRefusal ? { onAuthenticationRefusal } : {}),
                            superviseReachability: false,
                            ...(preparedTransport.homeCarrier ? { homeCarrier: preparedTransport.homeCarrier } : {}),
                            ...(preparedTransport.certificateEndpoint ? { certificateEndpoint: preparedTransport.certificateEndpoint } : {}),
                        });
                        return createCapturedServerReadTransport({
                            serverId,
                            credentials,
                            accountEncryptionObservation: observation,
                            prepared: {
                                endpointUrl: preparedTransport.endpointUrl,
                                runtimeOrigin: preparedTransport.runtimeOrigin,
                                carrier: preparedTransport.carrier,
                                homeCarrier: preparedTransport.homeCarrier,
                                certificateEndpoint: preparedTransport.certificateEndpoint,
                                generation: preparedTransport.generation,
                                request: requestFn,
                            },
                        });
                    })()
                    : createCapturedServerReadTransport({ serverId, credentials,
                        profile: getServerProfileById(serverId) ?? { serverUrl }, accountEncryptionObservation: observation,
                        ...(onAdmission ? {
                            isCurrent: onAdmission.isCurrent,
                            onCarrier: result => onAdmission.publish(homeAdmissionCarrierVerdict(result)),
                            onAuthenticationRefusal,
                        } : {}),
                    });
                const request = bindAccountEncryptionObservation(async (path: string, init?: RequestInit) =>
                    transport.read(path, init, { includeAuth: false, retry: 'none' }, bufferResponse), observation);
                try {
                    const identity = await fetchAccountEncryptionIdentity(credentials, {
                        request,
                        readTransport: transport,
                        usage: 'identity',
                        ...(seedSocketBootWitness ? { seedSocketBootWitness: true } : {}),
                        ...(onAdmission?.signal ? { signal: onAdmission.signal } : {}),
                        // Opening the Home waits for this read; one that drops packets never answers it.
                        ...(onAdmission ? { timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS } : {}),
                    });
                    onAdmission?.publish({ kind: 'ready' });
                    return identity;
                } catch (error) {
                    if (onAdmission && !publishedTerminalRefusal) {
                        const verdict = readHomeAdmissionRequestRejection(error);
                        if (verdict) {
                            publishedTerminalRefusal = true;
                            onAdmission.publish(verdict);
                        }
                    }
                    throw error;
                }
            };
            const identity = params.observedIdentity ?? await owner.readIdentity(params.onAdmission, params.seedSocketBootWitness, params.preparedTransport);
            if (!isOwnerCurrent(owner)) {
                throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
            }
            owner.identity = identity;
            const accountId = parseToken(material.token);
            // One reader of content from before a recovery-key replacement, whichever fact names the current key.
            const createRotatedEncryption = async (binding: Readonly<{ contentKeyFingerprint: string; signingKeyFingerprint: string | null }>) => {
                const profile = getServerProfileById(serverId);
                const homeId = profile?.serverIdentityId;
                const { contentKeyFingerprint, signingKeyFingerprint } = binding;
                if (!accountId || !homeId || !signingKeyFingerprint) {
                    throw new AccountEncryptionMaterialUnavailableError('The admitted recovery binding requires an exact Home and Account');
                }
                const isCurrent = () => isOwnerCurrent(owner) && owner.identity === identity;
                const transport = createCapturedServerReadTransport({ serverId, credentials: material, profile, isCurrent });
                const encryption = await createEncryptionFromAuthCredentials(material, {
                    contentKeyFingerprint, signingKeyFingerprint,
                    readHistory: createScopedRecoveryHistoryReader({ transport, isCurrent, homeId, accountId,
                        ...(isLegacyAuthCredentials(material) ? {
                            recovery: { locator: material.recoveryLocator, secret: material.secret },
                        } : {}),
                        signingKeyFingerprint, rotatedContentKeyFingerprint: contentKeyFingerprint }),
                });
                return { encryption, isCurrent, profile, homeId };
            };
            if (identity.mode === 'plain') {
                if (readAccountE2eeCustody(material) !== 'historical') return null;
                // Unusable kept keys leave older content locked; they never fail a plain sign-in.
                // A plain Account's Home names no replaced key, so only the kept key itself can.
                const reader = await readKeptRotatedAccountBinding(material).then(async binding => binding
                    ? (await createRotatedEncryption(binding)).encryption
                    : await createEncryptionFromAuthCredentials(material)).catch(() => null);
                if (!reader) return null;
                if (!isOwnerCurrent(owner)) {
                    reader.retireAccountMaterial();
                    throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
                }
                reader.restrictToReading();
                reader.configureNativeCryptoWorker({ scope: { accountId, serverId, generation: 0 } });
                reader.bindAccountMaterialCurrentness(() => isOwnerCurrent(owner));
                owner.historicalReader = reader;
                return null;
            }
            const rotatedContentKeyFingerprint = identity.rotatedContentKeyFingerprint;
            let encryption: Encryption;
            let legacyContentKey: string | undefined;
            if (rotatedContentKeyFingerprint) {
                const rotated = await createRotatedEncryption({ contentKeyFingerprint: rotatedContentKeyFingerprint,
                    signingKeyFingerprint: identity.signingKeyFingerprint });
                encryption = rotated.encryption;
                if (isLegacyAuthCredentials(material) && material.recoveryLocator && !material.legacyContentKey) {
                    const { isCurrent, profile, homeId } = rotated;
                    const secret = decodeBase64(material.secret, 'base64url');
                    const assertCurrent = () => {
                        params.onAdmission?.signal?.throwIfAborted();
                        if (!isCurrent()) throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
                    };
                    try {
                        // This read can fail while the sign-in itself is still valid.
                        const transport = createCapturedServerReadTransport({ serverId, credentials: owner.requestCredentials,
                            profile, isCurrent, recoverStoredCredentials: false });
                        legacyContentKey = await readOriginalRecoveryContentKey({
                            request: (path, init, options) => transport.read(path, { ...init, signal: params.onAdmission?.signal }, options, bufferResponse),
                            homeId, accountId, locator: decodeBase64(material.recoveryLocator, 'base64url'), secret, assertCurrent,
                        });
                    } catch (error) {
                        encryption.retireAccountMaterial();
                        if (!params.onAdmission && isCurrent()) {
                            const { publishAppliedAccountRecoveryHistoryFailure } = await import('@/sync/runtime/orchestration/connectionManager');
                            if (isCurrent()) publishAppliedAccountRecoveryHistoryFailure({ serverId, serverUrl }, owner.requestCredentials, error);
                        }
                        throw error;
                    } finally {
                        secret.fill(0);
                    }
                }
                encryption.bindOwnSessionKeyRefresh(async (sessionId, expectedDataKey) => {
                    const { ensureOwnSessionDataKeyCurrent } = await import('@/sync/api/session/refreshOwnSessionDataKey');
                    return await ensureOwnSessionDataKeyCurrent({ scope: { serverId, accountId }, sessionId, isCurrent: rotated.isCurrent, expectedDataKey });
                });
            } else {
                if (!resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials: material, accountCurrentness: identity })) {
                    throw new AccountEncryptionMaterialUnavailableError('Account material does not match the persisted key binding');
                }
                encryption = await createEncryptionFromAuthCredentials(material);
            }
            if (!isOwnerCurrent(owner)) {
                encryption.retireAccountMaterial();
                throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
            }
            encryption.configureNativeCryptoWorker({ scope: {
                accountId, serverId, generation: 0,
            } });
            encryption.bindAccountMaterialCurrentness(() => isOwnerCurrent(owner) && owner.identity?.mode === 'e2ee');
            owner.encryption = encryption;
            // Encryption is on again with the keys this device kept: they count again.
            if (legacyContentKey || readAccountE2eeCustody(material) === 'historical') {
                fireAndForget(import('@/sync/ops/account/accountE2eeMaterialCustody').then(({ followAccountEncryptionChange }) =>
                    followAccountEncryptionChange({ credentials: owner.requestCredentials, target: { serverUrl, serverId }, custody: 'active', legacyContentKey })),
                { tag: 'scopedAccountEncryption.keptKeysCountAgain' });
            }
            return encryption;
        } catch (error) {
            // No material has been published by a failed initialization. Drop
            // only that unopened slot so the next resolve can try again.
            if (owners.get(owner.serverId) === owner) owners.delete(owner.serverId);
            owner.unsubscribeMode();
            throw error;
        }
    });
    owner = { serverId, serverUrl, credentials, material, requestCredentials: material, credentialScopeKey,
        identity: null, encryption: null, historicalReader: null, pending,
        identityInvalidated: false, checkingIdentity: null, readIdentity: null, unsubscribeMode: () => {} };
    owners.set(serverId, owner);
    return await pending;
}
