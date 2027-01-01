import * as React from 'react';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { parsePluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import {
    isLeveledSettingIdV1, LEVELED_SETTINGS_V1, type LeveledSettingChoicesV1, type LeveledSettingTargetV1,
} from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { DeclaredLeveledSetting, LeveledSettingOwner } from '@/components/settings/levels/declaredLeveledSettings';
import { WORK_SETTING_SECTIONS, type WorkSettingSection } from '@/components/settings/levels/offeredLeveledSettings';

import { useDeclaredLeveledSettings, type LeveledSettingPlugin } from './useDeclaredLeveledSettings';

/** A stored choice this page has no row for. Its plugin's name is left out when nothing here knows it. */
export type LeveledSettingLeftover = Readonly<{ id: string; why: 'tooOld' | 'away' | 'withdrawn' | 'otherAgent'; name: string | null }>;

export type LeveledSettingsOfPlace = Readonly<{
    /** Happier's own, in the sections of the page. */
    work: readonly WorkSettingSection[];
    /** What plugins and Agents declare, together by whose they are. */
    owners: readonly Readonly<{ owner: LeveledSettingOwner; settings: readonly DeclaredLeveledSetting[] }>[];
    leftovers: readonly LeveledSettingLeftover[];
}>;

type LeveledSettingsPlace =
    | Readonly<{ target: LeveledSettingTargetV1; agent?: never }>
    | Readonly<{ target: 'preset' | 'request'; agent?: PluginContributionIdentityV1 | null }>;

const agentMatches = (setting: DeclaredLeveledSetting, agent: PluginContributionIdentityV1 | null | undefined) =>
    setting.target.kind === 'agent' && agent != null
    && buildQualifiedPluginContributionKey(setting.target.agent) === buildQualifiedPluginContributionKey(agent);

/** Every setting one place can hold, and what it holds beyond them. */
export function listLeveledSettings(input: Readonly<{
    choices: LeveledSettingChoicesV1;
    declared: readonly DeclaredLeveledSetting[];
    plugin: (pluginId: string) => LeveledSettingPlugin;
}> & LeveledSettingsPlace): LeveledSettingsOfPlace {
    const { target, choices, declared, plugin, agent } = input;
    // A start and a Preset are for one Agent. Every setting an Agent declares for its work can be chosen for one start.
    const forAgent = target === 'preset' || target === 'request';
    const eligible = (descriptor: DeclaredLeveledSetting['descriptor']) => !forAgent ? descriptor.settingsTargets.includes(target)
        : descriptor.sessionStartTargets?.includes(target) === true || target === 'request' && descriptor.scope === 'agent';
    const offered = declared.filter(setting => eligible(setting.descriptor) && (!forAgent || agentMatches(setting, agent)));
    const owners = new Map<string, { owner: LeveledSettingOwner; settings: DeclaredLeveledSetting[] }>();
    for (const setting of offered) {
        const group = owners.get(setting.owner.key);
        if (group) group.settings.push(setting);
        else owners.set(setting.owner.key, { owner: setting.owner, settings: [setting] });
    }
    return {
        work: WORK_SETTING_SECTIONS.map(section => ({
            ...section, rows: section.rows.filter(({ id }) => eligible(LEVELED_SETTINGS_V1[id])),
        })),
        owners: [...owners.values()],
        leftovers: Object.keys(choices).flatMap((id): LeveledSettingLeftover[] => {
            if (isLeveledSettingIdV1(id) || offered.some(setting => setting.id === id)) return [];
            const parsed = parsePluginSettingsFieldQualifiedId(id);
            if (!parsed) return [{ id, why: 'tooOld', name: null }];
            const { state, name } = plugin(parsed.pluginId);
            if (state === 'pending') return [];
            const saved = declared.find(setting => setting.id === id);
            const otherAgent = forAgent && saved?.target.kind === 'agent' && !agentMatches(saved, agent);
            return [{ id, name: otherAgent ? saved.owner.name : name,
                why: otherAgent ? 'otherAgent' : state === 'away' ? 'away' : state === 'installed' || saved ? 'withdrawn' : 'tooOld' }];
        }),
    };
}

/** The list of settings behind the Home, Team, Group, Project and Preset pages, and before a start. */
export function useLeveledSettingsPicker(input: Readonly<{
    serverId: string | null;
    /** What the place holds itself, also what a Team fixed there. */
    choices: LeveledSettingChoicesV1;
}> & LeveledSettingsPlace): LeveledSettingsOfPlace {
    const { choices, serverId, target, agent } = input;
    const storedPluginIds = [...new Set(Object.keys(choices).flatMap(id => parsePluginSettingsFieldQualifiedId(id)?.pluginId ?? []))];
    // A start and a Preset list one Agent's settings, which come with the app or its release.
    const { settings, plugin } = useDeclaredLeveledSettings(serverId, storedPluginIds, target !== 'preset' && target !== 'request');
    return React.useMemo(() => {
        const place = target === 'preset' || target === 'request' ? { target, agent } as const : { target };
        return listLeveledSettings({ ...place, choices, declared: settings, plugin });
    }, [target, agent, choices, settings, plugin]);
}

/** Join the admitted snapshot to today's labels. The saved value and its origin are used verbatim. */
export function listDeclaredStartedWithSettings(
    started: SessionStartSettingsV1,
    declared: readonly DeclaredLeveledSetting[],
) {
    return Object.entries(started).flatMap(([id, choice]) => {
        const { agent } = choice;
        if (!agent) return [];
        const setting = declared.find(candidate => agentMatches(candidate, agent.identity) && candidate.field.key === agent.fieldId);
        return [{ id, choice, pluginId: agent.identity.pluginId, setting: setting ?? null }];
    });
}

export type DeclaredStartedWithSetting = ReturnType<typeof listDeclaredStartedWithSettings>[number];

export function useDeclaredStartedWithSettings(serverId: string | null, started: SessionStartSettingsV1) {
    const pluginIds = [...new Set(Object.values(started).flatMap(({ agent }) => agent?.identity.pluginId ?? []))];
    const { settings } = useDeclaredLeveledSettings(serverId, pluginIds);
    return React.useMemo(() => listDeclaredStartedWithSettings(started, settings), [started, settings]);
}
