/** Public boundary of the browser extension's JavaScript controller. */
export const NATIVE_HOST_NAME: string;
export const KEEPALIVE_ALARM_NAME: string;
export const RECONNECT_ALARM_NAME: string;
export function isAllowedNavigationUrl(rawUrl: unknown): boolean;
export function isAllowedCdpCommand(method: unknown, params: unknown): import('../../packages/protocol/src/browser/policy/extensionCdpPolicy.js').ExtensionCdpPolicyDecision;
export function createExtensionController(chromeApi: unknown): {
    init(): Promise<void>;
    handleNativeMessage(message: unknown): Promise<void>;
    triggerActiveTabCapture(input: { mode: string; destination: string; sessionId?: string; newSideChat?: boolean }): Promise<{
        ok: boolean; cancelled?: boolean; errorCode?: string; error?: string;
    }>;
    disconnect(): void;
    getAttachedTabs(): Map<number, {
        tabId: number; targetId: string; sessionId: string; ownerSessionId: string; attachmentId?: string; viewId: string;
        captureSessionId?: string; groupId: number; mine: boolean; suspended?: 'setup' | 'move' | 'departure';
    }>;
    isConnected(): boolean;
};
