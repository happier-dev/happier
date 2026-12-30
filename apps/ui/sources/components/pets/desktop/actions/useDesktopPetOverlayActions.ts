import * as React from 'react';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import { showMainWindowFromDesktopPetOverlay } from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { useApplyLocalSettings } from '@/sync/store/settingsWriters';

import {
    sendDesktopPetOverlayQuickReply,
    tuckDesktopPetOverlay,
} from './desktopPetOverlayActions';

export function useDesktopPetOverlayActions(): Readonly<{
    openTrayItem: (item: PetCompanionTrayItem) => Promise<void>;
    quickReply: (item: PetCompanionTrayItem, message: string) => ReturnType<typeof sendDesktopPetOverlayQuickReply>;
    tuck: () => void;
}> {
    const applyLocalSettings = useApplyLocalSettings();
    const executor = React.useMemo(() => createDefaultActionExecutor(), []);

    const openTrayItem = React.useCallback(async (item: PetCompanionTrayItem) => {
        await showMainWindowFromDesktopPetOverlay({
            reason: 'tray-action',
            targetServerId: item.address.serverId,
            targetSessionId: item.address.sessionId,
        });
    }, []);

    const quickReply = React.useCallback((item: PetCompanionTrayItem, message: string) =>
        sendDesktopPetOverlayQuickReply({ item, message, executor }), [executor]);

    const tuck = React.useCallback(() => {
        tuckDesktopPetOverlay({ applyLocalSettings });
    }, [applyLocalSettings]);

    return { openTrayItem, quickReply, tuck };
}
