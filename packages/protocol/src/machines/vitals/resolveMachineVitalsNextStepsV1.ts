import type { MachineResourceReasonV1 } from '../resources/machineResourceSummaryV1.js';
import type { MachineVitalsNotificationV1 } from '../../activity/webhookPayload.js';

export type MachineVitalsNavigationStepV1 = 'review_processes' | 'free_up_space';

export type MachineVitalsNextStepV1 = MachineVitalsNavigationStepV1 | 'turn_on_guard';

export function resolveMachineVitalsNextStepsV1(
    reason: MachineResourceReasonV1 | Pick<MachineVitalsNotificationV1, 'kind'>,
    options?: Readonly<{ guardEnabled: boolean | undefined }>,
): [MachineVitalsNavigationStepV1] | [MachineVitalsNavigationStepV1, 'turn_on_guard'] {
    const kind = reason.kind;
    switch (kind) {
        case 'memory_pressure': return options?.guardEnabled === false ? ['review_processes', 'turn_on_guard'] : ['review_processes'];
        case 'disk_full': case 'disk_nearly_full': return ['free_up_space'];
        case 'cpu_busy': case 'limit_reached': case 'guard_out_of_steps': return ['review_processes'];
    }
}
