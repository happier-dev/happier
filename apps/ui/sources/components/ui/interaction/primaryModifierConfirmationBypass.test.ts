import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storage } from '@/sync/domains/state/storage';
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
        storage.getState().applyLocalSettings({ primaryModifierConfirmationBypassAcknowledged: false });
        resolveKeyboardPlatform.mockReturnValue('windows');
        vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
    });

    it('warns on the first use and does not bypass when aborted', async () => {
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);

        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);

        expect(Modal.confirm).toHaveBeenCalledWith(
            'Warning',
            'Holding CTRL while clicking this control will bypass confirmation. You only need to acknowledge this once on this device. It applies to stopping sessions, removing messages, and sending messages now.',
            expect.objectContaining({
                cancelText: 'Cancel',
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

    it('shows one warning and admits only the action that opened it', async () => {
        let acknowledge!: (value: boolean) => void;
        vi.mocked(Modal.confirm).mockReturnValueOnce(new Promise((resolve) => { acknowledge = resolve; }));
        const first = confirmPrimaryModifierConfirmationBypass();
        const second = confirmPrimaryModifierConfirmationBypass();
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        acknowledge(true);
        await expect(first).resolves.toBe(true);
        await expect(second).resolves.toBe(false);
    });

    it('warns again when the first use was aborted', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(false);

        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);
        await expect(confirmPrimaryModifierConfirmationBypass()).resolves.toBe(false);

        expect(Modal.confirm).toHaveBeenCalledTimes(2);
    });

});
