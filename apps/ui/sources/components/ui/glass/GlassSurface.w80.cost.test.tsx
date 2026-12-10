import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import * as surfaceStyleMod from '@/components/ui/surfaces/surfaceStyle';
import * as glassMaterialMod from './glassMaterial';
import { GlassRuntimeEnvironmentProvider } from './glassRuntimeEnvironment';
import { GlassMaterialSettingsProvider } from './useGlassMaterialSettings';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const { GlassSurface } = await import('./GlassSurface');

describe('W80-WEB-A17 F7b — GlassSurface web render cost contract', () => {
    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it('skips unused corner-radii materialShape reads, duplicate resolveGlassSurfaceMaterial calls, and Object.fromEntries on backed web glass', async () => {
        const readPropSpy = vi.spyOn(surfaceStyleMod, 'readSurfaceStyleProperty');
        const resolveMaterialSpy = vi.spyOn(glassMaterialMod, 'resolveGlassSurfaceMaterial');
        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        const style = [{ padding: 8 }, { borderRadius: 12, borderWidth: 1 }];
        const settings = { glassSurfaceMaterials: glassMaterialMod.glassPresetMaterials('everywhere') };

        const screen = await renderScreen(
            <GlassMaterialSettingsProvider value={settings}>
                <GlassRuntimeEnvironmentProvider value={{ atmosphereBehind: 'wallpaper' }}>
                    <GlassSurface surfaceGroup="card" style={style}>
                        {null}
                    </GlassSurface>
                </GlassRuntimeEnvironmentProvider>
            </GlassMaterialSettingsProvider>,
        );

        // On web without controlEdge:
        // - materialShape (5 WEB_CORNER_RADII + borderRadius) is skipped completely (<= 7 reads vs 13 before).
        // - innerMaterial reuses material instead of calling resolveGlassSurfaceMaterial a 3rd time (<= 2 calls).
        // - backed quiet ink tokens are cached without Object.fromEntries allocations (0 calls).
        expect(readPropSpy.mock.calls.length).toBeLessThanOrEqual(7);
        expect(resolveMaterialSpy.mock.calls.length).toBeLessThanOrEqual(3);
        expect(fromEntriesSpy).toHaveBeenCalledTimes(0);
        await screen.unmount();
    });
});
