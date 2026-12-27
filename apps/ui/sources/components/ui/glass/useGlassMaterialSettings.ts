import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import type { Settings } from '@/sync/domains/settings/settings';
import type { GlassMaterialSettings } from './glassMaterial';

const GlassMaterialSettingsContext = React.createContext<GlassMaterialSettings | null>(null);
/** A static preview supplies its draft to the existing paints without mutating Account settings. */
export const GlassMaterialSettingsProvider = GlassMaterialSettingsContext.Provider;

export function useGlassMaterialSettings(): GlassMaterialSettings {
    const draft = React.useContext(GlassMaterialSettingsContext);
    const select = React.useCallback((settings: Settings): GlassMaterialSettings => draft ?? {
        glassBlurEnabled: settings.glassBlurEnabled,
        glassBlurIntensity: settings.glassBlurIntensity,
        glassTintIntensity: settings.glassTintIntensity,
        glassSurfaceMaterials: settings.glassSurfaceMaterials,
    }, [draft]);
    // The accepted material table is rebuilt independently of the preview that is already painted.
    return useSettingsSelector<GlassMaterialSettings>(
        select, ['glassBlurEnabled', 'glassBlurIntensity', 'glassTintIntensity', 'glassSurfaceMaterials'],
        undefined, sameStrictJsonValue,
    );
}
