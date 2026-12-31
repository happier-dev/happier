import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { t } from '@/text';

import type { LeveledSettingWords } from './leveledSettingWords';

export type HelperQuietReportChoice = LeveledSettingValueV1<'coordinationHelperQuietReport'>;

export const HELPER_QUIET_REPORT_OPTIONS = [5, 10, 15, 20, 30, null].map(afterMinutes =>
    ({ id: afterMinutes === null ? 'never' : String(afterMinutes), value: { afterMinutes } }));

export const helperQuietReportWords: LeveledSettingWords<HelperQuietReportChoice> = {
    field: ({ afterMinutes }) => afterMinutes === null ? t('leveledSettings.quiet.never') : t('leveledSettings.quiet.after', { count: afterMinutes }),
    short: ({ afterMinutes }) => afterMinutes === null ? t('leveledSettings.quiet.never') : t('leveledSettings.quiet.minutes', { count: afterMinutes }),
    figure: ({ afterMinutes }) => afterMinutes === null ? null : { amount: String(afterMinutes), unit: t('leveledSettings.quiet.minutesUnit') },
    say: ({ afterMinutes }) => afterMinutes === null ? t('leveledSettings.quiet.neverTell') : t('leveledSettings.quiet.tell', { count: afterMinutes }),
    waits: ({ afterMinutes }) => afterMinutes === null ? null : t('leveledSettings.quiet.minutes', { count: afterMinutes }),
    chip: ({ afterMinutes }) => afterMinutes === null ? t('leveledSettings.work.never') : t('leveledSettings.work.tellLead', { count: afterMinutes }),
};
