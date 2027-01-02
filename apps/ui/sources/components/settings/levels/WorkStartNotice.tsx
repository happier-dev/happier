import * as React from 'react';
import type { WorkStartPreferencesV1 } from '@happier-dev/protocol/sessions/workStartPreferencesV1';
import { useUnistyles } from 'react-native-unistyles';

import { NoticeLine } from '@/components/ui/lists/NoticeLine';

import { describeWorkStartNotices } from './leveledSettingStartWords';

/** One quiet line under an accepted request: the choices that couldn't be read, and what it used instead. */
export const WorkStartNotice = React.memo(function WorkStartNotice(props: Readonly<{
    testID: string; notices: NonNullable<WorkStartPreferencesV1['notices']>;
}>) {
    const { theme } = useUnistyles();
    return <NoticeLine testID={props.testID} iconName="sliders-horizontal" iconColor={theme.colors.text.secondary} title={describeWorkStartNotices(props.notices)} wrap />;
});
