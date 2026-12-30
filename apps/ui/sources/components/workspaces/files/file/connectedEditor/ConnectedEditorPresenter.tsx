import * as React from 'react';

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
    twoVersions: (refused: Readonly<{ recoveryId: string; editor: string; changed: boolean; stopped: boolean }>) => React.ReactNode;
}>;

/** A document between the file's ordinary page and the person's own editor. */
export function ConnectedEditorPresenter(props: ConnectedEditorPresenterProps) {
    const { state } = props;
    const [seen, setSeen] = React.useState<ConnectedEditorState | null>(null);
    const view = resolveConnectedEditorView(state);
    const editor = ('review' in state ? state.review : null) ?? props.selected ?? { title: '', destination: '' };
    if (view.kind === 'stage') {
        return <ConnectedEditorStageView fileName={props.fileName} editor={editor} stage={view.stage}
            onClose={props.onClose} onLeave={props.onLeave} onFrameEvent={props.onFrameEvent} />;
    }
    if (view.kind === 'twoVersions') {
        return <>{props.twoVersions({ recoveryId: view.recovery.id, editor: editor.title, changed: view.changed, stopped: view.stopped })}</>;
    }
    return <>{props.viewer(view.news && seen !== state ? <ConnectedEditorNewsLine news={view.news} editor={editor.title} onTryAgain={props.onTryAgain} onDownload={props.onDownload} onSeen={() => setSeen(state)} /> : null)}</>;
}
