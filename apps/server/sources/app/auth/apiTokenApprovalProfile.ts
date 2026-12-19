import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ArtifactCoarseKindV1Schema, decodeArtifactKindV1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { McpOAuthApprovalProfileEligibilityReplyV1 } from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';

import { artifactForeignWriteFactsSelect, artifactsWithForeignWritersInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import { inReadSnapshot, type Tx } from '@/storage/inTx';

import { readNamedApprovalProfileBinding } from './apiTokenProfileBindings';

const approvalProfileBindingSelect = { ...artifactForeignWriteFactsSelect, headerVersion: true, bodyVersion: true } as const;

const approvalProfileStoredKinds = ArtifactCoarseKindV1Schema.options.map(kind =>
    encodeArtifactKindV1({ kind, kindHint: APPROVAL_PROFILE_ARTIFACT_KIND_V1 }));

/** Project the eligibility used for binding. Omitted profiles receive a single nondisclosing answer. */
export function readApiTokenApprovalProfileEligibility(accountId: string): Promise<McpOAuthApprovalProfileEligibilityReplyV1> {
    return inReadSnapshot<McpOAuthApprovalProfileEligibilityReplyV1>(async tx => {
        const owned = await tx.artifact.findMany({
            where: { accountId, deletedAt: null, kind: { in: approvalProfileStoredKinds } },
            select: approvalProfileBindingSelect,
        });
        const foreignWritten = await artifactsWithForeignWritersInTx(tx, owned);
        return { profiles: owned.map(({ id: profileId }) => foreignWritten.has(profileId)
            ? { profileId, ownerExclusive: false, reason: 'not_owner_exclusive' } as const
            : { profileId, ownerExclusive: true } as const), unlistedReason: 'profile_unavailable' };
    });
}

const approvalProfileBindingRefusals = ['approval_profile_unavailable', 'approval_profile_changed', 'approval_profile_not_owner_exclusive'] as const;
export type ApprovalProfileBindingRefusal = (typeof approvalProfileBindingRefusals)[number];
export function isApprovalProfileBindingRefusal(code: string): code is ApprovalProfileBindingRefusal {
    return (approvalProfileBindingRefusals as readonly string[]).includes(code);
}

/** A named binding needs the exact current revision of a profile only its owner can edit. */
export async function readApprovalProfileBindingRefusalInTx(tx: Tx, accountId: string,
    grant: ApiTokenGrantV1): Promise<ApprovalProfileBindingRefusal | undefined> {
    const binding = readNamedApprovalProfileBinding(grant);
    if (!binding) return undefined;
    const { profileId, profileRevision } = binding;
    const artifact = await tx.artifact.findFirst({
        where: { id: profileId, accountId, deletedAt: null }, select: approvalProfileBindingSelect,
    });
    if (!artifact || decodeArtifactKindV1(artifact.kind).kindHint !== APPROVAL_PROFILE_ARTIFACT_KIND_V1) return 'approval_profile_unavailable';
    if ((await artifactsWithForeignWritersInTx(tx, [artifact])).size > 0) return 'approval_profile_not_owner_exclusive';
    return artifact.headerVersion === profileRevision.headerVersion && artifact.bodyVersion === profileRevision.bodyVersion
        ? undefined : 'approval_profile_changed';
}

export async function readApiTokenApprovalProfileRefusal(accountId: string, grant: ApiTokenGrantV1) {
    if (!readNamedApprovalProfileBinding(grant)) return;
    return await inReadSnapshot(tx => readApprovalProfileBindingRefusalInTx(tx, accountId, grant)) ? 'invalid_access_selection' as const : undefined;
}
