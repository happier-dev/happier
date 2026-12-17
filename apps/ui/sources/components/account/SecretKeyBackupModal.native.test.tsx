import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createReactNativeNativeMock } from '@/dev/testkit/mocks/reactNative';
import { installAccountCommonModuleMocks } from './accountTestHelpers';
import { formatRecoveryKeyForDisplay } from '@/auth/recovery/secretKeyBackup';
import { Modal } from '@/modal';

const platform = vi.hoisted(() => ({
    OS: 'ios' as 'ios' | 'android',
    select<T>(choices: { ios?: T; android?: T; native?: T; default?: T }) {
        return choices[this.OS] ?? choices.native ?? choices.default;
    },
}));
const sharing = vi.hoisted(() => ({ available: true, failed: false, canceled: false, observed: vi.fn(), saved: vi.fn() }));
// iOS hands the cache file to the system Share sheet (RN Share); Android and others use their own SDK boundary.
installAccountCommonModuleMocks({
    reactNative: async () => ({
        ...await createReactNativeNativeMock({ platformOS: 'ios' }),
        Platform: platform,
        Share: {
            sharedAction: 'sharedAction',
            dismissedAction: 'dismissedAction',
            share: async ({ url }: { url: string }) => {
                await sharing.observed(url, undefined, undefined);
                if (sharing.failed) throw new Error('native_share_failed');
                return { action: sharing.canceled ? 'dismissedAction' : 'sharedAction' };
            },
        },
    }),
});

const fs = await vi.hoisted(async () => {
    const { createExpoFileSystemFileMock } = await import('@/dev/testkit/mocks/expoFileSystem');
    return createExpoFileSystemFileMock();
});
vi.mock('expo-file-system', () => fs.module);
vi.mock('expo-sharing', () => ({
    isAvailableAsync: async () => sharing.available,
    shareAsync: async (uri: string, options?: { mimeType?: string }) => {
        await sharing.observed(uri, undefined, options?.mimeType);
        if (sharing.failed) throw new Error('native_share_failed');
    },
}));
// The native bridge is the recipient/OS boundary; the sharing and cache owners stay real.
vi.mock('expo-modules-core', async (importOriginal) => ({
    ...await importOriginal<typeof import('expo-modules-core')>(),
    requireOptionalNativeModule: (name: string) => name === 'HappierFileActions' ? {
        saveFile: async (uri: string, name: string) => {
            await sharing.saved(uri, name);
            if (sharing.failed) throw new Error('native_save_failed');
            return { canceled: sharing.canceled };
        },
        shareFile: async (uri: string, name: string, mimeType?: string) => {
            await sharing.observed(uri, name, mimeType);
            if (sharing.failed) throw new Error('native_share_failed');
        },
    } : null,
}));

const { SecretKeyBackupModal } = await import('./SecretKeyBackupModal');

afterEach(() => {
    standardCleanup();
    fs.files.clear();
    vi.clearAllMocks();
    sharing.observed.mockReset();
    sharing.saved.mockReset();
    sharing.canceled = false;
    sharing.available = true;
    sharing.failed = false;
    platform.OS = 'ios';
});

// Synthetic recovery material only; no persisted credentials enter this test.
const syntheticKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
async function exportSyntheticKey() {
    const screen = await renderScreen(<SecretKeyBackupModal secret={syntheticKey} onClose={vi.fn()} />);
    await screen.pressByTestIdAsync('recovery-key-download');
    // RoundButton's onPress intentionally returns synchronously; wait for the real
    // disclosure's SDK/presentation result before clearing the filesystem boundary.
    await vi.waitFor(() => expect(sharing.observed.mock.calls.length + sharing.saved.mock.calls.length + vi.mocked(Modal.alert).mock.calls.length).toBeGreaterThan(0));
    await flushHookEffects();
}

describe('Recovery key native disclosure', () => {
    it.each(['ios', 'android'] as const)('cleans the staging copy after the %s backup is delivered', async (os) => {
        platform.OS = os;
        const handoff = os === 'android' ? sharing.saved : sharing.observed;
        const otherHandoff = os === 'android' ? sharing.observed : sharing.saved;
        const delivered: string[] = [];
        handoff.mockImplementation((uri: string) => {
            expect(fs.close).toHaveBeenCalledWith(uri);
            delivered.push(new TextDecoder().decode(new Uint8Array(fs.files.get(uri)!)));
        });
        await exportSyntheticKey();
        expect(handoff, `${os} must complete the backup through its platform handoff`).toHaveBeenCalledOnce();
        expect(otherHandoff).not.toHaveBeenCalled();
        expect(delivered).toEqual([`${formatRecoveryKeyForDisplay(syntheticKey)}\n`]);
        if (os === 'android') expect(sharing.saved.mock.calls[0][1]).toBe('happier-recovery-key.txt');
        await vi.waitFor(() => expect(fs.files.size).toBe(0));
        expect(Modal.alert).not.toHaveBeenCalled();
    });
    it.each(['ios', 'android'] as const)('cleans a rejected %s disclosure and preserves the error UI', async (os) => {
        platform.OS = os;
        sharing.failed = true;
        await exportSyntheticKey();
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settingsAccount.secretKeyCopyFailed'));
        expect(fs.files.size).toBe(0);
    });
    it.each(['ios', 'android'] as const)('cleans the staging copy when the %s destination chooser is dismissed', async (os) => {
        platform.OS = os;
        sharing.canceled = true;
        await exportSyntheticKey();
        const handoff = os === 'android' ? sharing.saved : sharing.observed;
        expect(handoff, `${os} must reach the destination chooser before dismissing it`).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settingsAccount.secretKeyCopyFailed'));
        expect(fs.files.size).toBe(0);
    });
    it('cleans an unavailable iOS disclosure and preserves the error UI', async () => {
        sharing.available = false;
        await exportSyntheticKey();
        expect(fs.files.size).toBe(0);
        expect(sharing.observed).not.toHaveBeenCalled();
        expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settingsAccount.secretKeyCopyFailed');
    });
});
