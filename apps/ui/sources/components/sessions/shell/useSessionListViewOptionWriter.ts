import { SessionRowLayoutPresetSchema, type SessionRowLayout, type SessionRowCustomLayout, type SessionListIdentityDisplay } from '@happier-dev/protocol/account/settings/accountSettings';
import * as React from 'react';

import { APPEARANCE_SETTINGS } from '@/components/settings/appearance/appearanceSettings';
import { SESSION_SETTINGS } from '@/components/settings/session/sessionSettings';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { COLLECTION_DISPLAY_SETTING_ANCHOR } from '@/components/ui/lists/collection/collectionDisplaySettings';
import type { SettingRef, SettingValue } from '@/components/settings/catalog/settingDeclarations';

const choiceSettings = new Map<string, SettingRef>([
    ['botsRail', APPEARANCE_SETTINGS.settings.homeBotFaces],
    ['attention', SESSION_SETTINGS.settings.attentionPromotion],
]);

/** The list menu and Settings submit the same declared choice; its owner rebases coupled fields. */
export function useSessionListViewOptionWriter(savedCustom?: SessionRowCustomLayout) {
    const { setSetting } = useSettingActionFeedback();
    return React.useCallback((itemId: string): Promise<boolean> => {
        const separator = itemId.lastIndexOf(':');
        const key = itemId.slice(0, separator);
        const raw = itemId.slice(separator + 1);
        const collectionDisplay = { anchor: COLLECTION_DISPLAY_SETTING_ANCHOR };
        if (key === 'preset') {
            const preset = SessionRowLayoutPresetSchema.safeParse(raw);
            if (!preset.success || (preset.data === 'custom' && !savedCustom)) return Promise.resolve(false);
            const rowLayout: SettingValue = preset.data === 'custom' ? { preset: preset.data, custom: savedCustom! } : { preset: preset.data };
            return setSetting(collectionDisplay, { kind: 'sessionWork', rowLayout });
        }
        if (key === 'layout' && (raw === 'projects' || raw === 'recent_activity')) {
            return setSetting(collectionDisplay, { kind: 'sessionWork', groupBy: raw });
        }
        const setting = choiceSettings.get(key);
        return setting ? setSetting(setting, raw) : Promise.resolve(false);
    }, [savedCustom, setSetting]);
}

export function useSaveSessionRowDisplay() {
    const { setSetting } = useSettingActionFeedback();
    return React.useCallback((patch: Readonly<{
        rowLayout?: SessionRowLayout;
        mark?: SessionListIdentityDisplay;
        words?: boolean;
    }>) => setSetting({ anchor: COLLECTION_DISPLAY_SETTING_ANCHOR }, { kind: 'sessionWork', ...patch }), [setSetting]);
}
