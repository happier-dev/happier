import { vi } from 'vitest';
import { MMKV } from 'react-native-mmkv';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import type { ReactTestInstance } from 'react-test-renderer';

type SessionRouteModuleFactory = () => unknown | Promise<unknown>;

/** Seed the persistent Home boundary while keeping the profile and route owners real. */
export function createSessionRouteHomesFixture() {
    const persisted = new MMKV({ id: scopedStorageId('server-profiles', readStorageScopeFromEnv()) });
    const initial = persisted.getString('server-state-v1');
    return {
        seed(serverIds: readonly string[]) {
            persisted.set('server-state-v1', JSON.stringify({
                activeServerId: serverIds[0], activeServerIdIsExplicit: true,
                servers: Object.fromEntries(serverIds.map(id => [id, {
                    id, name: id, serverUrl: `https://${id}.example`, source: 'manual',
                    createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                }])),
            }));
        },
        restore() {
            if (initial === undefined) persisted.delete('server-state-v1');
            else persisted.set('server-state-v1', initial);
        },
    };
}
type SessionRouteImportOriginal = <T = unknown>() => Promise<T>;
type SessionRouteStorageModuleFactory = (
    importOriginal: SessionRouteImportOriginal,
) => object | Promise<object>;

type InstallSessionRouteCommonModuleMocksOptions = Readonly<{
    reactNative?: SessionRouteModuleFactory;
    router?: SessionRouteModuleFactory;
    unistyles?: SessionRouteModuleFactory;
    text?: SessionRouteModuleFactory;
    modal?: SessionRouteModuleFactory;
    nativeNavigation?: SessionRouteModuleFactory;
    safeAreaInsets?: Readonly<{ top?: number; bottom?: number; left?: number; right?: number }>;
    storageModule?: SessionRouteStorageModuleFactory;
}>;

const sessionRouteModuleState = vi.hoisted(() => ({
    options: {} as InstallSessionRouteCommonModuleMocksOptions,
}));

export function installSessionRouteCommonModuleMocks(
    options: InstallSessionRouteCommonModuleMocksOptions = {},
) {
    sessionRouteModuleState.options = options;

    vi.mock('react-native', async () => {
        const activeOptions = sessionRouteModuleState.options;
        if (activeOptions.reactNative) {
            return await activeOptions.reactNative();
        }

        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock();
    });

    vi.mock('expo-router/build/react-navigation/native/index', async () => {
        const activeOptions = sessionRouteModuleState.options;
        if (activeOptions.nativeNavigation) return await activeOptions.nativeNavigation();
        const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
        return createReactNavigationNativeMock();
    });

    vi.mock('@expo/vector-icons', async () => {
        const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
        return createExpoVectorIconsMock();
    });

    vi.mock('react-native-typography', async () => {
        const { createReactNativeTypographyMock } = await import('@/dev/testkit/mocks/reactNativeTypography');
        return createReactNativeTypographyMock();
    });

    vi.mock('expo-router', async () => {
        const activeOptions = sessionRouteModuleState.options;
        if (activeOptions.router) {
            return await activeOptions.router();
        }

        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: {
                back: vi.fn(),
                push: vi.fn(),
                replace: vi.fn(),
                setParams: vi.fn(),
            },
            params: {
                id: 'session-1',
            },
        }).module;
    });

    vi.mock('react-native-unistyles', async () => {
        const activeOptions = sessionRouteModuleState.options;
        if (activeOptions.unistyles) {
            return await activeOptions.unistyles();
        }

        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    });

    vi.mock('@/text', async () => {
        const activeOptions = sessionRouteModuleState.options;
        if (activeOptions.text) {
            return await activeOptions.text();
        }

        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    });

    vi.mock('@/modal', async () => {
        const activeOptions = sessionRouteModuleState.options;
        if (activeOptions.modal) {
            return await activeOptions.modal();
        }

        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: vi.fn(),
                confirm: vi.fn(),
                prompt: vi.fn(),
                show: vi.fn(),
            },
        }).module;
    });

    vi.mock('react-native-safe-area-context', () => {
        const activeOptions = sessionRouteModuleState.options;
        const safeAreaInsets = activeOptions.safeAreaInsets ?? {};
        return {
            initialWindowMetrics: null,
            useSafeAreaInsets: () => ({
                top: safeAreaInsets.top ?? 0,
                bottom: safeAreaInsets.bottom ?? 0,
                left: safeAreaInsets.left ?? 0,
                right: safeAreaInsets.right ?? 0,
            }),
            // No provider here: the optional-insets owner falls back to its own zero context.
            SafeAreaInsetsContext: undefined,
        };
    });

    if (options.storageModule) {
        const storageModule = options.storageModule;
        vi.doMock('@/sync/domains/state/storage', (importOriginal) =>
            storageModule(importOriginal as SessionRouteImportOriginal));
    }
}

export function getStyleValue(node: ReactTestInstance, key: string): unknown {
    const readStyleValue = (style: unknown): unknown => {
        if (!style) return undefined;
        if (Array.isArray(style)) {
            for (const entry of style) {
                const value = readStyleValue(entry);
                if (value !== undefined) return value;
            }
            return undefined;
        }
        if (typeof style === 'object' && key in style) {
            return (style as Record<string, unknown>)[key];
        }
        return undefined;
    };
    return readStyleValue(node.props.style);
}
