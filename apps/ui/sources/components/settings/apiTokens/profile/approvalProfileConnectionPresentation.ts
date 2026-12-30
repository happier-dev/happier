import * as React from 'react';

import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { readApiTokenProfileState, useApprovalProfileApplyProgress, type ApiTokenProfileState, type ApprovalProfileApplyFailure } from '@/sync/engine/settings/approvalProfileConnections';
import { t, type TranslationKeyNoParams } from '@/text';

import type { ApiTokenSettingsToken } from '../apiTokenSettingsController';

/** Why a key didn't take the profile, in the words of what to do about it. */
const FAILURE_KEYS = {
    offline: 'approvalProfileConnections.failure.offline',
    profile_changed: 'approvalProfileConnections.failure.profileChanged',
    profile_unavailable: 'approvalProfileConnections.failure.profileUnavailable',
    not_owner_exclusive: 'approvalProfileConnections.failure.notOwnerExclusive',
    connection_gone: 'approvalProfileConnections.failure.connectionGone',
    connection_proof_required: 'apiTokenRecord.saveAccessForComputerCalls',
    failed: 'approvalProfileConnections.failure.failed',
} as const satisfies Record<ApprovalProfileApplyFailure, TranslationKeyNoParams>;

export function describeApplyFailure(failure: ApprovalProfileApplyFailure): string {
    return t(FAILURE_KEYS[failure]);
}

/** Where one listed key stands with its profile: the Home's stored grant, and this app's own update while it runs. */
export function useApiTokenProfileState(token: Pick<ApiTokenSettingsToken, 'grant'>): Readonly<{
    state: ApiTokenProfileState;
    failure: ApprovalProfileApplyFailure | null;
}> {
    const scope = useActiveServerAccountScope();
    // A working key follows no update, so one never redraws its row.
    const progress = useApprovalProfileApplyProgress(token.grant.approvalProfileUpdating ? scope : null, token.grant.approvalProfile?.profileId ?? '');
    return React.useMemo(() => ({ state: readApiTokenProfileState(token, progress), failure: progress?.failure ?? null }), [progress, token]);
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
