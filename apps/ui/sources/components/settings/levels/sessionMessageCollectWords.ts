import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { t } from '@/text';

import type { LeveledSettingWords } from './leveledSettingWords';

type SessionMessageCollectChoice = LeveledSettingValueV1<'sessionMessageCollect'>;

export const SESSION_MESSAGE_COLLECT_OPTIONS = [1, 2, 5, 10, null].map(afterMinutes =>
    ({ id: afterMinutes === null ? 'off' : String(afterMinutes), value: { afterMinutes } }));

export const sessionMessageCollectWords: LeveledSettingWords<SessionMessageCollectChoice> = {
    field: ({ afterMinutes }) => afterMinutes === null ? t('common.off') : t('leveledSettings.collect.lasting', { count: afterMinutes }),
    short: ({ afterMinutes }) => afterMinutes === null ? t('common.off') : t('leveledSettings.quiet.minutes', { count: afterMinutes }),
    figure: ({ afterMinutes }) => afterMinutes === null ? null : { amount: String(afterMinutes), unit: t('leveledSettings.quiet.minutesUnit') },
    say: ({ afterMinutes }) => afterMinutes === null ? t('leveledSettings.collect.oneByOne') : t('leveledSettings.collect.together', { count: afterMinutes }),
    waits: ({ afterMinutes }) => afterMinutes === null ? null : t('leveledSettings.quiet.minutes', { count: afterMinutes }),
    chip: ({ afterMinutes }) => afterMinutes === null ? t('leveledSettings.collect.dont') : t('leveledSettings.collect.collectFor', { count: afterMinutes }),
};
