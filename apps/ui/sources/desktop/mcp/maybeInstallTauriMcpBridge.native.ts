type McpBridgeWindowLike = typeof globalThis;

type MaybeInstallTauriMcpBridgeOptions = Readonly<{
    isDesktopShell?: boolean;
    isDevBuild?: boolean;
    documentObj?: Document;
    windowObj?: McpBridgeWindowLike;
}>;

/**
 * Native iOS and Android builds never run inside Tauri's desktop WebView.
 *
 * Metro resolves this `.native.ts` sibling for mobile bundles so the desktop-only
 * MCP webview driver and action-executor dependency chain is tree-shaken off mobile cold boot.
 */
export function maybeInstallTauriMcpBridge(_options?: MaybeInstallTauriMcpBridgeOptions): void {}

export function installTauriMcpBridgeOnce(_options?: MaybeInstallTauriMcpBridgeOptions): void {}
