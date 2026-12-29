import type { HomeSettingEntryV1, HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

export const HOME_NAME_SETTING_KEY = SERVER_CONFIG.HAPPIER_HOME_DISPLAY_NAME.key;

export function selectHomeNameSetting(settings: HomeSettingsProjectionV1 | null): HomeSettingEntryV1 | null {
    return settings?.entries.find((entry) => entry.key === HOME_NAME_SETTING_KEY) ?? null;
}

export function isHomeNameSettingEditable(entry: HomeSettingEntryV1 | null): boolean {
    return entry !== null && !entry.fixed && entry.editable === 'home';
}
