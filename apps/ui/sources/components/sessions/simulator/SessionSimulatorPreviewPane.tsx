import * as React from 'react';
import { View } from 'react-native';

import { resolveBrowserRecordingControl, type BrowserRecordingControlInput } from '@/components/browser/recording';
import { SimulatorPreviewPane } from '@/components/devices/simulator/SimulatorPreviewPane';
import type { SimulatorPreviewActions } from '@/sync/domains/devices/simulator/useSimulatorPreview';
import type { SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';
import { isSessionHeldByPersonStop } from '@/sync/domains/session/control/sessionStopHold';
import { useSessionSelector } from '@/sync/store/hooks';

import { useSessionBrowserRecordingRuntime } from '../browser/sessionBrowserRecordingRuntime';

export function SessionSimulatorPreviewPane(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    machineId?: string | null;
    scopeKey?: string;
    nowMs?: () => number;
    viewModel: SimulatorPreviewViewModel;
    actions: Partial<SimulatorPreviewActions>;
    testID?: string;
}>): React.ReactElement {
    const testID = props.testID ?? `session-simulator:${props.sessionId}`;
    const sessionStopped = useSessionSelector(props.sessionId, props.serverId,
        session => session != null && !session.active && isSessionHeldByPersonStop(session));
    const runtime = useSessionBrowserRecordingRuntime({
        enabled: Boolean(props.machineId),
        sessionId: props.sessionId,
        serverId: props.serverId,
        machineId: props.machineId,
        scopeKey: props.scopeKey,
        nowMs: props.nowMs,
        simulatorSessionStopped: sessionStopped,
    });
    const model = runtime?.browserShellRecording;
    const { resource, controls, stream } = props.viewModel;
    const sourceId = resource?.capture.sourceId;
    const deviceId = resource?.deviceId;
    const view = React.useMemo<BrowserRecordingControlInput['view']>(() => sourceId && deviceId ? {
        browserSessionId: props.sessionId,
        viewId: sourceId,
        target: { kind: 'simulatorPreview', targetId: sourceId, sourceId, deviceId },
        adapterKind: 'simulatorPreview',
        engineKind: 'streamedSurface',
        navigationGeneration: 0,
    } : null, [deviceId, props.sessionId, sourceId]);
    const attach = model?.onViewAttached;
    const streaming = stream.phase === 'playing';
    React.useEffect(() => {
        if (view) return attach?.(view);
    }, [attach, streaming, view]);
    const control = React.useMemo(() => model && view ? resolveBrowserRecordingControl({
        view,
        profileId: view.viewId,
        state: model.state,
        recordingCapabilities: model.recordingCapabilities,
        enabled: model.enabled,
        policyState: model.policyState,
        isCaptureSourceAvailable: model.isCaptureSourceAvailable,
    }) : null, [model, view]);
    const startRequest = controls?.canWatch ? control?.startRequest : null;
    return (
        <View testID={testID} style={{ flex: 1, minHeight: 0 }}>
            <SimulatorPreviewPane
                viewModel={props.viewModel}
                actions={props.actions}
                sessionId={props.sessionId}
                recording={model && control ? {
                    activeRecording: control.activeRecording,
                    onStart: startRequest ? () => { void model.onStartRecording?.(startRequest); } : undefined,
                    onStop: model.onStopRecording,
                    onDiscard: model.onCancelRecording,
                } : undefined}
                testID={`${testID}-preview`}
            />
        </View>
    );
}
