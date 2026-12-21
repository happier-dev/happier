import {
    AccountEncryptionMaterialUnavailableError,
    createEncryptionFromAuthCredentials,
} from '@/auth/encryption/createEncryptionFromAuthCredentials';
import {
    areCredentialsEqual,
    isDataKeyAuthCredentials,
    isLegacyAuthCredentials,
    isRotatedContentAuthCredentials,
    readAccountE2eeCustody,
    type AuthCredentials,
} from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { retainsObservedHomeCredential, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { homeAdmissionCarrierVerdict, readHomeAdmissionExplicitRefusal, readHomeAdmissionRequestRejection, type HomeAdmissionReadObservation } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { parseToken } from '@/utils/auth/parseToken';
import { createCapturedServerReadTransport, type CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { lendHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { bindAccountEncryptionObservation, captureAccountEncryptionObservationForHome,
    matchesAccountEncryptionObservationCredentials } from '@/sync/http/accountEncryptionObservationBinding';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';

import type { Encryption } from './encryption';
import { createScopedRecoveryHistoryReader } from './readScopedRecoveryHistory';

type AccountEncryptionOwner = {
    serverId: string;
    serverUrl: string;
    credentials: AuthCredentials;
    material: AuthCredentials;
    requestCredentials: AuthCredentials;
    credentialScopeKey: string;
    identity: AccountEncryptionIdentity | null;
    encryption: Encryption | null;
    pending: Promise<Encryption | null>;
    identityInvalidated: boolean;
    checkingIdentity: Promise<Encryption | null> | null;
    readIdentity: ((onAdmission?: HomeAdmissionReadObservation) => Promise<AccountEncryptionIdentity>) | null;
    unsubscribeMode: () => void;
};

// Retain the Account's existing Encryption owner, not a second envelope/key cache.
// Every Machine/Session read still admits its own fresh row and access identity.
const owners = new Map<string, AccountEncryptionOwner>();

function isOwnerCurrent(owner: AccountEncryptionOwner): boolean {
    return owners.get(owner.serverId) === owner
        && areCredentialsEqual(owner.material, owner.credentials);
}

function retireOwner(owner: AccountEncryptionOwner): void {
    if (owners.get(owner.serverId) === owner) owners.delete(owner.serverId);
    owner.unsubscribeMode();
    owner.encryption?.retireAccountMaterial();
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
                const identity = await previous.readIdentity(params.onAdmission);
                if (!isOwnerCurrent(previous)) {
                    throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
                }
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
            owner.readIdentity = async (onAdmission) => {
                // Material survives access renewal. Use the current bearer for each demanded identity read.
                const credentials = owner.requestCredentials;
                const observation = captureAccountEncryptionObservationForHome({ serverId, endpointUrl: serverUrl, credentials });
                const transport = createCapturedServerReadTransport({ serverId, credentials,
                    profile: getServerProfileById(serverId) ?? { serverUrl }, accountEncryptionObservation: observation,
                    ...(onAdmission ? {
                        isCurrent: onAdmission.isCurrent,
                        onCarrier: result => onAdmission.publish(homeAdmissionCarrierVerdict(result)),
                        onAuthenticationRefusal: async (response: Response) => {
                            const refusal = await readHomeAdmissionExplicitRefusal(response);
                            if (refusal) onAdmission.publish(refusal);
                        },
                    } : {}),
                });
                let rejectedResponse: Response | null = null;
                const readTransport: CapturedServerReadTransport = onAdmission
                    ? lendHttpConditionalTransportScope({
                        serverId: transport.serverId,
                        ...(transport.scope ? { scope: transport.scope } : {}),
                        get key() { return transport.key; },
                        ...(transport.sharedReadKey !== undefined ? { get sharedReadKey() { return transport.sharedReadKey; } } : {}),
                        read: (path, init, options, consumeResponse) => transport.read(path, init, options, async response => {
                            const copy = await bufferResponse(response);
                            if (!copy.ok) rejectedResponse = copy.clone();
                            return await consumeResponse(copy);
                        }),
                    }, transport)
                    : transport;
                const request = bindAccountEncryptionObservation(async (path: string, init?: RequestInit) =>
                    transport.read(path, init, { includeAuth: false, retry: 'none' }, async response => {
                        const copy = await bufferResponse(response);
                        if (onAdmission && !copy.ok) rejectedResponse = copy.clone();
                        return copy;
                    }), observation);
                try {
                    const identity = await fetchAccountEncryptionIdentity(credentials, { request, readTransport, usage: 'identity',
                        ...(onAdmission?.signal ? { signal: onAdmission.signal } : {}) });
                    onAdmission?.publish({ kind: 'ready' });
                    return identity;
                } catch (error) {
                    if (onAdmission) {
                        const failure = readHomeAdmissionRequestRejection(error);
                        const refusal = rejectedResponse && (!failure || !failure.retryable)
                            ? await readHomeAdmissionExplicitRefusal(rejectedResponse) : null;
                        const verdict = refusal ?? failure;
                        if (verdict) onAdmission.publish(verdict);
                    }
                    throw error;
                }
            };
            const identity = params.observedIdentity ?? await owner.readIdentity(params.onAdmission);
            if (!isOwnerCurrent(owner)) {
                throw new AccountEncryptionMaterialUnavailableError('Captured Account encryption material was retired');
            }
            owner.identity = identity;
            if (identity.mode === 'plain') return null;
            const accountId = parseToken(material.token);
            const rotatedContentKeyFingerprint = identity.rotatedContentKeyFingerprint;
            let encryption: Encryption;
            if (rotatedContentKeyFingerprint) {
                const profile = getServerProfileById(serverId);
                const homeId = profile?.serverIdentityId;
                if (!accountId || !homeId || !identity.signingKeyFingerprint) {
                    throw new AccountEncryptionMaterialUnavailableError('The admitted recovery binding requires an exact Home and Account');
                }
                const signingKeyFingerprint = identity.signingKeyFingerprint;
                const isCurrent = () => isOwnerCurrent(owner) && owner.identity === identity;
                const transport = createCapturedServerReadTransport({ serverId, credentials: material, profile, isCurrent });
                encryption = await createEncryptionFromAuthCredentials(material, {
                    contentKeyFingerprint: rotatedContentKeyFingerprint, signingKeyFingerprint,
                    readHistory: createScopedRecoveryHistoryReader({ transport, isCurrent, homeId, accountId,
                        ...(isLegacyAuthCredentials(material) ? {
                            recovery: { locator: material.recoveryLocator, secret: material.secret },
                        } : {}),
                        signingKeyFingerprint, rotatedContentKeyFingerprint }),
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
        identity: null, encryption: null, pending,
        identityInvalidated: false, checkingIdentity: null, readIdentity: null, unsubscribeMode: () => {} };
    owners.set(serverId, owner);
    return await pending;
}
