import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { containRect } from '@/components/browser/adapters/BrowserStreamedTarget';
import type { BrowserShellRecordingState } from '@/components/browser/BrowserShell';
import { useDisplayedFrameSize } from '@/components/stream/LiveStreamPlayer';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { useSessionCockpitPageBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import type { SimulatorPreviewActions } from '@/sync/domains/devices/simulator/useSimulatorPreview';
import type { SimulatorPreviewViewModel } from '@/sync/domains/devices/simulator/types';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

import { SimulatorDevicePicker } from './SimulatorDevicePicker';
import { SimulatorInputLayer } from './SimulatorInputLayer';
import { SimulatorSidebandPanel } from './SimulatorSidebandPanel';
import { SimulatorStreamView } from './SimulatorStreamView';
import { SimulatorToolbar } from './SimulatorToolbar';
import { SimulatorViewerBar } from './SimulatorViewerBar';
import { simulatorStreamStyles } from './styles';
import { useSimulatorDeviceOperation } from './useSimulatorDeviceOperation';

type Size = Readonly<{ width: number; height: number }>;

/**
 * The one box the device's picture and its touches share: the picture's own shape, fitted into the
 * stage. Until that shape is known, the whole stage.
 */
function useSimulatorPictureBox(viewModel: SimulatorPreviewViewModel) {
    const simulatorId = viewModel.selectedSimulatorId;
    const [stage, setStage] = React.useState<Size | null>(null);
    const [decoded, setDecoded] = React.useState<Readonly<{ simulatorId: string | null; size: Size }> | null>(null);
    const { frameSize: imageSize, onImageSize } = useDisplayedFrameSize();
    const onStageLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setStage((current) => (current?.width === width && current.height === height ? current : { width, height }));
    }, []);
    const onPictureSize = React.useCallback((size: Size) => setDecoded({ simulatorId, size }), [simulatorId]);
    const picture = viewModel.stream.lastFrameUrl ? imageSize : decoded?.simulatorId === simulatorId ? decoded.size : null;
    const style = React.useMemo(() => {
        if (!stage || !picture) return simulatorStreamStyles.fill;
        const { x, y, width, height } = containRect(stage, picture);
        return { position: 'absolute' as const, left: x, top: y, width, height };
    }, [picture, stage]);
    return { style, onStageLayout, onPictureSize, onImageSize };
}

/**
 * The device viewer. Identity and state first (the bar), the live screen as the main content, the
 * common device actions on a rail beside it, rare tools in an on-demand panel. Below the shared
 * two-column stack width the rail moves under the screen, the Tools panel takes the screen's place,
 * and the person can hand the whole pane to the screen (controls hidden, one button brings them back).
 */
