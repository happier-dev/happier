import { vi } from 'vitest';

type SettingsViewModuleFactory = () => unknown | Promise<unknown>;
type SettingsViewImportOriginal = <T = unknown>() => Promise<T>;
type SettingsViewStorageModuleFactory = (
    importOriginal: SettingsViewImportOriginal,
) => unknown | Promise<unknown>;

type InstallSettingsViewCommonModuleMocksOptions = Readonly<{
    icons?: SettingsViewModuleFactory;
    modal?: SettingsViewModuleFactory;
    reactNative?: SettingsViewModuleFactory;
    router?: SettingsViewModuleFactory;
    /** Real store consumers must not await importOriginal inside a storage mock cycle. */
    storage?: SettingsViewStorageModuleFactory | 'real';
    text?: SettingsViewModuleFactory;
    unistyles?: SettingsViewModuleFactory;
}>;

const settingsViewModuleState = vi.hoisted(() => ({
    options: {
        icons: undefined as SettingsViewModuleFactory | undefined,
        modal: undefined as SettingsViewModuleFactory | undefined,
        reactNative: undefined as SettingsViewModuleFactory | undefined,
        router: undefined as SettingsViewModuleFactory | undefined,
        storage: undefined as SettingsViewStorageModuleFactory | 'real' | undefined,
        text: undefined as SettingsViewModuleFactory | undefined,
        unistyles: undefined as SettingsViewModuleFactory | undefined,
    },
    scanProcessAuthUrlSpy: vi.fn(async (_url: string) => true),
}));

export function resetSettingsViewCommonModuleMockState() {
    settingsViewModuleState.options = {
        icons: undefined,
        modal: undefined,
        reactNative: undefined,
        router: undefined,
        storage: undefined,
        text: undefined,
        unistyles: undefined,
    };
    settingsViewModuleState.scanProcessAuthUrlSpy.mockReset();
    settingsViewModuleState.scanProcessAuthUrlSpy.mockResolvedValue(true);
}

export function installSettingsViewCommonModuleMocks(
    options: InstallSettingsViewCommonModuleMocksOptions = {},
) {
    settingsViewModuleState.options = {
        icons: options.icons,
        modal: options.modal,
        reactNative: options.reactNative,
        router: options.router,
        storage: options.storage,
        text: options.text,
        unistyles: options.unistyles,
    };
    if (options.storage === 'real') vi.doUnmock('@/sync/domains/state/storage');

    vi.mock('react-native', async () => {
        const activeOptions = settingsViewModuleState.options;
        if (activeOptions.reactNative) {
            return await activeOptions.reactNative();
        }

        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock();
    });

    vi.mock('@expo/vector-icons', async () => {
        const activeOptions = settingsViewModuleState.options;
        if (activeOptions.icons) {
            return await activeOptions.icons();
        }

        const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
        return createExpoVectorIconsMock();
    });

    vi.mock('@expo/vector-icons/Ionicons', async () => {
        const activeOptions = settingsViewModuleState.options;
        const icons = activeOptions.icons
            ? await activeOptions.icons()
            : await (async () => {
                const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
                return createExpoVectorIconsMock();
            })();
        const Ionicons =
            icons && typeof icons === 'object' && 'Ionicons' in icons
                ? (icons as { Ionicons?: unknown }).Ionicons
                : undefined;
        return { default: Ionicons, Ionicons };
    });

    vi.mock('react-native-unistyles', async () => {
        const activeOptions = settingsViewModuleState.options;
        if (activeOptions.unistyles) {
            return await activeOptions.unistyles();
        }

        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    });

    vi.mock('@/text', async () => {
        const activeOptions = settingsViewModuleState.options;
        if (activeOptions.text) {
            return await activeOptions.text();
        }

        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    });

    vi.mock('@/modal', async () => {
        const activeOptions = settingsViewModuleState.options;
        if (activeOptions.modal) {
            return await activeOptions.modal();
        }

        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock().module;
    });

    vi.mock('expo-router', async () => {
        const activeOptions = settingsViewModuleState.options;
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const module = createExpoRouterMock().module;
        return activeOptions.router
            ? Object.assign(module, await activeOptions.router())
            : module;
    });

    vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
        const activeOptions = settingsViewModuleState.options;
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        if (typeof activeOptions.storage === 'function') {
            const overrides = await activeOptions.storage(importOriginal);
            if (!overrides || typeof overrides !== 'object') {
                throw new Error('Settings storage fixture must return module overrides');
            }
            return createStorageModuleStub(overrides);
        }

        return createStorageModuleStub({});
    });

    // The attention section reads the Agents machine's detection cache and the connected-account
    // projection; `overview/HubAttentionSection.test.tsx` covers it against those
    // boundaries. The Settings home suites here cover the page's other sections.
    vi.mock('@/components/hub/HubAttentionSection', () => ({
        HubAttentionSection: () => null,
        SettingsAttentionSection: () => null,
    }));

    vi.mock('@/hooks/auth/useScannedAuthUrlProcessor', () => ({
        useScannedAuthUrlProcessor: (processorOptions: { allowedUrlKind: 'account' | 'terminal' }) => ({
            processAuthUrl: async (url: string) => {
                if (processorOptions.allowedUrlKind !== 'terminal') return false;
                return await settingsViewModuleState.scanProcessAuthUrlSpy(url);
            },
            isLoading: false,
        }),
    }));
}

export const settingsViewScanProcessAuthUrlSpy = settingsViewModuleState.scanProcessAuthUrlSpy;
