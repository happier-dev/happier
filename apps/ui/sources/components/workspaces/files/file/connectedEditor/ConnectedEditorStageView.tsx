import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { SideChatLauncherReserveContext } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { presentMachineUnreachable } from '@/components/ui/surfaces/presentMachineUnreachable';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceStateSizeProvider, useSurfaceStateCardSize } from '@/components/ui/surfaces/surfaceStateSize';
import { BaseModal } from '@/modal/components/BaseModal';
import { PageModalPortal } from '@/modal/portal/PageModalPortal';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ConnectedEditorFrame } from './ConnectedEditorFrame';
import type { ConnectedEditorFrameProps } from './connectedEditorFrameTypes';
import { connectedEditorHost, type ConnectedEditorIdentity, type ConnectedEditorLaunch, type ConnectedEditorStage } from './connectedEditorView';

export type ConnectedEditorStageViewProps = Readonly<{
    fileName: string;
    awayComputer?: string;
    canDownload?: boolean;
    editor: ConnectedEditorIdentity;
    stage: ConnectedEditorStage;
    onClose: () => void;
    /** A phone's Back: leaves the page; what is open there still gets saved. */
    onLeave: () => void;
    onFrameEvent: ConnectedEditorFrameProps['onEvent'];
}>;

/** The file's place while the person's own editor has it: one head, and the editor under it. A phone gives it the whole screen. */
export function ConnectedEditorStageView(props: ConnectedEditorStageViewProps) {
    const deviceType = useDeviceType();
    // Kept until the document closes: another place on the page would load the editor again.
    const [phone] = React.useState(deviceType === 'phone');
    const stateSize = useSurfaceStateCardSize();
    const { stage, editor } = props;
    // A slow server or line leaves the frame empty for a while: the page says "Opening" until something is in it.
    const [shown, setShown] = React.useState<ConnectedEditorLaunch | null>(null);
    const waiting = stage.kind === 'closing' ? 'closing' : stage.kind === 'open' && shown === stage.launch ? null : 'opening';
    const host = connectedEditorHost(editor.destination);
    const away = waiting !== 'opening' && props.awayComputer ? props.awayComputer : null;
    const view = (
        <View testID="connected-editor" style={styles.root}>
            <PaneHeader
                testID="connected-editor-head"
                size="band"
                title={props.fileName}
                leading={phone ? undefined : <FileIcon fileName={props.fileName} size={18} appearance="line" />}
                line={{ segments: editor.title === host ? [host] : [{ text: editor.title, emphasis: true }, host] }}
                navigation={phone ? { onBack: props.onLeave, includeTopInset: true } : undefined}
                actions={stage.kind === 'closing' ? undefined
                    : <ToolbarButton testID="connected-editor-close" label={t('common.close')} onPress={props.onClose} />}
            />
            {away && <SurfaceFreshnessLine testID="connected-editor-away" glyph="cloud-slash"
                machineUnreachable={{ name: away }} emphasis={presentMachineUnreachable({ name: away }).cause}
                reason={t(waiting === 'closing' ? 'files.pane.page.connectedEditorAwayClosing'
                    : props.canDownload ? 'files.pane.page.connectedEditorAwayDownload' : 'files.pane.page.connectedEditorAway')} />}
            <View style={styles.seat}>
                {stage.kind === 'open' && (
                    <ConnectedEditorFrame testID="connected-editor-frame" launch={stage.launch}
                        title={t('files.pane.page.connectedEditorFrame', { name: props.fileName, editor: editor.title })}
                        onEvent={props.onFrameEvent} onShown={() => setShown(stage.launch)} onClose={props.onClose} />
                )}
                {waiting && (
                    <View style={styles.waiting}>
                        <SurfaceStateCard
                            testID={`connected-editor-${waiting}`}
                            kind="loading"
                            title={waiting === 'opening'
                                ? t('files.pane.page.connectedEditorOpening', { editor: editor.title })
                                : t('files.pane.page.connectedEditorSaving')}
                            reason={waiting === 'closing' && !away ? t('files.pane.page.connectedEditorSavingLeave') : undefined}
                            accessibilitySemantics="status"
                        />
                    </View>
                )}
            </View>
        </View>
    );
    return phone
        ? <PageModalPortal><BaseModal visible placement="fullscreen" motion="none" scrollHost="body" showBackdrop={false} closeOnBackdrop={false} onClose={props.onLeave}>
            {/* The page's Side Chat launcher lies under this screen, so its head keeps no room for it. */}
            <SideChatLauncherReserveContext.Provider value={0}>
                {/* On a phone it is drawn outside its page, so it takes the page's size for "Opening" along. */}
                <SurfaceStateSizeProvider size={stateSize}>{view}</SurfaceStateSizeProvider>
            </SideChatLauncherReserveContext.Provider>
        </BaseModal></PageModalPortal>
        : view;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0, minWidth: 0, alignSelf: 'stretch', backgroundColor: theme.colors.surface.base },
    seat: { flex: 1, minHeight: 0, minWidth: 0 },
    waiting: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: theme.colors.surface.base },
}));
