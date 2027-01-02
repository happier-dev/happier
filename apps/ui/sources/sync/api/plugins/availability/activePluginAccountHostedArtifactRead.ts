import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { readBundledHostedWebArtifactPolicy } from '@/sync/domains/plugins/availability/bundledAppExactArtifactSource';
import { requireOwnAccountSealRecipientV1, resolveResourceBirthEnvelopeV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { SAVED_CONTENT_AUTHORSHIP_REQUIRED } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, resolveArtifactDataKeyPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodeBase64 } from '@/encryption/base64';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { needsPairingContentRelink, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { randomUUID } from '@/platform/randomUUID';
import { fetchAccountEncryptionCurrentness, fetchAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
import { apiSocket } from '@/sync/api/session/apiSocket';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    openAccountArtifactStoredEnvelope,
    createAccountArtifactStoredEnvelope,
    type AccountArtifactEnvelopeKeySealer,
    type AccountArtifactEnvelopeKeyOpener,
} from '@/sync/domains/artifacts/accountArtifactEnvelope';
import type {
    PluginArtifactSourceCandidate,
} from '@/sync/domains/plugins/availability/artifactLease';
import { PluginArtifactSourceError } from '@/sync/domains/plugins/availability/artifactLease';
import {
    resolveAccountStoredContentCompatibilityHeaders,
    withAccountStoredContentCompatibilityRequestDeclaration,
    type AccountStoredContentCompatibilityHeaderResolution,
} from '@/sync/http/accountStoredContentCompatibility';
import {
    captureServerRequestAuthorityForServerAccountScope,
    type CapturedServerReadTransport,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import {
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityUiArtifactPublishActionInputV1Schema,
    PluginAvailabilityUiArtifactPublishActionOutputV1Schema,
    PluginAvailabilityUiArtifactReadActionInputV1Schema,
    PluginAvailabilityUiArtifactReadActionOutputV1Schema,
    PluginAvailabilityPackageAssetPublishActionInputV1Schema,
    PluginAvailabilityPackageAssetPublishActionOutputV1Schema,
    PackageAssetArchiveHeaderV1Schema,
    PackageAssetArchiveBodyV1Schema,
    normalizePackageAssetArchiveDescriptorV1,
    encodePackageAssetArchiveBodyV1,
    openPackageAssetArchiveV1,
    isPluginUiReleaseSlotCompatibleWithArtifactLinkV1,
    type PluginAvailabilityUiArtifactPublishActionInputV1,
    type PluginAvailabilityUiArtifactPublishActionOutputV1,
    type PluginAvailabilityUiArtifactReadActionInputV1,
    type PluginAvailabilityUiArtifactReadActionOutputV1,
    type PluginAvailabilityPackageAssetPublishActionInputV1,
    type PluginAvailabilityPackageAssetPublishActionOutputV1,
    type PackageAssetArchiveV1,
    type PackageAssetArchiveDescriptorV1,
} from '@happier-dev/protocol/plugins/availability';
import {
    openPluginUiArtifactArchive,
    preparePluginUiArtifactArchive,
    type PreparedPluginUiArtifactArchive,
    type PluginUiArtifactArchiveOpenedV1,
} from '@happier-dev/protocol/plugins/ui';

type AccountHostedArtifactServerSnapshot = Readonly<{
    serverId: string | null;
    serverUrl: string;
    generation: number;
}>;

type AccountHostedArtifactRequestAuthority = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    readTransport?: CapturedServerReadTransport;
    release?: () => Promise<void>;
    credentials?: AuthCredentials;
    decryptDataEncryptionKey?: AccountArtifactEnvelopeKeyOpener;
}>;

export type ActivePluginAccountHostedArtifactReadInput = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    release: PluginAvailabilityUiArtifactReadActionInputV1['release'];
    slot: Readonly<{
        contributionId: PluginAvailabilityUiArtifactReadActionInputV1['contributionId'];
        artifactId: PluginAvailabilityUiArtifactReadActionInputV1['artifactId'];
        tier: PluginAvailabilityUiArtifactReadActionInputV1['tier'];
        platform: PluginAvailabilityUiArtifactReadActionInputV1['platform'];
    }>;
    expectedAccountArtifactId: string;
    expectedArtifactDigest: string;
    signal?: AbortSignal;
}>;

/**
 * A prospective Account release slot is resolved by its exact release and
 * declared digest. Availability returns the canonical Artifact link only when
 * that slot currently exists, so callers never infer an Artifact id from an
 * incumbent intent or a marketplace record.
 */
