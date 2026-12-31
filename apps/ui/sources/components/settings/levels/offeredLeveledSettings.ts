import type { LeveledSettingChoicesV1, LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { TranslationKeyNoParams } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import type { LeveledSettingWords } from './leveledSettingWords';
import { BIG_WORK_OPTIONS, bigWorkWords, SAVE_AS_TASKS_OPTIONS, saveAsTasksWords } from './workStartWords';

/** The sections of the whole list before a start, in their order. */
export const LEVELED_SETTING_GROUPS = ['works', 'hear', 'fails'] as const;

type WorkSetting<Id extends LeveledSettingIdV1> = Readonly<{
    title: TranslationKeyNoParams; description: TranslationKeyNoParams;
    /** How a sentence about a start begins ("If a helper goes quiet"); without it the title leads. */
    lead?: TranslationKeyNoParams;
    group?: typeof LEVELED_SETTING_GROUPS[number];
    options: readonly Readonly<{ id: string; value: LeveledSettingValueV1<Id> }>[];
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
}>;

export type OfferedLeveledSettingId = 'coordinationHelperQuietReport';

/** The work settings a person can choose, with the same words on a settings page and on something authored. */
export const OFFERED_LEVELED_SETTINGS: { readonly [Id in OfferedLeveledSettingId]: WorkSetting<Id> } = {
    coordinationHelperQuietReport: {
        title: 'leveledSettings.quiet.title', description: 'leveledSettings.quiet.description', lead: 'leveledSettings.quiet.lead', group: 'hear',
        options: HELPER_QUIET_REPORT_OPTIONS, words: helperQuietReportWords,
    },
};
export const OFFERED_LEVELED_SETTING_IDS: readonly OfferedLeveledSettingId[] = ['coordinationHelperQuietReport'];

/**
 * How work starts. Happier reads these only where a person, a Project, a Team, a Group or the Home chose them. On
 * something authored (a Preset, a Bot, a Workflow) a choice would do nothing, so the list above leaves them out.
 */
export const WORK_START_SETTING_IDS = ['coordinationBigWork', 'coordinationSaveAsTasks'] as const;

export type WorkSettingId = OfferedLeveledSettingId | typeof WORK_START_SETTING_IDS[number];

/** Every work setting that has a row on Me, a Project, a Team, a Group or the Home. */
export const WORK_SETTINGS: { readonly [Id in WorkSettingId]: WorkSetting<Id> } = {
    ...OFFERED_LEVELED_SETTINGS,
    coordinationBigWork: {
        title: 'leveledSettings.bigWork.title', description: 'leveledSettings.bigWork.description',
        options: BIG_WORK_OPTIONS, words: bigWorkWords,
    },
    coordinationSaveAsTasks: {
        title: 'session.planOutput.saveWorkAsTasks', description: 'leveledSettings.saveAsTasks.description',
        options: SAVE_AS_TASKS_OPTIONS, words: saveAsTasksWords,
    },
};

/** Without this one choice. No map at all once nothing is left, so an untouched document stays as it was. */
export function withoutLeveledSettingChoice(settings: LeveledSettingChoicesV1 | undefined, id: LeveledSettingIdV1): LeveledSettingChoicesV1 | undefined {
    const { [id]: _removed, ...others } = settings ?? {};
    return Object.keys(others).length > 0 ? others : undefined;
}
