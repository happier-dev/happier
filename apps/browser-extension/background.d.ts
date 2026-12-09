/** Public boundary of the browser extension's JavaScript controller. */
export const NATIVE_HOST_NAME: string;
export const KEEPALIVE_ALARM_NAME: string;
export function isAllowedNavigationUrl(rawUrl: unknown): boolean;
export function isAllowedCdpCommand(method: unknown, params: unknown): { allowed: boolean; errorCode?: string; error?: string };
export function createExtensionController(chromeApi: unknown): {
    init(): Promise<void>;
    handleNativeMessage(message: unknown): Promise<void>;
    triggerActiveTabCapture(input: { mode: string; destination: string; sessionId?: string; newSideChat?: boolean }): Promise<{
        ok: boolean; cancelled?: boolean; errorCode?: string; error?: string;
    }>;
    disconnect(): void;
    getAttachedTabs(): Map<number, unknown>;
    isConnected(): boolean;
};
