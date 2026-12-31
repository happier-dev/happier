import { WORK_START_SETTING_IDS } from '@happier-dev/protocol/sessions/workStartPreferencesV1';
import type { LeveledSettingChoicesV1, LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import type { TranslationKeyNoParams } from '@/text';

import {
    AUTONOMOUS_CHECK_IN_OPTIONS, autonomousCheckInWords, COORDINATOR_KEEP_OPTIONS, coordinatorKeepWords, FIX_ROUNDS_OPTIONS, fixRoundsWords, ON_OFF_OPTIONS, onOffWords,
} from './coordinationWords';
import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import type { LeveledSettingWords } from './leveledSettingWords';
import { SESSION_MESSAGE_COLLECT_OPTIONS, sessionMessageCollectWords } from './sessionMessageCollectWords';
import { BIG_WORK_OPTIONS, bigWorkWords, SAVE_AS_TASKS_OPTIONS, saveAsTasksWords } from './workStartWords';

/** The sections of the whole list before a start, in their order. */
export const LEVELED_SETTING_GROUPS = ['works', 'hear', 'fails'] as const;

type WorkSetting = Readonly<{
    title: TranslationKeyNoParams; description: TranslationKeyNoParams;
    /** How a sentence about a start begins ("If a helper goes quiet"); without it the title leads. */
    lead?: TranslationKeyNoParams;
    group?: typeof LEVELED_SETTING_GROUPS[number];
}>;

type WorkSettingChoices<Id extends LeveledSettingIdV1> = Readonly<{
    options: readonly Readonly<{ id: string; value: LeveledSettingValueV1<Id> }>[];
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
}>;

type OfferedLeveledSetting<Id extends LeveledSettingIdV1> = WorkSetting & WorkSettingChoices<Id>;

type WorkflowSetting<Id extends LeveledSettingIdV1> = OfferedLeveledSetting<Id> & Readonly<{
    /** On a Workflow and its steps: the field's short name, its mark, and a chip's words while no value is known. */
    work: Readonly<{ testID: string; title: TranslationKeyNoParams; mark: IconName; unset: TranslationKeyNoParams;
        /** Has an effect only in a Session, so work without one (a background run) doesn't offer it. */
        sessionOnly?: true }>;
}>;

export { WORK_START_SETTING_IDS };
export type WorkflowSettingId = 'coordinationHelperQuietReport' | 'sessionMessageCollect' | typeof WORK_START_SETTING_IDS[number];

/** The work settings a Workflow and its steps can choose. */
export const WORKFLOW_SETTINGS: { readonly [Id in WorkflowSettingId]: WorkflowSetting<Id> } = {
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
        title: 'leveledSettings.bigWork.title', description: 'leveledSettings.bigWork.description', group: 'works',
        options: BIG_WORK_OPTIONS, words: bigWorkWords,
        work: { testID: 'big-work', title: 'leveledSettings.bigWork.title', mark: 'chats-circle', unset: 'leveledSettings.work.unset', sessionOnly: true },
    },
    coordinationSaveAsTasks: {
        title: 'session.planOutput.saveWorkAsTasks', description: 'leveledSettings.saveAsTasks.description', group: 'works',
        options: SAVE_AS_TASKS_OPTIONS, words: saveAsTasksWords,
        work: { testID: 'save-as-tasks', title: 'session.planOutput.saveWorkAsTasks', mark: 'chats-circle', unset: 'leveledSettings.work.unset', sessionOnly: true },
    },
};
export const WORKFLOW_SETTING_IDS: readonly WorkflowSettingId[] = ['coordinationHelperQuietReport', 'sessionMessageCollect', ...WORK_START_SETTING_IDS];
/** Those that have an effect on work without a Session. */
export const WORKFLOW_SETTINGS_WITHOUT_SESSION_IDS = WORKFLOW_SETTING_IDS.filter(id => !WORKFLOW_SETTINGS[id].work.sessionOnly);

