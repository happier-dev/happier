import { projectSessionApprovalProfilePolicyV1 } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import type { LazyActionAccountContext } from './actionAccountContext';

/** The kept policy and its revision come from the same authorized read. An unreadable row rejects that read. */
export async function readWorkflowStartApprovalProfileSnapshot(account: LazyActionAccountContext, ids: readonly string[], signal?: AbortSignal) {
    const { readBoundApprovalProfile } = await import('@/sync/engine/settings/approvalProfileCatalog');
    const profiles = await Promise.all([...new Set(ids)].filter(id => !getBuiltInApprovalProfileV1(id))
        .map(id => readBoundApprovalProfile(account, id, signal)));
    return {
        approvalProfiles: profiles.flatMap(({ profile }) => profile ? [projectSessionApprovalProfilePolicyV1(profile)] : []),
        approvalProfileVersions: profiles.map(({ resolution, revision }) => ({ profileId: resolution.requestedId, revision: revision ?? null })),
    };
}

export async function readWorkflowStartApprovalProfiles(account: LazyActionAccountContext, ids: readonly string[], signal?: AbortSignal) {
    return (await readWorkflowStartApprovalProfileSnapshot(account, ids, signal)).approvalProfiles;
}
