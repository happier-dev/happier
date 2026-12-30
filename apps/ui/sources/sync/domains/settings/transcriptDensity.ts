import type { Settings } from '@/sync/domains/settings/settings';

/**
 * Transcript density (#996): how much of each turn the transcript shows before the person opens it.
 *
 * One device-local choice (`transcriptDensity`, never written to the Account). `auto` follows the window class
 * from the responsive owner (`utils/platform/responsive.ts`): Compact on a phone-class window, Full wider.
 * Compact is an overlay on the person's saved transcript settings, applied where those settings are read, so the
 * saved values are never rewritten and Full reads them unchanged.
 *
 * Not the theme's density (`theme/themeStyleScales.ts` `ThemeDensityName`): that is the embed host's spacing
 * scale for the whole UI. This one decides what transcript content shows; the run rhythm owner
 * (`messageActionNeighbourGap.ts`) keeps owning the spacing at each width.
 */
export const TRANSCRIPT_DENSITY_PREFERENCES = ['auto', 'compact', 'full'] as const;
export type TranscriptDensityPreference = typeof TRANSCRIPT_DENSITY_PREFERENCES[number];
export type TranscriptDensity = 'compact' | 'full';

export function resolveTranscriptDensity(
    preference: TranscriptDensityPreference,
    deviceType: 'phone' | 'tablet',
): TranscriptDensity {
    if (preference === 'compact' || preference === 'full') return preference;
    return deviceType === 'phone' ? 'compact' : 'full';
}

/** The saved transcript settings Compact reads differently. */
export type TranscriptDensitySettingKey =
    | 'sessionThinkingDisplayMode'
    | 'sessionThinkingInlinePresentation'
    | 'transcriptToolCallsCollapsedPreviewCount'
    | 'toolViewDetailLevelDefault'
    | 'toolViewDetailLevelDefaultLocalControl'
    | 'toolViewDetailLevelByToolName';

const NO_TOOL_DETAIL_OVERRIDES: Settings['toolViewDetailLevelByToolName'] = Object.freeze({});

/**
 * A saved setting as the transcript reads it at this density. Compact folds thinking to one line, previews no
 * tool rows under a Tool calls header, and draws each call at its title; it never reveals what the person hid
 * (thinking `hidden` or shown as a tool stays as saved).
 */
export function applyTranscriptDensityOverlay<K extends TranscriptDensitySettingKey>(
    key: K,
    value: Settings[K],
    density: TranscriptDensity,
): Settings[K] {
    if (density === 'full') return value;
    switch (key) {
        case 'sessionThinkingInlinePresentation': return 'summary' as Settings[K];
        case 'transcriptToolCallsCollapsedPreviewCount': return 0 as Settings[K];
        case 'toolViewDetailLevelDefault':
        case 'toolViewDetailLevelDefaultLocalControl': return 'title' as Settings[K];
        case 'toolViewDetailLevelByToolName': return NO_TOOL_DETAIL_OVERRIDES as Settings[K];
        default: return value;
    }
}
