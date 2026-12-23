import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { encodeBase64 } from '@/encryption/base64';

const phone = vi.hoisted(() => ({ platform: 'ios', authenticate: vi.fn() }));
const modal = vi.hoisted(() => ({ alert: vi.fn(), confirm: vi.fn(), show: vi.fn() }));
// The phone's own unlock and the dialogs a person answers are the boundaries here.
vi.mock('expo-local-authentication', () => ({ authenticateAsync: phone.authenticate }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { get OS() { return phone.platform; } },
}));
const { confirmAccountKeyDiscard } = await import('./confirmAccountKeyDiscard');

const secret = new Uint8Array(32).fill(251);
const locator = new Uint8Array(32).fill(255);
const original = { secret: encodeBase64(secret, 'base64url') };
const changed = { ...original, recoveryLocator: encodeBase64(locator, 'base64url') };
const question = { title: 'Replace?', message: 'What is at stake', confirmText: 'Replace' };
const asked = [question.title, question.message, expect.objectContaining({ confirmText: 'Replace', destructive: true })];

describe('confirmAccountKeyDiscard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        phone.platform = 'ios';
        modal.confirm.mockReset().mockResolvedValue(true);
        modal.show.mockReset().mockImplementation(config => { config.props.onDefer(); return 'key-copy'; });
    });

    it.each([
        ['refused', async () => ({ success: false, error: 'lockout' })],
        ['cancelled', async () => ({ success: false, error: 'user_cancel' })],
        ['unavailable', async () => { throw new Error('no device lock'); }],
    ])('shows no key when the phone unlock is %s, and still asks', async (_name, unlock) => {
        phone.authenticate.mockImplementation(unlock);
        await expect(confirmAccountKeyDiscard({ recoveryKey: changed, ...question })).resolves.toBe(true);
        expect(phone.authenticate).toHaveBeenCalledTimes(1);
        expect(modal.show).not.toHaveBeenCalled();
        expect(modal.confirm.mock.calls).toEqual([asked]);
    });

    it.each([['original', original, formatRecoveryKey(secret)], ['changed', changed, formatRecoveryKey(secret, locator)]])(
        'shows the complete %s key after the phone unlock, before it asks', async (_name, recoveryKey, complete) => {
        phone.authenticate.mockResolvedValue({ success: true });
        modal.show.mockImplementation(config => {
            expect(modal.confirm).not.toHaveBeenCalled();
            config.props.onSaved();
            return 'key-copy';
        });
        await expect(confirmAccountKeyDiscard({ recoveryKey, ...question })).resolves.toBe(true);
        expect(modal.show).toHaveBeenCalledTimes(1);
        // What the person copies signs in to the same Account: a changed key also needs its locator.
        const { formatRecoveryKeyForDisplay } = await import('@/auth/recovery/secretKeyBackup');
        const copied = formatRecoveryKeyForDisplay(modal.show.mock.calls[0]![0].props.secret);
        expect(parseRecoveryKey(copied)).toEqual(parseRecoveryKey(complete));
        expect(modal.confirm.mock.calls).toEqual([asked]);
    });

    it.each([true, false])('keeps the browser confirmation before the key (accepted: %s)', async accepted => {
        phone.platform = 'web';
        modal.confirm.mockResolvedValueOnce(accepted).mockResolvedValueOnce(false);
        await expect(confirmAccountKeyDiscard({ recoveryKey: original, ...question })).resolves.toBe(false);
        expect(phone.authenticate).not.toHaveBeenCalled();
        expect(modal.show).toHaveBeenCalledTimes(accepted ? 1 : 0);
        expect(modal.confirm).toHaveBeenCalledTimes(2);
        expect(modal.confirm.mock.calls[1]).toEqual(asked);
    });
});
