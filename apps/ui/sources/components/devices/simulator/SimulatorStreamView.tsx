import * as React from 'react';
import { ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import type { MachineLiveStreamControlSidebandV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import type { SimulatorDeviceResourceV1 } from '@happier-dev/protocol/devices/simulator/v1';

import { BrowserFrameStatusCapsule } from '@/components/browser/frame/BrowserFrameStatusCapsule';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { LiveStreamPlayer, type LiveStreamPlayerDisplayState } from '@/components/stream/LiveStreamPlayer';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { SimulatorPreviewStreamState } from '@/sync/domains/devices/simulator/types';
import type { LiveStreamPlayerRenderEvent } from '@/sync/domains/machines/peer/mediation/stream/player';
import { t } from '@/text';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import { SimulatorUnavailableState } from './SimulatorUnavailableState';
import { simulatorStreamStyles } from './styles';
import { resolveSimulatorVideoUnsupportedReason } from './videoSupport';

export type SimulatorStreamViewControls = Readonly<{
    canWatch: boolean;
    canControl: boolean;
    canRequestKeyframe: boolean;
    canSetQuality: boolean;
    supportedInputKinds: readonly MachineLiveStreamControlSidebandV1['kind'][];
}>;

type SimulatorStreamStage = 'unavailable' | 'opening' | 'connecting' | 'restoring' | 'stopped' | 'held' | 'live';

function resolveCaptureReason(resource: SimulatorDeviceResourceV1): string | undefined {
    if (resource.capture.status === 'unavailable') return resource.capture.reasonCode;
    return resource.unavailableReason;
}

/**
 * Which picture state the stage shows, from capture truth and the shared player's phase. Opening the
 * device (no stream yet) and connecting its screen (the stream negotiates) are told apart; a
 * reconnect keeps the last picture, dimmed, instead of dropping to a placeholder.
 */
export function resolveSimulatorStreamStage(input: Readonly<{
    resource: SimulatorDeviceResourceV1;
    playerState: Pick<SimulatorPreviewStreamState, 'phase' | 'lastFrameUrl' | 'avccChunks'>;
    canWatch: boolean;
}>): SimulatorStreamStage {
    if (input.resource.capture.status === 'unavailable' || !input.canWatch) return 'unavailable';
    const hasFrame = typeof input.playerState.lastFrameUrl === 'string' && input.playerState.lastFrameUrl.length > 0;
    // An in-flight WebCodecs decode keeps its renderer mounted to produce the first frame.
    const hasPicture = hasFrame || (input.playerState.avccChunks?.length ?? 0) > 0;
    switch (input.playerState.phase) {
        case 'error':
            return 'unavailable';
        case 'reconnecting':
            return hasPicture ? 'held' : 'restoring';
        case 'stopped':
            return hasPicture ? 'held' : 'stopped';
        case 'idle':
            return hasPicture ? 'live' : 'opening';
        case 'opening':
            return hasPicture ? 'live' : 'connecting';
        default:
            return 'live';
    }
}

function StateStage(props: React.PropsWithChildren<Readonly<{ testID?: string }>>): React.ReactElement {
    return (
        <ScrollView
            style={simulatorStreamStyles.stateStage}
            contentContainerStyle={simulatorStreamStyles.stateStageContent}
            showsVerticalScrollIndicator={false}
            testID={props.testID}
        >
            {props.children}
        </ScrollView>
    );
}

export function SimulatorStreamView(props: Readonly<{
    resource: SimulatorDeviceResourceV1;
    playerState: LiveStreamPlayerDisplayState & Pick<SimulatorPreviewStreamState, 'connectionFailure' | 'avccChunks' | 'onFrameDecoded' | 'onAvccConsumed' | 'onDecoderRecoveryRequired' | 'onDecoderFailure'>;
    controls: SimulatorStreamViewControls;
    /** Reopen the stream; offered on a failed or stopped stream, never on a capture setup problem. */
    onRetry?: () => void;
    /** Switch the device on; given only while it is switched off. */
    onStart?: () => void;
    starting?: boolean;
    /** Where the device's picture sits in the stage; the whole stage until its shape is known. */
    pictureStyle?: StyleProp<ViewStyle>;
    /** The device picture's own size, from the video as it is decoded. */
    onPictureSize?: (size: Readonly<{ width: number; height: number }>) => void;
    onImageSize?: (width: number, height: number) => void;
    testID: string;
}>): React.ReactElement {
    const { onPictureSize } = props;
    const onReconfigured = React.useCallback((event: LiveStreamPlayerRenderEvent) => {
        if (event.width && event.height) onPictureSize?.({ width: event.width, height: event.height });
    }, [onPictureSize]);
    const stage = resolveSimulatorStreamStage({
        resource: props.resource,
        playerState: props.playerState,
        canWatch: props.controls.canWatch,
    });
    const captureUnavailable = props.resource.capture.status === 'unavailable';
    // A browser that cannot decode the video is a cause of its own: retrying never helps.
    const videoUnsupportedReason = stage === 'unavailable' ? null : resolveSimulatorVideoUnsupportedReason(props.playerState);
    const retry = props.onRetry && !captureUnavailable && !videoUnsupportedReason
        && (stage === 'unavailable' || stage === 'stopped' || stage === 'held' && props.playerState.phase === 'stopped')
        ? { label: t('common.retry'), onPress: props.onRetry } : undefined;
    useCurrentUiContextLocalCommands(retry ? [{ key: 'simulator.stream.retry', title: retry.label,
        invoke: retry.onPress }] : [], { contextKey: props.resource.simulatorId });

    if (props.onStart) {
        return (
            <StateStage testID={props.testID}>
                <SurfaceStateCard
                    testID={`${props.testID}-off`}
                    kind={props.starting ? 'loading' : 'unavailable'}
                    iconName="device-mobile"
                    title={props.starting
                        ? t('simulatorPreview.viewer.opening', { device: props.resource.displayName })
                        : t('simulatorPreview.device.stopped')}
                    action={props.starting ? undefined : { label: t('simulatorPreview.device.start'), onPress: props.onStart }}
                />
            </StateStage>
        );
    }
    if (stage === 'unavailable' || videoUnsupportedReason) {
        const reasonCode = videoUnsupportedReason ?? (captureUnavailable
            ? resolveCaptureReason(props.resource)
            : props.playerState.diagnostic?.reasonCode ?? resolveCaptureReason(props.resource) ?? 'watch_unavailable');
        const failure = captureUnavailable ? undefined : props.playerState.connectionFailure;
        const connectionFailure = failure ? presentActionExecutionFailure(failure, t('errors.networkError'), { closedCodesOnly: true }) : null;
        const poolFailureReason = props.resource.pool && !captureUnavailable && !videoUnsupportedReason
            ? props.playerState.diagnostic?.nativeErrorText : undefined;
        return (
            <StateStage testID={props.testID}>
                <SimulatorUnavailableState
                    reasonCode={reasonCode}
                    action={retry}
                    failurePresentation={connectionFailure && failure ? {
                        reason: connectionFailure.reason,
                        diagnosticCode: failure.errorCode,
                    } : poolFailureReason ? { reason: poolFailureReason } : undefined}
                    testID={props.testID}
                />
            </StateStage>
        );
    }
    if (stage === 'opening' || stage === 'connecting' || stage === 'restoring') {
        return (
            <StateStage testID={props.testID}>
                <SurfaceStateCard
                    testID={`${props.testID}-connecting`}
                    kind="loading"
                    title={stage === 'opening'
                        ? t('simulatorPreview.viewer.opening', { device: props.resource.displayName })
                        : stage === 'connecting'
                            ? t('simulatorPreview.viewer.connectingVideo')
                            : t('simulatorPreview.status.restoring')}
                />
            </StateStage>
        );
    }
    if (stage === 'stopped') {
        return (
            <StateStage testID={props.testID}>
                <SurfaceStateCard
                    testID={`${props.testID}-stopped`}
                    kind="unavailable"
                    iconName="device-mobile"
                    title={t('streamPlayer.status.stopped')}
                    action={retry}
                />
            </StateStage>
        );
    }
    return (
        <View testID={props.testID} style={simulatorStreamStyles.fill}>
            <View testID={`${props.testID}-picture`} style={props.pictureStyle ?? simulatorStreamStyles.fill}>
                <LiveStreamPlayer
                    // C-STALE: key the player by the selected simulator id so switching the device remounts
                    // the decoder and discards the previous device's held frame.
                    key={props.resource.simulatorId}
                    avcc={props.playerState.avccChunks && props.playerState.avccChunks.length > 0
                        ? { chunks: props.playerState.avccChunks, onDecoded: props.playerState.onFrameDecoded, onConsumed: props.playerState.onAvccConsumed, onRecoveryRequired: props.playerState.onDecoderRecoveryRequired, onFailure: props.playerState.onDecoderFailure, onReconfigured }
                        : undefined}
                    state={props.playerState}
                    onImageSize={props.onImageSize}
                    statusOwnedByHost
                    testID={`${props.testID}-player`}
                />
            </View>
            {stage === 'held' ? (
                <>
                    <View style={simulatorStreamStyles.heldScrim} testID={`${props.testID}-held-scrim`} />
                    <BrowserFrameStatusCapsule
                        testID={`${props.testID}-held`}
                        text={props.playerState.phase === 'reconnecting'
                            ? t('simulatorPreview.viewer.reconnecting')
                            : t('streamPlayer.status.stopped')}
                        busy={props.playerState.phase === 'reconnecting'}
                        action={retry}
                    />
                </>
            ) : null}
        </View>
    );
}
