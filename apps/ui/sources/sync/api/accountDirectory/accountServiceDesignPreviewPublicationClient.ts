import { z } from 'zod/mini';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { ArtifactQuotaExceededV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, AccountDirectoryMeResponseV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import {
    ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    PrivateLabelRecipientCensusResponseV1Schema,
} from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import {
    CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1,
    CloudDesignPreviewPublicationCreateV1Schema,
    CloudDesignPreviewPublicationsV1Schema,
    CloudDesignPreviewPublicationUpdateV1Schema,
    CloudDesignPreviewPublicationV1Schema,
    PublicShareReviewCommentResultV1Schema,
    PublicShareReviewMutationResultV1Schema,
    PublicShareReviewOwnerCommentsV1Schema,
    PublicShareReviewOwnerReplyV1Schema,
    type CloudDesignPreviewPublicationCreateV1,
    type CloudDesignPreviewPublicationUpdateV1,
    type PublicShareReviewEncryptedEmailV1,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import type { AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { captureAccountDirectoryCredentialCustody, type AccountDirectoryCredentialCustody,
    type AccountDirectoryCredentialTarget } from '@/auth/storage/tokenStorage';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { createAccountDirectoryClient } from './accountDirectoryClient';

const errorSchema = z.object({ error: z.string() });
const reviewReplySchema = z.omit(PublicShareReviewOwnerReplyV1Schema, { artifactId: true });

function publicationPath(artifactId: string): string {
    return `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${ArtifactCreateIdV1Schema.parse(artifactId)}`;
}

type PublicationTarget = Readonly<{ artifactId: string; shareId: string }>;

function sharePath({ artifactId, shareId }: PublicationTarget): string {
    return `${publicationPath(artifactId)}/${encodeURIComponent(shareId)}`;
}

function reviewPath({ artifactId, shareId, beforeSeq, limit, messageSeq, localId, commentId }: PublicationTarget & Readonly<{
    beforeSeq?: number; limit?: number; messageSeq?: number; localId?: string; commentId?: string;
}>): string {
    const query = new URLSearchParams({ shareId });
    if (beforeSeq !== undefined) query.set('beforeSeq', String(beforeSeq));
    if (limit !== undefined) query.set('limit', String(limit));
    if (messageSeq !== undefined) query.set('messageSeq', String(messageSeq));
    if (localId !== undefined) query.set('localId', localId);
    const comment = commentId === undefined ? '' : `/${encodeURIComponent(commentId)}`;
    return `${publicationPath(artifactId)}/review-comments${comment}?${query}`;
}

export function cloudDesignPreviewFailure(code: string, status?: number, details?: z.infer<typeof ArtifactQuotaExceededV1Schema>) {
    return Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code, ...(details ? { details } : {}) }),
        { status });
}

const cloudFailure = cloudDesignPreviewFailure;

