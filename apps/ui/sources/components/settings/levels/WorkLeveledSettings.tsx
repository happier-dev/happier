import * as React from 'react';
import { readLeveledSettingChoiceV1, type LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { SessionAuthoringFieldMark, SessionAuthoringOptionChip } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { t } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords, type HelperQuietReportChoice } from './helperQuietReportWords';
import { withoutLeveledSettingChoice } from './offeredLeveledSettings';

const QUIET = 'coordinationHelperQuietReport';

const optionId = ({ afterMinutes }: HelperQuietReportChoice) => afterMinutes === null ? 'never' : String(afterMinutes);
const chipWords = ({ afterMinutes }: HelperQuietReportChoice) => afterMinutes === null
    ? t('leveledSettings.work.never') : t('leveledSettings.work.tellLead', { count: afterMinutes });

/** What the work itself says about a quiet helper, for a closed group's summary. Null while it says nothing. */
export function describeWorkQuietHelper(settings: LeveledSettingChoicesV1 | undefined): string | null {
    const choice = readLeveledSettingChoiceV1(settings, QUIET);
    return choice?.ok ? chipWords(choice.value) : null;
}

/**
 * A Workflow's or a step's own choice for a quiet helper, in the set of Session options it already has: the same chip
 * or select and the same picker as its neighbours, with the way back as the picker's first line.
 */
export const WorkQuietHelperOption = React.memo(function WorkQuietHelperOption(props: Readonly<{
    presentation: 'chips' | 'selects';
    settings: LeveledSettingChoicesV1 | undefined;
    /** What counts while this subject chose nothing, where that is known (the step's workflow). */
    inherited?: LeveledSettingChoicesV1 | undefined;
    onChange: (settings: LeveledSettingChoicesV1 | undefined) => void;
    resetLabel: string;
    changedAccessibilityHint?: string;
    disabled?: boolean;
    testID: string;
}>) {
    const { settings } = props;
    const own = readLeveledSettingChoiceV1(settings, QUIET);
    const counts = own ?? readLeveledSettingChoiceV1(props.inherited, QUIET);
    const value = counts?.ok ? counts.value : null;
    const options = React.useMemo(() => {
        const listed = HELPER_QUIET_REPORT_OPTIONS.map(option => option.value);
        // A number somebody wrote elsewhere stays choosable and is shown as it is.
        const values = value === null || listed.some(entry => entry.afterMinutes === value.afterMinutes) ? listed : [value, ...listed];
        return values.map(entry => ({ id: optionId(entry), label: helperQuietReportWords.field(entry), chipLabel: chipWords(entry) }));
    }, [value]);
    return <SessionAuthoringOptionChip
        controlId={QUIET} testID={props.testID} presentation={props.presentation}
        title={t('leveledSettings.work.quietHelper')}
        options={options} selectedOptionId={value === null ? null : optionId(value)}
        unselectedLabel={counts && !counts.ok ? t('leveledSettings.source.unreadable')
            : props.presentation === 'chips' ? t('leveledSettings.work.unset') : t('common.default')}
        {...(props.presentation === 'chips' ? { leading: <SessionAuthoringFieldMark name="bell" tone="chip" /> } : {})}
        disabled={props.disabled}
        changed={own !== undefined}
        changedAccessibilityHint={props.changedAccessibilityHint}
        reset={{ label: props.resetLabel, onReset: () => props.onChange(withoutLeveledSettingChoice(settings, QUIET)) }}
        onSelect={(id) => props.onChange({ ...settings, [QUIET]: { afterMinutes: id === 'never' ? null : Number(id) } })}
    />;
});
