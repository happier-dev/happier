import * as React from 'react';
import { parsePluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import {
    isLeveledSettingIdV1, LEVELED_SETTINGS_V1, type LeveledSettingChoicesV1, type LeveledSettingTargetV1,
} from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { DeclaredLeveledSetting, LeveledSettingOwner } from '@/components/settings/levels/declaredLeveledSettings';
import { WORK_SETTING_SECTIONS, type WorkSettingSection } from '@/components/settings/levels/offeredLeveledSettings';

import { useDeclaredLeveledSettings, type LeveledSettingPlugin } from './useDeclaredLeveledSettings';

/** A stored choice this page has no row for. Its plugin's name is left out when nothing here knows it. */
export type LeveledSettingLeftover = Readonly<{ id: string; why: 'tooOld' | 'away' | 'withdrawn'; name: string | null }>;

export type LeveledSettingsOfPlace = Readonly<{
    /** Happier's own, in the sections of the page. */
    work: readonly WorkSettingSection[];
    /** What plugins and Agents declare, together by whose they are. */
    owners: readonly Readonly<{ owner: LeveledSettingOwner; settings: readonly DeclaredLeveledSetting[] }>[];
    leftovers: readonly LeveledSettingLeftover[];
}>;

/** Every setting one place can hold, and what it holds beyond them. */
export function listLeveledSettings(input: Readonly<{
    target: LeveledSettingTargetV1;
    choices: LeveledSettingChoicesV1;
    declared: readonly DeclaredLeveledSetting[];
    plugin: (pluginId: string) => LeveledSettingPlugin;
}>): LeveledSettingsOfPlace {
    const { target, choices, declared, plugin } = input;
    const offered = declared.filter(({ descriptor }) => descriptor.settingsTargets.includes(target));
    const owners = new Map<string, { owner: LeveledSettingOwner; settings: DeclaredLeveledSetting[] }>();
    for (const setting of offered) {
        const group = owners.get(setting.owner.key);
        if (group) group.settings.push(setting);
        else owners.set(setting.owner.key, { owner: setting.owner, settings: [setting] });
    }
    return {
        work: WORK_SETTING_SECTIONS.map(section => ({
            ...section, rows: section.rows.filter(({ id }) => LEVELED_SETTINGS_V1[id].settingsTargets.includes(target)),
        })),
        owners: [...owners.values()],
        leftovers: Object.keys(choices).flatMap((id): LeveledSettingLeftover[] => {
            if (isLeveledSettingIdV1(id) || offered.some(setting => setting.id === id)) return [];
            const parsed = parsePluginSettingsFieldQualifiedId(id);
            if (!parsed) return [{ id, why: 'tooOld', name: null }];
            const { state, name } = plugin(parsed.pluginId);
            if (state === 'pending') return [];
            const known = state === 'installed' || declared.some(setting => setting.id === id);
            return [{ id, name, why: state === 'away' ? 'away' : known ? 'withdrawn' : 'tooOld' }];
        }),
    };
}

/** The one list of settings behind the pages of the Home, a Team, a Group and a Project. */
export function useLeveledSettingsPicker(input: Readonly<{
    serverId: string | null;
    target: LeveledSettingTargetV1;
    /** What the place holds itself, also what a Team fixed there. */
    choices: LeveledSettingChoicesV1;
}>): LeveledSettingsOfPlace {
    const { choices, serverId, target } = input;
    const storedPluginIds = [...new Set(Object.keys(choices).flatMap(id => parsePluginSettingsFieldQualifiedId(id)?.pluginId ?? []))];
    const { settings, plugin } = useDeclaredLeveledSettings(serverId, storedPluginIds);
    return React.useMemo(() => listLeveledSettings({ target, choices, declared: settings, plugin }), [target, choices, settings, plugin]);
}
