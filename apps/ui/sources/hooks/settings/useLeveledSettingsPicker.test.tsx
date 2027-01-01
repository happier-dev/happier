import { describe, expect, it } from 'vitest';

import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { HELPER_QUIET_REPORT_SETTING_ID, type LeveledSettingChoicesV1, type LeveledSettingTargetV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { declaredLeveledSettings } from '@/components/settings/levels/declaredLeveledSettings';
import { WORK_SETTINGS } from '@/components/settings/levels/offeredLeveledSettings';
import { projectAccountDeclaredPluginSettingsGroups } from '@/sync/domains/plugins/settings/accountDeclaredPluginSettings';

import type { LeveledSettingPlugin } from './useDeclaredLeveledSettings';
import { listLeveledSettings } from './useLeveledSettingsPicker';

const quiet = HELPER_QUIET_REPORT_SETTING_ID;
const missingId = 'example.missing/settings/account/work/fields/summaries';

function declaredBy(pluginId: string, places: readonly LeveledSettingTargetV1[]) {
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

    it('offers a declared setting’s own words and choices, and On or Off for a switch', () => {
        const [summaries, alone] = declaredBy('example.first', ['team']);
        expect(summaries).toMatchObject({ title: 'Summaries', description: 'What to share in a review' });
        expect(summaries!.options.map(({ value }) => [value, summaries!.words.field(value)])).toEqual([['show', 'Show'], ['hide', 'Hide']]);
        expect(alone!.options.map(({ value }) => [value, alone!.words.field(value)])).toEqual([[true, 'On'], [false, 'Off']]);
    });
});
