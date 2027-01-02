/**
 * @vitest-environment jsdom
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve as resolveMetro, type ResolutionContext } from 'metro-resolver';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installModalComponentCommonModuleMocks } from './modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Keep the actual RNW DOM, ref and autofocus contract at the native host boundary.
installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const nativeWebPath = createRequire(import.meta.url).resolve('react-native-web');
        const { View, Text, TextInput, Pressable } = await vi.importActual<Pick<
            typeof import('react-native'), 'View' | 'Text' | 'TextInput' | 'Pressable'
        >>(nativeWebPath);
        return createReactNativeWebMock({
            Platform: {
                OS: 'web',
                select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
            },
            View, Animated: { View }, Text, TextInput, Pressable,
        });
    },
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createUseLocalSettingMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({ useLocalSetting: createUseLocalSettingMock() });
});

vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => (
        React.createElement('div', props, props.children)
    ),
}));

const bundled = vi.hoisted(() => ({
    resolve: (_name: string, _request: Readonly<{ from: string; isESMImport: boolean }>): string => { throw new Error('Metro is not ready'); },
}));

// A package gives `import` and `require` different files, so only the app's own resolver says which Radix copy
// each side loads in the browser. Vitest alone would hand both the same one.
vi.mock('@/utils/web/radixCjs', async () => {
    const from = join(dirname(fileURLToPath(import.meta.url)), '../../utils/web/radixCjs.ts');
    const load = async (name: string) => await import(/* @vite-ignore */ bundled.resolve(name, { from, isESMImport: false }));
    const [dialog, dismissableLayer, focusScope] = await Promise.all([
        load('@radix-ui/react-dialog'), load('@radix-ui/react-dismissable-layer'), load('@radix-ui/react-focus-scope'),
    ]);
    return {
        requireRadixDialog: () => dialog,
        requireRadixDismissableLayer: () => dismissableLayer,
        requireRadixFocusScope: () => focusScope,
    };
});

function createWebBundleResolver(): typeof bundled.resolve {
    const appDir = join(dirname(fileURLToPath(import.meta.url)), '../../..');
    const config = createRequire(import.meta.url)(join(appDir, 'metro.config.js'));
    const readManifest = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
    return (name, { from, isESMImport }) => {
        const context: ResolutionContext = {
            ...config.resolver,
            allowHaste: false,
            assetExts: new Set(config.resolver.assetExts),
            customResolverOptions: Object.create(null),
            dev: true,
            isESMImport,
            mainFields: config.resolver.resolverMainFields,
            nodeModulesPaths: config.resolver.nodeModulesPaths ?? [],
            originModulePath: from,
            preferNativePlatform: false,
            resolveRequest: resolveMetro,
            doesFileExist: existsSync,
            fileSystemLookup: (file) => existsSync(file)
                ? { exists: true, type: statSync(file).isDirectory() ? 'd' : 'f', realPath: realpathSync(file) }
                : { exists: false },
            getPackage: (file) => existsSync(file) ? readManifest(file) : null,
            getPackageForModule: (file) => {
                for (let dir = file; dirname(dir) !== dir && !dir.endsWith('node_modules'); dir = dirname(dir)) {
                    const manifest = join(dir, 'package.json');
                    if (existsSync(manifest)) return { rootPath: dir, packageRelativePath: relative(dir, file), packageJson: readManifest(manifest) };
                }
                return null;
            },
            resolveAsset: () => null,
            resolveHasteModule: () => null,
            resolveHastePackage: () => null,
            redirectModulePath: (modulePath: string) => modulePath,
            unstable_logWarning: (message) => { throw new Error(message); },
        };
        const resolution = config.resolver.resolveRequest(context, name, 'web');
        if (resolution.type !== 'sourceFile') throw new Error(`${name} is not a source file`);
        return resolution.filePath;
    };
}
bundled.resolve = createWebBundleResolver();

const { Pressable, TextInput } = await import('react-native');
const { WebRouteModalPresenter } = await import('@/components/navigation/root/routeModal/WebRouteModalPresenter');
const { ModalProvider } = await import('../ModalProvider');
const { Modal } = await import('../ModalManager');

const byTestId = <T extends HTMLElement>(testID: string) => document.querySelector<T>(`[data-testid="${testID}"]`);

async function pressEscape(): Promise<void> {
    await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
}

function AddressSheet() {
    return <><Pressable testID="choice" accessibilityRole="button" /><TextInput testID="address" /></>;
}

describe('an app sheet over a link question (web)', () => {
    beforeEach(() => {
        vi.stubGlobal('matchMedia', (media: string) => Object.assign(new EventTarget(), {
            media, matches: true, onchange: null, addListener: () => {}, removeListener: () => {},
        }) satisfies MediaQueryList);
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it.each(['@radix-ui/react-dialog', '@radix-ui/react-dismissable-layer', '@radix-ui/react-focus-scope'])(
        'bundles one copy of %s for the route sheet and the app sheet', (name) => {
            const appSheet = bundled.resolve(name, {
                from: join(dirname(fileURLToPath(import.meta.url)), '../../utils/web/radixCjs.ts'), isESMImport: false,
            });
            const routeSheet = bundled.resolve(name, {
                from: createRequire(import.meta.url).resolve('vaul').replace(/index\.js$/, 'index.mjs'), isESMImport: true,
            });
            expect(appSheet).toBe(routeSheet);
        },
    );

    it('keeps the focus in its field, closes alone on Escape and returns to the question', async () => {
        const onQuestionDismiss = vi.fn();
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(<ModalProvider>
                    <WebRouteModalPresenter routeKey="join" background="white" onDismiss={onQuestionDismiss}
                        options={{ presentation: 'modal', title: 'Invitation' }}
                        renderScreen={() => <button data-testid="add-home"
                            onClick={() => { Modal.show({ component: AddressSheet }); }}>Add Home</button>} />
                </ModalProvider>);
            });
            const opener = byTestId<HTMLButtonElement>('add-home')!;
            opener.focus();
            await act(async () => { opener.click(); });
            const address = byTestId<HTMLInputElement>('address')!;

            // As a click does: the field takes the focus, and the question underneath must leave it there.
            const focused: (string | null)[] = [];
            const record = (event: FocusEvent) => { focused.push((event.target as HTMLElement).getAttribute('data-testid')); };
            document.addEventListener('focusin', record);
            await act(async () => { address.focus(); });
            document.removeEventListener('focusin', record);
            expect(focused).toEqual(['address']);
            expect(document.activeElement).toBe(address);

            await pressEscape();
            await vi.waitFor(() => {
                expect(byTestId('address')).toBeNull();
                expect(document.activeElement).toBe(opener);
            });
            expect(byTestId('add-home')).toBe(opener);
            expect(onQuestionDismiss).not.toHaveBeenCalled();
            expect(opener.closest('[role="dialog"]')!.getAttribute('data-state')).toBe('open');

            await pressEscape();
            expect(opener.closest('[role="dialog"]')?.getAttribute('data-state') ?? 'closed').toBe('closed');
        } finally {
            await act(async () => { root.unmount(); });
            container.remove();
        }
    });
});
