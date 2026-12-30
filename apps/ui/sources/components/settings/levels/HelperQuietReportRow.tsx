import * as React from 'react';
import type { ScrollView } from 'react-native';

import { useLeveledSetting, type LeveledSettingPlace } from '@/hooks/settings/useLeveledSetting';
import { t } from '@/text';

import { LeveledSettingRow } from './LeveledSettingRow';
import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';

/** How long a helper may be quiet before its lead hears it, on any page that can hold the setting. */
export const HelperQuietReportRow = React.memo(function HelperQuietReportRow(props: Readonly<{
    testID: string; place: LeveledSettingPlace; shared?: boolean; projectName?: string;
    onApprovalPending?: Parameters<typeof useLeveledSetting>[2]; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const state = useLeveledSetting('coordinationHelperQuietReport', props.place, props.onApprovalPending);
    return <LeveledSettingRow<'coordinationHelperQuietReport'> testID={props.testID} state={state} shared={props.shared} projectName={props.projectName} popoverBoundaryRef={props.popoverBoundaryRef}
        title={t('leveledSettings.quiet.title')} subtitle={t('leveledSettings.quiet.description')}
        options={HELPER_QUIET_REPORT_OPTIONS} words={helperQuietReportWords} />;
});
