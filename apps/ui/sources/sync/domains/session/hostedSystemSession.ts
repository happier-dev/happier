import { SESSION_METADATA_LAYOUT_VERSION_V1, createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1, type SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { V2SessionByIdResponseSchema, type V2SessionByIdResponse } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_RECORD_ASSOCIATION_CONFLICT } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1, addSessionInitialAccessShareStatement,
    materializeSessionInitialAccessCreateFields,
    SessionInitialAccessEnvelopeHostError, type SessionDisplayProjectionV1,
    type SessionInitialAccessMaterializedV1, type SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions';
import { PREPARE_INITIAL_SESSION_GRANT_RECIPIENT_PATH_V1, SessionAccessErrorCodeV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { AccountRecipientKeyUnavailableError, readResourceBirthRecipientStateV1, requireAccountSealCurrentnessProofV1, requireOwnAccountSealRecipientV1, resolveResourceBirthEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { projectUsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import type { UsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageTimingV1';
import { SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE, SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { projectAutomationSessionLifecycleLaunchProfileId } from '@happier-dev/protocol/automations/automationSessionLifecycle';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import { encodeBase64 } from '@/encryption/base64';
import type { EnsureSessionVisibleForRouteResult } from '@/sync/domains/session/sessionRouteHydrationState';
import { randomUUID } from '@/platform/randomUUID';
import type { Encryptor } from '@/sync/encryption/encryptor';
import { createResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { createSessionDisplayCrypto, resolveSessionOwnerContentForWrite, type SessionOwnerWriteContent } from '@/sync/encryption/sessionDisplayCrypto';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import type {
    ServerAccountRequestAuthority,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

type HostedSystemSessionEncryption = Readonly<{
    openEncryption(dataEncryptionKey: Uint8Array | null): Promise<Encryptor>;
    borrowAdmittedRotatedContentRoot?(fingerprint: string): Promise<Uint8Array | undefined>;
    readOwnAccountXWingPublicKey?(): Promise<Uint8Array | undefined>;
    sealOwnResourceDataKey(key: Uint8Array, owner: Readonly<{ custody: 'content-root' | 'predecessor'; purpose: 'session' }>): Promise<Uint8Array | null>;
}>;

export type SessionCreateOrLoadInput = Readonly<{
    credentials: AuthCredentials;
    accountMode: 'plain' | 'e2ee';
    encryption: HostedSystemSessionEncryption | null;
    selfBirthTarget?: Readonly<{ machineId: string; installationId: string }>;
    ownDevicesOnly?: true;
    recipientHomeId?: string;
    accountOwnerContent: SessionOwnerWriteContent;
    tag: string;
    recordAssociationKey?: SessionSpawnNewInputV2['recordAssociationKey'];
    metadata: Readonly<Record<string, unknown>>;
    organizationPlacement?: SessionSpawnNewInputV2['organizationPlacement'];
    initialAccess?: SessionSpawnNewInputV2['initialAccess'];
    primaryTeamId?: SessionSpawnNewInputV2['primaryTeamId'];
    teamCredentialBindings?: SessionSpawnNewInputV2['teamCredentialBindings'];
    manager?: SessionSpawnNewInputV2['manager'];
    randomBytes(length: number): Uint8Array;
    request(path: string, init: RequestInit): Promise<Response>;
    assertCurrent(): void;
}>;
export type SessionCreateOrLoadResult = Readonly<{
    session: V2SessionByIdResponse['session'];
    disposition: 'created' | 'rejoined';
}>;

export type EnsureHostedSystemSessionInput = Readonly<{
    scopeKey: string;
    credentials: AuthCredentials;
    encryption: HostedSystemSessionEncryption | null;
    serverBasis: Readonly<{
        serverId: string;
        generation: number;
    }>;
    authority: ServerAccountRequestAuthority;
    homeIdentityId?: string | null;
    tag: string;
    metadata: Readonly<Record<string, unknown>>;
}>;

type HostedSystemSessionEnsurerDeps = Readonly<{
    fetchAccountEncryptionCurrentness(
        credentials: AuthCredentials,
        request: ServerAccountRequestAuthority['request'],
    ): Promise<Pick<AccountEncryptionIdentity, 'mode'> & Partial<AccountEncryptionIdentity>>;
    randomBytes(length: number): Uint8Array;
    request(
        path: string,
        init: RequestInit,
        authority: Readonly<{
            expectedActiveServer: EnsureHostedSystemSessionInput['serverBasis'];
        }>,
    ): Promise<Response>;
    hydrate(
        sessionId: string,
        authority: ServerAccountRequestAuthority,
    ): Promise<EnsureSessionVisibleForRouteResult>;
    isScopeCurrent(scopeKey: string): boolean;
}>;

export type HostedSystemSessionEnsureResult = Readonly<{
    sessionId: string;
}>;

type HostedSystemSessionCreateBody = Readonly<{
    tag: string;
    preparedFinalSessionId?: string;
    recordAssociationKey?: SessionSpawnNewInputV2['recordAssociationKey'];
    organizationPlacement?: SessionSpawnNewInputV2['organizationPlacement'];
    initialAccess?: SessionInitialAccessMaterializedV1;
    primaryTeamId?: SessionSpawnNewInputV2['primaryTeamId'];
    teamCredentialBindings?: SessionSpawnNewInputV2['teamCredentialBindings'];
    manager?: SessionSpawnNewInputV2['manager'];
    metadataLayoutVersion: typeof SESSION_METADATA_LAYOUT_VERSION_V1;
    sharedMetadata: Readonly<{ ciphertext: string }>;
    ownerMetadata: SessionOwnerMetadataEnvelopeV1;
    displayProjectionV1: SessionDisplayProjectionV1;
    agentState: null;
    usageTimingV1: UsageSessionTimingV1;
    dataEncryptionKey: string | null;
    encryptionMode: 'plain' | 'e2ee';
}>;

function createMetadataPrivacyUpgradeRequiredError(
    unsupportedFields: readonly string[],
): Error & {
    code: 'metadata_privacy_upgrade_required';
    retryable: false;
    unsupportedFields: readonly string[];
} {
    return Object.assign(
        new Error('Hosted system session metadata is not supported by layout 1'),
        {
            code: 'metadata_privacy_upgrade_required' as const,
            retryable: false as const,
            unsupportedFields,
        },
    );
}

async function buildCreateBody(
    input: SessionCreateOrLoadInput,
): Promise<HostedSystemSessionCreateBody> {
    const accessFields = {
        ...(input.initialAccess === undefined ? {} : { initialAccess: input.initialAccess }),
        ...(input.primaryTeamId === undefined ? {} : { primaryTeamId: input.primaryTeamId }),
    };
    const metadata = addSessionInitialAccessShareStatement(input.metadata, accessFields, input.accountMode);
    // Birth authors no AgentState; null on the storage wire is known empty here.
    const usageTimingV1 = projectUsageSessionTimingV1({ metadata, agentState: {} });
    const readRecipient = async (accountId: string): Promise<unknown> => {
        input.assertCurrent();
        const response = await input.request(PREPARE_INITIAL_SESSION_GRANT_RECIPIENT_PATH_V1, {
            method: 'POST', headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipientAccountId: accountId, primaryTeamId: input.primaryTeamId }),
        });
        const body: unknown = await response.json();
        input.assertCurrent();
        if (response.ok) return body;
        const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, body);
        if (scopeDenial) throw new SessionInitialAccessEnvelopeHostError(scopeDenial.errorCode, response.status);
        const rejection = SessionAccessErrorCodeV1Schema.safeParse(body && typeof body === 'object' && 'error' in body ? body.error : undefined);
        if (rejection.success) throw Object.assign(new Error(rejection.data), { code: rejection.data, status: response.status });
        if (response.status === 401 || response.status === 403) throw new SessionInitialAccessEnvelopeHostError('not_authenticated', response.status);
        if (response.status === 404) throw new SessionInitialAccessEnvelopeHostError('unsupported_action', 404);
        throw new SessionInitialAccessEnvelopeHostError('session_access_request_failed', response.status);
    };
    const buildAccess = async (sessionDataKey: Uint8Array | null) => ({
        ...(input.recordAssociationKey === undefined ? {} : { recordAssociationKey: input.recordAssociationKey }),
        ...(input.organizationPlacement === undefined ? {} : { organizationPlacement: input.organizationPlacement }),
        ...(input.teamCredentialBindings === undefined ? {} : { teamCredentialBindings: input.teamCredentialBindings }),
        ...(input.manager === undefined ? {} : { manager: input.manager }),
        ...await materializeSessionInitialAccessCreateFields({ fields: accessFields, sessionEncryptionMode: input.accountMode,
            sessionDataKey, randomBytes: input.randomBytes, homeId: input.recipientHomeId, readRecipient,
        }),
    });
    const sharedMetadata = projectSessionSharedMetadataV1({
        metadata,
        agentState: null,
    });
    const ownerMetadata = createSessionOwnerMetadataV1({
        metadata,
    });
    if (!ownerMetadata.ok) {
        throw createMetadataPrivacyUpgradeRequiredError(
            ownerMetadata.unsupportedFields,
        );
    }
    const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata: ownerMetadata.ownerMetadata });
    const ownerDisplay = display.owner;
    if (!ownerDisplay) throw new Error('Hosted system session owner display projection failed');
    const buildDisplayProjection = async (encryptor?: Encryptor): Promise<SessionDisplayProjectionV1> => {
        const crypto = createSessionDisplayCrypto({
            sessionMode: input.accountMode,
            accountMode: input.accountMode,
            credentials: input.credentials,
            accountOwnerContent: input.accountOwnerContent,
            sessionEncryption: encryptor ? {
                encryptRaw: async (payload) => {
                    const [encrypted] = await encryptor.encrypt([payload]);
                    if (!encrypted) throw new Error('Hosted system session display encryption failed');
                    return encodeBase64(encrypted, 'base64');
                },
            } : null,
        });
        return {
            v: 1,
            sourceMetadataVersion: 0,
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            shared: await crypto.encodeSharedDisplay(display.shared),
            owner: crypto.encodeOwnerDisplay(ownerDisplay),
        };
    };
    if (input.accountMode === 'plain') {
        return {
            ...await buildAccess(null),
            tag: input.tag,
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            sharedMetadata: {
                ciphertext: JSON.stringify(sharedMetadata),
            },
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(
                ownerMetadata.ownerMetadata,
            ),
            displayProjectionV1: await buildDisplayProjection(),
            agentState: null,
            usageTimingV1,
            dataEncryptionKey: null,
            encryptionMode: 'plain',
        };
    }

    const encryption = input.encryption;
    const { material, writePolicy } = input.accountOwnerContent;
    if (!encryption || !material) {
        throw new Error('Account encryption material is required to create an E2EE hosted system session');
    }
    const custody = input.selfBirthTarget || input.ownDevicesOnly ? 'content-root' : 'predecessor';
    const resourceKey = await createResourceDataKey({
        mode: 'e2ee',
        encryptDataEncryptionKey: (dataKey) => encryption.sealOwnResourceDataKey(dataKey, { custody, purpose: 'session' }),
    });
    if (!resourceKey || resourceKey.mode !== 'e2ee') {
        throw new Error('Account encryption material is required to create an E2EE hosted system session');
    }
    const encryptor = await encryption.openEncryption(resourceKey.dataKey);
    const [encryptedSharedMetadata] = await encryptor.encrypt([sharedMetadata]);
    if (!encryptedSharedMetadata) {
        throw new Error('Hosted system session metadata encryption failed');
    }

    const preparedFinalSessionId = randomUUID();
    return {
        ...await buildAccess(resourceKey.dataKey),
        tag: input.tag,
        preparedFinalSessionId,
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        sharedMetadata: {
            ciphertext: encodeBase64(encryptedSharedMetadata, 'base64'),
        },
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            material,
            writePolicy,
            ownerMetadata: { ...ownerMetadata.ownerMetadata, sessionId: preparedFinalSessionId },
            randomBytes: input.randomBytes,
        }),
        displayProjectionV1: await buildDisplayProjection(encryptor),
        agentState: null,
        usageTimingV1,
        dataEncryptionKey: resourceKey.dataEncryptionKey,
        encryptionMode: 'e2ee',
    };
}

