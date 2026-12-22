import { isLlmTaskRunnerAutoV1, type LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';

import { resolveRunNativeModelLabel } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import { t } from '@/text';

export function backgroundRunnerSummary(choice: LlmTaskRunnerChoiceV1 | null | undefined, unset: 'inherit' | 'off' | 'auto'): string {
    if (choice == null) {
        if (unset === 'inherit') return t('settingsBackgroundTasks.useDefault');
        if (unset === 'off') return t('settingsBackgroundTasks.off');
    }
    if (isLlmTaskRunnerAutoV1(choice)) return t('llmTaskRunner.auto');
    const { modelSelection } = choice;
    return resolveRunNativeModelLabel(modelSelection.agentTargetKey, undefined, { modelSelection })(modelSelection.modelId)
        ?? modelSelection.modelId;
}