/** The connected Account Service remains the credential and route owner for the exact Cloud destination. */
export function createAccountServiceDesignPreviewPublicationClient(target: AccountDirectoryCredentialTarget,
    options: Readonly<{ transport?: AccountDirectoryAuthTransport; custody?: AccountDirectoryCredentialCustody }> = {}) {
    const custody = options.custody ?? captureAccountDirectoryCredentialCustody(target);
    const directory = createAccountDirectoryClient(target, options.transport, custody);
    const assertCurrent = () => {
        if (!custody.isCurrent()) throw cloudFailure('action_account_scope_changed');
    };

    async function request<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
        schema: z.ZodMiniType<T>, body: unknown, signal?: AbortSignal): Promise<T> {
        assertCurrent();
        let issued = false;
        let result: { status: number; ok: boolean; payload: unknown };
        try {
            result = await directory.requestResponse(path, { method, signal,
                ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) },
            async response => {
                const text = await response.text();
                let payload: unknown;
                try {
                    payload = JSON.parse(text);
                } catch {
                    // A complete response with invalid JSON still has an HTTP status.
                }
                return { status: response.status, ok: response.ok, payload };
            },
            () => { issued = true; });
        } catch (error) {
            assertCurrent();
            if (error instanceof HomeClientCertificateTransportError) throw error;
            const disposition = classifyHttpMutationRequestFailure({ error, issued, signal });
            if (disposition === 'cancelled') throw cloudFailure('approval_canceled');
            throw cloudFailure(method !== 'GET' && disposition === 'outcome_unknown'
                ? 'cloud_link_destination_outcome_unknown' : 'cloud_link_destination_unreachable');
        }
        const { status, ok, payload } = result;
        assertCurrent();
        signal?.throwIfAborted();
        if (!ok) {
            const quota = ArtifactQuotaExceededV1Schema.safeParse(payload);
            throw cloudFailure(errorSchema.safeParse(payload).data?.error ?? 'public_share_request_failed',
                status, quota.data);
        }
        const parsed = schema.safeParse(payload);
        if (!parsed.success) throw cloudFailure('invalid_action_output', status);
        return parsed.data;
    }

    async function readPublication<T>(artifactId: string, query: URLSearchParams, schema: z.ZodMiniType<T>, signal?: AbortSignal) {
        try {
            return await request(publicationPath(artifactId) + (query.size ? `?${query}` : ''), 'GET', schema, undefined, signal);
        } catch (error) {
            if (typeof error === 'object' && error && Reflect.get(error, 'status') === 404) return null;
            throw error;
        }
    }

    async function readAccount(signal?: AbortSignal) {
        if (!await custody.read()) throw cloudFailure('cloud_link_sign_in_required');
        return await request(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, 'GET', AccountDirectoryMeResponseV1Schema, undefined, signal);
    }

    return {
        isCurrent: custody.isCurrent,
        readAccount,
        async resolveOwnerRecipient(signal?: AbortSignal) {
            const [account, localPublicKey] = await Promise.all([readAccount(signal), custody.readXWingPublicKey?.(signal)]);
            assertCurrent();
            if (account.encryptionMode !== 'e2ee' || !localPublicKey) throw cloudFailure('artifact_encryption_material_unavailable');
            const census = await request(ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, 'POST',
                PrivateLabelRecipientCensusResponseV1Schema, { owner: { kind: 'account', accountId: account.accountId } }, signal);
            const recipient = census.recipients.find(row => row.account.accountId === account.accountId);
            const admitted = await requireOwnAccountSealRecipientV1({
                homeId: directory.serverIdentityId, signedXWingRecipient: recipient?.signedXWingRecipient,
                own: { accountId: account.accountId, xWingPublicKey: localPublicKey },
            });
            assertCurrent();
            return admitted;
        },
        openDataKey: async (encryptedDataKey: string, purpose: 'artifact' | 'discussion', signal?: AbortSignal) => {
            assertCurrent();
            return await custody.decryptEncryptionKey?.(encryptedDataKey, signal, purpose) ?? null;
        },
        async openOwnerEmails(emails: readonly (PublicShareReviewEncryptedEmailV1 | undefined)[], signal?: AbortSignal) {
            assertCurrent();
            return await custody.openDesignPreviewReviewEmails?.(emails, signal) ?? emails.map(() => null);
        },
        publish(input: CloudDesignPreviewPublicationCreateV1, signal?: AbortSignal) {
            return request(CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, 'POST', CloudDesignPreviewPublicationV1Schema,
                CloudDesignPreviewPublicationCreateV1Schema.parse(input), signal);
        },
        read(artifactId: string, signal?: AbortSignal, options?: Readonly<{ includeBody: true } | { previewBodyVersion: number }>) {
            const query = new URLSearchParams();
            if (options && 'previewBodyVersion' in options) query.set('previewBodyVersion', String(options.previewBodyVersion));
            else if (options) query.set('includeBody', 'true');
            return readPublication(artifactId, query, CloudDesignPreviewPublicationV1Schema, signal);
        },
        async readBatch(artifactId: string, additionalArtifactIds: readonly string[], signal?: AbortSignal) {
            const query = new URLSearchParams();
            for (const id of additionalArtifactIds) query.append('additionalArtifactId', ArtifactCreateIdV1Schema.parse(id));
            return (await readPublication(artifactId, query, CloudDesignPreviewPublicationsV1Schema, signal))?.publications ?? [];
        },
        update(target: PublicationTarget, input: CloudDesignPreviewPublicationUpdateV1, signal?: AbortSignal) {
            return request(sharePath(target), 'PATCH', CloudDesignPreviewPublicationV1Schema,
                CloudDesignPreviewPublicationUpdateV1Schema.parse(input), signal);
        },
        revoke(target: PublicationTarget, signal?: AbortSignal) {
            return request(sharePath(target), 'DELETE', PublicShareReviewMutationResultV1Schema, undefined, signal);
        },
        readReview(input: PublicationTarget & Readonly<{ beforeSeq?: number; limit?: number; messageSeq?: number; localId?: string }>, signal?: AbortSignal) {
            return request(reviewPath(input), 'GET', PublicShareReviewOwnerCommentsV1Schema, undefined, signal);
        },
        reply(input: PublicationTarget & Readonly<{ comment: z.infer<typeof reviewReplySchema>['comment'] }>, signal?: AbortSignal) {
            return request(reviewPath(input), 'POST', PublicShareReviewCommentResultV1Schema,
                reviewReplySchema.parse({ comment: input.comment }), signal);
        },
        moderate(input: PublicationTarget & Readonly<{ commentId: string; hidden?: boolean }>, signal?: AbortSignal) {
            const { hidden } = input;
            return request(reviewPath(input), hidden === undefined ? 'DELETE' : 'PATCH', PublicShareReviewMutationResultV1Schema,
                hidden === undefined ? undefined : { hidden }, signal);
        },
    };
}
