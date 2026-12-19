import * as React from 'react';

import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { readApiTokenProfileState, useApprovalProfileApplyProgress, type ApiTokenProfileState, type ApprovalProfileApplyFailure,
    type ApprovalProfileApplyProgress } from '@/sync/engine/settings/approvalProfileConnections';
import { t, type TranslationKeyNoParams } from '@/text';

import type { ApiTokenSettingsToken } from '../apiTokenSettingsController';

/** Why a key didn't take the profile, in the words of what to do about it. */
const FAILURE_KEYS = {
    offline: 'approvalProfileConnections.failure.offline',
    profile_changed: 'approvalProfileConnections.failure.profileChanged',
    profile_unavailable: 'approvalProfileConnections.failure.profileUnavailable',
    not_owner_exclusive: 'approvalProfileConnections.failure.notOwnerExclusive',
    connection_gone: 'approvalProfileConnections.failure.connectionGone',
    failed: 'approvalProfileConnections.failure.failed',
} as const satisfies Record<ApprovalProfileApplyFailure, TranslationKeyNoParams>;

export function describeApplyFailure(failure: ApprovalProfileApplyFailure): string {
    return t(FAILURE_KEYS[failure]);
}

export function readApplyFailure(progress: ApprovalProfileApplyProgress | null, tokenId: string): ApprovalProfileApplyFailure | null {
    const entry = progress?.connections[tokenId];
    return entry === undefined || entry === 'updating' || entry === 'updated' ? null : entry;
}

/** Where one listed key stands with its profile: the Home's stored grant, and this app's own update while it runs. */
export function useApiTokenProfileState(token: Pick<ApiTokenSettingsToken, 'tokenId' | 'grant'>): Readonly<{
    state: ApiTokenProfileState;
    failure: ApprovalProfileApplyFailure | null;
}> {
    const scope = useActiveServerAccountScope();
    const progress = useApprovalProfileApplyProgress(scope, token.grant.approvalProfile?.profileId ?? '');
    return React.useMemo(() => ({
        state: readApiTokenProfileState(token, progress),
        failure: readApplyFailure(progress, token.tokenId),
    }), [progress, token]);
}

/** The state in a word or two, for a list row; null while the key works. */
export function describeApiTokenProfileState(state: ApiTokenProfileState): string | null {
    switch (state.status) {
        case 'none':
        case 'applied': return null;
        case 'updating': return t('approvalProfileConnections.updating');
        case 'out_of_date': return t('approvalProfileConnections.outOfDate');
        case 'unavailable': return t(state.reason === 'deleted'
            ? 'approvalProfileConnections.profileDeleted' : 'approvalProfileConnections.profileShared');
    }
}
