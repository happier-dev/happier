import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MMKV } from 'react-native-mmkv';
import { Modal } from '@/modal';

const resolveKeyboardPlatform = vi.hoisted(() => vi.fn(() => 'windows'));

vi.mock('@/keyboard/runtime', () => ({
    resolveKeyboardPlatform: () => resolveKeyboardPlatform(),
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});

import { confirmPrimaryModifierConfirmationBypass } from './primaryModifierConfirmationBypass';

describe('confirmPrimaryModifierConfirmationBypass', () => {
    beforeEach(() => {
        resolveKeyboardPlatform.mockReturnValue('windows');
        vi.mocked(Modal.confirm).mockClear();
    });

    it('warns on the first use and does not bypass when aborted', async () => {
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);

        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);

        expect(Modal.confirm).toHaveBeenCalledWith(
            'Warning',
            'Holding CTRL while clicking this control will bypass confirmation. You only need to acknowledge this once on this device. It applies to stopping sessions, removing messages, and sending messages now.',
            expect.objectContaining({
                cancelText: 'Abort',
                confirmText: 'Acknowledge',
            }),
        );
    });

    it('uses CMD in the warning on macOS', async () => {
        resolveKeyboardPlatform.mockReturnValue('macos');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);

        await confirmPrimaryModifierConfirmationBypass();

        expect(Modal.confirm).toHaveBeenCalledWith(
            'Warning',
            'Holding CMD while clicking this control will bypass confirmation. You only need to acknowledge this once on this device. It applies to stopping sessions, removing messages, and sending messages now.',
            expect.anything(),
        );
    });

    it('remembers acknowledgement on this device and does not warn again', async () => {
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);

        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(true);
        expect(Modal.confirm).toHaveBeenCalledTimes(1);

        vi.mocked(Modal.confirm).mockClear();
        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(true);
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('warns again when the first use was aborted', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(false);

        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);
        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);

        expect(Modal.confirm).toHaveBeenCalledTimes(2);
    });

    it('warns again when the device acknowledged the older scope without Send Now', async () => {
        new MMKV().set('primary-modifier-confirmation-bypass-acknowledged-v1', '1');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);

        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);
        expect(Modal.confirm).toHaveBeenCalledWith('Warning', expect.stringContaining('sending messages now'), expect.anything());
    });

});