export type ActivePluginAccountHostedArtifactTargetReadInput = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    release: PluginAvailabilityUiArtifactReadActionInputV1['release'];
    slot: Readonly<{
        contributionId: PluginAvailabilityUiArtifactReadActionInputV1['contributionId'];
        artifactId: PluginAvailabilityUiArtifactReadActionInputV1['artifactId'];
        tier: PluginAvailabilityUiArtifactReadActionInputV1['tier'];
        platform: PluginAvailabilityUiArtifactReadActionInputV1['platform'];
    }>;
    expectedArtifactDigest: string;
    signal?: AbortSignal;
}>;

// Action refusal codes belong to the server producer and pass through unchanged.
type ActivePluginAccountHostedArtifactUnavailableCode = string;

type ActivePluginAccountHostedArtifactUnavailable = Readonly<{
    kind: 'unavailable';
    code: ActivePluginAccountHostedArtifactUnavailableCode;
}>;

export type ActivePluginAccountHostedArtifactReadResult =
    | Readonly<{
        kind: 'available';
        value: Readonly<{
            link: PluginAvailabilityUiArtifactReadActionOutputV1['link'];
            archive: PluginUiArtifactArchiveOpenedV1;
        }>;
    }>
    | ActivePluginAccountHostedArtifactUnavailable;

export type ActivePluginAccountHostedArtifactReader = Readonly<{
    read: (
        input: ActivePluginAccountHostedArtifactReadInput,
    ) => Promise<ActivePluginAccountHostedArtifactReadResult>;
    /** Reads one exact prospective release slot and returns its canonical link. */
    readTarget: (
        input: ActivePluginAccountHostedArtifactTargetReadInput,
    ) => Promise<ActivePluginAccountHostedArtifactReadResult>;
}>;

export type ActivePluginAccountHostedArtifactReaderDependencies = Readonly<{
    captureLifetime: () => ActiveServerAccountScopeLifetime | null;
    getServerSnapshot: () => AccountHostedArtifactServerSnapshot;
    captureRequestAuthority: (input: Readonly<{
        scope: ServerAccountScope;
        activeRequest: (path: string, init?: RequestInit) => Promise<Response>;
    }>) => Promise<AccountHostedArtifactRequestAuthority>;
    readAccountIdentity: (input: Readonly<{
        authority: AccountHostedArtifactRequestAuthority;
        signal: AbortSignal;
    }>) => Promise<AccountEncryptionIdentity>;
    readAccountCurrentness: (input: Readonly<{
        authority: AccountHostedArtifactRequestAuthority;
        signal: AbortSignal;
    }>) => Promise<AccountEncryptionCurrentnessResponse>;
    resolveStoredContentCompatibility: (
        input: HeadersInit,
        params: Readonly<{ serverUrl: string }>,
    ) => AccountStoredContentCompatibilityHeaderResolution;
}>;

export type ActivePluginAccountHostedArtifactPublishInput = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    release: PluginAvailabilityUiArtifactPublishActionInputV1['release'];
    slot: PluginAvailabilityUiArtifactPublishActionInputV1['slot'];
    artifactGraph: unknown;
    files: readonly Readonly<{
        relativePath: string;
        bytes: Uint8Array;
    }>[];
    signal?: AbortSignal;
}>;

export type ActivePluginAccountHostedArtifactPublishResult =
    | Readonly<{
        kind: 'published';
        value: PluginAvailabilityUiArtifactPublishActionOutputV1;
    }>
    | ActivePluginAccountHostedArtifactUnavailable;

export type ActivePluginAccountPackageAssetsPublishInput = Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    release: PluginAvailabilityPackageAssetPublishActionInputV1['release'];
    archive: PackageAssetArchiveV1;
    signal?: AbortSignal;
}>;

export type ActivePluginAccountPackageAssetsPublishResult =
    | Readonly<{ kind: 'published'; value: PluginAvailabilityPackageAssetPublishActionOutputV1 }>
    | ActivePluginAccountHostedArtifactUnavailable;

export type ActivePluginAccountHostedArtifactPublisher = Readonly<{
    publish: (
        input: ActivePluginAccountHostedArtifactPublishInput,
    ) => Promise<ActivePluginAccountHostedArtifactPublishResult>;
    publishPackageAssets: (
        input: ActivePluginAccountPackageAssetsPublishInput,
    ) => Promise<ActivePluginAccountPackageAssetsPublishResult>;
}>;

export type ActivePluginAccountHostedArtifactPublisherDependencies =
    ActivePluginAccountHostedArtifactReaderDependencies;

function unavailable(
    code: ActivePluginAccountHostedArtifactUnavailableCode,
): ActivePluginAccountHostedArtifactUnavailable {
    return Object.freeze({ kind: 'unavailable', code });
}

function sameServerSnapshot(
    left: AccountHostedArtifactServerSnapshot,
    right: AccountHostedArtifactServerSnapshot,
): boolean {
    return left.serverId === right.serverId && left.generation === right.generation;
}

