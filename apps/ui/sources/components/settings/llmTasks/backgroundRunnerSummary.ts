import { isLlmTaskRunnerAutoV1, type LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import { t } from '@/text';

export function backgroundRunnerSummary(choice: LlmTaskRunnerChoiceV1 | null | undefined, unset: 'inherit' | 'off' | 'auto'): string {
    if (choice == null) {
        if (unset === 'inherit') return t('settingsBackgroundTasks.useDefault');
        if (unset === 'off') return t('settingsBackgroundTasks.off');
    }
    return choice == null || isLlmTaskRunnerAutoV1(choice) ? t('llmTaskRunner.auto') : choice.modelSelection.modelId;
}
