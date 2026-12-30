import { vi } from 'vitest';

type PaneDimensions = Readonly<{
    width: number;
    height: number;
}>;

type AppPaneScopeHostImportOriginal = <T = unknown>() => Promise<T>;
type AppPaneScopeHostReactNativeModuleFactory = () => unknown | Promise<unknown>;
type AppPaneScopeHostStorageModuleFactory = (
    importOriginal: AppPaneScopeHostImportOriginal,
) => unknown | Promise<unknown>;

type InstallAppPaneScopeHostCommonModuleMocksOptions = Readonly<{
    getDimensions?: () => PaneDimensions;
    getPlatformOS?: () => 'android' | 'ios' | 'web';
    getLocalSetting?: (key: string) => unknown;
    /** Observes persisted local-setting writes (pane widths). */
    onSetLocalSetting?: (key: string, value: unknown) => void;
    reactNative?: AppPaneScopeHostReactNativeModuleFactory;
    storage?: AppPaneScopeHostStorageModuleFactory;
}>;

const appPaneScopeHostModuleState = vi.hoisted(() => ({
    options: {
        getDimensions: undefined as (() => PaneDimensions) | undefined,
        getPlatformOS: undefined as InstallAppPaneScopeHostCommonModuleMocksOptions['getPlatformOS'],
        getLocalSetting: undefined as ((key: string) => unknown) | undefined,
        onSetLocalSetting: undefined as ((key: string, value: unknown) => void) | undefined,
        reactNative: undefined as AppPaneScopeHostReactNativeModuleFactory | undefined,
        storage: undefined as AppPaneScopeHostStorageModuleFactory | undefined,
    },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock, createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return createReactNativeWebMock({
        ...createCapturingFlatListMock().module,
        ...createCapturingSectionListMock().module,
        Platform: {
            get OS() { return appPaneScopeHostModuleState.options.getPlatformOS?.() ?? 'web'; },
            select: (value: Record<string, unknown>) => {
                const os = appPaneScopeHostModuleState.options.getPlatformOS?.() ?? 'web';
                return os === 'web' ? value.web ?? value.default : value[os] ?? value.native ?? value.default;
            },
        },
        View: 'View',
        useWindowDimensions: () =>
            appPaneScopeHostModuleState.options.getDimensions?.() ?? { width: 1200, height: 900 },
        Dimensions: {
            get: () => ({
                ...(appPaneScopeHostModuleState.options.getDimensions?.() ?? { width: 1200, height: 900 }),
                scale: 1,
                fontScale: 1,
            }),
            addEventListener: () => ({ remove() {} }),
        },
    });
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useLocalSetting: (key: string) => appPaneScopeHostModuleState.options.getLocalSetting?.(key) ?? null,
        useLocalSettingMutable: (key: string) => [
            null,
            (value: unknown) => appPaneScopeHostModuleState.options.onSetLocalSetting?.(key, value),
        ],
    });
});

export function installAppPaneScopeHostCommonModuleMocks(
    options: InstallAppPaneScopeHostCommonModuleMocksOptions = {},
) {
    appPaneScopeHostModuleState.options = {
        getDimensions: options.getDimensions,
        getPlatformOS: options.getPlatformOS,
        getLocalSetting: options.getLocalSetting,
        onSetLocalSetting: options.onSetLocalSetting,
        reactNative: options.reactNative,
        storage: options.storage,
    };
}
