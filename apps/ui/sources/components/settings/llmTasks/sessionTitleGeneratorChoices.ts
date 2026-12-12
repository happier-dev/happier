import { usesBackgroundSessionTitleV1, type CodingPromptBehaviorV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';

import { t } from '@/text';

export function getSessionTitleGeneratorChoices() {
    return [
        { id: 'background', title: t('settingsBackgroundTasks.titleGeneratorBackground') },
        { id: 'session_agent', title: t('settingsBackgroundTasks.titleGeneratorAgent') },
        { id: 'disabled', title: t('settingsBackgroundTasks.off') },
    ] as const;
}

export function readSessionTitleGeneratorChoice(behavior: CodingPromptBehaviorV1) {
    if (usesBackgroundSessionTitleV1(behavior)) return 'background';
    return behavior.sessionTitleUpdates === 'disabled' ? 'disabled' : 'session_agent';
}
