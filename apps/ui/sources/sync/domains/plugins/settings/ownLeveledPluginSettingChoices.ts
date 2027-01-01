import { readReleasedFlatAgentSettingValueV1 } from '@happier-dev/protocol/account/settings/releasedFlatPluginSettings';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import type { PluginProjectionEditableSettingField, PluginProjectionEditableSettingsGroup } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { settingsDefaults } from '@/sync/domains/settings/settings';

import { readScopedPluginSettingValue } from './scopedPluginSettingsAdapter';
import { projectScopedPluginSettingsField } from './scopedPluginSettingsProjection';

/**
 * What a person chose for themselves about settings a plugin declares for several places, from the plugin's own record.
 * A key that is missing means nothing chosen; the declared default is never filled in here. Null: a stored value can't be read.
 */
export function readOwnLeveledPluginSettingChoices(input: Readonly<{
    pluginId: string;
    target: PluginProjectionEditableSettingsGroup['target'];
    fields: readonly Readonly<{ qualifiedId: string; field: PluginProjectionEditableSettingField }>[];
    /** The plugin's own record. */
    values: Readonly<Record<string, unknown>>;
    /** The Account's settings: a released version kept some of these there. */
    settings: Readonly<Record<string, unknown>> | null | undefined;
}>): Readonly<Record<string, JsonValue>> | null {
    const choices: Record<string, JsonValue> = {};
    for (const { qualifiedId, field } of input.fields) {
        const bound = readScopedPluginSettingValue({ values: input.values, field: projectScopedPluginSettingsField(field), serverIdentityId: null });
        const own = bound !== undefined ? bound
            : readReleasedFlatAgentSettingValueV1({ pluginId: input.pluginId, target: input.target, localId: field.key,
                hostDefaults: settingsDefaults, settings: input.settings, defaultValue: field.defaultValue });
        if (own === undefined) continue;
        const parsed = StrictJsonValueSchema.safeParse(own);
        if (!parsed.success) return null;
        choices[qualifiedId] = parsed.data;
    }
    return choices;
}
