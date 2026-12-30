import type { LeveledSettingChoicesV1, LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import type { TranslationKeyNoParams } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import type { LeveledSettingWords } from './leveledSettingWords';

/** The sections of the whole list before a start, in their order. */
export const LEVELED_SETTING_GROUPS = ['works', 'hear', 'fails'] as const;

type OfferedLeveledSetting<Id extends LeveledSettingIdV1> = Readonly<{
    title: TranslationKeyNoParams; description: TranslationKeyNoParams;
    /** How a sentence about a start begins ("If a helper goes quiet"); without it the title leads. */
    lead?: TranslationKeyNoParams;
    group?: typeof LEVELED_SETTING_GROUPS[number];
    options: readonly Readonly<{ id: string; value: LeveledSettingValueV1<Id> }>[];
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
}>;

export type OfferedLeveledSettingId = 'coordinationHelperQuietReport';

/** The work settings a person can choose, with the same words on a settings page and on something authored. */
export const OFFERED_LEVELED_SETTINGS: { readonly [Id in OfferedLeveledSettingId]: OfferedLeveledSetting<Id> } = {
    coordinationHelperQuietReport: {
        title: 'leveledSettings.quiet.title', description: 'leveledSettings.quiet.description', lead: 'leveledSettings.quiet.lead', group: 'hear',
        options: HELPER_QUIET_REPORT_OPTIONS, words: helperQuietReportWords,
    },
};
export const OFFERED_LEVELED_SETTING_IDS: readonly OfferedLeveledSettingId[] = ['coordinationHelperQuietReport'];

/** Without this one choice. No map at all once nothing is left, so an untouched document stays as it was. */
export function withoutLeveledSettingChoice(settings: LeveledSettingChoicesV1 | undefined, id: LeveledSettingIdV1): LeveledSettingChoicesV1 | undefined {
    const { [id]: _removed, ...others } = settings ?? {};
    return Object.keys(others).length > 0 ? others : undefined;
}
