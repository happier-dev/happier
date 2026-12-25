export { ManagedMachineControllerError, ManagedMachineNativeRefusal, ManagedMachineNativeEffectGuardRefusal,
    ManagedMachineNativeObservationFailure, ManagedRetentionWaitSuperseded, readManagedNativeFailureDetails,
} from '@happier-dev/cli-common/machines/managed/controllerErrors';

import { ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed/controllerErrors';

/** These acknowledgements cannot establish rollback; explicit refusals can. */
export function isUncertainManagedControllerRequest(error: unknown): boolean {
    if (!(error instanceof ManagedMachineControllerError)) return false;
    const details = error.details;
    return details?.kind === 'managedControllerRequest' && (details.category === 'transport' || details.category === 'schema'
        || details.category === 'status' && (details.status ?? 0) >= 500
            && error.code !== 'database_transaction_conflict_exhausted');
}

/** No connection, or the Home failed before its rules could answer: the same request may go out again. */
export function isUnansweredManagedControllerRequest(error: unknown): boolean {
    return isUncertainManagedControllerRequest(error) && error instanceof ManagedMachineControllerError
        && error.details?.kind === 'managedControllerRequest' && error.details.category !== 'schema';
}
