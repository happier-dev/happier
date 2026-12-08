import { isDesktopHost } from '@/utils/platform/desktopHost';

type McpBridgeWindowLike = typeof globalThis;

/**
 * Installs the QA driver surface `mcp-server-tauri` talks to — and only in a development build.
 *
 * `apps/ui/scripts/tauri-mcp-qa.md` states the intent ("dev-only … without affecting production
 * builds") and the Rust plugin honours it behind `debug_assertions`; this is the JavaScript half of
 * the same gate. Without it a shipped desktop app publishes `window.__MCP__` commands that pause a
 * durable Personal Home bootstrap mutation, stop the daemon, and uninstall the Personal Home
 * runtime. No product code reads `__MCP__`; only the QA scripts under `apps/ui/scripts/qa/` do.
 *
 * One fail-closed dev-build decision gates the lazy dynamic import: a bundle where `__DEV__` is
 * `false` or absent is treated as production, keeping the QA driver and its action-executor
 * dependency chain off web cold boot and statically dead-code-eliminated from production desktop
 * bundles.
 */
export function maybeInstallTauriMcpBridge(options?: Readonly<{
    isDesktopShell?: boolean;
    isDevBuild?: boolean;
    documentObj?: Document;
    windowObj?: McpBridgeWindowLike;
}>): Promise<void> | void {
    const isDesktopShell = options?.isDesktopShell ?? isDesktopHost();
    if (!isDesktopShell) {
        return;
    }
    if (typeof __DEV__ === 'boolean' && __DEV__ && options?.isDevBuild !== false) {
        return import('./installTauriMcpWebviewDriverScripts').then(({ installTauriMcpWebviewDriverScripts }) => {
            installTauriMcpWebviewDriverScripts({
                windowObj: options?.windowObj,
                documentObj: options?.documentObj,
            });
        });
    }
}

export function installTauriMcpBridgeOnce(options?: Readonly<{
    isDesktopShell?: boolean;
    isDevBuild?: boolean;
    documentObj?: Document;
    windowObj?: McpBridgeWindowLike;
}>): Promise<void> | void {
    const g = globalThis as unknown as Record<string, unknown> | undefined;
    if (!g) {
        return;
    }
    const key = '__HAPPIER_TAURI_MCP_BRIDGE_INSTALLED__';
    if (g[key] === true) {
        return;
    }
    g[key] = true;
    return maybeInstallTauriMcpBridge(options);
}
