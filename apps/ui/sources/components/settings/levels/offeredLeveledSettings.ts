import { WORK_START_SETTING_IDS } from '@happier-dev/protocol/sessions/workStartPreferencesV1';
import type { LeveledSettingChoicesV1, LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import type { TranslationKeyNoParams } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import type { LeveledSettingWords } from './leveledSettingWords';
import { SESSION_MESSAGE_COLLECT_OPTIONS, sessionMessageCollectWords } from './sessionMessageCollectWords';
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

type OfferedLeveledSetting<Id extends LeveledSettingIdV1> = WorkSetting<Id> & Readonly<{
    /** On a Workflow and its steps: the field's short name, its mark, and a chip's words while no value is known. */
    work: Readonly<{ testID: string; title: TranslationKeyNoParams; mark: IconName; unset: TranslationKeyNoParams;
        /** Has an effect only in a Session, so work without one (a background run) doesn't offer it. */
        sessionOnly?: true }>;
}>;

export type OfferedLeveledSettingId = 'coordinationHelperQuietReport' | 'sessionMessageCollect' | typeof WORK_START_SETTING_IDS[number];

/** The work settings a person can choose, with the same words on a settings page and on something authored. */
export const OFFERED_LEVELED_SETTINGS: { readonly [Id in OfferedLeveledSettingId]: OfferedLeveledSetting<Id> } = {
    coordinationHelperQuietReport: {
        title: 'leveledSettings.quiet.title', description: 'leveledSettings.quiet.description', lead: 'leveledSettings.quiet.lead', group: 'hear',
        options: HELPER_QUIET_REPORT_OPTIONS, words: helperQuietReportWords,
        work: { testID: 'quiet-helper', title: 'leveledSettings.work.quietHelper', mark: 'bell', unset: 'leveledSettings.work.unset' },
    },
    sessionMessageCollect: {
        title: 'leveledSettings.collect.title', description: 'leveledSettings.collect.description', lead: 'leveledSettings.collect.lead', group: 'works',
        options: SESSION_MESSAGE_COLLECT_OPTIONS, words: sessionMessageCollectWords,
        work: { testID: 'collect-messages', title: 'leveledSettings.collect.short', mark: 'chats-circle', unset: 'leveledSettings.collect.unset', sessionOnly: true },
    },
    coordinationBigWork: {
        title: 'leveledSettings.bigWork.title', description: 'leveledSettings.bigWork.description',
        options: BIG_WORK_OPTIONS, words: bigWorkWords, group: 'works',
        work: { testID: 'big-work', title: 'leveledSettings.bigWork.title', mark: 'chats-circle', unset: 'leveledSettings.work.unset', sessionOnly: true },
    },
    coordinationSaveAsTasks: {
        title: 'session.planOutput.saveWorkAsTasks', description: 'leveledSettings.saveAsTasks.description',
        options: SAVE_AS_TASKS_OPTIONS, words: saveAsTasksWords, group: 'works',
        work: { testID: 'save-as-tasks', title: 'session.planOutput.saveWorkAsTasks', mark: 'chats-circle', unset: 'leveledSettings.work.unset', sessionOnly: true },
    },
};

export const OFFERED_LEVELED_SETTING_IDS: readonly OfferedLeveledSettingId[] =
    ['coordinationHelperQuietReport', 'sessionMessageCollect', ...WORK_START_SETTING_IDS];
export const OFFERED_WITHOUT_SESSION_IDS = OFFERED_LEVELED_SETTING_IDS.filter(id => !OFFERED_LEVELED_SETTINGS[id].work.sessionOnly);
export { WORK_START_SETTING_IDS };
export type WorkSettingId = OfferedLeveledSettingId;
export const WORK_SETTINGS: { readonly [Id in WorkSettingId]: WorkSetting<Id> } = OFFERED_LEVELED_SETTINGS;

/** Without this one choice. No map at all once nothing is left, so an untouched document stays as it was. */
export function withoutLeveledSettingChoice(settings: LeveledSettingChoicesV1 | undefined, id: LeveledSettingIdV1): LeveledSettingChoicesV1 | undefined {
    const { [id]: _removed, ...others } = settings ?? {};
    return Object.keys(others).length > 0 ? others : undefined;
}
