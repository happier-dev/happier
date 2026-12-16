import * as React from 'react';
import { expect, vi } from 'vitest';

import type { Modal } from '@/modal';
import { renderScreen } from '../render/renderScreen';

type ShownCard = Parameters<typeof Modal.show>[0];

/**
 * Close a card the shared Modal mock was asked to show, through the product's own card: the real `CustomModal`
 * draws its ×, and its press decides what the opener hears. The mock's own `hide` tells the opener nothing.
 */
export async function closeCustomModal(config: ShownCard): Promise<void> {
    // Loaded here, not with this module: the opener's suite installs its platform boundaries first.
    const { CustomModal } = await import('@/modal/components/CustomModal');
    const onClose = vi.fn();
    const card = await renderScreen(<CustomModal config={{ ...config, type: 'custom', id: 'closed-card' }} visible onClose={onClose} />);
    try {
        await card.pressByTestIdAsync('modal-card-close');
        expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
        await card.unmount();
    }
}