/** Existing UI Session POST owner; callers consume the server-selected create/rejoin row. */
export async function createSessionCreateOrLoad(input: SessionCreateOrLoadInput): Promise<SessionCreateOrLoadResult> {
    input.assertCurrent();
    const body = await buildCreateBody(input);
    input.assertCurrent();
    const headers = new Headers({ 'Content-Type': 'application/json' });
    headers.set('Authorization', `Bearer ${input.credentials.token}`);
    const { profileId, machineId } = input.metadata;
    const launchTarget = input.selfBirthTarget ?? (typeof machineId === 'string' && typeof profileId === 'string'
        ? { machineId } : undefined);
    if (launchTarget) headers.set(SESSION_LAUNCH_HEADER_V1, JSON.stringify({
        ...launchTarget,
        ...(typeof profileId === 'string' ? { profileDigest: projectAutomationSessionLifecycleLaunchProfileId(profileId) } : {}),
    }));
    const response = await input.request('/v1/sessions', {
        method: 'POST', headers, body: JSON.stringify(body),
    });
    const responsePayload: unknown = await response.json().catch(() => null);
    input.assertCurrent();
    const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, responsePayload);
    if (scopeDenial) throw new HappyError(scopeDenial.error, false, {
        status: response.status, kind: 'auth', code: scopeDenial.errorCode,
        cause: { ...scopeDenial, effectAttempted: false },
    });
    if (response.status === 409 && responsePayload && typeof responsePayload === 'object'
        && Reflect.get(responsePayload, 'error') === SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE) {
        throw new HappyError('Selected Machine needs the current content key', true, {
            status: 409, kind: 'config', code: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE,
        });
    }
    if (response.status === 409 && responsePayload && typeof responsePayload === 'object'
        && Reflect.get(responsePayload, 'error') === SESSION_RECORD_ASSOCIATION_CONFLICT) {
        throw new HappyError('Session creation correspondence conflicts', false, {
            status: response.status, kind: 'server', code: SESSION_RECORD_ASSOCIATION_CONFLICT,
        });
    }
    if (response.status === 409 && responsePayload && typeof responsePayload === 'object'
        && Reflect.get(responsePayload, 'code') === 'metadata_privacy_upgrade_required') {
        throw new HappyError('Session owner encryption format must be upgraded', false, {
            status: response.status, kind: 'config', code: 'metadata_privacy_upgrade_required',
        });
    }
    if (!response.ok) {
        const rejection = SessionAccessErrorCodeV1Schema.safeParse(responsePayload && typeof responsePayload === 'object'
            && 'error' in responsePayload ? responsePayload.error : undefined);
        if (rejection.success) throw Object.assign(new Error(rejection.data), { code: rejection.data, status: response.status });
        throw new Error(`Session create/load failed (${response.status})`);
    }
    const parsed = V2SessionByIdResponseSchema.safeParse(responsePayload);
    if (!parsed.success || parsed.data.session.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1
        || parsed.data.session.ownerMetadata == null || !Object.hasOwn(parsed.data.session, 'agentState')) {
        throw new Error('Invalid Session create/load response');
    }
    const created = responsePayload !== null && typeof responsePayload === 'object'
        ? Reflect.get(responsePayload, 'created') : undefined;
    if (typeof created !== 'boolean') throw new Error('Invalid Session create/load disposition');
    // A rejoin returns the actual row's envelope; the candidate key is never a launch result.
    return { session: parsed.data.session, disposition: created ? 'created' as const : 'rejoined' as const };
}

