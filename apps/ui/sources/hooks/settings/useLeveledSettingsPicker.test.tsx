import { describe, expect, it } from 'vitest';

import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { HELPER_QUIET_REPORT_SETTING_ID, type LeveledSettingChoicesV1, type LeveledSettingTargetV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { declaredLeveledSettings } from '@/components/settings/levels/declaredLeveledSettings';
import { WORK_SETTINGS } from '@/components/settings/levels/offeredLeveledSettings';
import { projectAccountDeclaredPluginSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';

import type { LeveledSettingPlugin } from './useDeclaredLeveledSettings';
import { listDeclaredStartedWithSettings, listLeveledSettings } from './useLeveledSettingsPicker';

const quiet = HELPER_QUIET_REPORT_SETTING_ID;
const missingId = 'example.missing/settings/account/work/fields/summaries';

function declaredBy(pluginId: string, places: readonly (LeveledSettingTargetV1 | 'preset')[]) {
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
    return declaredLeveledSettings(groups, { kind: 'agent', key: `agent:${pluginId}/reviewer`, name: pluginId },
        (_pluginId, value) => typeof value === 'string' ? value : value.fallback);
}

const list = (target: LeveledSettingTargetV1, choices: LeveledSettingChoicesV1, declared: ReturnType<typeof declaredBy> = [],
    known: LeveledSettingPlugin = { state: 'away', name: null }) => listLeveledSettings({ target, choices, declared, plugin: () => known });

const workIds = ({ work }: ReturnType<typeof list>) => work.flatMap(({ rows }) => rows.map(({ id }) => id));

describe('the settings a place lists', () => {
    it('keeps a saved choice without a declaration visible, beside Happier’s own rows', () => {
        const listed = list('team', { [missingId]: 'hide', [quiet]: { afterMinutes: 20 } });
        expect(listed.leftovers).toEqual([{ id: missingId, why: 'away', name: null }]);
        expect(workIds(listed)).toContain(quiet);
    });

    it('says why there is no row: the app is older, the plugin offers it no more, or not here; nothing while that isn’t known yet', () => {
        const inApp = declaredBy('example.first', ['team']);
        const id = inApp[0]!.id;
        expect(list('team', { inventedLater: true }).leftovers).toEqual([{ id: 'inventedLater', why: 'tooOld', name: null }]);
        expect(list('team', { [missingId]: 1 }, [], { state: 'installed', name: 'Reviewer' }).leftovers).toEqual([{ id: missingId, why: 'withdrawn', name: 'Reviewer' }]);
        expect(list('team', { [missingId]: 1 }, [], { state: 'app', name: 'Codex' }).leftovers).toEqual([{ id: missingId, why: 'tooOld', name: 'Codex' }]);
        expect(list('home', { [id]: 'hide' }, inApp, { state: 'app', name: 'Codex' }).leftovers).toEqual([{ id, why: 'withdrawn', name: 'Codex' }]);
        expect(list('team', { [missingId]: 1 }, [], { state: 'pending', name: null }).leftovers).toEqual([]);
    });

    it('lists the declared settings of each Agent where they may stand, without merging matching local ids', () => {
        const [first, second] = [declaredBy('example.first', ['team']), declaredBy('example.second', ['team', 'home'])];
        const listed = list('team', { [first[0]!.id]: 'hide' }, [...first, ...second]);
        expect(listed.owners.map(({ owner, settings }) => [owner.name, settings.map(({ id }) => id)])).toEqual([
            ['example.first', first.map(({ id }) => id)], ['example.second', second.map(({ id }) => id)],
        ]);
        // Every work setting that has a row stands beside them, once.
        expect(workIds(listed).sort()).toEqual(Object.keys(WORK_SETTINGS).sort());
        expect(new Set([...first, ...second].map(({ id }) => id)).size).toBe(4);
        expect(first.map(({ title }) => title)).toEqual(['Summaries', 'Work alone']);
        expect(listed.leftovers).toEqual([]);
        expect(list('home', {}, [...first, ...second]).owners.map(({ owner }) => owner.name)).toEqual(['example.second']);
    });

    it('puts the shipped Channels archive preference at Home beside Happier’s settings', async () => {
        const { CHANNELS_PLUGIN_ID: pluginId } = await import('@happier-dev/channels-protocol/v1');
        const { SESSION_PULL_REQUEST_WATCH_SETTINGS_CONTRIBUTION_ID: id, SESSION_PULL_REQUEST_WATCH_SETTINGS_DECLARATION: fields } =
            await import('../../../../../packages/plugins/channels/src/sessionPullRequestWatchPolicy');
        const settings = [PluginSettingsContributionV2Schema.parse({ id, ...fields })];
        const groups = projectAccountDeclaredPluginSettingsGroups({ pluginId, declaration: { id: pluginId, contributes: { settings } } });
        const declared = declaredLeveledSettings(groups, { kind: 'plugin', key: pluginId, name: 'Channels' },
            (_pluginId, value) => typeof value === 'string' ? value : value.fallback);
        expect(declared.map(({ field }) => field.key)).toEqual(['pr-watch-archive-after-merge']);
        expect(list('home', {}, declared).owners[0]?.settings).toEqual(declared);
        expect(workIds(list('home', {}, declared))).toContain(quiet);
        expect(list('team', {}, declared).owners).toEqual([]);
        expect(listLeveledSettings({ target: 'preset', choices: {}, declared, plugin: () => ({ state: 'installed', name: 'Channels' }) })
            .owners).toEqual([]);
    });

    it('offers the chosen Agent in a Preset and keeps the choices for other owners visible', () => {
        const agent = { pluginId: 'example.first', localId: 'reviewer' } satisfies PluginContributionIdentityV1;
        const [summaries] = declaredBy(agent.pluginId, ['preset']);
        const [other] = declaredBy('example.other', ['preset']);
        const unknown = 'example.missing/settings/account/work/fields/summaries';
        const choices = { [summaries!.id]: 'hide', [other!.id]: 'show', [unknown]: 'untouched' };
        const declared = [summaries!, other!];
        const shown = listLeveledSettings({
            target: 'preset', agent, declared, choices, plugin: id => id === 'example.missing'
                ? { state: 'away', name: null } : { state: 'installed', name: id },
        });
        expect(shown.owners.flatMap(({ settings }) => settings.map(({ id }) => id))).toEqual([summaries!.id]);
        expect(shown.leftovers).toEqual([
            { id: other!.id, why: 'away', name: 'example.other' },
            { id: unknown, why: 'away', name: null },
        ]);

        const agentChoice = { value: 'hide', source: 'preset', agent: { identity: agent, fieldId: 'summaries', decision: {
            status: 'available', value: 'hide', source: 'preset', groupConflict: false, lock: null,
        } } } as const;
        const missingChoice = {
            ...agentChoice, agent: { ...agentChoice.agent, identity: { ...agent, pluginId: 'example.missing' } },
        };
        const started = { agentSummaries: agentChoice, [unknown]: missingChoice };
        expect(listDeclaredStartedWithSettings(started, declared).map(({ choice, setting }) => [choice, setting?.owner.name])).toEqual([
            [agentChoice, agent.pluginId], [missingChoice, undefined],
        ]);
    });

    it('offers a declared setting’s own words and choices, and On or Off for a switch', () => {
        const [summaries, alone] = declaredBy('example.first', ['team']);
        expect(summaries).toMatchObject({ title: 'Summaries', description: 'What to share in a review' });
        expect(summaries!.options.map(({ value }) => [value, summaries!.words.field(value)])).toEqual([['show', 'Show'], ['hide', 'Hide']]);
        expect(alone!.options.map(({ value }) => [value, alone!.words.field(value)])).toEqual([[true, 'On'], [false, 'Off']]);
    });
});
