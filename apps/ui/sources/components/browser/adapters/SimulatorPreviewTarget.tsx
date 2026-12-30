import * as React from 'react';
import { View } from 'react-native';

import { SimulatorPreviewPane } from '@/components/devices/simulator/SimulatorPreviewPane';
import type { SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';
import type { SimulatorPreviewActions } from '@/sync/domains/devices/simulator/useSimulatorPreview';

export function SimulatorPreviewTarget(props: Readonly<{
    viewModel: SimulatorPreviewViewModel;
    actions: Partial<SimulatorPreviewActions>;
    recordingView?: React.ComponentProps<typeof SimulatorPreviewPane>['recordingView'];
    testID: string;
}>): React.ReactElement {
    return (
        <View testID={props.testID} style={{ flex: 1, minHeight: 0 }}>
            <SimulatorPreviewPane
                viewModel={props.viewModel}
                actions={props.actions}
                recordingView={props.recordingView}
                testID={`${props.testID}-preview`}
            />
        </View>
    );
}