export function createHostedSystemSessionEnsurer(deps: HostedSystemSessionEnsurerDeps): Readonly<{
    ensure(input: EnsureHostedSystemSessionInput): Promise<HostedSystemSessionEnsureResult>;
}> {
    const inFlightByScopeAndTag = new Map<string, Promise<HostedSystemSessionEnsureResult>>();

    const ensureOnce = async (
        input: EnsureHostedSystemSessionInput,
        olderKeyRefusal?: HappyError,
    ): Promise<HostedSystemSessionEnsureResult> => {
        const assertCurrent = () => {
            if (!deps.isScopeCurrent(input.scopeKey)) throw new Error('Hosted system session account scope changed');
        };
        assertCurrent();
        const identity = await deps.fetchAccountEncryptionCurrentness(input.credentials, input.authority.request);
        assertCurrent();
        const ownerDevices = identity.mode === 'e2ee' && typeof input.metadata.machineId !== 'string';
        const format = resolveResourceBirthEnvelopeV1({
            mode: identity.mode, accountRecipient: readResourceBirthRecipientStateV1(identity), custody: 'local-root',
        });
        if (format.kind === 'unavailable') throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        let ownDevicesOnly = ownerDevices && format.kind === 'self' && Boolean(identity.rotatedContentKeyFingerprint);
        if (ownerDevices && format.kind === 'self' && !ownDevicesOnly) {
            const xWingPublicKey = await input.encryption?.readOwnAccountXWingPublicKey?.();
            // Home can rejoin an existing tag from a predecessor candidate. It refuses to write one.
            if (xWingPublicKey) {
                if (!input.homeIdentityId) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
                await requireOwnAccountSealRecipientV1({
                    signedXWingRecipient: requireAccountSealCurrentnessProofV1(identity), homeId: input.homeIdentityId,
                    own: { accountId: input.authority.scope.accountId, xWingPublicKey },
                });
                ownDevicesOnly = true;
            }
            assertCurrent();
        }
        if (olderKeyRefusal && !ownDevicesOnly) throw olderKeyRefusal;
        const accountOwnerContent = await resolveSessionOwnerContentForWrite({ credentials: input.credentials,
            identity, encryption: input.encryption, serverId: input.serverBasis.serverId });
        let created: SessionCreateOrLoadResult;
        try {
            created = await createSessionCreateOrLoad({
                ...input, accountMode: identity.mode, randomBytes: deps.randomBytes, assertCurrent,
                ...(ownDevicesOnly ? { ownDevicesOnly: true } : {}),
                request: (path, init) => deps.request(path, init, { expectedActiveServer: input.serverBasis }),
                accountOwnerContent,
            });
        } catch (error) {
            // The Account can move to the current key format while this Session is prepared with the older one.
            // Home then stores nothing, so read the Account again and prepare the Session once more.
            if (!olderKeyRefusal && identity.mode === 'e2ee' && !ownDevicesOnly
                && error instanceof HappyError && error.code === 'metadata_privacy_upgrade_required') {
                return await ensureOnce(input, error);
            }
            throw error;
        } finally {
            accountOwnerContent.release?.();
        }
        const sessionId = created.session.id;
        const hydration = await deps.hydrate(sessionId, input.authority);
        if (
            hydration.kind !== 'available'
            || hydration.sessionId !== sessionId
        ) {
            throw new Error(`Hosted system session ${sessionId} could not be hydrated`);
        }
        if (!deps.isScopeCurrent(input.scopeKey)) {
            throw new Error('Hosted system session account scope changed');
        }
        return { sessionId };
    };

    return Object.freeze({
        ensure(input: EnsureHostedSystemSessionInput): Promise<HostedSystemSessionEnsureResult> {
            const scopeKey = input.scopeKey.trim();
            const tag = input.tag.trim();
            const serverId = input.serverBasis.serverId.trim();
            const generation = input.serverBasis.generation;
            if (
                !scopeKey
                || !tag
                || !serverId
                || !Number.isSafeInteger(generation)
                || generation < 0
            ) {
                return Promise.reject(new Error(
                    'Hosted system session scope, tag, and server basis are required',
                ));
            }
            const key = `${scopeKey}\u0000${tag}\u0000${serverId}\u0000${generation}`;
            const existing = inFlightByScopeAndTag.get(key);
            if (existing) return existing;

            const promise = ensureOnce({
                ...input,
                scopeKey,
                tag,
                serverBasis: { serverId, generation },
            });
            inFlightByScopeAndTag.set(key, promise);
            void promise.finally(() => {
                if (inFlightByScopeAndTag.get(key) === promise) {
                    inFlightByScopeAndTag.delete(key);
                }
            }).catch(() => undefined);
            return promise;
        },
    });
}
