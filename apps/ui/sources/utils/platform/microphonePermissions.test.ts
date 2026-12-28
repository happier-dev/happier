import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/text';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

/**
 * R2 (qa-4-design-5): the browser's `getUserMedia` is the boundary. A missing microphone is not a
 * question the user can answer: it must not read as "ask again" (setup's Allow did nothing) nor as
 * a denial (Voice said "Microphone access required … click the lock icon").
 */

function rejectWith(name: string) {
    const getUserMedia = vi.fn(async () => { throw Object.assign(new Error(name), { name }); });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('microphone permission owner', () => {
    it('reports a missing microphone as unavailable rather than as a request to ask again', async () => {
        rejectWith('NotFoundError');
        const { readMicrophonePermissionState, requestMicrophonePermission } = await import('./microphonePermissions');
        const result = await requestMicrophonePermission();
        expect(result.granted).toBe(false);
        expect(readMicrophonePermissionState(result)).toBe('unavailable');
    });

    it('keeps a denial blocked and a grant granted', async () => {
        rejectWith('NotAllowedError');
        const { readMicrophonePermissionState, requestMicrophonePermission } = await import('./microphonePermissions');
        expect(readMicrophonePermissionState(await requestMicrophonePermission())).toBe('denied');
        expect(readMicrophonePermissionState({ granted: true })).toBe('granted');
        expect(readMicrophonePermissionState({ granted: false, canAskAgain: true })).toBe('unknown');
    });

    it('preserves a busy capture error without presenting permission recovery', async () => {
        const busy = new DOMException('The microphone is busy', 'NotReadableError');
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(busy) } });
        const { readMicrophonePermissionState, rejectRefusedMicrophone, requestMicrophonePermission } =
            await import('./microphonePermissions');
        const result = await requestMicrophonePermission();
        const presentDenied = vi.fn();
        expect(readMicrophonePermissionState(result)).toBe('unknown');
        expect(() => rejectRefusedMicrophone(result, presentDenied)).toThrow(busy);
        expect(presentDenied).not.toHaveBeenCalled();
    });

    it('fails a missing microphone as unavailable without the permission recovery, and a denial with it', async () => {
        const { isMicrophoneUnavailableError, rejectRefusedMicrophone } = await import('./microphonePermissions');
        const presentDenied = vi.fn();

        let missing: unknown = null;
        try { rejectRefusedMicrophone({ granted: false, unavailable: true }, presentDenied); } catch (error) { missing = error; }
        expect(isMicrophoneUnavailableError(missing)).toBe(true);
        expect(presentDenied).not.toHaveBeenCalled();

        expect(() => rejectRefusedMicrophone({ granted: false, canAskAgain: false }, presentDenied)).toThrow('mic_permission_denied');
        expect(presentDenied).toHaveBeenCalledExactlyOnceWith(false);
        expect(() => rejectRefusedMicrophone({ granted: true }, presentDenied)).not.toThrow();
    });
});

describe('recovery after a refused microphone', () => {
    async function presentRefusal() {
        const { showMicrophonePermissionDeniedAlert } = await import('./microphonePermissions');
        const { Modal } = await import('@/modal');
        showMicrophonePermissionDeniedAlert(true);
        const [, message, buttons] = vi.mocked(Modal.alert).mock.lastCall!;
        return { message, buttons: buttons ?? [] };
    }

    it.each([
        { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
            url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone' },
        { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', url: 'ms-settings:privacy-microphone' },
    ])('opens the system microphone settings from the desktop app: $url', async ({ userAgent, url }) => {
        const invoke = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { userAgent });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke });

        const { message, buttons } = await presentRefusal();
        expect(message).toBe(t('modals.microphoneAccessRequiredEnableInSettings'));
        buttons.find((button) => button.text === t('modals.openSettings'))!.onPress!();
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url }));
    });

    it('gives Linux desktop microphone instructions without a settings button', async () => {
        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15' });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: vi.fn() });
        const { message, buttons } = await presentRefusal();
        expect(message).toBe(t('voiceMoments.setupMicrophoneDeniedDetailLinux'));
        expect(buttons.map((button) => button.text)).toEqual([t('common.ok')]);
    });

    it('keeps the site instructions in a browser', async () => {
        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' });
        const { message, buttons } = await presentRefusal();
        expect(message).toBe(t('modals.microphoneAccessRequiredBrowserInstructions'));
        expect(buttons.map((button) => button.text)).toEqual([t('common.ok')]);
    });

    it('lets the desktop app open only web pages, mail addresses and the two microphone settings', () => {
        const capability: { permissions: Array<string | { identifier: string; allow?: unknown }> } = JSON.parse(
            readFileSync(new URL('../../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
        expect(capability.permissions.filter((permission) => typeof permission === 'object'
            && permission.identifier === 'opener:allow-open-url')).toEqual([{ identifier: 'opener:allow-open-url', allow: [
            { url: 'https://*' },
            { url: 'http://*' },
            { url: 'mailto:*' },
            { url: 'x-apple.systempreferences:com.apple.preference.security[?]Privacy_Microphone' },
            { url: 'ms-settings:privacy-microphone' },
        ] }]);
    });
});
