import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { buildPluginSettingsFieldQualifiedId, projectPluginLeveledSettingDescriptorV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import type { LeveledSettingDescriptorV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import {
    resolvePluginProjectionEditableSettingsGroup, type PluginProjectionEditableSettingField, type PluginProjectionEditableSettingsGroup,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';

import { ON_OFF_OPTIONS, onOffWords } from './coordinationWords';
import type { LeveledSettingWords } from './leveledSettingWords';

export type DeclaredSettingValue = PluginJsonValueV2 | undefined;

/** Whose setting it is, by the name people know it. `key` keeps two of one name apart. */
export type LeveledSettingOwner = Readonly<{ kind: 'agent' | 'plugin'; key: string; name: string }>;

/** A setting that an installed plugin or an Agent declares for several places, ready for the same row as Happier's own. */
export type DeclaredLeveledSetting = Readonly<{
    id: string;
    owner: LeveledSettingOwner;
    title: string;
    description?: string;
    options: readonly Readonly<{ id: string; value: DeclaredSettingValue }>[];
    words: LeveledSettingWords<DeclaredSettingValue>;
    descriptor: LeveledSettingDescriptorV1<DeclaredSettingValue>;
    /** Where a person's own choice is kept: the plugin's record in their Account. */
    pluginId: string;
    target: PluginProjectionEditableSettingsGroup['target'];
    field: PluginProjectionEditableSettingField;
}>;

type Localize = Parameters<typeof resolvePluginProjectionEditableSettingsGroup>[1];

/** The settings of these groups that are declared for more places than the Account. An ordinary field is left out. */
export function declaredLeveledSettings(groups: readonly PluginProjectionEditableSettingsGroup[], owner: LeveledSettingOwner, localize: Localize): readonly DeclaredLeveledSetting[] {
    return groups.flatMap(group => {
        if (!group.fields.some(field => field.levels)) return [];
        const resolved = resolvePluginProjectionEditableSettingsGroup(group, localize);
        return group.fields.flatMap((field, index) => {
            const { levels, valueSchema: schema, defaultValue } = field;
            if (!levels || field.secretCustody !== null) return [];
            const descriptor = projectPluginLeveledSettingDescriptorV1({ descriptor: { levels, schema, default: defaultValue } }, compilePluginJsonSchema);
            if (!descriptor) return [];
            const { title, subtitle, presentation } = resolved.fields[index]!;
            const titled = presentation?.options ?? [];
            const words = (value: DeclaredSettingValue): string => titled.find(option => sameStrictJsonValue(option.value, value))?.title
                ?? (typeof value === 'boolean' ? onOffWords.field(value) : typeof value === 'string' ? value : JSON.stringify(value) ?? '');
            const offered: readonly unknown[] = titled.length > 0 ? titled.map(option => option.value)
                : schema.type === 'boolean' ? ON_OFF_OPTIONS.map(option => option.value)
                    : schema.enum ?? (defaultValue === undefined ? [] : [defaultValue]);
            return [{
                id: buildPluginSettingsFieldQualifiedId({ pluginId: group.pluginId, scope: 'account', contributionId: group.id, fieldId: field.key }),
                owner, title, ...(subtitle ? { description: subtitle } : {}), descriptor,
                options: offered.flatMap(value => {
                    const read = descriptor.read(value);
                    return read?.ok ? [{ id: JSON.stringify(read.value), value: read.value }] : [];
                }),
                words: { field: words, short: words },
                pluginId: group.pluginId, target: group.target, field,
            }];
        });
    });
}
