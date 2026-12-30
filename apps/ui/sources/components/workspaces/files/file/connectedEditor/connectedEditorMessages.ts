export type ConnectedEditorMessage = 'frameReady' | 'loaded' | 'failed' | 'close';

/** The document editors' postMessage names (WOPI hosts share them); anything else is none of ours. */
export function readConnectedEditorMessage(data: unknown): ConnectedEditorMessage | null {
    let message: unknown = data;
    if (typeof data === 'string') {
        try { message = JSON.parse(data); } catch { return null; }
    }
    if (!message || typeof message !== 'object') return null;
    const { MessageId, Values } = message as { MessageId?: unknown; Values?: unknown };
    const values = (Values && typeof Values === 'object' ? Values : {}) as { Status?: unknown; success?: unknown };
    if (MessageId === 'App_LoadingStatus') {
        return values.Status === 'Frame_Ready' ? 'frameReady' : values.Status === 'Document_Loaded' ? 'loaded' : null;
    }
    if (MessageId === 'Action_Load_Resp') return values.success === false ? 'failed' : null;
    return MessageId === 'UI_Close' ? 'close' : null;
}
