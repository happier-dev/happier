import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ConnectedEditorFrameProps } from './connectedEditorFrameTypes';
import { ConnectedEditorNewsLine } from './ConnectedEditorNewsLine';
import { ConnectedEditorStageView } from './ConnectedEditorStageView';
import { resolveConnectedEditorView, type ConnectedEditorIdentity, type ConnectedEditorState } from './connectedEditorView';

export type ConnectedEditorPresenterProps = Readonly<{
    fileName: string;
    state: ConnectedEditorState;
    /** What the person reviewed on this page; a page opened later takes it from the state. */
    selected: ConnectedEditorIdentity | null;
    onClose: () => void;
    onLeave: () => void;
    onFrameEvent: ConnectedEditorFrameProps['onEvent'];
    onTryAgain: () => void;
    onDownload: () => void;
    /** The file's ordinary page; `notice` belongs in its head. */
    viewer: (notice: React.ReactNode) => React.ReactNode;
    /** The same page with a refused save beside the newest version (`ConnectedEditorTwoVersions`). */
    twoVersions: (refused: Readonly<{ recoveryId: string; changed: boolean; stopped: boolean }>) => React.ReactNode;
}>;

/** A document between the file's ordinary page and the person's own editor. */
export function ConnectedEditorPresenter(props: ConnectedEditorPresenterProps) {
    const { state } = props;
    const view = resolveConnectedEditorView(state);
    if (view.kind === 'twoVersions') {
        return <>{props.twoVersions({ recoveryId: view.recovery.id, changed: view.changed, stopped: view.stopped })}</>;
    }
    const stage = view.kind === 'stage' ? view.stage : null;
    const news = view.kind === 'viewer' ? view.news : null;
    const editor = ('review' in state ? state.review : null) ?? props.selected ?? { title: '', destination: '' };
    // Until the editor has the file its page stays under the stage, out of reach: a refusal shows it at once, not read anew.
    return (
        <View style={styles.root}>
            {!stage || stage.kind === 'opening' ? (
                <View key="file" style={styles.root} pointerEvents={stage ? 'none' : 'auto'} accessibilityElementsHidden={stage !== null}
                    importantForAccessibility={stage ? 'no-hide-descendants' : 'auto'} {...(Platform.OS === 'web' ? { inert: stage !== null } : {})}>
                    {props.viewer(news && <ConnectedEditorNewsLine key={news.kind} news={news} onTryAgain={props.onTryAgain} onDownload={props.onDownload} />)}
                </View>
            ) : null}
            {stage ? (
                <View key="stage" style={styles.stage}>
                    <ConnectedEditorStageView fileName={props.fileName} editor={editor} stage={stage}
                        onClose={props.onClose} onLeave={props.onLeave} onFrameEvent={props.onFrameEvent} />
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    root: { flex: 1, minHeight: 0, minWidth: 0 },
    stage: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
});
