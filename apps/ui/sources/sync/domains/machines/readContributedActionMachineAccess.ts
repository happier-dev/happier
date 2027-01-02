import { readContributedActionMachineAdmissionV1 } from '@happier-dev/protocol/actions/contributedActionMachineAdmissionV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createRestrictedMachineRpcErrorV1, RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';

import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

import { readForeignMachineRole } from './canManageMachine';

const DESIGN_REPOSITORY_MACHINE_ACCESS_PHASE = 'design.repository.machine_access';

/** Unknown access class leaves the decision to Home, including for older inventory rows. */
export function readContributedActionMachineAccess(action: PluginContributionIdentityV1,
    machine: Pick<Machine, 'access' | 'accessClass'> | null | undefined, accountId: string | undefined) {
    const admission = readContributedActionMachineAdmissionV1(action);
    if (admission !== 'use_on_full' || machine?.accessClass !== 'restricted'
        || readForeignMachineRole(machine, accountId) !== 'use') return admission === undefined ? undefined : 'use' as const;

    const owner = machine.access?.custodian.displayName?.trim();
    const message = owner ? t('errors.designRepositoryRestrictedNamed', { owner }) : t('errors.designRepositoryRestricted');
    const { code, failureCause } = createRestrictedMachineRpcErrorV1();
    return {
        code, message, effectAttempted: false as const, retryable: false as const,
        failureCause: failureCause && { ...failureCause, phase: DESIGN_REPOSITORY_MACHINE_ACCESS_PHASE },
    };
}

export function isDesignRepositoryMachineAccessRefusal(cause: ActionFailureCauseV1 | null | undefined): boolean {
    return cause?.phase === DESIGN_REPOSITORY_MACHINE_ACCESS_PHASE
        && 'nativeErrorReason' in cause && cause.nativeErrorReason === RESTRICTED_MACHINE_REASON;
}