function readCurrentnessCode(input: Readonly<{
    requestedLifetime: ActiveServerAccountScopeLifetime;
    capturedLifetime: ActiveServerAccountScopeLifetime;
    serverSnapshot: AccountHostedArtifactServerSnapshot;
    getServerSnapshot: () => AccountHostedArtifactServerSnapshot;
}>): Extract<ActivePluginAccountHostedArtifactReadResult, { kind: 'unavailable' }>['code'] | null {
    if (!input.requestedLifetime.isCurrent() || !input.capturedLifetime.isCurrent()) {
        return 'account_scope_changed';
    }
    return sameServerSnapshot(input.getServerSnapshot(), input.serverSnapshot)
        ? null
        : 'server_generation_changed';
}

function responseMatchesExpected(input: Readonly<{
    response: PluginAvailabilityUiArtifactReadActionOutputV1;
    request: PluginAvailabilityUiArtifactReadActionInputV1;
    expectedAccountArtifactId: string | null;
    expectedArtifactDigest: string;
}>): boolean {
    const { link } = input.response;
    return link.release.pluginId === input.request.release.pluginId
        && link.release.version === input.request.release.version
        && link.contributionId === input.request.contributionId
        && link.tier === input.request.tier
        && link.platform === input.request.platform
        && link.artifactId === input.request.artifactId
        && (input.expectedAccountArtifactId === null || link.accountArtifactId === input.expectedAccountArtifactId)
        && link.artifactDigest === input.expectedArtifactDigest;
}

function archiveMatchesLink(input: Readonly<{
    archive: PluginUiArtifactArchiveOpenedV1;
    link: PluginAvailabilityUiArtifactReadActionOutputV1['link'];
}>): boolean {
    const graph = input.archive.artifactGraph;
    return graph.artifactId === input.link.artifactId
        && graph.tier === input.link.tier
        && graph.digest === input.link.artifactDigest
        && graph.hostUiApiRange === input.link.hostUiApiRange;
}

function archiveMatchesPublishSlot(input: Readonly<{
    archive: PreparedPluginUiArtifactArchive;
    slot: PluginAvailabilityUiArtifactPublishActionInputV1['slot'];
}>): boolean {
    const graph = input.archive.header.artifactGraph;
    return graph.artifactId === input.slot.artifactId
        && graph.tier === input.slot.tier
        && graph.digest === input.slot.artifactDigest
        && graph.hostUiApiRange === input.slot.hostUiApiRange;
}

function publishResponseMatchesExpected(input: Readonly<{
    response: PluginAvailabilityUiArtifactPublishActionOutputV1;
    request: PluginAvailabilityUiArtifactPublishActionInputV1;
}>): boolean {
    const { link } = input.response;
    return link.release.pluginId === input.request.release.pluginId
        && link.release.version === input.request.release.version
        && link.contributionId === input.request.slot.contributionId
        && link.tier === input.request.slot.tier
        && link.platform === input.request.slot.platform
        && link.artifactId === input.request.slot.artifactId
        && (input.response.outcome === 'rejoined' || link.accountArtifactId === input.request.accountArtifactId)
        && link.artifactDigest === input.request.slot.artifactDigest
        && isPluginUiReleaseSlotCompatibleWithArtifactLinkV1(input.request.slot, link);
}

async function resolveCurrentE2eeArtifactEnvelopeKeySealer(input: Readonly<{
    authority: AccountHostedArtifactRequestAuthority;
    currentness: AccountEncryptionCurrentnessResponse;
    serverId: string;
    accountId: string;
    sealAsOwner: boolean;
    signal: AbortSignal;
}>): Promise<Readonly<{
    encryptDataEncryptionKey: AccountArtifactEnvelopeKeySealer;
    expectedOwnerContentPublicKeyFingerprint?: string;
}> | null> {
    if (
        input.currentness.mode !== 'e2ee'
        || !input.currentness.contentKeyFingerprint
        || !input.authority.credentials
    ) {
        return null;
    }
    try {
        const credentials = input.authority.credentials;
        const homeId = resolvePortableServerIdentityForRoutingId(input.serverId);
        if (!homeId) return null;
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const xWingPublicKey = await encryption.readOwnAccountXWingPublicKey();
        const recipient = await requireOwnAccountSealRecipientV1({ signedXWingRecipient: input.currentness.signedXWingRecipient,
            homeId, own: xWingPublicKey ? { accountId: input.accountId, xWingPublicKey } : null });
        input.signal.throwIfAborted();
        // Both archive kinds are sealed for the same purpose.
        const purpose = resolveArtifactDataKeyPurposeV1(PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1);
        const format = resolveResourceBirthEnvelopeV1({ mode: input.currentness.mode, accountRecipient: 'current',
            custody: input.sealAsOwner ? 'local-root' : 'public-recipient' });
        return {
            encryptDataEncryptionKey: format.kind === 'self'
                ? dataKey => encryption.sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose })
                : async dataKey => decodeBase64((await sealAccountRecipientDataKey({ dataKey, purpose,
                    randomBytes: getRandomBytes, recipient })).encryptedDataKey, 'base64'),
            expectedOwnerContentPublicKeyFingerprint: recipient.recipient.bindingFingerprint,
        };
    } catch {
        return null;
    }
}