export type OfferedLeveledSettingId = WorkflowSettingId | 'automaticFixRounds' | 'coordinationAutonomousCheckIn';

/** The work settings a person can choose for one start, on a Preset and on a Bot. */
export const OFFERED_LEVELED_SETTINGS: { readonly [Id in OfferedLeveledSettingId]: OfferedLeveledSetting<Id> } = {
    ...WORKFLOW_SETTINGS,
    automaticFixRounds: {
        title: 'leveledSettings.rounds.title', description: 'leveledSettings.rounds.description', group: 'fails',
        options: FIX_ROUNDS_OPTIONS, words: fixRoundsWords,
    },
    coordinationAutonomousCheckIn: {
        title: 'settingsCoordination.checkInTitle', description: 'settingsCoordination.checkInDescription', group: 'hear',
        options: AUTONOMOUS_CHECK_IN_OPTIONS, words: autonomousCheckInWords,
    },
};
/** Their order wherever they stand in one list. */
export const OFFERED_LEVELED_SETTING_IDS: readonly OfferedLeveledSettingId[] = [
    'coordinationHelperQuietReport', ...WORK_START_SETTING_IDS, 'coordinationAutonomousCheckIn', 'automaticFixRounds', 'sessionMessageCollect',
];

/**
 * What a new coordinator starts with. Happier reads these only where a person, a Project, a Team, a Group or the Home
 * chose them: on something authored or for one start a choice would do nothing, so the lists above leave them out.
 */
export const NEW_COORDINATOR_SETTING_IDS = [
    'coordinationCoordinatorRoleId', 'coordinationCoordinatorKeep', 'coordinationCoordinatorSuggestProjectRule',
    'coordinationCoordinatorSuggestHomeRule', 'coordinationCoordinatorAnswersWorkerQuestions',
] as const;

export type WorkSettingId = OfferedLeveledSettingId | typeof NEW_COORDINATOR_SETTING_IDS[number];

/**
 * Every work setting that has a row on Me, a Project, a Team, a Group or the Home. One without choices here takes
 * them from the Role catalog.
 */
export const WORK_SETTINGS: { readonly [Id in WorkSettingId]: WorkSetting & Partial<WorkSettingChoices<Id>> } = {
    ...OFFERED_LEVELED_SETTINGS,
    coordinationCoordinatorRoleId: { title: 'settingsCoordination.newCoordinatorRole', description: 'settingsCoordination.roleDescription' },
    coordinationCoordinatorKeep: {
        title: 'settingsCoordination.newCoordinatorKeep', description: 'settingsCoordination.keepDescription',
        options: COORDINATOR_KEEP_OPTIONS, words: coordinatorKeepWords,
    },
    coordinationCoordinatorSuggestProjectRule: {
        title: 'settingsCoordination.suggestProjectRule', description: 'settingsCoordination.suggestProjectRuleDescription',
        options: ON_OFF_OPTIONS, words: onOffWords,
    },
    coordinationCoordinatorSuggestHomeRule: {
        title: 'settingsCoordination.suggestHomeRule', description: 'settingsCoordination.suggestHomeRuleDescription',
        options: ON_OFF_OPTIONS, words: onOffWords,
    },
    coordinationCoordinatorAnswersWorkerQuestions: {
        title: 'settingsCoordination.answersWorkerQuestions', description: 'settingsCoordination.answersWorkerQuestionsDescription',
        options: ON_OFF_OPTIONS, words: onOffWords,
    },
};

/** Without this one choice. No map at all once nothing is left, so an untouched document stays as it was. */
export function withoutLeveledSettingChoice(settings: LeveledSettingChoicesV1 | undefined, id: LeveledSettingIdV1): LeveledSettingChoicesV1 | undefined {
    const { [id]: _removed, ...others } = settings ?? {};
    return Object.keys(others).length > 0 ? others : undefined;
}
