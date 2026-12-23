import { storage } from '@/sync/domains/state/storage';

import { loadSettingsPagePresentation } from './loadSettingsPagePresentation';
import { buildSettingHref, findSettingDeclaration, settingRendersOnHost, type SettingRef } from './settingDeclarations';

/** The page address that shows and marks one declared setting; null when that page needs a subject the anchor cannot name. */
export async function readDeclaredSettingHref(
    declared: ReturnType<typeof findSettingDeclaration>, pageId: string, ref: SettingRef,
): Promise<string | null> {
    const route = declared?.page.subpage?.route ?? (await import('./pageCatalog').then(
        ({ flattenSettingsPageCatalog, SETTINGS_PAGE_CATALOG }) =>
            flattenSettingsPageCatalog(SETTINGS_PAGE_CATALOG).find(candidate => candidate.id === pageId)?.route,
    ));
    return route ? buildSettingHref(route, ref) : null;
}

/** Finds a setting the way `settings.list` names it, for showing where it lives. */
export async function resolveSettingAnchorHref(anchor: string): Promise<string | null> {
    const { getSettingsPageDeclarations } = await loadSettingsPagePresentation();
    const declared = findSettingDeclaration(getSettingsPageDeclarations(undefined, storage.getState().settings), anchor);
    return declared && settingRendersOnHost(declared.ref) ? readDeclaredSettingHref(declared, declared.pageId, declared.ref) : null;
}