function defaultDependencies(): ActivePluginAccountHostedArtifactReaderDependencies {
    return {
        captureLifetime: captureActiveServerAccountScopeLifetime,
        getServerSnapshot: () => {
            const snapshot = getActiveServerSnapshot();
            return {
                serverId: snapshot.serverId,
                serverUrl: snapshot.serverUrl,
                generation: snapshot.generation,
            };
        },
        captureRequestAuthority: async ({ scope, activeRequest }) => {
            const authority = await captureServerRequestAuthorityForServerAccountScope({
                scope,
                activeRequest,
            });
            return Object.freeze({
                request: authority.request,
                ...(authority.readTransport ? { readTransport: authority.readTransport } : {}),
                release: authority.release,
                ...(authority.context.credentials
                    ? { credentials: authority.context.credentials }
                    : {}),
                ...(authority.context.encryption
                    ? {
                        decryptDataEncryptionKey: (value: string, dataKeyPurpose: Parameters<AccountArtifactEnvelopeKeyOpener>[1]) =>
                            authority.context.encryption!.decryptEncryptionKey(value, { ...scope, workClass: 'interactive', dataKeyPurpose }),
                    }
                    : {}),
            });
        },
        readAccountIdentity: async ({ authority, signal }) => {
            if (!authority.credentials) {
                throw new Error('Account credentials are unavailable for Artifact identity.');
            }
            return await fetchAccountEncryptionIdentity(authority.credentials, {
                request: authority.request,
                ...(authority.readTransport ? { readTransport: authority.readTransport } : {}),
                signal,
                usage: 'identity',
            });
        },
        readAccountCurrentness: async ({ authority, signal }) => {
            if (!authority.credentials) {
                throw new Error('Account credentials are unavailable for Artifact currentness.');
            }
            return await fetchAccountEncryptionCurrentness(authority.credentials, {
                request: (path, init) => authority.request(path, init),
                signal,
            });
        },
        resolveStoredContentCompatibility: (input, params) =>
            resolveAccountStoredContentCompatibilityHeaders(input, params),
    };
}

/**
 * The only active-Account reader for classified hosted UI Artifact envelopes.
 * It has no generic Artifact list/read dependency and it produces no cache,
 * source-order, or renderer authority.
 */
