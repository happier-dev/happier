import { LEVELED_SETTINGS_V1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { LeveledSettingDecisionV1, LeveledSettingStartIssueV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

type Source = LeveledSettingDecisionV1<unknown>['source'];

/** Names of the admitted read that decided the value. A missing one falls back to the kind of place. */
export type LeveledSettingNames = Readonly<{
    projectName?: string; teamName?: string; groupName?: string; organization?: string; presetName?: string; crewName?: string; roleName?: string; botName?: string;
}>;

/** A setting's own words. `figure` is the number a sheet sets large; without one the words stand alone. */
export type LeveledSettingWords<Value> = Readonly<{
    field: (value: Value) => string;
    short: (value: Value) => string;
    figure?: (value: Value) => Readonly<{ amount: string; unit: string }> | null;
    /** Only a setting that waits: how long Happier waits with this value. Null while it never does. */
    waits?: (value: Value) => string | null;
    /** The end of the sentence a start begins with the setting's lead ("tell the lead after 30 minutes"). */
    say?: (value: Value) => string;
    /** The whole choice in a step's chip, which has no title beside it. */
    chip?: (value: Value) => string;
}>;

/** Words that follow others in one sentence. Only the first letter changes, so names and "I" inside them stay. */
export const insideSentence = (words: string): string => words.charAt(0).toLocaleLowerCase() + words.slice(1);

/** Your own choice, wherever you made it. */
export const isOwnLeveledSettingSource = (source: Source): boolean => source === 'member' || source === 'personal-project';

/** A setup a start begins with: a Preset, or a Crew with its lead's Role. */
const isStartSetup = (source: Source): source is 'preset' | 'crew-row' | 'role' => source === 'preset' || source === 'crew-row' || source === 'role';

function ownerName(source: Source, names: LeveledSettingNames): string {
    if (source === 'preset') return names.presetName ?? t('leveledSettings.place.preset');
    if (source === 'crew-row') return names.crewName ?? t('leveledSettings.place.crew');
    if (source === 'role') return names.roleName ?? t('leveledSettings.place.role');
    if (source === 'bot') return names.botName ?? t('leveledSettings.place.bot');
    if (source === 'step' || source === 'workflow' || source === 'automation' || source === 'parent') return t(`leveledSettings.place.${source}`);
    if (source === 'team') return names.teamName ?? t('leveledSettings.place.team');
    if (source === 'group') return names.groupName ?? t('leveledSettings.place.group');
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
        case 'request': return t('leveledSettings.place.request');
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
        case 'request': return t('leveledSettings.place.request');
        case 'bot':
        case 'step':
        case 'workflow':
        case 'automation':
        case 'parent': return t(`leveledSettings.source.${counts.source}`);
        default: return t('leveledSettings.source.from', { name: ownerName(counts.source, names) });
    }
}

/** What a start says when it couldn't read somebody's choice. The caller adds what counts now. */
export function describeUnreadLeveledSettingChoice(source: Source | null, names: LeveledSettingNames): string {
    if (source && isOwnLeveledSettingSource(source)) return t('leveledSettings.unread.mine');
    const name = source === 'project' ? names.projectName : source === 'team' ? names.teamName : source === 'group' ? names.groupName
        : source === 'policy' ? names.organization : undefined;
    return name ? t('leveledSettings.unread.from', { name }) : t('leveledSettings.unread.somewhere');
}

/** The review Action says only that a choice couldn't be read, not whose. Happier's own rounds count then. */
export function describeUnreadReviewRounds(): string {
    const { maxRounds } = LEVELED_SETTINGS_V1.automaticFixRounds.defaultValue;
    return `${t('leveledSettings.unread.somewhere')} ${maxRounds === null
        ? t('leveledSettings.rounds.noLimit') : t('leveledSettings.unread.reviewRounds', { count: maxRounds })}`;
}

/** A Fixed number of rounds that can't be read: the review can't start, and what helps. */
export function describeUnreadFixedReviewRounds(issue: LeveledSettingStartIssueV1): string {
    return [t('leveledSettings.unread.fixedRounds', { name: issue.lock?.organization ?? t('leveledSettings.place.company') }),
        t(issue.status === 'unavailable' ? 'leveledSettings.unread.reach' : 'leveledSettings.unread.update')].join(' ');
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
    /** How long the project's own value waits, when a start setup goes before it. */
    projectWaits?: string | null;
    /** The start is behind us: this says what counted then. */
    started?: boolean;
}>): string {
    const { counts, names, sources, value } = input;
    const mineWaits = sources.some(isOwnLeveledSettingSource);
    const name = counts.lock?.organization ?? ownerName(counts.source, names);
    if (counts.lock) {
        // Your own choice changes nothing about that wait, so it isn't mentioned.
        if (counts.status !== 'available') return [t(counts.source === 'team' ? 'leveledSettings.why.fixed' : 'leveledSettings.why.fixedByCompany', { name }),
            t('leveledSettings.why.waits'), ...(counts.status === 'repair_required' ? [t('leveledSettings.unread.update')] : [])].join(' ');
        if (counts.source === 'team') return t(mineWaits ? 'leveledSettings.why.fixedMineWaits' : 'leveledSettings.why.fixed', { name });
        if (sources.includes('team')) return t('leveledSettings.why.fixedByCompanyTeam', { name, team: ownerName('team', names) });
        return t(mineWaits ? 'leveledSettings.why.fixedByCompanyMineWaits' : 'leveledSettings.why.fixedByCompany', { name });
    }
    if (counts.status === 'unavailable') return resolveActionExecutionErrorMessage(counts.failure, t('leveledSettings.source.unreadable'), { closedCodesOnly: true });
    if (counts.status !== 'available') return t('leveledSettings.why.unreadable');
    if (isStartSetup(counts.source)) {
        const said = value && /^\d/.test(value) ? value : null;
        const why = said ? t(input.started ? 'leveledSettings.why.startedWithValue' : 'leveledSettings.why.startWithValue', { name, value: said })
            : t(input.started ? 'leveledSettings.why.startedWith' : 'leveledSettings.why.startWith', { name });
        return input.projectWaits && names.projectName
            ? `${why} ${t('leveledSettings.why.projectWithout', { project: names.projectName, value: input.projectWaits })}` : why;
    }
    if (counts.source === 'request' || counts.source === 'bot' || counts.source === 'step' || counts.source === 'workflow'
        || counts.source === 'automation' || counts.source === 'parent') return t(`leveledSettings.why.${counts.source}`);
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
