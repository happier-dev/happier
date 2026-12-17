import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1, HealthCheckSubjectV1ProtocolSchema,
    HealthCheckContributedSetupIntentV1ProtocolSchema, HealthCheckDomainSetupIntentV1ProtocolSchema,
    createHealthCheckSourceInstanceIdV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

export { HealthCheckSetupInputV1ProtocolSchema, HealthCheckSetupDraftV1ProtocolSchema,
    HEALTH_CHECK_KINDS_V1 } from '@happier-dev/plugin-sdk';
export type { HealthCheckSetupInputV1, HealthCheckSetupDraftV1 } from '@happier-dev/plugin-sdk';

export const MACHINE_SERVICES_PLUGIN_ID = HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1;
export const HEALTH_STATUS_EVENT = HEALTH_CHECK_EVENT_REFS_V1.status.localId;
export const HEALTH_CHECK_FAILED_EVENT = HEALTH_CHECK_EVENT_REFS_V1.failed.localId;
export const HEALTH_CHECK_RECOVERED_EVENT = HEALTH_CHECK_EVENT_REFS_V1.recovered.localId;
export const HEALTH_SETUP_OPEN_ACTION_ID = HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1.localId;

export { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/plugin-sdk';

/** Opening carries the watched subject; the existing editor chooses the observer independently. */
export const MachineServiceHealthSetupOpenInputV1Schema = defineProtocolObject({
    subject: HealthCheckSubjectV1ProtocolSchema,
    domain: HealthCheckDomainSetupIntentV1ProtocolSchema.optional(),
    newContributedCheck: HealthCheckContributedSetupIntentV1ProtocolSchema.optional(),
    monitoringMachineId: defineProtocolString({ minLength: 1, pattern: '^\\S(?:.*\\S)?$' }).optional(),
    newSourceSetup: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });

export function createMachineServiceHealthSetupSeedV1(input: ReturnType<typeof MachineServiceHealthSetupOpenInputV1Schema.parse>) {
    return {
        eventRef: { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: HEALTH_STATUS_EVENT },
        sourceInstanceId: createHealthCheckSourceInstanceIdV1(input.subject),
        ...(input.monitoringMachineId ? { monitoringMachineId: input.monitoringMachineId } : {}),
        ...(input.newSourceSetup ? { newSourceSetup: input.newSourceSetup } : {}),
        setupInput: { v: 1 as const, subject: input.subject,
            ...(input.domain ? { domain: input.domain } : {}),
            ...(input.newContributedCheck ? { newContributedCheck: input.newContributedCheck } : {}) },
    };
}
