import { readSettingsCatalogLabel, readSettingsCatalogSearchText } from '@happier-dev/protocol/actions/settings/settingsCatalogSearch';
import { t } from '@/text';
import type { SettingRef } from '../settingDeclarations';

export { createSettingsCatalogSearch } from '@happier-dev/protocol/actions/settings/settingsCatalogSearch';

export function readSettingRowLabel(ref: SettingRef) {
    return readSettingsCatalogLabel(ref, key => String(t(key)));
}

export function readSettingRowSearchText(ref: SettingRef) {
    return readSettingsCatalogSearchText(ref, key => String(t(key)));
}
