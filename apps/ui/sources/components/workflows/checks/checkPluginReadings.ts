import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { bindWorkflowReadingV1, type WorkflowReadingBindingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';

import { isPluginProjectedActionExecutable } from '@/sync/domains/plugins/ui/projection';
import type { QualifiedCheckSource } from './viewCheck';

type CatalogAction = Pick<PluginProjectedActionV2,
    'id' | 'pluginId' | 'available' | 'workflowReading' | 'title' | 'description' | 'inputHints'>;

export type PluginCheckReadingChoice = Readonly<{
    action: WorkflowReadingBindingV1['action'];
    machineId: string;
    presentation: Pick<CatalogAction, 'title' | 'description' | 'inputHints'>;
    reading: NonNullable<CatalogAction['workflowReading']>;
    canPreview: boolean;
    select: (inputs: WorkflowReadingBindingV1['inputs']) => QualifiedCheckSource | undefined;
}>;

/** Discover from the admitted catalog. The Action's input selection supplies the operands later. */
export function listPluginCheckReadings(actions: readonly CatalogAction[], machineId: string): readonly PluginCheckReadingChoice[] {
    return actions.flatMap<PluginCheckReadingChoice>(entry => {
        if (!isPluginProjectedActionExecutable(entry) || !entry.workflowReading) return [];
        const { id, pluginId, title, description, inputHints, workflowReading: reading } = entry;
        const action = { pluginId, localId: id };
        return [{
            action, machineId, presentation: { title: reading.title ?? title, description, inputHints }, reading,
            canPreview: 'rangeInput' in reading,
            select(inputs) {
                const binding = bindWorkflowReadingV1(action, reading, inputs);
                return binding ? { kind: 'qualified', binding, machineId } : undefined;
            },
        }];
    });
}