export function createActivePluginAccountHostedArtifactReader(
    overrides: Partial<ActivePluginAccountHostedArtifactReaderDependencies> = {},
): ActivePluginAccountHostedArtifactReader {
    const dependencies: ActivePluginAccountHostedArtifactReaderDependencies = {
        ...defaultDependencies(),
        ...overrides,
    };

    const readExact = async (
        input: ActivePluginAccountHostedArtifactReadInput | ActivePluginAccountHostedArtifactTargetReadInput,
    ): Promise<ActivePluginAccountHostedArtifactReadResult> => {
        const expectedAccountArtifactId = 'expectedAccountArtifactId' in input
            ? input.expectedAccountArtifactId
            : null;
        if (input.signal?.aborted) return unavailable('operation_cancelled');
        if (!input.accountLifetime.isCurrent()) return unavailable('account_scope_changed');
        const capturedLifetime = dependencies.captureLifetime();
        if (!capturedLifetime) return unavailable('no_active_account_scope');
        if (
            !capturedLifetime.isCurrent()
            || !areServerAccountScopesEqual(capturedLifetime.scope, input.accountLifetime.scope)
        ) {
            return unavailable('account_scope_changed');
        }
        const serverSnapshot = dependencies.getServerSnapshot();
        if (serverSnapshot.serverId !== input.accountLifetime.scope.serverId) {
            return unavailable('server_generation_changed');
        }
        const request = PluginAvailabilityUiArtifactReadActionInputV1Schema.safeParse({
            release: input.release,
            ...input.slot,
            // This explicit, narrow server-owned purpose admits one exact
            // prospective release slot for Data preparation. Ordinary hosted
            // rendering deliberately retains the current-intent fence.
            ...(expectedAccountArtifactId === null ? {
                purpose: 'candidatePreparation' as const,
                expectedArtifactDigest: input.expectedArtifactDigest,
            } : {}),
        });
        if (!request.success) return unavailable('response_identity_mismatch');
        const compatibility = dependencies.resolveStoredContentCompatibility(
            { 'Content-Type': 'application/json' },
            { serverUrl: serverSnapshot.serverUrl },
        );
        if (compatibility.status === 'unavailable') {
            return unavailable('stored_content_compatibility_unavailable');
        }

        const controller = new AbortController();
        const abort = () => controller.abort();
        const requestedRetirement = input.accountLifetime.onRetire(abort);
        const capturedRetirement = capturedLifetime === input.accountLifetime
            ? null
            : capturedLifetime.onRetire(abort);
        input.signal?.addEventListener('abort', abort, { once: true });
        let authority: AccountHostedArtifactRequestAuthority | null = null;
        const release = async () => {
            await releaseCompletedServerRequest(authority);
            requestedRetirement.dispose();
            capturedRetirement?.dispose();
            input.signal?.removeEventListener('abort', abort);
        };
        try {
            authority = await dependencies.captureRequestAuthority({
                scope: input.accountLifetime.scope,
                activeRequest: (path, init) => apiSocket.request(path, init),
            });
            const authorityCurrentness = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (authorityCurrentness) return unavailable(authorityCurrentness);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }

            let accountCurrentness: AccountEncryptionIdentity;
            try {
                accountCurrentness = await dependencies.readAccountIdentity({
                    authority,
                    signal: controller.signal,
                });
            } catch {
                return unavailable(controller.signal.aborted
                    ? (input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed')
                    : 'account_currentness_unavailable');
            }
            const currentnessAfterAccountRead = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterAccountRead) return unavailable(currentnessAfterAccountRead);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }
            if (accountCurrentness.mode === 'e2ee' && !authority.decryptDataEncryptionKey) {
                return unavailable('account_encryption_material_unavailable');
            }

            let raw: unknown;
            let response: Response;
            try {
                response = await authority.request(
                    PluginAvailabilityActionHttpPathsV1[
                        'account.plugins.availability.uiArtifact.read'
                    ],
                    withAccountStoredContentCompatibilityRequestDeclaration({
                        method: 'POST',
                        headers: compatibility.headers,
                        body: JSON.stringify(request.data),
                        signal: controller.signal,
                    }, compatibility.declaration),
                );
                raw = await response.json().catch(() => null);
            } catch {
                return unavailable(controller.signal.aborted
                    ? (input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed')
                    : 'transport_unavailable');
            }
            const currentnessAfterResponse = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterResponse) return unavailable(currentnessAfterResponse);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }
            if (!response.ok) {
                return unavailable(readActionErrorCodeV1({ code: readRecord(raw).error }) ?? 'transport_unavailable');
            }
            const parsed = PluginAvailabilityUiArtifactReadActionOutputV1Schema.safeParse(raw);
            if (!parsed.success) return unavailable('response_invalid');
            if (!responseMatchesExpected({
                response: parsed.data,
                request: request.data,
                expectedAccountArtifactId,
                expectedArtifactDigest: input.expectedArtifactDigest,
            })) {
                return unavailable('response_identity_mismatch');
            }

            const envelope = await openAccountArtifactStoredEnvelope({
                mode: accountCurrentness.mode,
                envelope: {
                    header: parsed.data.artifact.header,
                    body: parsed.data.artifact.body,
                    dataEncryptionKey: parsed.data.artifact.dataEncryptionKey,
                },
                ...(authority.decryptDataEncryptionKey
                    ? { decryptDataEncryptionKey: authority.decryptDataEncryptionKey }
                    : {}),
            });
            const currentnessAfterEnvelope = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterEnvelope) return unavailable(currentnessAfterEnvelope);
            if (!envelope) return unavailable('artifact_envelope_unavailable');
            if (accountCurrentness.mode === 'e2ee' && envelope.authoredBy !== 'account') return unavailable(SAVED_CONTENT_AUTHORSHIP_REQUIRED);
            const archive = typeof envelope.body.body === 'string'
                ? await openPluginUiArtifactArchive({
                    pluginId: request.data.release.pluginId,
                    expectedArtifactDigest: parsed.data.link.artifactDigest,
                    header: envelope.header,
                    body: envelope.body.body,
                    signal: controller.signal,
                })
                : null;
            const currentnessAfterArchive = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterArchive) return unavailable(currentnessAfterArchive);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }
            if (!archive || !archiveMatchesLink({ archive, link: parsed.data.link })) {
                return unavailable('artifact_archive_invalid');
            }
            return Object.freeze({
                kind: 'available',
                value: Object.freeze({ link: parsed.data.link, archive }),
            });
        } finally {
            await release();
        }
    };

    return Object.freeze({
        read: async (input) => await readExact(input),
        readTarget: async (input) => await readExact(input),
    });
}

