import { createArtifactPublicLinkActionsV1, type ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { ArtifactActionOutputSchemasV1, type ArtifactActionInputV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactBodyV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { defaultArtifactPublicShareCommentModeV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { StoredContentPublicShareCreateRequestV1Schema, type CloudDesignPreviewDestinationV1,
    type CloudDesignPreviewPublicationCreateV1, type CloudDesignPreviewPublicationUpdateV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSelectedAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { cloudDesignPreviewFailure, createAccountServiceDesignPreviewPublicationClient } from './accountServiceDesignPreviewPublicationClient';

type DestinationClient = ReturnType<typeof createAccountServiceDesignPreviewPublicationClient>;
type LinkOptions = Omit<ArtifactActionInputV1<'artifact.public_link.create'>, 'artifactId' | 'audience' | 'preserveExisting'>;
type FrozenDesign = Readonly<{
    header: Readonly<Record<string, unknown>>;
    body: ArtifactBodyV1;
    storageMode: 'plain' | 'e2ee';
    binary?: Uint8Array;
}>;

async function admitDestination(expected?: CloudDesignPreviewDestinationV1, signal?: AbortSignal) {
    const service = resolveSelectedAccountServiceEndpoint();
    if (!service.serverIdentityId) throw cloudDesignPreviewFailure('cloud_link_sign_in_required');
    const target = { endpoint: service.url, serverIdentityId: service.serverIdentityId };
    if (expected && (expected.endpoint !== target.endpoint || expected.serverIdentityId !== target.serverIdentityId)) {
        throw cloudDesignPreviewFailure('cloud_link_destination_changed');
    }
    const client = createAccountServiceDesignPreviewPublicationClient(target);
    const account = await client.readAccount(signal);
    const current = resolveSelectedAccountServiceEndpoint();
    if (!client.isCurrent() || current.url !== target.endpoint || current.serverIdentityId !== target.serverIdentityId
        || (expected && account.accountId !== expected.accountId)) {
        throw cloudDesignPreviewFailure('cloud_link_destination_changed');
    }
    return { client, destination: { ...target, accountId: account.accountId } };
}

export async function resolveDesignCloudPreviewDestination(signal?: AbortSignal): Promise<CloudDesignPreviewDestinationV1> {
    return (await admitDestination(undefined, signal)).destination;
}

export async function openDesignCloudPreviewDestination(expected: CloudDesignPreviewDestinationV1, signal?: AbortSignal): Promise<DestinationClient> {
    return (await admitDestination(expected, signal)).client;
}

async function readFrozenDesign(scope: ServerAccountScope, artifactId: string, signal?: AbortSignal): Promise<FrozenDesign> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const row = await account.readArtifact(artifactId, { signal, fresh: true, ownerOnly: true });
        if (!row?.isDecrypted || !row.body || !row.storageMode || row.rawHeader?.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) {
            throw cloudDesignPreviewFailure('artifact_content_unavailable');
        }
        const binary = typeof row.body === 'string' ? undefined : await account.readArtifactBinary(artifactId, row.body, signal, row);
        account.assertCurrent();
        signal?.throwIfAborted();
        return { header: row.rawHeader, body: row.body, storageMode: row.storageMode, ...(binary ? { binary } : {}) };
    } finally {
        account.dispose();
    }
}

async function sealFrozenDesign(source: FrozenDesign, dataKey: Uint8Array): Promise<Pick<CloudDesignPreviewPublicationCreateV1, 'header' | 'body' | 'blob'>> {
    if (source.header.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) throw cloudDesignPreviewFailure('artifact_kind_not_shareable');
    const encryption = new ArtifactEncryption(dataKey);
    const header = await encryption.encryptHeader(source.header);
    if (typeof source.body === 'string') return { header, body: await encryption.encryptBody({ body: source.body }) };
    if (!source.binary) throw cloudDesignPreviewFailure('artifact_content_unavailable');
    // The destination owns its own immutable blob IDs, including on an explicit re-publish of the same source revision.
    const blobId = globalThis.crypto.randomUUID();
    const [body, content] = await Promise.all([
        encryption.encryptBody({ body: { ...source.body, blobId } }),
        sealArtifactBinaryContent(source.binary, 'e2ee', encryption),
    ]);
    if (content.t !== 'encrypted') throw cloudDesignPreviewFailure('artifact_content_unavailable');
    return { header, body, blob: { blobId, content } };
}

/** Prepare and submit through the same fragment and review-key owner as Home links. */
export async function publishFrozenDesignToCloud(params: Readonly<{
    client: Pick<DestinationClient, 'publish' | 'resolveOwnerRecipient'>;
    artifactId: string;
    source: FrozenDesign;
    options: LinkOptions;
    signal?: AbortSignal;
    onIssued?: (link: ArtifactPublicLinkIssuedV1) => void;
}>) {
    const dataKey = ArtifactEncryption.generateDataEncryptionKey();
    try {
        const { artifactId, client, source, options, signal } = params;
        const [recipient, bytes] = await Promise.all([client.resolveOwnerRecipient(signal), sealFrozenDesign(source, dataKey)]);
        const owner = await sealAccountRecipientDataKey({ recipient, purpose: 'artifact', dataKey, randomBytes: getRandomBytes });
        const issued: { link?: ArtifactPublicLinkIssuedV1 } = {};
        const execute = createArtifactPublicLinkActionsV1({
            read: async () => ({ artifactId, header: source.header, access: 'owner', encryptionMode: 'e2ee', dataKey }),
            randomBytes: getRandomBytes,
            resolveOwnerSealRecipient: async () => recipient,
            onPublicLinkIssued(link) { issued.link = link; params.onIssued?.(link); },
            async request({ body, signal }) {
                const { subject: _subject, keyDerivation: _keyDerivation, useReviewDefaults: _useReviewDefaults,
                    encryptedDataKey, ...settings } = StoredContentPublicShareCreateRequestV1Schema.parse(body);
                if (!encryptedDataKey) throw cloudDesignPreviewFailure('artifact_encryption_material_unavailable');
                const result = await client.publish({ ...bytes, ...settings, artifactId, encryptedDataKey,
                    dataEncryptionKey: owner.encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: owner.recipientContentPublicKeyFingerprint,
                    hideGuestEmail: source.storageMode === 'plain' }, signal);
                return { publicShare: result.publicShare, viewerOrigin: result.viewerOrigin };
            },
        });
        const result = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(await execute({
            actionId: 'artifact.public_link.create', input: { ...options, artifactId,
                commentMode: options.commentMode ?? defaultArtifactPublicShareCommentModeV1(source.header.kind) }, signal,
        }));
        if (!issued.link) throw cloudDesignPreviewFailure('cloud_link_destination_outcome_unknown');
        return { publicShare: result.publicShare, url: issued.link.url };
    } finally {
        dataKey.fill(0);
    }
}

export async function updateFrozenDesignOnCloud({ client, artifactId, source, signal }: Readonly<{
    client: Pick<DestinationClient, 'read' | 'openDataKey' | 'update'>;
    artifactId: string;
    source: FrozenDesign;
    signal?: AbortSignal;
}>) {
    const current = await client.read(artifactId, signal);
    if (!current) throw cloudDesignPreviewFailure('public_share_unavailable');
    const dataKey = await client.openDataKey(current.dataEncryptionKey, 'artifact', signal);
    if (!dataKey) throw cloudDesignPreviewFailure('artifact_encryption_material_unavailable');
    try {
        const { header, body, blob } = await sealFrozenDesign(source, dataKey);
        signal?.throwIfAborted();
        return await client.update(artifactId, {
            header: { content: header, expectedVersion: current.headerVersion },
            body: { content: body, expectedVersion: current.bodyVersion }, blob: blob ?? null,
        }, signal);
    } finally {
        dataKey.fill(0);
    }
}

export function createDesignCloudPreviewPublicLink({ scope, destination }: Readonly<{
    scope: ServerAccountScope;
    destination: CloudDesignPreviewDestinationV1;
}>) {
    return {
        async create(artifactId: string, options: LinkOptions, signal?: AbortSignal) {
            const client = await openDesignCloudPreviewDestination(destination, signal);
            const source = await readFrozenDesign(scope, artifactId, signal);
            return await publishFrozenDesignToCloud({ client, artifactId, source, options, signal });
        },
        async read(artifactId: string, signal?: AbortSignal) {
            return await (await openDesignCloudPreviewDestination(destination, signal)).read(artifactId, signal);
        },
        async updatePreview(artifactId: string, signal?: AbortSignal) {
            const client = await openDesignCloudPreviewDestination(destination, signal);
            const source = await readFrozenDesign(scope, artifactId, signal);
            return await updateFrozenDesignOnCloud({ client, artifactId, source, signal });
        },
        async update(artifactId: string, settings: CloudDesignPreviewPublicationUpdateV1, signal?: AbortSignal) {
            return await (await openDesignCloudPreviewDestination(destination, signal)).update(artifactId, settings, signal);
        },
        async revoke(artifactId: string, signal?: AbortSignal) {
            return await (await openDesignCloudPreviewDestination(destination, signal)).revoke(artifactId, signal);
        },
    };
}
