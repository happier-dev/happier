import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import type { ArtifactDataKeyPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { fetchAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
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
    type AccountArtifactEnvelopeKeyOpener,
} from '@/sync/domains/artifacts/accountArtifactEnvelope';
import type {
    PluginProtectedAccountPackageAssetSource,
    PluginSelectedPackageAssetIdentity,
} from '@/sync/domains/plugins/availability/packageAssetLease';
import {
    resolveAccountStoredContentCompatibilityHeaders,
    withAccountStoredContentCompatibilityRequestDeclaration,
    type AccountStoredContentCompatibilityHeaderResolution,
} from '@/sync/http/accountStoredContentCompatibility';
import {
    captureServerRequestAuthorityForServerAccountScope,
    type CapturedServerReadTransport,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import {
    decodePackageAssetArchiveBodyV1,
    openPackageAssetArchiveV1,
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityPackageAssetReadActionInputV1Schema,
    PluginAvailabilityPackageAssetReadActionOutputV1Schema,
    type PackageAssetArchiveOpenedV1,
} from '@happier-dev/protocol/plugins/availability';

type PackageAssetServerSnapshot = Readonly<{
    serverId: string | null;
    serverUrl: string;
    generation: number;
}>;

type PackageAssetRequestAuthority = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    readTransport?: CapturedServerReadTransport;
    release?: () => Promise<void>;
    credentials?: AuthCredentials;
    decryptDataEncryptionKey?: AccountArtifactEnvelopeKeyOpener;
}>;

export type ActivePluginAccountPackageAssetReaderDependencies = Readonly<{
    captureLifetime: () => ActiveServerAccountScopeLifetime | null;
    getServerSnapshot: () => PackageAssetServerSnapshot;
    captureRequestAuthority: (input: Readonly<{
        scope: ServerAccountScope;
        signal: AbortSignal;
        activeRequest: (path: string, init?: RequestInit) => Promise<Response>;
    }>) => Promise<PackageAssetRequestAuthority>;
    readAccountIdentity: (input: Readonly<{
        authority: PackageAssetRequestAuthority;
        signal: AbortSignal;
    }>) => Promise<AccountEncryptionIdentity>;
    resolveStoredContentCompatibility: (
        input: HeadersInit,
        params: Readonly<{ serverUrl: string }>,
    ) => AccountStoredContentCompatibilityHeaderResolution;
}>;

function sameServerSnapshot(left: PackageAssetServerSnapshot, right: PackageAssetServerSnapshot): boolean {
    return left.serverId === right.serverId && left.generation === right.generation;
}

function isCurrent(input: Readonly<{
    requestedLifetime: ActiveServerAccountScopeLifetime;
    capturedLifetime: ActiveServerAccountScopeLifetime;
    serverSnapshot: PackageAssetServerSnapshot;
    getServerSnapshot: () => PackageAssetServerSnapshot;
}>): boolean {
    return input.requestedLifetime.isCurrent()
        && input.capturedLifetime.isCurrent()
        && sameServerSnapshot(input.serverSnapshot, input.getServerSnapshot());
}

function defaultDependencies(): ActivePluginAccountPackageAssetReaderDependencies {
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
        captureRequestAuthority: async ({ scope, signal, activeRequest }) => {
            const authority = await captureServerRequestAuthorityForServerAccountScope({ scope, signal, activeRequest });
            const { encryption } = authority.context;
            return Object.freeze({
                request: authority.request,
                ...(authority.readTransport ? { readTransport: authority.readTransport } : {}),
                release: authority.release,
                ...(authority.context.credentials ? { credentials: authority.context.credentials } : {}),
                ...(encryption ? {
                    decryptDataEncryptionKey: (value: string, dataKeyPurpose: ArtifactDataKeyPurposeV1) =>
                        encryption.decryptEncryptionKey(value, { ...scope, signal, dataKeyPurpose, workClass: 'interactive' }),
                } : {}),
            });
        },
        readAccountIdentity: async ({ authority, signal }) => {
            if (!authority.credentials) throw new Error('Account credentials are unavailable.');
            return await fetchAccountEncryptionIdentity(authority.credentials, {
                request: authority.request,
                ...(authority.readTransport ? { readTransport: authority.readTransport } : {}),
                signal,
                usage: 'identity',
            });
        },
        resolveStoredContentCompatibility: (input, params) =>
            resolveAccountStoredContentCompatibilityHeaders(input, params),
    };
}

function responseMatchesIdentity(input: Readonly<{
    response: unknown;
    identity: PluginSelectedPackageAssetIdentity;
}>): boolean {
    const parsed = PluginAvailabilityPackageAssetReadActionOutputV1Schema.safeParse(input.response);
    if (!parsed.success) return false;
    const { link } = parsed.data;
    return link.release.pluginId === input.identity.pluginId
        && link.release.version === input.identity.releaseVersion
        && link.descriptor.archiveDigestSha256 === input.identity.descriptor.archiveDigestSha256
        && (link.descriptor.resources === input.identity.descriptor.resources || sameStrictJsonValue(link.descriptor.resources, input.identity.descriptor.resources, { omitUndefinedObjectMembers: true }));
}

