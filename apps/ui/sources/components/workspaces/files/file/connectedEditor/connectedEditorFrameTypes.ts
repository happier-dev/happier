import type { ConnectedEditorLaunch } from './connectedEditorView';

export type ConnectedEditorFrameProps = Readonly<{
    /** Lives only as long as this frame; never logged or stored. */
    launch: ConnectedEditorLaunch;
    title: string;
    testID: string;
    /** Called only for the mounted frame itself, with the origin it spoke from. */
    onEvent: (event: Readonly<{ kind: 'loaded' | 'failed'; origin: string }>) => void;
    /** The frame shows what the editor's server answered; until then it is empty. */
    onShown: () => void;
    /** The editor's own Close button. */
    onClose: () => void;
}>;
