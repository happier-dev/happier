import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { isMachineOnlineV1, type MachinePresenceV1 } from '../machines/machineReachabilityV1.js';
import { DeploymentIdentifierV1Schema } from './deploymentIdentifiersV1.js';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';

/** Controller-offline pauses Environment jobs and alerts; missing presence makes no availability claim. */
export const DeploymentControllerAvailabilityV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: DeploymentIdentifierV1Schema,
    installationId: z.optional(DeploymentIdentifierV1Schema),
    state: z.enum(['available', 'paused', 'unknown']),
}));
export type DeploymentControllerAvailabilityV1 = z.infer<typeof DeploymentControllerAvailabilityV1Schema>;
export const DeploymentControllerAvailabilityV1ProtocolSchema = projectZodProtocolSchema(DeploymentControllerAvailabilityV1Schema);

/** Reads and pushed Machine consumers share the existing presence decision, without another timer. */
export function projectDeploymentControllerAvailabilityV1(
    machineId: string, presence: MachinePresenceV1 | null,
): DeploymentControllerAvailabilityV1 {
    return { machineId, state: presence === null ? 'unknown' : isMachineOnlineV1(presence) ? 'available' : 'paused' };
}

/** Without a selected controller there is no Machine to start or retry. */
export function deploymentControllerMissingFailureV1(): ActionExecuteFailure {
    return { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable', effectAttempted: false,
        details: { role: 'controller', nextActions: ['chooseAnother'] } };
}