/**
 * Explicit present-client publication for already-admitted UI or package Asset
 * archives. It never chooses a byte source, uploads automatically, or owns
 * retry/cache state; it only constructs the incumbent Artifact envelope and
 * uses Availability's atomic qualified publication route.
 */
export function createActivePluginAccountHostedArtifactPublisher(
    overrides: Partial<ActivePluginAccountHostedArtifactPublisherDependencies> = {},
): ActivePluginAccountHostedArtifactPublisher {
    const dependencies: ActivePluginAccountHostedArtifactPublisherDependencies = {
        ...defaultDependencies(),
        ...overrides,
    };

    function publish(
        input: ActivePluginAccountHostedArtifactPublishInput,
    ): Promise<ActivePluginAccountHostedArtifactPublishResult>;
    function publish(
        input: ActivePluginAccountPackageAssetsPublishInput,
    ): Promise<ActivePluginAccountPackageAssetsPublishResult>;
    async function publish(
        input: ActivePluginAccountHostedArtifactPublishInput | ActivePluginAccountPackageAssetsPublishInput,
    ): Promise<ActivePluginAccountHostedArtifactPublishResult | ActivePluginAccountPackageAssetsPublishResult> {
        if (input.signal?.aborted) return unavailable('operation_cancelled');
        if (!input.accountLifetime.isCurrent()) return unavailable('account_scope_changed');
        const capturedLifetime = dependencies.captureLifetime();
        if (!capturedLifetime) return unavailable('no_active_account_scope');
        if (
            !capturedLifetime.isCurrent()
            || !areServerAccountScopesEqual(capturedLifetime.scope, input.accountLifetime.scope)
        ) {
            return unavailable('account_scope_changed');
        }
        const serverSnapshot = dependencies.getServerSnapshot();
        if (serverSnapshot.serverId !== input.accountLifetime.scope.serverId) {
            return unavailable('server_generation_changed');
        }

        let archive: PreparedPluginUiArtifactArchive | Readonly<{
            header: Parameters<typeof createAccountArtifactStoredEnvelope>[0]['header'];
            body: string;
            packageDescriptor: PackageAssetArchiveDescriptorV1;
        }>;
        try {
            if ('archive' in input) {
                // Snapshot and verify through Protocol before any Account key or transport is acquired.
                const header = PackageAssetArchiveHeaderV1Schema.parse(input.archive.header);
                const body = PackageAssetArchiveBodyV1Schema.parse(input.archive.body);
                const descriptor = normalizePackageAssetArchiveDescriptorV1(input.archive.descriptor);
                if (!openPackageAssetArchiveV1({ expectedDescriptor: descriptor, header, body })) {
                    return unavailable('source_archive_invalid');
                }
                archive = { header, body: encodePackageAssetArchiveBodyV1(body), packageDescriptor: descriptor };
            } else {
                const created = preparePluginUiArtifactArchive({
                    pluginId: input.release.pluginId,
                    artifactGraph: input.artifactGraph,
                    files: input.files,
                });
                if (
                    !created
                    || !archiveMatchesPublishSlot({ archive: created, slot: input.slot })
                ) {
                    return unavailable('source_archive_invalid');
                }
                archive = created;
            }
        } catch {
            return unavailable('source_archive_invalid');
        }

        const compatibility = dependencies.resolveStoredContentCompatibility(
            { 'Content-Type': 'application/json' },
            { serverUrl: serverSnapshot.serverUrl },
        );
        if (compatibility.status === 'unavailable') {
            return unavailable('stored_content_compatibility_unavailable');
        }

        const controller = new AbortController();
        const abort = () => controller.abort();
        const requestedRetirement = input.accountLifetime.onRetire(abort);
        const capturedRetirement = capturedLifetime === input.accountLifetime
            ? null
            : capturedLifetime.onRetire(abort);
        input.signal?.addEventListener('abort', abort, { once: true });
        let authority: AccountHostedArtifactRequestAuthority | null = null;
        const release = async () => {
            await releaseCompletedServerRequest(authority);
            requestedRetirement.dispose();
            capturedRetirement?.dispose();
            input.signal?.removeEventListener('abort', abort);
        };
        try {
            authority = await dependencies.captureRequestAuthority({
                scope: input.accountLifetime.scope,
                activeRequest: (path, init) => apiSocket.request(path, init),
            });
            const authorityCurrentness = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (authorityCurrentness) return unavailable(authorityCurrentness);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }

            let accountCurrentness: AccountEncryptionCurrentnessResponse;
            try {
                accountCurrentness = await dependencies.readAccountCurrentness({
                    authority,
                    signal: controller.signal,
                });
            } catch {
                return unavailable(controller.signal.aborted
                    ? (input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed')
                    : 'account_currentness_unavailable');
            }
            const currentnessAfterAccountRead = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterAccountRead) return unavailable(currentnessAfterAccountRead);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }

            if (accountCurrentness.mode === 'e2ee' && !('archive' in input)
                && needsPairingContentRelink(authority.credentials ?? null)) {
                return unavailable(PAIRING_CONTENT_RELINK_REQUIRED);
            }

            const keySealer = accountCurrentness.mode === 'e2ee'
                ? await resolveCurrentE2eeArtifactEnvelopeKeySealer({
                    authority,
                    currentness: accountCurrentness,
                    // This publisher also uploads package assets, which do not use hosted UI archive admission.
                    sealAsOwner: !('archive' in input),
                    serverId: input.accountLifetime.scope.serverId, accountId: input.accountLifetime.scope.accountId, signal: controller.signal,
                })
                : undefined;
            const currentnessAfterKeyResolution = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterKeyResolution) return unavailable(currentnessAfterKeyResolution);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }
            if (accountCurrentness.mode === 'e2ee' && !keySealer) {
                return unavailable('account_encryption_material_unavailable');
            }

            let body: string;
            if ('encodeBody' in archive) {
                const graph = archive.header.artifactGraph;
                const policy = accountCurrentness.mode === 'e2ee' && graph.tier === 'hostedWeb'
                    ? await readBundledHostedWebArtifactPolicy(input.release.pluginId).catch(() => null)
                    : null;
                const appPinned = policy?.status === 'appPinned' && policy.artifacts.some(candidate => (
                    candidate.pinToApp === true && candidate.artifactId === graph.artifactId && candidate.digest === graph.digest
                ));
                try {
                    controller.signal.throwIfAborted();
                    body = await archive.encodeBody({ ...(appPinned ? { compression: 'zip' } : {}), signal: controller.signal });
                } catch {
                    return unavailable(controller.signal.aborted
                        ? (input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed')
                        : 'source_archive_invalid');
                }
            } else {
                body = archive.body;
            }
            const envelope = await createAccountArtifactStoredEnvelope({
                mode: accountCurrentness.mode,
                header: archive.header,
                body: { body },
                ...(keySealer ? { encryptDataEncryptionKey: keySealer.encryptDataEncryptionKey } : {}),
            });
            const currentnessAfterEnvelope = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterEnvelope) return unavailable(currentnessAfterEnvelope);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }
            if (!envelope) return unavailable('artifact_envelope_unavailable');

            const artifactId = randomUUID();
            const expectedOwnerContentPublicKeyFingerprint = keySealer?.expectedOwnerContentPublicKeyFingerprint;
            const artifact = { ...envelope, ...(expectedOwnerContentPublicKeyFingerprint ? { expectedOwnerContentPublicKeyFingerprint } : {}) };
            const request = 'archive' in input
                ? PluginAvailabilityPackageAssetPublishActionInputV1Schema.safeParse({
                    release: input.release,
                    artifactId,
                    artifact,
                })
                : PluginAvailabilityUiArtifactPublishActionInputV1Schema.safeParse({
                    release: input.release,
                    slot: input.slot,
                    accountArtifactId: artifactId,
                    artifact,
                });
            if (!request.success) return unavailable('source_archive_invalid');

            let raw: unknown;
            let response: Response;
            try {
                response = await authority.request(
                    PluginAvailabilityActionHttpPathsV1[
                        'archive' in input
                            ? 'account.plugins.availability.packageAsset.publish'
                            : 'account.plugins.availability.uiArtifact.publish'
                    ],
                    withAccountStoredContentCompatibilityRequestDeclaration({
                        method: 'POST',
                        headers: compatibility.headers,
                        body: JSON.stringify(request.data),
                        signal: controller.signal,
                    }, compatibility.declaration),
                );
                raw = await response.json().catch(() => null);
            } catch {
                return unavailable(controller.signal.aborted
                    ? (input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed')
                    : 'transport_unavailable');
            }
            const currentnessAfterResponse = readCurrentnessCode({
                requestedLifetime: input.accountLifetime,
                capturedLifetime,
                serverSnapshot,
                getServerSnapshot: dependencies.getServerSnapshot,
            });
            if (currentnessAfterResponse) return unavailable(currentnessAfterResponse);
            if (controller.signal.aborted) {
                return unavailable(input.signal?.aborted ? 'operation_cancelled' : 'account_scope_changed');
            }
            if (!response.ok) {
                return unavailable(readActionErrorCodeV1({ code: readRecord(raw).error }) ?? 'transport_unavailable');
            }
            if (!('slot' in request.data)) {
                const parsed = PluginAvailabilityPackageAssetPublishActionOutputV1Schema.safeParse(raw);
                if (!parsed.success) return unavailable('response_invalid');
                const { link, outcome } = parsed.data;
                if (
                    link.release.pluginId !== request.data.release.pluginId
                    || link.release.version !== request.data.release.version
                    || (outcome === 'created' && link.artifactId !== request.data.artifactId)
                    || !('packageDescriptor' in archive)
                    || JSON.stringify(normalizePackageAssetArchiveDescriptorV1(link.descriptor))
                        !== JSON.stringify(archive.packageDescriptor)
                ) {
                    return unavailable('response_identity_mismatch');
                }
                return Object.freeze({ kind: 'published', value: parsed.data });
            }
            const parsed = PluginAvailabilityUiArtifactPublishActionOutputV1Schema.safeParse(raw);
            if (!parsed.success) return unavailable('response_invalid');
            if (!publishResponseMatchesExpected({ response: parsed.data, request: request.data })) {
                return unavailable('response_identity_mismatch');
            }
            return Object.freeze({ kind: 'published', value: parsed.data });
        } finally {
            await release();
        }
    }

    return Object.freeze({ publish, publishPackageAssets: publish });
}

