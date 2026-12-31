import * as React from 'react';
import type { ScrollView } from 'react-native';

import { useLeveledSetting, type LeveledSettingPlace } from '@/hooks/settings/useLeveledSetting';
import { t } from '@/text';

import { LeveledSettingRow } from './LeveledSettingRow';
import { WORK_SETTINGS, type WorkSettingId } from './offeredLeveledSettings';

/** One work setting on any page that can hold it: Me, a Project, a Team, a Group or the Home. */
export function WorkSettingRow<Id extends WorkSettingId>(props: Readonly<{
    id: Id; testID: string; place: LeveledSettingPlace; shared?: boolean; projectName?: string;
    onApprovalPending?: Parameters<typeof useLeveledSetting>[2]; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const setting = WORK_SETTINGS[props.id];
    const state = useLeveledSetting(props.id, props.place, props.onApprovalPending);
    return <LeveledSettingRow<Id> testID={props.testID} state={state} shared={props.shared} projectName={props.projectName}
        popoverBoundaryRef={props.popoverBoundaryRef} title={t(setting.title)} subtitle={t(setting.description)}
        options={setting.options} words={setting.words} />;
}
