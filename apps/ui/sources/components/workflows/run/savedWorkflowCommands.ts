import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowDefinitionContentUnavailableReasonV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { Command } from '@/components/appShell/commandPalette/types';
import { buildWorkflowRunStartInputs, projectWorkflowRunInputFields } from '@/sync/domains/workflows/workflowAuthoring';
import { readSavedWorkflowKeyboardCommandId } from '@happier-dev/protocol/actions/settings/keyboardCommandMetadata';
import { t } from '@/text';
import { formatWorkflowDefinitionLibraryTitle } from '../presentation/workflowProblemPresentation';

export function prepareSavedWorkflowInputs(inputs: WorkflowDefinitionV1['inputs'], originSession?: ActionSessionAddressV1) {
    const fields = projectWorkflowRunInputFields({ inputs, values: {}, originSession, startsByHandAt: Date.now() });
    return { complete: fields.every(field => !field.blocking), inputs: buildWorkflowRunStartInputs(fields) };
}

export function buildSavedWorkflowCommands(params: Readonly<{
    definitions: readonly Readonly<{ definitionId: string; metadata: Readonly<{ title: string }> | null; contentUnavailableReason?: WorkflowDefinitionContentUnavailableReasonV1 }>[];
    configuredIds: readonly string[];
    invoke: (definitionId: string) => Promise<void>;
}>): readonly Command[] {
    const entries = new Map(params.definitions.map(definition => [definition.definitionId, formatWorkflowDefinitionLibraryTitle(definition)]));
    for (const commandId of params.configuredIds) {
        const definitionId = readSavedWorkflowKeyboardCommandId(commandId);
        if (definitionId !== null && !entries.has(definitionId)) entries.set(definitionId, definitionId);
    }
    return Array.from(entries, ([definitionId, title]) => ({
        id: `workflow:${encodeURIComponent(definitionId)}`, title, category: t('workflows.start.workflow'),
        actionSpecId: 'workflow.run.start',
        action: () => params.invoke(definitionId),
    }));
}