const installedReader = createActivePluginAccountHostedArtifactReader();
const installedPublisher = createActivePluginAccountHostedArtifactPublisher();

/** Explicit action entry point; callers must supply a user-admitted archive. */
export async function publishActivePluginAccountHostedArtifact(
    input: ActivePluginAccountHostedArtifactPublishInput,
): Promise<ActivePluginAccountHostedArtifactPublishResult> {
    return await installedPublisher.publish(input);
}

/** Explicit package publication; acquisition and user intent remain caller-owned. */
export async function publishActivePluginAccountPackageAssets(
    input: ActivePluginAccountPackageAssetsPublishInput,
): Promise<ActivePluginAccountPackageAssetsPublishResult> {
    return await installedPublisher.publishPackageAssets(input);
}

function openedArchive(
    result: ActivePluginAccountHostedArtifactReadResult,
): PluginUiArtifactArchiveOpenedV1 | null {
    // A qualified read refusal is a cause, not a source miss. The materializer
    // records it while continuing the existing admitted source order.
    if (result.kind === 'unavailable') {
        throw new PluginArtifactSourceError(result.code);
    }
    return result.kind === 'available' ? result.value.archive : null;
}

/**
 * Account hosting as one Artifact byte source: it reads the selected digest's
 * archive through the current qualified link and hands the lease the opener's
 * verified result. It owns neither source order nor cache custody.
 */
