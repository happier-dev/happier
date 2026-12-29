import type { DesignWorkV1 } from './designWorkV1.js';

type SafeZone = Readonly<{ topPct: number; bottomPct: number; leftPct: number; rightPct: number }>;
/** `use` says where the size goes; the name alone is what a Work stores. */
type DesignFramePreset = DesignWorkV1['viewports'][number] & { use: string; safeZone?: SafeZone };

/** Fixed-size frame presets are ready to use as Design Work viewports. */
export const DESIGN_FRAME_PRESETS = [
    { id: 'social-og-card', name: 'Open Graph', use: 'Link cards', width: 1200, height: 630 },
    { id: 'social-landscape-post', name: 'X and LinkedIn', use: 'Landscape post', width: 1600, height: 900 },
    { id: 'social-instagram-portrait', name: 'Instagram portrait', use: 'Feed post', width: 1080, height: 1350 },
    { id: 'social-story-reel', name: 'Story and Reel', use: 'Full-screen cover', width: 1080, height: 1920,
        safeZone: { topPct: 14, bottomPct: 20, leftPct: 0, rightPct: 0 } },
    { id: 'social-carousel-square', name: 'Square carousel', use: 'One slide', width: 1080, height: 1080 },
    { id: 'social-youtube-thumb', name: 'YouTube thumbnail', use: 'Video cover', width: 1280, height: 720 },
] as const satisfies readonly DesignFramePreset[];

export function isDesignFramePreset(id: string): boolean {
    return DESIGN_FRAME_PRESETS.some(preset => preset.id === id);
}

export function designPresetSafeZone(id: string): SafeZone | undefined {
    return DESIGN_FRAME_PRESETS.find((preset): preset is Extract<typeof DESIGN_FRAME_PRESETS[number], { safeZone: SafeZone }> =>
        preset.id === id && 'safeZone' in preset)?.safeZone;
}