export function SimulatorPreviewPane(props: Readonly<{
    viewModel: SimulatorPreviewViewModel;
    actions: Partial<SimulatorPreviewActions>;
    /** The Session this viewer belongs to: where a screenshot lands. */
    sessionId?: string;
    recording?: React.ComponentProps<typeof SimulatorToolbar>['recording'];
    recordingView?: Readonly<{
        browserSessionId: string;
        viewId: string;
        onViewAttached: BrowserShellRecordingState['onViewAttached'];
    }>;
    testID: string;
}>): React.ReactElement {
    const { viewModel, actions, recording } = props;
    const { browserSessionId, viewId, onViewAttached } = props.recordingView ?? {};
    const streaming = viewModel.stream.phase === 'playing';
    const recordingChangeSequence = viewModel.stream.recordingChangeSequence;
    React.useEffect(() => {
        if (browserSessionId && viewId) return onViewAttached?.({ browserSessionId, viewId });
    }, [browserSessionId, onViewAttached, recordingChangeSequence, streaming, viewId]);
    const activeRecording = recording?.activeRecording;
    const onDiscard = recording?.onDiscard;
    const bottomClearance = useSessionCockpitPageBottomClearance();
    const [paneWidth, setPaneWidth] = React.useState(0);
    const [toolsOpen, setToolsOpen] = React.useState(false);
    const [controlsHidden, setControlsHidden] = React.useState(false);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        setPaneWidth((current) => (current === width ? current : width));
    }, []);
    const pictureBox = useSimulatorPictureBox(viewModel);
    const stacked = paneWidth > 0 && paneWidth < HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
    const immersive = stacked && controlsHidden;
    const toolsShown = toolsOpen && !immersive;
    const resource = viewModel.resource;
    const inventoryFailure = viewModel.snapshotFailure;
    const inventoryFailurePresentation = React.useMemo(() => {
        if (!inventoryFailure) return null;
        const presentation = presentActionExecutionFailure(inventoryFailure,
            t('simulatorPreview.viewer.inventoryUnavailable'), { closedCodesOnly: true });
        return {
            reason: presentation.reason,
            diagnosticCode: inventoryFailure.errorCode,
            diagnosticDetail: presentation.technicalDetails.filter(line => line.key !== 'code')
                .map(line => `${line.label}: ${line.value}`).join('\n'),
        };
    }, [inventoryFailure]);
    const closeTools = React.useCallback(() => setToolsOpen(false), []);
    const openTools = React.useCallback(() => setToolsOpen(true), []);
    const toggleTools = toolsShown ? closeTools : openTools;
    const hideControls = React.useCallback(() => setControlsHidden(true), []);
    const showControls = React.useCallback(() => setControlsHidden(false), []);
    const onHideControls = stacked ? hideControls : undefined;
    useCurrentUiContextLocalCommands([
        ...(actions.selectDevice ? viewModel.devices.filter(device => device.state !== 'stopped').map(device => ({
            key: `simulator.select:${device.simulatorId}`,
            title: `${t('simulatorPreview.viewer.switchDevice')}: ${device.label}`,
            invoke: () => actions.selectDevice?.(device.simulatorId),
        })) : []),
        ...(resource && !immersive ? [{ key: 'simulator.tools.toggle',
            title: toolsShown ? t('simulatorPreview.viewer.closeTools') : t('simulatorPreview.viewer.tools'), invoke: toggleTools }] : []),
        ...(resource && immersive ? [{ key: 'simulator.controls.show', title: t('simulatorPreview.viewer.showControls'), invoke: showControls }] : []),
    ], { contextKey: props.sessionId ?? props.testID });
    const retry = actions.openStream ? () => { void actions.openStream?.(); } : undefined;
    const operations = useSimulatorDeviceOperation(actions);
    const runOperation = operations.run;
    const selectDevice = actions.selectDevice;
    const refreshDevices = actions.refreshDevices;
    // Starting or stopping an Android device gives it another id: stay on the device the computer names.
    const switchPower = React.useCallback(async (key: string, simulatorId: string, operation: 'boot' | 'power_off') => {
        const result = await runOperation(key, simulatorId, { operation });
        if (!result?.ok) return;
        await refreshDevices?.();
        selectDevice?.(result.device?.simulatorId ?? simulatorId);
    }, [refreshDevices, runOperation, selectDevice]);
    const startDevice = React.useCallback((simulatorId: string) => (
        switchPower(`boot:${simulatorId}`, simulatorId, 'boot')
    ), [switchPower]);
    const selectedSimulatorId = viewModel.selectedSimulatorId;
    const selectedDevice = viewModel.devices.find((device) => device.simulatorId === selectedSimulatorId);
    const powerOff = React.useCallback(async () => {
        if (selectedSimulatorId) await switchPower('power_off', selectedSimulatorId, 'power_off');
    }, [selectedSimulatorId, switchPower]);

    return (
        // The rail, capsule and menus float over or beside the live picture: they take its coat.
        <GlassLivePictureBackdropContext.Provider value>
            <View
                testID={props.testID}
                style={[simulatorStreamStyles.paneRoot, { paddingBottom: bottomClearance }]}
                onLayout={onLayout}
            >
                {viewModel.resource && viewModel.snapshotRefreshState === 'error' ? (
                    <SurfaceStateCard
                        kind="warning"
                        size="line"
                        title={t('simulatorPreview.viewer.inventoryUnavailable')}
                        {...inventoryFailurePresentation}
                        testID={`${props.testID}-inventory-error`}
                    />
                ) : null}
                {!resource ? (
                    <SimulatorDevicePicker
                        devices={viewModel.devices}
                        kind={viewModel.kind}
                        failurePresentation={inventoryFailurePresentation ?? undefined}
                        selectedSimulatorId={viewModel.selectedSimulatorId}
                        onSelectDevice={(simulatorId) => actions.selectDevice?.(simulatorId)}
                        onRefresh={actions.refreshDevices ? () => { void actions.refreshDevices?.(); } : undefined}
                        onStartDevice={(simulatorId) => { void startDevice(simulatorId); }}
                        pendingOperation={operations.pending}
                        testID={`${props.testID}-picker`}
                    />
                ) : (
                    <>
                        {immersive ? null : (
                            <SimulatorViewerBar
                                viewModel={viewModel}
                                actions={actions}
                                toolsOpen={toolsShown}
                                onToggleTools={toggleTools}
                                onHideControls={onHideControls}
                                stacked={stacked}
                                onStartDevice={(simulatorId) => { void startDevice(simulatorId); }}
                                onPowerOff={powerOff}
                                powerOffPending={operations.pending === 'power_off'}
                                onDiscardRecording={activeRecording && onDiscard ? () => onDiscard(activeRecording) : undefined}
                                testID={`${props.testID}-bar`}
                            />
                        )}
                        <View style={[simulatorStreamStyles.content, stacked ? simulatorStreamStyles.contentStacked : null]}>
                            {/* The stage stays mounted while Tools covers it, so the decoder keeps its picture. */}
                            <View
                                testID={`${props.testID}-stage`}
                                style={[simulatorStreamStyles.stage, stacked && toolsShown ? simulatorStreamStyles.hidden : null]}
                                onLayout={pictureBox.onStageLayout}
                            >
                                <SimulatorStreamView
                                    controls={viewModel.controls}
                                    playerState={viewModel.stream}
                                    resource={resource}
                                    onRetry={stacked && toolsShown ? undefined : retry}
                                    onStart={selectedDevice?.state === 'stopped' && selectedDevice.canBoot
                                        ? () => { void startDevice(selectedDevice.simulatorId); } : undefined}
                                    starting={operations.pending === `boot:${selectedDevice?.simulatorId}`}
                                    pictureStyle={pictureBox.style}
                                    onPictureSize={pictureBox.onPictureSize}
                                    onImageSize={pictureBox.onImageSize}
                                    testID={`${props.testID}-stream`}
                                />
                                {viewModel.controls.canControl ? (
                                    <View testID={`${props.testID}-input-picture`} pointerEvents="box-none" style={pictureBox.style}>
                                        <SimulatorInputLayer
                                            viewModel={viewModel}
                                            onSendControl={(control) => {
                                                void operations.runControl(() => actions.sendControl?.(control));
                                            }}
                                            testID={`${props.testID}-input`}
                                        />
                                    </View>
                                ) : null}
                                {immersive ? (
                                    <View style={simulatorStreamStyles.showControls}>
                                        <IconButton
                                            testID={`${props.testID}-show-controls`}
                                            iconName="arrows-in"
                                            accessibilityLabel={t('simulatorPreview.viewer.showControls')}
                                            tooltip={t('simulatorPreview.viewer.showControls')}
                                            onPress={showControls}
                                        />
                                    </View>
                                ) : null}
                            </View>
                            {immersive || (stacked && toolsShown) ? null : (
                                <SimulatorToolbar
                                    viewModel={viewModel}
                                    actions={actions}
                                    operations={operations}
                                    sessionId={props.sessionId}
                                    recording={recording}
                                    orientation={stacked ? 'horizontal' : 'vertical'}
                                    testID={`${props.testID}-toolbar`}
                                />
                            )}
                            {toolsShown ? (
                                <SimulatorSidebandPanel
                                    viewModel={viewModel}
                                    actions={actions}
                                    operations={operations}
                                    onClose={closeTools}
                                    stacked={stacked}
                                    testID={`${props.testID}-sidebands`}
                                />
                            ) : null}
                        </View>
                    </>
                )}
            </View>
        </GlassLivePictureBackdropContext.Provider>
    );
}
