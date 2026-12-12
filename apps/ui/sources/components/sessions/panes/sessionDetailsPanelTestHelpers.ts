import { vi } from 'vitest';
import {
    installSessionDetailsPanelNonRnModuleMocks,
    readSessionDetailsPanelModuleMockOptions,
    type InstallSessionDetailsPanelCommonModuleMocksOptions,
} from './sessionDetailsPanelNonRnModuleMocks';

vi.mock('react-native', async () => {
    const activeOptions = readSessionDetailsPanelModuleMockOptions();
    if (activeOptions.reactNative) {
        return await activeOptions.reactNative();
    }

    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

export function installSessionDetailsPanelCommonModuleMocks(
    options: InstallSessionDetailsPanelCommonModuleMocksOptions = {},
) {
    installSessionDetailsPanelNonRnModuleMocks(options);
}
