import * as privacyKit from 'privacy-kit';
import { ArtifactActionInputSchemasV1, ArtifactSignedInLinkCreateRequestV1Schema,
    ArtifactSignedInLinkJoinCommitInputV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { isArtifactPublicLinkReviewActionIdV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import {
    decodeArtifactKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, WORKFLOW_PUBLICATION_INDEXED_KIND_V1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ArtifactJsonCreateHttpInputV1Schema, ArtifactJsonUpdateHttpInputV1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { bindDiscussionActionHttpRequestV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionRouteDiscussionParamsV1Schema } from '@happier-dev/protocol/discussions/api';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    ArtifactPublicShareUpdateRequestV1Schema, PublicShareReviewOwnerCommentTargetV1Schema,
    PublicShareReviewOwnerModerationV1Schema, PublicShareReviewOwnerReplyV1Schema,
    StoredContentPublicShareCreateRequestV1Schema,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import { artifactVisibleWhere, artifactWriteKind } from '@/app/artifacts/artifactClassification';
import { isPlainArtifactDataKeyBytes } from '@/app/artifacts/artifactStoredContent';
import { ownedArtifactReviewShareWhere } from '@/app/share/ownedArtifactReviewShare';
import { artifactReviewOwnerPageQuerySchema } from '@/app/share/publicShareReviewPageQuery';
import { db } from '@/storage/db';

type HttpProof = Readonly<{ method: string; path: string; body?: unknown; routeInput?: unknown }>;
const publicShares = '/v1/public-shares';

export function isArtifactSignedInLinkCreateHttpPurpose(
    proof: HttpProof,
): boolean {
    const create = ArtifactSignedInLinkCreateRequestV1Schema.safeParse(proof.body);
    return proof.method.toUpperCase() === 'POST' && proof.path === '/v1/artifact-signed-in-links'
        && create.success && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, create.data));
}

/** The installed Action host signs derived operands; the existing routes own resource admission. */
function isArtifactSignedInLinkHttpPurpose(actionId: string, proof: HttpProof): boolean {
    switch (actionId) {
        case 'artifact.public_link.create': case 'artifact.public_link.list':
        case 'artifact.public_link.revoke': case 'artifact.public_link.join': break;
        default: return false;
    }
    const method = proof.method.toUpperCase();
    const collection = '/v1/artifact-signed-in-links';
    const matchesInput = (input: unknown) => proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, input);
    if (actionId === 'artifact.public_link.create') {
        return isArtifactSignedInLinkCreateHttpPurpose(proof);
    }
    if ((actionId === 'artifact.public_link.list' || actionId === 'artifact.public_link.revoke')
        && method === 'GET' && proof.body === undefined) {
        if (!proof.path.startsWith(`${collection}?`)) return false;
        const artifactId = new URLSearchParams(proof.path.slice(collection.length + 1)).get('artifactId');
        const selected = ArtifactActionInputSchemasV1['artifact.get'].safeParse({ artifactId });
        return selected.success && proof.path === `${collection}?${new URLSearchParams({ artifactId: selected.data.artifactId })}`
            && matchesInput({ artifactId: selected.data.artifactId });
    }
    if (actionId === 'artifact.public_link.revoke') {
        const match = /^\/v1\/artifact-signed-in-links\/([^/?#]+)$/u.exec(proof.path);
        if (!match || method !== 'DELETE' || proof.body !== undefined) return false;
        try {
            const artifactId = decodeURIComponent(match[1]);
            return ArtifactActionInputSchemasV1['artifact.get'].safeParse({ artifactId }).success
                && match[1] === encodeURIComponent(artifactId) && matchesInput({ artifactId });
        } catch { return false; }
    }
    if (actionId !== 'artifact.public_link.join') return false;
    const match = /^\/v1\/artifact-signed-in-links\/([^/?#]+)\/join$/u.exec(proof.path);
    if (!match) return false;
    try {
        const lookupId = decodeURIComponent(match[1]);
        if (!ArtifactActionInputSchemasV1['artifact.public_link.join'].safeParse({ lookupId }).success
            || match[1] !== encodeURIComponent(lookupId)) return false;
        if (method === 'GET') return proof.body === undefined && matchesInput({ lookupId });
        const commit = ArtifactSignedInLinkJoinCommitInputV1Schema.safeParse(proof.body);
        return method === 'POST' && commit.success && matchesInput({ lookupId, ...commit.data });
    } catch { return false; }
}

function matchesRouteInput(proof: HttpProof, input: unknown): boolean {
    return proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, input);
}

/** Owner-filtered anonymous-publication roster, also used by Artifact exposure readers. */
export function isArtifactPublicShareListHttpPurpose(proof: HttpProof): boolean {
    if (proof.method.toUpperCase() !== 'GET' || proof.body !== undefined || !proof.path.startsWith(`${publicShares}?`)) return false;
    const url = new URL(proof.path, 'http://home.invalid');
    const artifactId = url.searchParams.get('subjectId');
    return url.hash === '' && url.searchParams.size === 2
        && url.searchParams.get('subjectKind') === 'artifact'
        && url.searchParams.getAll('subjectId').length === 1
        && ArtifactActionInputSchemasV1['artifact.get'].safeParse({ artifactId }).success
        && matchesRouteInput(proof, { subjectKind: 'artifact', subjectId: artifactId });
}

function readCanonicalSegment(segment: string): string | null {
    try {
        const id = decodeURIComponent(segment);
        return segment === encodeURIComponent(id) ? id : null;
    } catch { return null; }
}

function isAnonymousPublicShareHttpPurpose(actionId: string, proof: HttpProof): boolean {
    const method = proof.method.toUpperCase();
    if (proof.path === publicShares && method === 'POST'
        && (actionId === 'artifact.public_link.create' || actionId === 'artifact.public_link.update')) {
        const body = StoredContentPublicShareCreateRequestV1Schema.safeParse(proof.body);
        return body.success && body.data.subject.kind === 'artifact' && body.data.keyDerivation === 'fragment_v1'
            && (actionId === 'artifact.public_link.update' ? body.data.previousWorkflowLink?.preserveBearer === true
                : body.data.previousWorkflowLink?.preserveBearer !== true)
            && matchesRouteInput(proof, body.data);
    }
    const match = /^\/v1\/public-shares\/([^/?#]+)(\/access-log|\/review-comments(?:\/([^/?#]+))?)?(\?[^#]*)?$/u.exec(proof.path);
    if (!match) return false;
    const [, encodedShareId, leaf, encodedCommentId, search] = match;
    const shareId = readCanonicalSegment(encodedShareId);
    if (!shareId) return false;
    if (search !== undefined) {
        if (leaf !== '/review-comments' || method !== 'GET' || proof.body !== undefined
            || actionId !== 'artifact.public_link.comments.list' && actionId !== 'artifact.public_link.comments.reply') return false;
        const params = new URLSearchParams(search);
        const { artifactId, ...query } = Object.fromEntries(params);
        const queryKeys = Object.keys(query);
        if (!artifactId || params.size !== queryKeys.length + 1
            || !queryKeys.every(key => Object.hasOwn(artifactReviewOwnerPageQuerySchema.shape, key))) return false;
        const page = artifactReviewOwnerPageQuerySchema.safeParse(query);
        return page.success
            && (actionId === 'artifact.public_link.comments.list'
                || page.data.limit === 1 && page.data.beforeSeq === undefined && page.data.messageSeq === undefined)
            && matchesRouteInput(proof, { shareId, artifactId, ...page.data });
    }
    if (actionId === 'artifact.public_link.audit' || actionId === 'artifact.public_link.revoke') {
        return proof.body === undefined && matchesRouteInput(proof, { shareId })
            && (actionId === 'artifact.public_link.audit' ? leaf === '/access-log' && method === 'GET'
                : leaf === undefined && method === 'DELETE');
    }
    if (actionId === 'artifact.public_link.update' && leaf === undefined && method === 'PATCH') {
        const body = ArtifactPublicShareUpdateRequestV1Schema.safeParse(proof.body);
        return body.success && matchesRouteInput(proof, { shareId, ...body.data });
    }
    if (actionId === 'artifact.public_link.comments.reply' && leaf === '/review-comments' && method === 'POST') {
        const body = PublicShareReviewOwnerReplyV1Schema.safeParse(proof.body);
        return body.success && matchesRouteInput(proof, { shareId, ...body.data });
    }
    if (!encodedCommentId) return false;
    const commentId = readCanonicalSegment(encodedCommentId);
    if (!commentId) return false;
    const body = actionId === 'artifact.public_link.comments.set_hidden' && method === 'PATCH'
        ? PublicShareReviewOwnerModerationV1Schema.safeParse(proof.body)
        : actionId === 'artifact.public_link.comments.delete' && method === 'DELETE'
            ? PublicShareReviewOwnerCommentTargetV1Schema.safeParse(proof.body) : null;
    return body?.success === true && matchesRouteInput(proof, { shareId, commentId, ...body.data });
}

/** Preserve the audience Home can see when minting a root with readable input. */
export function readSignedInArtifactLinkAdmission(actionId: string, input: unknown): true | undefined {
    if (actionId !== 'artifact.public_link.create' && actionId !== 'artifact.public_link.list'
        && actionId !== 'artifact.public_link.revoke') return undefined;
    const parsed = ArtifactActionInputSchemasV1[actionId].safeParse(input);
    return parsed.success && parsed.data.audience === 'signed_in' ? true : undefined;
}

function isWorkflowKind(kind: string | null): boolean {
    const { kindHint } = decodeArtifactKindV1(kind);
    return kindHint === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 || kindHint === WORKFLOW_PUBLICATION_INDEXED_KIND_V1;
}

function writesWorkflowKind(input: Readonly<{ header: string; kind?: string }>, dataKey: Uint8Array): boolean {
    try {
        const write = artifactWriteKind(privacyKit.decodeBase64(input.header), isPlainArtifactDataKeyBytes(dataKey), input.kind);
        return write !== null && isWorkflowKind(write.kind) && write.approvalState === null && write.approvalSessionId === null;
    } catch { return false; }
}

/** An installed Action host signs derived operands. Resource admission stays with the existing routes. */
export async function readExternalActionArtifactPublicLinkPurpose(input: Readonly<{
    actionId: string;
    effectActionId: string;
    accountId: string;
    targetRestricted: boolean;
    signedInArtifactLink?: true;
    proof: HttpProof;
    readsSignedInPreparation: () => boolean;
    readOrdinaryArtifactCreate: () => ReturnType<typeof ArtifactJsonCreateHttpInputV1Schema.parse> | null;
    readOrdinaryArtifactUpdate: () => { artifactId: string; update: ArtifactJsonUpdateHttpInputV1 } | null;
    readsArtifactBody: () => boolean;
    readsArtifactHeaders: () => boolean;
    readsEncryptionCurrentness: () => boolean;
}>): Promise<'read' | 'signed_in' | 'public_share' | 'workflow_copy_write' | 'target_not_granted' | false | null> {
    const { actionId, proof } = input;
    if (actionId !== 'artifact.public_link.create' && actionId !== 'artifact.public_link.list'
        && actionId !== 'artifact.public_link.revoke' && actionId !== 'artifact.public_link.audit'
        && actionId !== 'artifact.public_link.join' && !isArtifactPublicLinkReviewActionIdV1(actionId)) return null;
    if (actionId !== input.effectActionId) return false;
    if (isArtifactSignedInLinkHttpPurpose(actionId, proof)) return 'signed_in';
    if (actionId === 'artifact.public_link.join') return false;
    if (input.signedInArtifactLink) return input.readsSignedInPreparation() && 'read';
    if (input.targetRestricted) return 'target_not_granted';
    if (isAnonymousPublicShareHttpPurpose(actionId, proof)) return 'public_share';
    if (actionId === 'artifact.public_link.create' || actionId === 'artifact.public_link.update') {
        const create = input.readOrdinaryArtifactCreate();
        if (create) {
            if (create.owner && (create.owner.kind !== 'account' || create.owner.accountId !== input.accountId)
                || create.recipientKeyEnvelopes !== undefined) return false;
            try {
                return writesWorkflowKind(create, privacyKit.decodeBase64(create.dataEncryptionKey)) && 'workflow_copy_write';
            } catch { return false; }
        }
        const mutation = actionId === 'artifact.public_link.update' ? input.readOrdinaryArtifactUpdate() : null;
        if (mutation) {
            const { artifactId, update } = mutation;
            if (update.header === undefined || update.body === undefined
                || update.expectedHeaderVersion === undefined || update.expectedBodyVersion === undefined) return false;
            const artifact = await db.artifact.findFirst({
                where: { id: artifactId, accountId: input.accountId, ...artifactVisibleWhere },
                select: { kind: true, dataEncryptionKey: true },
            });
            if (!artifact || !isWorkflowKind(artifact.kind)
                || !writesWorkflowKind({ header: update.header, kind: update.kind }, artifact.dataEncryptionKey)) return false;
            if (decodeArtifactKindV1(artifact.kind).kindHint === WORKFLOW_PUBLICATION_INDEXED_KIND_V1) return 'workflow_copy_write';
            const share = await db.publicSessionShare.findFirst({
                where: { ...ownedArtifactReviewShareWhere(input.accountId), artifactId },
                select: { id: true },
            });
            return share !== null && 'workflow_copy_write';
        }
    }
    if (input.readsEncryptionCurrentness() || actionId !== 'artifact.public_link.create' && input.readsArtifactHeaders()
        || (actionId === 'artifact.public_link.create' || actionId === 'artifact.public_link.update') && input.readsArtifactBody()) return 'read';
    if ((actionId === 'artifact.public_link.list' || actionId === 'artifact.public_link.revoke'
        || actionId === 'artifact.public_link.audit' || actionId === 'artifact.public_link.create'
        || actionId === 'artifact.public_link.update') && isArtifactPublicShareListHttpPurpose(proof)) return 'read';
    if ((actionId !== 'artifact.public_link.comments.list' && actionId !== 'artifact.public_link.comments.reply')
        || proof.method.toUpperCase() !== 'GET' || proof.body !== undefined) return false;
    const routePath = DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', '');
    if (!proof.path.startsWith(routePath)) return false;
    const discussionId = readCanonicalSegment(proof.path.slice(routePath.length));
    const selected = DiscussionRouteDiscussionParamsV1Schema.safeParse({ discussionId });
    if (!selected.success || proof.path !== bindDiscussionActionHttpRequestV1('discussion.get', selected.data).path
        || !matchesRouteInput(proof, selected.data)) return false;
    const share = await db.publicSessionShare.findFirst({
        where: { ...ownedArtifactReviewShareWhere(input.accountId), reviewDiscussionId: selected.data.discussionId },
        select: { id: true },
    });
    return share !== null && 'read';
}
