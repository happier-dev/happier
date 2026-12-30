import type { LeveledSettingChoicesV1, LeveledSettingIdV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';

/** The settings somebody can choose on something authored; each has the same words there as on the settings pages. */
export const OFFERED_LEVELED_SETTINGS = [{
    id: 'coordinationHelperQuietReport', title: 'leveledSettings.quiet.title', description: 'leveledSettings.quiet.description',
    options: HELPER_QUIET_REPORT_OPTIONS, words: helperQuietReportWords,
}] as const;

/** Without this one choice. No map at all once nothing is left, so an untouched document stays as it was. */
export function withoutLeveledSettingChoice(settings: LeveledSettingChoicesV1 | undefined, id: LeveledSettingIdV1): LeveledSettingChoicesV1 | undefined {
    const { [id]: _removed, ...others } = settings ?? {};
    return Object.keys(others).length > 0 ? others : undefined;
}
