import type { DesignWorkV1 } from './designWorkV1.js';

type SafeZone = Readonly<{ topPct: number; bottomPct: number; leftPct: number; rightPct: number }>;
type DesignFramePreset = DesignWorkV1['viewports'][number] & { safeZone?: SafeZone };

/** Fixed-size frame presets are ready to use as Design Work viewports. */
export const DESIGN_FRAME_PRESETS = [
    { id: 'social-og-card', name: 'Open Graph, X and LinkedIn', width: 1200, height: 630 },
    { id: 'social-instagram-portrait', name: 'Instagram feed portrait', width: 1080, height: 1350 },
    { id: 'social-carousel-square', name: 'Square carousel slide', width: 1080, height: 1080 },
    { id: 'social-story-reel', name: 'Story and Reel cover', width: 1080, height: 1920,
        safeZone: { topPct: 14, bottomPct: 20, leftPct: 0, rightPct: 0 } },
    { id: 'social-youtube-thumb', name: 'YouTube thumbnail', width: 1280, height: 720 },
] as const satisfies readonly DesignFramePreset[];

export function designPresetSafeZone(id: string): SafeZone | undefined {
    return DESIGN_FRAME_PRESETS.find((preset): preset is Extract<typeof DESIGN_FRAME_PRESETS[number], { safeZone: SafeZone }> =>
        preset.id === id && 'safeZone' in preset)?.safeZone;
}
