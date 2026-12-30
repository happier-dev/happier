import type { LeveledSettingDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { t } from '@/text';

type Source = LeveledSettingDecisionV1<unknown>['source'];

/** Names of the admitted read that decided the value. A missing one falls back to the kind of place. */
export type LeveledSettingNames = Readonly<{ projectName?: string; teamName?: string; organization?: string }>;

/** A setting's own words. `figure` is the number a sheet sets large; without one the words stand alone. */
export type LeveledSettingWords<Value> = Readonly<{
    field: (value: Value) => string;
    short: (value: Value) => string;
    figure?: (value: Value) => Readonly<{ amount: string; unit: string }> | null;
}>;

function ownerName(source: Source, names: LeveledSettingNames): string {
    if (source === 'team') return names.teamName ?? t('leveledSettings.place.team');
    if (source === 'group') return t('leveledSettings.place.group');
    if (source === 'home') return t('leveledSettings.place.home');
    return names.organization ?? t('leveledSettings.place.company');
}

/** Whose sheet it is. */
export function describeLeveledSettingPlace(source: Source, names: LeveledSettingNames): string {
    switch (source) {
        case 'member': return t('leveledSettings.place.you');
        case 'personal-project': return names.projectName
            ? t('leveledSettings.place.youIn', { project: names.projectName }) : t('leveledSettings.place.you');
        case 'project': return names.projectName ?? t('leveledSettings.place.project');
        case 'default': return 'Happier';
        default: return ownerName(source, names);
    }
}

/** The one line under the field. Null while nobody chose anything: the field itself says Default. */
export function describeLeveledSettingSource(counts: LeveledSettingDecisionV1<unknown>, names: LeveledSettingNames): string | null {
    if (counts.lock) return t('leveledSettings.source.fixedBy', { name: counts.lock.organization });
    switch (counts.source) {
        case 'default': return counts.groupConflict ? t('leveledSettings.source.groupsDisagree') : null;
        case 'member': return t('leveledSettings.source.yours');
        case 'personal-project': return names.projectName
            ? t('leveledSettings.source.yoursOnlyIn', { project: names.projectName }) : t('leveledSettings.source.yours');
        case 'project': return t('leveledSettings.source.project');
        default: return t('leveledSettings.source.from', { name: ownerName(counts.source, names) });
    }
}

/** The way back names what returns. `value` is already short; words such as Never stand in quotes. */
export function describeLeveledSettingReturn(source: Source, value: string, names: LeveledSettingNames): string {
    const said = /^\d/.test(value) ? value : t('leveledSettings.quoted', { value });
    switch (source) {
        case 'default': return t('leveledSettings.back.happier', { value: said });
        case 'project': return t('leveledSettings.back.project', { value: said });
        case 'member':
        case 'personal-project': return t('leveledSettings.back.mine', { value: said });
        default: return t('leveledSettings.back.from', { name: ownerName(source, names), value: said });
    }
}

/** One sentence: why this value counts here. */
export function describeWhyLeveledSettingCounts(input: Readonly<{
    counts: LeveledSettingDecisionV1<unknown>; value: string | null; names: LeveledSettingNames; sources: readonly Source[];
}>): string {
    const { counts, names, sources } = input;
    const mineWaits = sources.some(source => source === 'member' || source === 'personal-project');
    if (counts.lock) return t(mineWaits ? 'leveledSettings.why.fixedMineWaits' : 'leveledSettings.why.fixed', { name: counts.lock.organization });
    if (counts.status !== 'available') return t('leveledSettings.why.unreadable');
    if (counts.groupConflict && counts.source !== 'member' && counts.source !== 'personal-project' && counts.source !== 'project') {
        return t('leveledSettings.why.groupsDisagree');
    }
    const project = names.projectName ?? t('leveledSettings.place.project');
    switch (counts.source) {
        case 'default': return t('leveledSettings.why.nobody');
        case 'member': return sources.includes('team')
            ? t('leveledSettings.why.mineBeforeTeam', { name: ownerName('team', names) }) : t('leveledSettings.why.mine');
        case 'personal-project': return t('leveledSettings.why.mineOnlyIn', { project });
        case 'project': return mineWaits && input.value
            ? t('leveledSettings.why.projectBeforeMine', { project, value: /^\d/.test(input.value) ? input.value : t('leveledSettings.quoted', { value: input.value }) })
            : t('leveledSettings.why.project', { project });
        default: return t('leveledSettings.why.suggested', { name: ownerName(counts.source, names) });
    }
}
