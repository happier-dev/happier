import { commitMessageAgentStorage } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { LLM_TASK_DECLARATIONS_V1, LLM_TASK_IDS_V1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';

import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';

export const BACKGROUND_TASKS_SETTINGS = defineSettingsPage({
    pageId: 'backgroundTasks',
    sections: {
        runners: {
            titleKey: 'settingsBackgroundTasks.title',
            settings: {
                defaultRunner: {},
                sessionTitleRunner: {},
                voiceCleanupRunner: {},
                sessionTitleInstructions: {},
                sessionTitleGenerator: { anchor: 'session.renameSessions' },
                commitMessageRunner: { anchor: 'sourceControl.commitMessageAgent', storage: commitMessageAgentStorage },
                memoryRunner: { anchor: 'memory.summarizerBackend' },
                memoryModel: { anchor: 'memory.summarizerModel' },
                memoryPermissions: { anchor: 'memory.permissions' },
            },
        },
    },
});

export const BACKGROUND_RUNNER_SETTINGS = LLM_TASK_IDS_V1.flatMap(task => {
    const declaration = LLM_TASK_DECLARATIONS_V1[task];
    if (!declaration.backgroundDefault || declaration.settingKey === BACKGROUND_TASKS_SETTINGS.settings.defaultRunner.anchor) return [];
    const setting = Object.values(BACKGROUND_TASKS_SETTINGS.settings).find(ref => ref.anchor === declaration.settingKey);
    if (!setting) throw new Error(`Missing background task runner setting ${declaration.settingKey}`);
    return [{ task, setting }];
});