export function createActivePluginAccountHostedArtifactSourceCandidate(input: Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    reader?: ActivePluginAccountHostedArtifactReader;
}>): PluginArtifactSourceCandidate & Readonly<{ kind: 'accountHosted' }> {
    const reader = input.reader ?? installedReader;
    return Object.freeze({
        kind: 'accountHosted' as const,
        fetch: async ({ artifact, accountHostedArtifactId, signal }) => {
            if (signal?.aborted || !input.accountLifetime.isCurrent() || !accountHostedArtifactId) return null;
            const result = await reader.read({
                accountLifetime: input.accountLifetime,
                ...(signal ? { signal } : {}),
                release: { pluginId: artifact.pluginId, version: artifact.releaseVersion },
                slot: {
                    contributionId: artifact.contributionId,
                    artifactId: artifact.artifactId,
                    tier: artifact.tier,
                    platform: artifact.platform,
                },
                expectedAccountArtifactId: accountHostedArtifactId,
                expectedArtifactDigest: artifact.digest,
            });
            return !signal?.aborted && input.accountLifetime.isCurrent() ? openedArchive(result) : null;
        },
    });
}

/**
 * Account hosting for one prospective release slot, addressed by its exact
 * release and digest; the server-selected link stays inside this boundary.
 */
export function createActivePluginAccountHostedArtifactTargetSourceCandidate(input: Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime;
    reader?: ActivePluginAccountHostedArtifactReader;
}>): PluginArtifactSourceCandidate & Readonly<{ kind: 'accountHosted' }> {
    const reader = input.reader ?? installedReader;
    return Object.freeze({
        kind: 'accountHosted' as const,
        fetch: async ({ artifact, signal }) => {
            if (signal?.aborted || !input.accountLifetime.isCurrent()) return null;
            const result = await reader.readTarget({
                accountLifetime: input.accountLifetime,
                ...(signal ? { signal } : {}),
                release: { pluginId: artifact.pluginId, version: artifact.releaseVersion },
                slot: {
                    contributionId: artifact.contributionId,
                    artifactId: artifact.artifactId,
                    tier: artifact.tier,
                    platform: artifact.platform,
                },
                expectedArtifactDigest: artifact.digest,
            });
            return !signal?.aborted && input.accountLifetime.isCurrent() ? openedArchive(result) : null;
        },
    });
}
