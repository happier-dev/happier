import { createArtifactPublicLinkActionsV1, type ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { ArtifactActionOutputSchemasV1, type ArtifactActionInputV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readMatchingDirectoryRequesterSubjectV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { defaultArtifactPublicShareCommentModeV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { StoredContentPublicShareCreateRequestV1Schema, type CloudDesignPreviewDestinationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { refreshFrozenCloudDesign, sealFrozenCloudDesign, type FrozenCloudDesign } from '@happier-dev/protocol/sharing/cloudDesignPreviewRefresh';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { openArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { getServerProfileById, resolveSelectedAccountServiceEndpoint, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { captureAccountDirectoryCredentialCustody } from '@/auth/storage/tokenStorage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { parseToken } from '@/utils/auth/parseToken';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { captureActionAccountTransport, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readHomeDirectoryLinkSubject } from './accountDirectoryClient';
import { cloudDesignPreviewFailure, createAccountServiceDesignPreviewPublicationClient } from './accountServiceDesignPreviewPublicationClient';

type DestinationClient = ReturnType<typeof createAccountServiceDesignPreviewPublicationClient>;
type LinkOptions = Omit<ArtifactActionInputV1<'artifact.public_link.create'>, 'artifactId' | 'audience' | 'preserveExisting' | 'cloudDestination'>;
type FrozenDesign = FrozenCloudDesign & Readonly<{ storageMode: 'plain' | 'e2ee' }>;

const randomBlobId = () => globalThis.crypto.randomUUID();

function createPublicationCodec(dataKey: Uint8Array) {
    const encryption = new ArtifactEncryption(dataKey);
    return {
        decryptHeaderRaw: encryption.decryptHeaderRaw.bind(encryption),
        decryptBody: encryption.decryptBody.bind(encryption),
        encryptHeader: encryption.encryptHeader.bind(encryption),
        encryptBody: encryption.encryptBody.bind(encryption),
        sealBinary: (bytes: Uint8Array) => sealArtifactBinaryContent(bytes, 'e2ee', encryption),
    };
}

async function admitDestination(expected?: CloudDesignPreviewDestinationV1, signal?: AbortSignal, requester?: ServerAccountScope) {
    const service = resolveSelectedAccountServiceEndpoint();
    if (!service.serverIdentityId) throw cloudDesignPreviewFailure('cloud_link_sign_in_required');
    const target = { endpoint: service.url, serverIdentityId: service.serverIdentityId };
    if (expected && (expected.endpoint !== target.endpoint || expected.serverIdentityId !== target.serverIdentityId)) {
        throw cloudDesignPreviewFailure('cloud_link_destination_changed');
    }
    const custody = captureAccountDirectoryCredentialCustody(target);
    if (requester) {
        const credentials = await custody.read();
        if (!credentials) throw cloudDesignPreviewFailure('cloud_link_sign_in_required');
        const homeId = resolveServerProfileScopeIdForIdentifier(requester.serverId);
        const homeIdentity = getServerProfileById(homeId)?.serverIdentityId;
        let custodySubjectId: string | null = null;
        try { custodySubjectId = parseToken(credentials.token); } catch { /* Invalid local credential. */ }
        const subject = await readMatchingDirectoryRequesterSubjectV1({
            requesterAccountId: requester.accountId, custodySubjectId, sameService: homeIdentity === target.serverIdentityId,
            readLinkedSubject: async () => {
                const home = await captureActionAccountTransport({ ...requester, serverId: homeId }, signal);
                try {
                    return await readHomeDirectoryLinkSubject(home.request, target.serverIdentityId, signal);
                } finally {
                    home.dispose();
                }
            },
        });
        if (!subject) throw cloudDesignPreviewFailure('directory_identity_not_linked');
    }
    const client = createAccountServiceDesignPreviewPublicationClient(target, { custody });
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

export async function openDesignCloudPreviewDestination(expected: CloudDesignPreviewDestinationV1,
    requester: ServerAccountScope, signal?: AbortSignal): Promise<DestinationClient> {
    return (await admitDestination(expected, signal, requester)).client;
}

export async function readPublishedDesignPreviewOnCloud({ client, artifactId, shareId, bodyVersion, signal }: Readonly<{
    client: Pick<DestinationClient, 'read' | 'openDataKey' | 'isCurrent'>;
    artifactId: string; shareId: string; bodyVersion: number; signal?: AbortSignal;
}>) {
    const publication = await client.read(artifactId, signal, { previewBodyVersion: bodyVersion });
    if (!publication) throw cloudDesignPreviewFailure('public_share_unavailable');
    if (publication.publicShare.id !== shareId || publication.publicShare.subject.kind !== 'artifact'
        || publication.publicShare.subject.id !== artifactId) throw cloudDesignPreviewFailure('public_share_subject_mismatch');
    if (publication.bodyVersion !== bodyVersion) throw cloudDesignPreviewFailure('version-mismatch');
    if (!publication.header || !publication.body) throw cloudDesignPreviewFailure('artifact_content_unavailable');
    const key = await client.openDataKey(publication.dataEncryptionKey, 'artifact', signal);
    if (!key) throw cloudDesignPreviewFailure('artifact_encryption_material_unavailable');
    try {
        const encryption = new ArtifactEncryption(key);
        const [header, opened] = await Promise.all([
            encryption.decryptHeaderRaw(publication.header), encryption.decryptBody(publication.body),
        ]);
        if (header?.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1 || !opened?.body) {
            throw cloudDesignPreviewFailure('artifact_content_unavailable');
        }
        const body = opened.body;
        const blob = publication.blob;
        let binaryBytes: Uint8Array | undefined;
        if (typeof body !== 'string') {
            if (blob?.blobId !== body.blobId) throw cloudDesignPreviewFailure('artifact_content_unavailable');
            binaryBytes = await openArtifactBinaryContent({ reference: body, content: blob.content, mode: 'e2ee', encryption });
        }
        signal?.throwIfAborted();
        if (!client.isCurrent()) throw cloudDesignPreviewFailure('action_account_scope_changed');
        return { artifact: { id: artifactId, title: typeof header.title === 'string' ? header.title : null, rawHeader: header,
            body, headerVersion: publication.headerVersion, bodyVersion }, binaryBytes };
    } finally {
        key.fill(0);
    }
}

export async function readFrozenDesignForCloud(account: LazyActionAccountContext, artifactId: string, signal?: AbortSignal): Promise<FrozenDesign> {
    const row = await account.readArtifact(artifactId, { signal, fresh: true, ownerOnly: true });
    if (!row?.isDecrypted || !row.body || !row.storageMode || row.rawHeader?.kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1) {
        throw cloudDesignPreviewFailure('artifact_content_unavailable');
    }
    const binary = typeof row.body === 'string' ? undefined : await account.readArtifactBinary(artifactId, row.body, signal, row);
    account.assertCurrent();
    signal?.throwIfAborted();
    return { header: row.rawHeader, body: row.body, storageMode: row.storageMode, ...(binary ? { binary } : {}) };
}

/** Prepare and submit through the same fragment and review-key owner as Home links. */
export async function publishFrozenDesignToCloud(params: Readonly<{
    client: Pick<DestinationClient, 'publish' | 'resolveOwnerRecipient'>;
    artifactId: string;
    source: FrozenDesign;
    options: LinkOptions;
    signal?: AbortSignal;
    onIssued?: (link: ArtifactPublicLinkIssuedV1) => void | Promise<void>;
}>) {
    const dataKey = ArtifactEncryption.generateDataEncryptionKey();
    try {
        const { artifactId, client, source, options, signal } = params;
        const [recipient, bytes] = await Promise.all([
            client.resolveOwnerRecipient(signal),
            sealFrozenCloudDesign(source, createPublicationCodec(dataKey), randomBlobId, cloudDesignPreviewFailure),
        ]);
        const owner = await sealAccountRecipientDataKey({ recipient, purpose: 'artifact', dataKey, randomBytes: getRandomBytes });
        const issued: { link?: ArtifactPublicLinkIssuedV1; bodyVersion?: number } = {};
        const execute = createArtifactPublicLinkActionsV1({
            read: async () => ({ artifactId, header: source.header, access: 'owner', encryptionMode: 'e2ee', dataKey }),
            randomBytes: getRandomBytes,
            resolveOwnerSealRecipient: async () => recipient,
            async onPublicLinkIssued(link) { issued.link = link; await params.onIssued?.(link); },
            async request({ body, signal }) {
                const { subject: _subject, keyDerivation: _keyDerivation, useReviewDefaults: _useReviewDefaults,
                    encryptedDataKey, ...settings } = StoredContentPublicShareCreateRequestV1Schema.parse(body);
                if (!encryptedDataKey) throw cloudDesignPreviewFailure('artifact_encryption_material_unavailable');
                const result = await client.publish({ ...bytes, ...settings, artifactId, encryptedDataKey,
                    dataEncryptionKey: owner.encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: owner.recipientContentPublicKeyFingerprint,
                    hideGuestEmail: source.storageMode === 'plain' }, signal);
                issued.bodyVersion = result.bodyVersion;
                return { publicShare: result.publicShare, viewerOrigin: result.viewerOrigin };
            },
        });
        const result = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(await execute({
            actionId: 'artifact.public_link.create', input: { ...options, artifactId,
                commentMode: options.commentMode ?? defaultArtifactPublicShareCommentModeV1(source.header.kind) }, signal,
        }));
        if (!issued.link || issued.bodyVersion === undefined) throw cloudDesignPreviewFailure('cloud_link_destination_outcome_unknown');
        return { publicShare: result.publicShare, url: issued.link.url,
            publishedVersion: { kind: 'cloud' as const, bodyVersion: issued.bodyVersion },
            ...(result.frozen ? { frozen: result.frozen } : {}) };
    } finally {
        dataKey.fill(0);
    }
}

export async function updateFrozenDesignOnCloud({ client, artifactId, shareId, source, signal }: Readonly<{
    client: Pick<DestinationClient, 'read' | 'openDataKey' | 'update'>;
    artifactId: string;
    shareId: string;
    source: FrozenDesign;
    signal?: AbortSignal;
}>) {
    return await refreshFrozenCloudDesign({
        artifactId, shareId, source, signal,
        read: (id, requestSignal) => client.read(id, requestSignal, { includeBody: true }),
        openDataKey: (encrypted, requestSignal) => client.openDataKey(encrypted, 'artifact', requestSignal),
        update: (target, input, requestSignal) => client.update(target, input, requestSignal),
        createCodec: createPublicationCodec, randomBlobId, failure: cloudDesignPreviewFailure,
    });
}
