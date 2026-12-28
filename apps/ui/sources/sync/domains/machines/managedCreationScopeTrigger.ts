import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import type { TriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { resolveMachineRetentionNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

/** The executable target for a supported managed Stop or Delete effect. */
export function buildManagedCreationScopeTriggerTarget(input: Readonly<{
    homeId: string;
    managedId: string;
    effect: 'stop' | 'delete';
    supportedIntents: Parameters<typeof resolveMachineRetentionNativeIntentV1>[1];
    afterMs?: number;
}>): TriggerTargetV1 {
    const intent = resolveMachineRetentionNativeIntentV1(input.effect, input.supportedIntents);
    if (intent === null) throw new Error('Unsupported managed retention effect');
    return { kind: 'inline', definition: WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [], blocks: [{
        kind: 'action', id: 'managed-scope-end', actionId: intent === 'delete' ? MANAGED_DELETE_ACTION_ID_V1 : MANAGED_POWER_SET_ACTION_ID_V1,
        input: { homeId: { kind: 'literal', value: input.homeId }, managedId: { kind: 'literal', value: input.managedId },
            when: { kind: 'literal', value: 'after-idle' }, intent: { kind: 'literal', value: intent },
            ...(input.afterMs === undefined ? {} : { afterMs: { kind: 'literal', value: input.afterMs } }),
            ...(input.effect === 'delete' ? { reviewedDependencies: { kind: 'literal', value: true } } : {}) },
    }] }) };
}
