import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
    installTauriMcpBridgeOnce,
    maybeInstallTauriMcpBridge,
} from './maybeInstallTauriMcpBridge';

const here = dirname(fileURLToPath(import.meta.url));
const isNativeTestPlatform =
    process.env.HAPPIER_UI_TEST_NATIVE_PLATFORM === 'ios'
    || process.env.HAPPIER_UI_TEST_NATIVE_PLATFORM === 'android';

function createBridgeTestHost() {
    const element = { tagName: 'BUTTON' } as unknown as Element;
    const windowObj = {
        __MCP__: {
            reverseRefs: new Map<string, Element>([['e1', element]]),
        },
    } as unknown as typeof globalThis & { __MCP__?: { resolveRef?: unknown } };
    const documentObj = {
        querySelector: () => element,
        querySelectorAll: () => [element],
        evaluate: () => ({ singleNodeValue: element, snapshotLength: 1, snapshotItem: () => element }),
    } as unknown as Document;
    return { windowObj, documentObj };
}

describe('maybeInstallTauriMcpBridge native platform resolution', () => {
    it('exports a zero-import no-op in maybeInstallTauriMcpBridge.native.ts', async () => {
        const nativeModule = await import('./maybeInstallTauriMcpBridge.native');
        expect(typeof nativeModule.maybeInstallTauriMcpBridge).toBe('function');
        expect(typeof nativeModule.installTauriMcpBridgeOnce).toBe('function');

        const { windowObj, documentObj } = createBridgeTestHost();
        nativeModule.maybeInstallTauriMcpBridge({
            isDesktopShell: true,
            isDevBuild: true,
            windowObj,
            documentObj,
        });
        nativeModule.installTauriMcpBridgeOnce({
            isDesktopShell: true,
            isDevBuild: true,
            windowObj,
            documentObj,
        });

        expect(windowObj.__MCP__?.resolveRef).toBeUndefined();

        // Confirm the native module has zero static imports so Metro tree-shakes
        // installTauriMcpWebviewDriverScripts -> defaultActionExecutor -> generatedBundledPluginUiArtifacts off iOS/Android.
        const nativeSource = readFileSync(resolve(here, 'maybeInstallTauriMcpBridge.native.ts'), 'utf8');
        expect(nativeSource).not.toMatch(/^\s*(?:import|export\s+.*\s+from)\b/m);
        expect(nativeSource).not.toContain('installTauriMcpWebviewDriverScripts');
        expect(nativeSource).not.toContain('defaultActionExecutor');
    });

    it('resolves the native no-op on native platforms and the desktop implementation on web/desktop', async () => {
        expect(typeof installTauriMcpBridgeOnce).toBe('function');
        const { windowObj, documentObj } = createBridgeTestHost();

        await maybeInstallTauriMcpBridge({
            isDesktopShell: true,
            isDevBuild: true,
            windowObj,
            documentObj,
        });

        if (isNativeTestPlatform) {
            expect(windowObj.__MCP__?.resolveRef).toBeUndefined();
        } else {
            expect(typeof windowObj.__MCP__?.resolveRef).toBe('function');
        }
    });

    it('keeps installTauriMcpWebviewDriverScripts out of the static import graph and skips dynamic loading off desktop or in production', () => {
        const webSource = readFileSync(resolve(here, 'maybeInstallTauriMcpBridge.ts'), 'utf8');
        expect(webSource).not.toMatch(/^\s*import\s+.*from\s+['"]\.\/installTauriMcpWebviewDriverScripts['"]/m);

        const { windowObj, documentObj } = createBridgeTestHost();
        expect(maybeInstallTauriMcpBridge({ isDesktopShell: false, isDevBuild: true, windowObj, documentObj })).toBeUndefined();
        expect(maybeInstallTauriMcpBridge({ isDesktopShell: true, isDevBuild: false, windowObj, documentObj })).toBeUndefined();
        expect(windowObj.__MCP__?.resolveRef).toBeUndefined();
    });
});
