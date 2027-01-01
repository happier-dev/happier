import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { t, type TranslationKeyNoParams } from '@/text';

import type { LeveledSettingWords } from './leveledSettingWords';

type BigWork = LeveledSettingValueV1<'coordinationBigWork'>;
type SaveAsTasks = LeveledSettingValueV1<'coordinationSaveAsTasks'>;

const BIG_WORK: Readonly<Record<BigWork, TranslationKeyNoParams>> = {
    start_right_away: 'leveledSettings.bigWork.startRightAway',
    show_plan_first: 'leveledSettings.bigWork.showPlanFirst',
};
const SAVE_AS_TASKS: Readonly<Record<SaveAsTasks, TranslationKeyNoParams>> = {
    when_it_helps: 'leveledSettings.saveAsTasks.whenItHelps',
    always: 'leveledSettings.saveAsTasks.always',
    only_when_i_ask: 'leveledSettings.saveAsTasks.onlyWhenIAsk',
};

export const BIG_WORK_OPTIONS = (['start_right_away', 'show_plan_first'] as const).map(value => ({ id: value, value }));
export const SAVE_AS_TASKS_OPTIONS = (['when_it_helps', 'always', 'only_when_i_ask'] as const).map(value => ({ id: value, value }));

export const bigWorkWords: LeveledSettingWords<BigWork> = {
    field: value => t(BIG_WORK[value]), short: value => t(BIG_WORK[value]),
    chip: value => `${t('leveledSettings.bigWork.title')}: ${t(BIG_WORK[value])}`,
};
export const saveAsTasksWords: LeveledSettingWords<SaveAsTasks> = {
    field: value => t(SAVE_AS_TASKS[value]), short: value => t(SAVE_AS_TASKS[value]),
    chip: value => `${t('session.planOutput.saveWorkAsTasks')}: ${t(SAVE_AS_TASKS[value])}`,
};
