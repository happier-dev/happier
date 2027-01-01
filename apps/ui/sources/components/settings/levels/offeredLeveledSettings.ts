import { WORK_START_SETTING_IDS } from '@happier-dev/protocol/sessions/workStartPreferencesV1';
import { LEVELED_SETTINGS_V1, type LeveledSettingChoicesV1, type LeveledSettingDescriptorV1, type LeveledSettingIdV1, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import type { DeclaredLeveledSettingRef, OwnDeclaredSettingChoice } from '@/hooks/settings/useLeveledSetting';
import { t, type TranslationKeyNoParams } from '@/text';

import { APPROVAL_INVOLVEMENT_OPTIONS, approvalInvolvementWords } from './approvalInvolvementWords';
import {
    AUTONOMOUS_CHECK_IN_OPTIONS, autonomousCheckInWords, COORDINATOR_KEEP_OPTIONS, coordinatorKeepWords, FIX_ROUNDS_OPTIONS, fixRoundsWords, ON_OFF_OPTIONS, onOffWords,
    ACCOUNT_LIMIT_OPTIONS, accountLimitWords, WORK_AT_ONCE_OPTIONS, workAtOnceWords,
} from './coordinationWords';
import type { DeclaredLeveledSetting, LeveledSettingOwner } from './declaredLeveledSettings';
import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import type { LeveledSettingWords } from './leveledSettingWords';
import { SESSION_MESSAGE_COLLECT_OPTIONS, sessionMessageCollectWords } from './sessionMessageCollectWords';
import { BIG_WORK_OPTIONS, bigWorkWords, SAVE_AS_TASKS_OPTIONS, saveAsTasksWords } from './workStartWords';

type WorkSetting = Readonly<{
    title: TranslationKeyNoParams; description: TranslationKeyNoParams;
    /** How a sentence about a start begins ("If a helper goes quiet"); without it the title leads. */
    lead?: TranslationKeyNoParams;
    mark?: IconName;
}>;

type WorkSettingChoices<Id extends LeveledSettingIdV1> = Readonly<{
    options: readonly Readonly<{ id: string; value: LeveledSettingValueV1<Id> }>[];
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
}>;

export type OfferedLeveledSetting<Id extends LeveledSettingIdV1> = WorkSetting & WorkSettingChoices<Id>;

type WorkflowSetting<Id extends LeveledSettingIdV1> = OfferedLeveledSetting<Id> & Readonly<{
    /** On a Workflow and its steps: the field's short name, its mark, and a chip's own words while no value is known. */
    work: Readonly<{ testID: string; title: TranslationKeyNoParams; mark: IconName; unset?: TranslationKeyNoParams;
        /** Has an effect only in a Session, so work without one (a background run) doesn't offer it. */
        sessionOnly?: true }>;
}>;

export { WORK_START_SETTING_IDS };
export type WorkflowSettingId = 'coordinationHelperQuietReport' | 'usageLimitRecoveryPreference' | 'coordinationWorkAtOnce' | 'sessionMessageCollect' | typeof WORK_START_SETTING_IDS[number];

/** The work settings a Workflow and its steps can choose. */
export const WORKFLOW_SETTINGS: { readonly [Id in WorkflowSettingId]: WorkflowSetting<Id> } = {
    coordinationHelperQuietReport: {
        title: 'leveledSettings.quiet.title', description: 'leveledSettings.quiet.description', lead: 'leveledSettings.quiet.lead',
        options: HELPER_QUIET_REPORT_OPTIONS, words: helperQuietReportWords,
        work: { testID: 'quiet-helper', title: 'leveledSettings.work.quietHelper', mark: 'bell', unset: 'leveledSettings.work.unset' },
    },
    usageLimitRecoveryPreference: {
        title: 'leveledSettings.limit.title', description: 'leveledSettings.limit.description',
        options: ACCOUNT_LIMIT_OPTIONS, words: accountLimitWords,
        work: { testID: 'account-limit', title: 'leveledSettings.limit.short', mark: 'hourglass' },
    },
    coordinationWorkAtOnce: {
        title: 'leveledSettings.atOnce.title', description: 'leveledSettings.atOnce.description',
        options: WORK_AT_ONCE_OPTIONS, words: workAtOnceWords,
        work: { testID: 'work-at-once', title: 'leveledSettings.atOnce.title', mark: 'users', sessionOnly: true },
    },
    sessionMessageCollect: {
        title: 'leveledSettings.collect.title', description: 'leveledSettings.collect.description', lead: 'leveledSettings.collect.lead',
        options: SESSION_MESSAGE_COLLECT_OPTIONS, words: sessionMessageCollectWords,
        work: { testID: 'collect-messages', title: 'leveledSettings.collect.short', mark: 'chats-circle', unset: 'leveledSettings.collect.unset', sessionOnly: true },
    },
    coordinationBigWork: {
        title: 'leveledSettings.bigWork.title', description: 'leveledSettings.bigWork.description',
        options: BIG_WORK_OPTIONS, words: bigWorkWords,
        work: { testID: 'big-work', title: 'leveledSettings.bigWork.title', mark: 'list-checks', sessionOnly: true },
    },
    coordinationSaveAsTasks: {
        title: 'session.planOutput.saveWorkAsTasks', description: 'leveledSettings.saveAsTasks.description',
        options: SAVE_AS_TASKS_OPTIONS, words: saveAsTasksWords,
        work: { testID: 'save-as-tasks', title: 'session.planOutput.saveWorkAsTasks', mark: 'check-square', sessionOnly: true },
    },
};
export const WORKFLOW_SETTING_IDS: readonly WorkflowSettingId[] = [
    'coordinationHelperQuietReport', 'sessionMessageCollect', 'usageLimitRecoveryPreference', 'coordinationWorkAtOnce', ...WORK_START_SETTING_IDS,
];
/** Those that have an effect on work without a Session. */
export const WORKFLOW_SETTINGS_WITHOUT_SESSION_IDS = WORKFLOW_SETTING_IDS.filter(id => !WORKFLOW_SETTINGS[id].work.sessionOnly);

export type OfferedLeveledSettingId = WorkflowSettingId | 'automaticFixRounds' | 'coordinationAutonomousCheckIn';

/** The work settings a person can choose for one start, on a Preset and on a Bot. */
export const OFFERED_LEVELED_SETTINGS: { readonly [Id in OfferedLeveledSettingId]: OfferedLeveledSetting<Id> } = {
    ...WORKFLOW_SETTINGS,
    automaticFixRounds: {
        title: 'leveledSettings.rounds.title', description: 'leveledSettings.rounds.description',
        options: FIX_ROUNDS_OPTIONS, words: fixRoundsWords, mark: 'arrows-clockwise',
    },
    coordinationAutonomousCheckIn: {
        title: 'settingsCoordination.checkInTitle', description: 'settingsCoordination.checkInDescription',
        options: AUTONOMOUS_CHECK_IN_OPTIONS, words: autonomousCheckInWords, mark: 'chats-circle',
    },
};
/** Their order wherever they stand in one list. */
export const OFFERED_LEVELED_SETTING_IDS: readonly OfferedLeveledSettingId[] = [
    'coordinationHelperQuietReport', 'coordinationBigWork', 'usageLimitRecoveryPreference', 'coordinationSaveAsTasks', 'coordinationWorkAtOnce',
    'coordinationAutonomousCheckIn', 'automaticFixRounds',
    'sessionMessageCollect',
];

/** A setting in its words and with its choices, wherever somebody can set it: Happier's own, or one an Agent declares. */
export type AuthoredLeveledSetting<Value> = DeclaredLeveledSettingRef<Value> & Readonly<{
    title: string; description?: string; lead?: string;
    options: readonly Readonly<{ id: string; value: Value }>[]; words: LeveledSettingWords<Value>;
}>;
/** What an Agent declares, together by whose it is, with what the person chose for themselves. */
export type DeclaredSettingsOfOwner = Readonly<{ owner: LeveledSettingOwner; settings: readonly (DeclaredLeveledSetting & Readonly<{ member?: OwnDeclaredSettingChoice }>)[] }>;

const DESCRIPTORS: { readonly [Id in LeveledSettingIdV1]: LeveledSettingDescriptorV1<LeveledSettingValueV1<Id>> } = LEVELED_SETTINGS_V1;

/** Its mark in a list of settings: the one a Workflow shows for it, else its own. */
export const leveledSettingMark = (id: PresetLeveledSettingId): IconName | undefined =>
    id in WORKFLOW_SETTINGS ? WORKFLOW_SETTINGS[id as WorkflowSettingId].work.mark : PRESET_LEVELED_SETTINGS[id].mark;

export function offeredLeveledSetting<Id extends PresetLeveledSettingId>(id: Id): AuthoredLeveledSetting<LeveledSettingValueV1<Id>> {
    const { title, description, lead, options, words } = PRESET_LEVELED_SETTINGS[id];
    return { id, descriptor: DESCRIPTORS[id], title: t(title), description: t(description), ...(lead ? { lead: t(lead) } : {}), options, words };
}

/** All of them before a start: each one stands in one group, in the order it is read there. */
export const LEVELED_SETTING_GROUPS: readonly Readonly<{ id: 'works' | 'hear' | 'fails'; settings: readonly PresetLeveledSettingId[] }>[] = [
    { id: 'works', settings: [...WORK_START_SETTING_IDS, 'coordinationWorkAtOnce', 'sessionMessageCollect'] },
    { id: 'hear', settings: ['approvalInvolvement', 'coordinationHelperQuietReport', 'coordinationAutonomousCheckIn'] },
    { id: 'fails', settings: ['automaticFixRounds', 'usageLimitRecoveryPreference'] },
];
/** What a Preset can carry, and what one start can choose. Before a start and in a Session, how much an agent asks is decided with the composer's own control. */
export type PresetLeveledSettingId = 'approvalInvolvement' | OfferedLeveledSettingId;
export const PRESET_LEVELED_SETTINGS: { readonly [Id in PresetLeveledSettingId]: OfferedLeveledSetting<Id> } = {
    approvalInvolvement: {
        title: 'leveledSettings.involvement.title', description: 'leveledSettings.involvement.description',
        options: APPROVAL_INVOLVEMENT_OPTIONS, words: approvalInvolvementWords, mark: 'shield-check',
    },
    ...OFFERED_LEVELED_SETTINGS,
};
/** Their order where somebody adds one: what counts for the Agent, then what counts for the whole job, which ends with what happens at a limit. */
export const PRESET_LEVELED_SETTING_IDS: readonly PresetLeveledSettingId[] = (() => {
    const [first, ...others] = OFFERED_LEVELED_SETTING_IDS;
    const all: readonly PresetLeveledSettingId[] = [first!, 'approvalInvolvement', ...others.filter(id => id !== 'usageLimitRecoveryPreference'), 'usageLimitRecoveryPreference'];
    return [...all.filter(id => DESCRIPTORS[id].scope === 'agent'), ...all.filter(id => DESCRIPTORS[id].scope === 'job')];
})();
/** Their order in the list of what somebody set for a start. */
export const START_LEVELED_SETTING_IDS: readonly PresetLeveledSettingId[] = OFFERED_LEVELED_SETTING_IDS.flatMap(id =>
    id === 'usageLimitRecoveryPreference' ? [id, 'approvalInvolvement' as const] : [id]);
/** What "Add a setting" leaves out on a Bot. One that is stored there anyway keeps its row. */
export const SETTINGS_NOT_ADDED_ON_BOT: readonly PresetLeveledSettingId[] = ['coordinationWorkAtOnce'];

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

type WorkSettingPlacement = Readonly<{ id: WorkSettingId; testID: string }>;
export type WorkSettingSection = Readonly<{ id: 'work' | 'workStart' | 'newCoordinators'; title: TranslationKeyNoParams; rows: readonly WorkSettingPlacement[] }>;

/** The sections of a page that holds settings for others (a Project, a Team, a Group, the Home), in their order. */
export const WORK_SETTING_SECTIONS: readonly WorkSettingSection[] = [
    { id: 'work', title: 'leveledSettings.whileAgentsWork', rows: [
        { id: 'coordinationHelperQuietReport', testID: 'helperQuiet' },
        { id: 'sessionMessageCollect', testID: 'collectMessages' },
        { id: 'usageLimitRecoveryPreference', testID: 'accountLimit' },
        { id: 'coordinationWorkAtOnce', testID: 'workAtOnce' },
        { id: 'automaticFixRounds', testID: 'fixRounds' },
        { id: 'coordinationAutonomousCheckIn', testID: 'checkIn' },
    ] },
    { id: 'workStart', title: 'leveledSettings.howWorkStarts', rows: [
        { id: 'coordinationBigWork', testID: 'bigWork' },
        { id: 'coordinationSaveAsTasks', testID: 'saveAsTasks' },
    ] },
    { id: 'newCoordinators', title: 'settingsCoordination.newCoordinatorDefaults', rows: NEW_COORDINATOR_SETTING_IDS.map(id => ({ id, testID: id })) },
];

/** Without this one choice. No map at all once nothing is left, so an untouched document stays as it was. */
export function withoutLeveledSettingChoice(settings: LeveledSettingChoicesV1 | undefined, id: string): LeveledSettingChoicesV1 | undefined {
    const { [id]: _removed, ...others } = settings ?? {};
    return Object.keys(others).length > 0 ? others : undefined;
}