/**
 * The one UI reader for protected Account Package Asset archives. It selects
 * nothing: Availability supplies the release descriptor and the server owns
 * the qualified Artifact link. Plain/E2EE envelope opening stays at the
 * generic Artifact owner, and every await is bracketed by Account/server
 * currentness checks.
 */
export function createActivePluginAccountPackageAssetSource(
    overrides: Partial<ActivePluginAccountPackageAssetReaderDependencies> = {},
): PluginProtectedAccountPackageAssetSource {
    const dependencies: ActivePluginAccountPackageAssetReaderDependencies = {
        ...defaultDependencies(),
        ...overrides,
    };
    const readArchive = async (
        identity: PluginSelectedPackageAssetIdentity,
    ): Promise<PackageAssetArchiveOpenedV1 | null> => {
        const requestedLifetime = dependencies.captureLifetime();
        if (!requestedLifetime || !requestedLifetime.isCurrent()) return null;
        const capturedLifetime = dependencies.captureLifetime();
        if (
            !capturedLifetime
            || !capturedLifetime.isCurrent()
            || !areServerAccountScopesEqual(capturedLifetime.scope, requestedLifetime.scope)
        ) return null;
        const serverSnapshot = dependencies.getServerSnapshot();
        if (serverSnapshot.serverId !== requestedLifetime.scope.serverId) return null;
        const request = PluginAvailabilityPackageAssetReadActionInputV1Schema.safeParse({
            release: { pluginId: identity.pluginId, version: identity.releaseVersion },
        });
        if (!request.success) return null;
        const compatibility = dependencies.resolveStoredContentCompatibility(
            { 'Content-Type': 'application/json' },
            { serverUrl: serverSnapshot.serverUrl },
        );
        if (compatibility.status === 'unavailable') return null;

        const controller = new AbortController();
        const abort = () => controller.abort();
        const requestedRetirement = requestedLifetime.onRetire(abort);
        const capturedRetirement = capturedLifetime === requestedLifetime
            ? null
            : capturedLifetime.onRetire(abort);
        let authority: PackageAssetRequestAuthority | null = null;
        try {
            authority = await dependencies.captureRequestAuthority({
                scope: requestedLifetime.scope,
                signal: controller.signal,
                activeRequest: (path, init) => apiSocket.request(path, init),
            });
            if (!isCurrent({ requestedLifetime, capturedLifetime, serverSnapshot, getServerSnapshot: dependencies.getServerSnapshot }) || controller.signal.aborted) return null;
            const currentness = await dependencies.readAccountIdentity({ authority, signal: controller.signal });
            if (!isCurrent({ requestedLifetime, capturedLifetime, serverSnapshot, getServerSnapshot: dependencies.getServerSnapshot }) || controller.signal.aborted) return null;
            if (currentness.mode === 'e2ee' && !authority.decryptDataEncryptionKey) return null;
            const response = await authority.request(
                PluginAvailabilityActionHttpPathsV1['account.plugins.availability.packageAsset.read'],
                withAccountStoredContentCompatibilityRequestDeclaration({
                    method: 'POST',
                    headers: compatibility.headers,
                    body: JSON.stringify(request.data),
                    signal: controller.signal,
                }, compatibility.declaration),
            );
            if (!response.ok) return null;
            const raw = await response.json().catch(() => null);
            if (!isCurrent({ requestedLifetime, capturedLifetime, serverSnapshot, getServerSnapshot: dependencies.getServerSnapshot }) || controller.signal.aborted) return null;
            if (!responseMatchesIdentity({ response: raw, identity })) return null;
            const parsed = PluginAvailabilityPackageAssetReadActionOutputV1Schema.parse(raw);
            const envelope = await openAccountArtifactStoredEnvelope({
                mode: currentness.mode,
                envelope: {
                    header: parsed.artifact.header,
                    body: parsed.artifact.body,
                    dataEncryptionKey: parsed.artifact.dataEncryptionKey,
                },
                ...(authority.decryptDataEncryptionKey ? {
                    decryptDataEncryptionKey: authority.decryptDataEncryptionKey,
                } : {}),
            });
            if (!isCurrent({ requestedLifetime, capturedLifetime, serverSnapshot, getServerSnapshot: dependencies.getServerSnapshot }) || !envelope) return null;
            const body = typeof envelope.body.body === 'string'
                ? decodePackageAssetArchiveBodyV1(envelope.body.body)
                : null;
            return body ? openPackageAssetArchiveV1({
                expectedDescriptor: identity.descriptor,
                header: envelope.header,
                body,
            }) : null;
        } catch {
            return null;
        } finally {
            await releaseCompletedServerRequest(authority);
            requestedRetirement.dispose();
            capturedRetirement?.dispose();
        }
    };
    return Object.freeze({ readArchive });
}

const installedPackageAssetSource = createActivePluginAccountPackageAssetSource();

export function getActivePluginAccountPackageAssetSource(): PluginProtectedAccountPackageAssetSource {
    return installedPackageAssetSource;
}
