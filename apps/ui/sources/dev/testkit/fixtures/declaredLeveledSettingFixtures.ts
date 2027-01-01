import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import type { LeveledSettingTargetV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { declaredLeveledSettings } from '@/components/settings/levels/declaredLeveledSettings';
import { projectAccountDeclaredPluginSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';

/** What a plugin's Agent "reviewer" declares for several places: "Summaries" (Show, Hide) and "Work alone", beside an ordinary field. */
export function createDeclaredLeveledSettingsFixture(pluginId: string, places: readonly (LeveledSettingTargetV1 | 'preset')[], name = pluginId) {
    const settings = [PluginSettingsContributionV2Schema.parse({
        id: 'work', title: 'Review settings', scope: 'account', target: { kind: 'agent', agent: 'reviewer' },
        fields: [
            {
                id: 'summaries', title: { key: 'settings.summaries', fallback: 'Summaries' },
                description: 'What to share in a review', levels: { scope: 'agent', places },
                schema: { type: 'string', enum: ['show', 'hide'] }, default: 'show',
                presentation: { options: [{ value: 'show', title: 'Show' }, { value: 'hide', title: 'Hide' }] },
            },
            { id: 'alone', title: 'Work alone', levels: { scope: 'agent', places }, schema: { type: 'boolean' }, default: true },
            { id: 'ordinary', title: 'Ordinary account setting', schema: { type: 'boolean' }, default: true },
        ],
    })];
    const groups = projectAccountDeclaredPluginSettingsGroups({ pluginId, targetAgent: { pluginId, localId: 'reviewer' }, declaration: { id: pluginId, contributes: { settings } } });
    return declaredLeveledSettings(groups, { kind: 'agent', key: `agent:${pluginId}/reviewer`, name },
        (_pluginId, value) => typeof value === 'string' ? value : value.fallback);
}
