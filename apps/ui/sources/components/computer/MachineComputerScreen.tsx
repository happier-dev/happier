import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ComputerTargetV1 } from '@happier-dev/protocol/computer/v1';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SESSION_VIEWER_DEFAULT_ASPECT, SESSION_VIEWER_STATE_MIN_BODY } from '@/components/sessions/viewer/sessionViewerGeometry';
import type { ComputerActionExecute, ComputerMachinePersonScope } from '@/sync/domains/computer/computerControlClient';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

import { ComputerScreenViewer, computerCaptureNeedsPermission } from './ComputerScreenViewer';
import { MachineComputerRecordingReview } from './MachineComputerRecordingReview';
import { showComputerTargetPicker } from './showComputerTargetPicker';
import { useMachineComputerScreen } from './useComputerScreen';
import { useMachineComputerVoiceShare } from './useMachineComputerVoiceShare';
import { useSessionComputerRecording } from './useSessionComputerRecording';

const noSubscription = () => () => {};

const styles = StyleSheet.create(() => ({
    unavailable: { width: '100%', aspectRatio: SESSION_VIEWER_DEFAULT_ASPECT, minHeight: SESSION_VIEWER_STATE_MIN_BODY },
}));

/** The Machine page binds the same Computer owner to its signed-in person, without an agent Session. */
export function MachineComputerScreen(props: Readonly<{ serverId: string; machineId: string; voiceTargetKind?: ComputerTargetV1['kind'] }>) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
    const scope = React.useMemo<ComputerMachinePersonScope | null>(() => binding ? {
        serverId: props.serverId, machineId: props.machineId,
        source: { kind: 'machine-person', personId: binding.scope.accountId },
    } : null, [binding, props.machineId, props.serverId]);
    return (
        <ItemGroup surface="none">
            {scope && binding ? <MachineComputerScreenBody key={serverAccountScopedResourceKey(binding.scope, scope.machineId)}
                scope={scope} accountLifetime={binding} voiceTargetKind={props.voiceTargetKind} /> : (
                <View style={styles.unavailable}>
                    <SurfaceStateCard testID="machine-computer-screen-binding" kind={resolution.kind === 'resolving' ? 'loading' : 'unavailable'}
                        title={t(resolution.kind === 'resolving' ? 'common.loading' : 'computerUse.presentation.tabFallback')} />
                </View>
            )}
        </ItemGroup>
    );
}
function MachineComputerScreenBody(props: Readonly<{
    scope: ComputerMachinePersonScope;
    accountLifetime: ServerCredentialAccountScopeBinding;
    voiceTargetKind?: ComputerTargetV1['kind'];
}>) {
    const { voiceTargetKind } = props;
    const { resolveChooseWindow, selection, ...model } = useMachineComputerScreen(props);
    const pickerOpened = React.useRef<ComputerTargetV1['kind'] | undefined>(undefined);
    const { selectionPending } = model;
    React.useEffect(() => {
        if (!voiceTargetKind) {
            pickerOpened.current = undefined;
            return;
        }
        if (pickerOpened.current === voiceTargetKind || selectionPending) return;
        const request = resolveChooseWindow();
        if (!request) return;
        pickerOpened.current = voiceTargetKind;
        showComputerTargetPicker({ ...request, preferredTargetKind: voiceTargetKind });
    }, [resolveChooseWindow, selectionPending, voiceTargetKind]);
    const compact = useDeviceType() === 'phone';
    const mounted = useMountedActionExecution(props.accountLifetime.scope, { accountLifetime: props.accountLifetime, retainInvocation: true });
    const executeVoiceAction = React.useMemo(() => {
        const execute: ComputerActionExecute = (actionId, input, context) => mounted.execute(actionId, input, context);
        const confirmed: ComputerActionExecute = (actionId, input, context) =>
            mounted.execute(actionId, input, { ...context, confirmed: true });
        return Object.assign(execute, { confirmed });
    }, [mounted.execute]);
    const readAttempt = React.useCallback(() => getGlobalVoiceVisualAttemptId(props.accountLifetime.scope), [props.accountLifetime]);
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    const [registration, setRegistration] = React.useState<{
        attemptId: string; feature: Extract<VoiceVisualFeatureRegistration, { available: true }>;
    } | null>(null);
    React.useEffect(() => {
        if (!attemptId) return;
        let current = true;
        void getRegisteredVoiceVisualFeature(attemptId)?.then(feature => {
            if (current && feature?.available) setRegistration({ attemptId, feature });
        });
        return () => { current = false; };
    }, [attemptId]);
    const visualReady = attemptId !== null && attemptId === registration?.attemptId;
    const canShare = model.shared && !computerCaptureNeedsPermission(model) && mounted.ready;
    const voice = useMachineComputerVoiceShare({
        ...props, feature: visualReady && canShare ? registration?.feature ?? null : null,
        selection, targetTitle: model.targetTitle, execute: executeVoiceAction, streamInput: model.streamInput,
    });
    const readPublished = React.useCallback(() => registration?.feature.readComputerRecording() ?? null, [registration]);
    const published = React.useSyncExternalStore(registration?.feature.subscribeComputerControlResult ?? noSubscription, readPublished, readPublished);
    const recording = useSessionComputerRecording({
        published, publish: registration?.feature.publishComputerRecording,
        capture: true, machineId: props.scope.machineId, serverId: props.accountLifetime.scope.serverId,
        sourceId: model.shared && !computerCaptureNeedsPermission(model) ? model.sourceId : null,
        reported: model.recordingStatus, automaticFailure: model.recordingFailure,
        enabled: mounted.ready, execute: mounted.execute,
    });
    return (
        <>
            <ComputerScreenViewer {...model} watchStream={voice.watchStream} inPage compact={compact} testID="machine-computer-screen"
                heldAnnotation={voice.heldAnnotation}
                onPictureChange={voice.onPictureChange}
                onStopSharing={() => { voice.stopVoiceSharing(); return model.onStopSharing(); }}
                recording={visualReady || recording?.recording ? recording : null} />
            {voice.controls}
            {recording?.finishedCaptures?.map(clip => (
                <MachineComputerRecordingReview key={clip.recordingId}
                    accountLifetime={props.accountLifetime} recording={clip}
                    execute={mounted.execute} onDiscard={() => recording.onDiscardCapture?.(clip.recordingId)} />
            ))}
        </>
    );
}
