import type { LeveledSettingDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { t } from '@/text';

type Source = LeveledSettingDecisionV1<unknown>['source'];

/** Names of the admitted read that decided the value. A missing one falls back to the kind of place. */
export type LeveledSettingNames = Readonly<{ projectName?: string; teamName?: string; organization?: string; presetName?: string }>;

/** A setting's own words. `figure` is the number a sheet sets large; without one the words stand alone. */
export type LeveledSettingWords<Value> = Readonly<{
    field: (value: Value) => string;
    short: (value: Value) => string;
    figure?: (value: Value) => Readonly<{ amount: string; unit: string }> | null;
    /** Only a setting that waits: how long Happier waits with this value. Null while it never does. */
    waits?: (value: Value) => string | null;
}>;

/** Your own choice, wherever you made it. */
export const isOwnLeveledSettingSource = (source: Source): boolean => source === 'member' || source === 'personal-project';

function ownerName(source: Source, names: LeveledSettingNames): string {
    if (source === 'preset' && names.presetName) return names.presetName;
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

/** The way back names what returns. `value` is already short. */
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

/** One sentence: why this value counts here, in the words of the places that chose something. */
export function describeWhyLeveledSettingCounts(input: Readonly<{
    counts: LeveledSettingDecisionV1<unknown>; names: LeveledSettingNames;
    /** The value that counts, in its short words. */
    value: string | null;
    /** The places whose values it beats. */
    sources: readonly Source[];
    /** How long Happier waits without your own choice, when nobody else chose anything. */
    waitsWithout?: string | null;
    /** How many Groups want different things. */
    apart?: number;
}>): string {
    const { counts, names, sources, value } = input;
    const mineWaits = sources.some(isOwnLeveledSettingSource);
    const name = counts.lock?.organization ?? ownerName(counts.source, names);
    if (counts.lock) {
        if (counts.source === 'team') return t(mineWaits ? 'leveledSettings.why.fixedMineWaits' : 'leveledSettings.why.fixed', { name });
        if (sources.includes('team')) return t('leveledSettings.why.fixedByCompanyTeam', { name, team: ownerName('team', names) });
        return t(mineWaits ? 'leveledSettings.why.fixedByCompanyMineWaits' : 'leveledSettings.why.fixedByCompany', { name });
    }
    if (counts.status !== 'available') return t('leveledSettings.why.unreadable');
    if (counts.groupConflict && counts.source !== 'project') {
        const count = input.apart ?? 2;
        if (isOwnLeveledSettingSource(counts.source)) return t('leveledSettings.why.groupsYours', { count });
        return counts.source === 'default' ? t('leveledSettings.why.groupsUntilYouHappier', { count })
            : t('leveledSettings.why.groupsUntilYou', { count, name });
    }
    const project = names.projectName ?? t('leveledSettings.place.project');
    switch (counts.source) {
        case 'default': return t('leveledSettings.why.nobody');
        case 'member':
            if (sources.includes('team')) return t('leveledSettings.why.mineBeforeTeam', { name: ownerName('team', names) });
            return input.waitsWithout ? t('leveledSettings.why.mineWithout', { value: input.waitsWithout }) : t('leveledSettings.why.mine');
        case 'personal-project': return t(sources.includes('project') ? 'leveledSettings.why.mineOnlyInProject' : 'leveledSettings.why.mineOnlyIn', { project });
        case 'project':
            // A number is the project's own; other words read badly inside the sentence, so it is its choice.
            if (value && /^\d/.test(value)) return t(mineWaits ? 'leveledSettings.why.projectBeforeMineValue' : 'leveledSettings.why.projectBeforeRestValue', { project, value });
            return t(mineWaits ? 'leveledSettings.why.projectBeforeMine' : 'leveledSettings.why.projectBeforeRest', { project });
        case 'team': return t('leveledSettings.why.suggested', { name });
        case 'group': return t('leveledSettings.why.group');
        default: return t('leveledSettings.why.suggestedToYou', { name });
    }
}
