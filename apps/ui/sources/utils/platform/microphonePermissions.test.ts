import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('expo-audio', () => ({ AudioModule: {} }));

afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe('microphone permission recovery', () => {
    it.each([
        { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone' },
        { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', url: 'ms-settings:privacy-microphone' },
        { userAgent: 'Mozilla/5.0', userAgentData: { platform: 'Windows' }, url: 'ms-settings:privacy-microphone' },
    ])('opens the system microphone settings in the Tauri app ($userAgent)', async ({ userAgent, userAgentData, url }) => {
        const invoke = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { userAgent, userAgentData });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
        const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
        const { Modal } = await import('@/modal');

        showMicrophonePermissionDeniedAlert();
        const buttons = vi.mocked(Modal.alert).mock.lastCall?.[2];
        await buttons?.find((button) => button.onPress)?.onPress?.();

        expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url });
    });
});
