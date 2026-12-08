import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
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

    it('enforces one dev-build gate at the owner and fails closed in production and non-dev bundles', async () => {
        const webSource = readFileSync(resolve(here, 'maybeInstallTauriMcpBridge.ts'), 'utf8');
        expect(webSource.match(/\btypeof\s+__DEV__\b/g)).toHaveLength(1);
        expect(webSource).not.toContain('isDevBuildBundle');

        // Production bundle (__DEV__ = false) statically eliminates the dynamic QA driver import.
        const prodBundle = transformSync(webSource, {
            loader: 'ts',
            format: 'cjs',
            minifySyntax: true,
            define: { __DEV__: 'false' },
        });
        expect(prodBundle.code).not.toContain('installTauriMcpWebviewDriverScripts');

        // Fail-closed admission refusal when __DEV__ is false or absent, even if isDevBuild: true is passed;
        // and in dev (__DEV__ = true), isDevBuild: false still refuses while default dev desktop installs.
        const runtimeBundle = transformSync(webSource, { loader: 'ts', format: 'cjs', supported: { 'dynamic-import': false } });
        const runInBundle = (devGlobal: boolean | undefined) => {
            let driverLoads = 0;
            let driverInstalls = 0;
            const mod: { exports: Record<string, unknown> } = { exports: {} };
            const sandbox: Record<string, unknown> = {
                exports: mod.exports,
                module: mod,
                require: (specifier: string) => {
                    if (specifier === '@/utils/platform/desktopHost') {
                        return { isDesktopHost: () => true };
                    }
                    if (specifier === './installTauriMcpWebviewDriverScripts') {
                        driverLoads += 1;
                        return {
                            installTauriMcpWebviewDriverScripts: () => {
                                driverInstalls += 1;
                            },
                        };
                    }
                    throw new Error(`Unexpected import: ${specifier}`);
                },
            };
            if (devGlobal !== undefined) {
                sandbox.__DEV__ = devGlobal;
            }
            runInNewContext(runtimeBundle.code, sandbox);
            return {
                maybeInstall: mod.exports.maybeInstallTauriMcpBridge as typeof maybeInstallTauriMcpBridge,
                installOnce: mod.exports.installTauriMcpBridgeOnce as typeof installTauriMcpBridgeOnce,
                counts: () => ({ driverLoads, driverInstalls }),
            };
        };

        for (const devGlobal of [false, undefined] as const) {
            const bundle = runInBundle(devGlobal);
            const { windowObj, documentObj } = createBridgeTestHost();
            expect(bundle.maybeInstall({ isDesktopShell: true, isDevBuild: true, windowObj, documentObj })).toBeUndefined();
            expect(bundle.installOnce({ isDesktopShell: true, isDevBuild: true, windowObj, documentObj })).toBeUndefined();
            expect(bundle.counts()).toEqual({ driverLoads: 0, driverInstalls: 0 });
        }

        const devBundle = runInBundle(true);
        const { windowObj, documentObj } = createBridgeTestHost();
        expect(devBundle.maybeInstall({ isDesktopShell: true, isDevBuild: false, windowObj, documentObj })).toBeUndefined();
        expect(devBundle.counts()).toEqual({ driverLoads: 0, driverInstalls: 0 });
        await devBundle.installOnce({ isDesktopShell: true, windowObj, documentObj });
        expect(devBundle.counts()).toEqual({ driverLoads: 1, driverInstalls: 1 });
    });
});
