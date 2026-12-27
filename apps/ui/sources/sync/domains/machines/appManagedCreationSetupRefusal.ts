import { managedMachineSetupHasWorkV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

export const APP_CANNOT_RUN_CREATION_SETUP = 'app_cannot_run_creation_setup';

export const appManagedCreationSetupRefusal = {
    ok: false,
    errorCode: 'admission_unavailable',
    error: 'admission_unavailable',
    failureCause: {
        phase: MANAGED_ACQUIRE_ACTION_ID_V1,
        errorClass: 'ManagedMachineControllerError',
        errorCode: 'admission_unavailable',
        httpStatus: null,
        nativeErrorReason: APP_CANNOT_RUN_CREATION_SETUP,
    },
} as const satisfies ActionExecuteFailure;

export function readAppManagedPresetSetupRefusal(setup: ManagedMachinePresetContentV1['setup']) {
    return managedMachineSetupHasWorkV1(setup) ? appManagedCreationSetupRefusal : null;
}
