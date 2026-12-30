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
    twoVersions: (refused: Readonly<{ recoveryId: string; changed: boolean; stopped: boolean }>) => React.ReactNode;
}>;

/** A document between the file's ordinary page and the person's own editor. */
export function ConnectedEditorPresenter(props: ConnectedEditorPresenterProps) {
    const { state } = props;
    const view = resolveConnectedEditorView(state);
    if (view.kind === 'stage') {
        const editor = ('review' in state ? state.review : null) ?? props.selected ?? { title: '', destination: '' };
        return <ConnectedEditorStageView fileName={props.fileName} editor={editor} stage={view.stage}
            onClose={props.onClose} onLeave={props.onLeave} onFrameEvent={props.onFrameEvent} />;
    }
    if (view.kind === 'twoVersions') {
        return <>{props.twoVersions({ recoveryId: view.recovery.id, changed: view.changed, stopped: view.stopped })}</>;
    }
    return <>{props.viewer(view.news && <ConnectedEditorNewsLine key={view.news.kind} news={view.news} onTryAgain={props.onTryAgain} onDownload={props.onDownload} />)}</>;
}
