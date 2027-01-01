import { COORDINATOR_KEEP_VALUES, resolveCoordinatorKeepDefault } from '@happier-dev/protocol/account/settings/accountSettings';
import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { t, type TranslationKeyNoParams } from '@/text';

import { insideSentence, type LeveledSettingWords } from './leveledSettingWords';

type CheckIn = LeveledSettingValueV1<'coordinationAutonomousCheckIn'>;
type FixRounds = LeveledSettingValueV1<'automaticFixRounds'>;
type WorkAtOnce = LeveledSettingValueV1<'coordinationWorkAtOnce'>;
type AccountLimit = LeveledSettingValueV1<'usageLimitRecoveryPreference'>;
type Keep = LeveledSettingValueV1<'coordinationCoordinatorKeep'>;

export const AUTONOMOUS_CHECK_IN_OPTIONS = ([1, 3, 5, 10, null] as const).map(afterTurns => ({ id: afterTurns === null ? 'never' : String(afterTurns), value: { afterTurns } }));
/** A saved number or "no limit" outside this list is still shown with its own words. */
export const FIX_ROUNDS_OPTIONS = ([0, 1, 3, 5] as const).map(maxRounds => ({ id: String(maxRounds), value: { maxRounds } }));
/** A saved number outside this list is shown as it is. */
export const WORK_AT_ONCE_OPTIONS = ([null, 2, 4, 8] as const).map(limit => ({ id: limit === null ? 'none' : String(limit), value: { limit } }));
export const ACCOUNT_LIMIT_OPTIONS = (['ask', 'wait', 'switch_then_wait'] as const).map(value => ({ id: value, value }));
export const COORDINATOR_KEEP_OPTIONS = COORDINATOR_KEEP_VALUES.map(value => ({ id: value, value }));
export const ON_OFF_OPTIONS = [{ id: 'on', value: true }, { id: 'off', value: false }] as const;

export const autonomousCheckInWords: LeveledSettingWords<CheckIn> = {
    field: ({ afterTurns }) => afterTurns === null ? t('settingsCoordination.neverPause') : t('leveledSettings.checkIn.after', { count: afterTurns }),
    short: ({ afterTurns }) => afterTurns === null ? t('settingsCoordination.neverPause') : t('leveledSettings.checkIn.turns', { count: afterTurns }),
    figure: ({ afterTurns }) => afterTurns === null ? null
        : { amount: String(afterTurns), unit: t('leveledSettings.checkIn.turns', { count: afterTurns }).replace(String(afterTurns), '').trim() },
    say: ({ afterTurns }) => afterTurns === null ? insideSentence(t('settingsCoordination.neverPause'))
        : t('leveledSettings.checkIn.alone', { value: insideSentence(t('leveledSettings.checkIn.after', { count: afterTurns })) }),
};
export const fixRoundsWords: LeveledSettingWords<FixRounds> = {
    field: ({ maxRounds }) => maxRounds === null ? t('leveledSettings.rounds.noLimit') : maxRounds === 0 ? t('leveledSettings.rounds.none') : t('leveledSettings.rounds.upTo', { count: maxRounds }),
    short: ({ maxRounds }) => maxRounds === null ? t('leveledSettings.rounds.noLimit') : maxRounds === 0 ? t('leveledSettings.rounds.noneShort') : t('leveledSettings.rounds.short', { count: maxRounds }),
    say: ({ maxRounds }) => maxRounds === null || maxRounds === 0 ? insideSentence(fixRoundsWords.field({ maxRounds }))
        : t('leveledSettings.rounds.thenAsk', { value: insideSentence(t('leveledSettings.rounds.short', { count: maxRounds })) }),
};
const keepWords = (value: Keep) => t(resolveCoordinatorKeepDefault(value) === 'list_pin' ? 'settingsCoordination.keepList' : 'settingsCoordination.keepNone');
export const coordinatorKeepWords: LeveledSettingWords<Keep> = { field: keepWords, short: keepWords };
const onOff = (value: boolean) => t(value ? 'common.on' : 'common.off');
export const onOffWords: LeveledSettingWords<boolean> = { field: onOff, short: onOff };

const helpers = ({ limit }: WorkAtOnce): string => limit === null ? t('leveledSettings.rounds.noLimit') : t('leveledSettings.atOnce.amount', { count: limit });

export const workAtOnceWords: LeveledSettingWords<WorkAtOnce> = {
    field: helpers,
    short: helpers,
    say: value => value.limit === null ? insideSentence(helpers(value)) : t('leveledSettings.atOnce.upTo', { value: insideSentence(helpers(value)) }),
    chip: value => `${t('leveledSettings.atOnce.title')}: ${helpers(value)}`,
};

/** Nothing chosen, and what an older Happier saved for you, are said in the words of what then happens. */
const ACCOUNT_LIMIT: Readonly<Record<AccountLimit, TranslationKeyNoParams>> = {
    inherit: 'leveledSettings.limit.ask', legacy_ask: 'leveledSettings.limit.ask', ask: 'leveledSettings.limit.ask',
    legacy_auto_wait: 'leveledSettings.limit.wait', wait: 'leveledSettings.limit.wait',
    switch_then_wait: 'leveledSettings.limit.other',
};

export const accountLimitWords: LeveledSettingWords<AccountLimit> = {
    field: value => t(ACCOUNT_LIMIT[value]),
    short: value => t(ACCOUNT_LIMIT[value]),
    chip: value => `${t('leveledSettings.limit.short')}: ${t(ACCOUNT_LIMIT[value])}`,
};
