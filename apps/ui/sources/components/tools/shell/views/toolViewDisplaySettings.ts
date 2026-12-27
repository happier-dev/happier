import type { Settings } from '@/sync/domains/settings/settings';
import { useSetting } from '@/sync/domains/state/storage';
import { useTranscriptDensity } from '@/components/sessions/transcript/density/useTranscriptDensity';
import { applyTranscriptDensityOverlay } from '@/sync/domains/settings/transcriptDensity';

/**
 * The account settings that decide how a tool call looks in the transcript (card and feed row). The
 * transcript reads them from the store; a surface that shows tool calls outside a session (the
 * settings pages' previews) passes them as props instead, so it never follows live settings.
 */
export type ToolViewDisplaySettings = Readonly<Pick<Settings,
    | 'toolViewDetailLevelDefault'
    | 'toolViewDetailLevelDefaultLocalControl'
    | 'toolViewDetailLevelByToolName'
    | 'toolViewExpandedDetailLevelDefault'
    | 'toolViewExpandedDetailLevelByToolName'
    | 'toolViewTimelineFeedDefaultExpanded'
    | 'toolViewTapAction'
    | 'permissionPromptSurface'
>>;

/** What a tool card reads; the feed row also reads `toolViewTimelineFeedDefaultExpanded`. */
export type ToolCardDisplaySettings = Omit<ToolViewDisplaySettings, 'toolViewTimelineFeedDefaultExpanded'>;

export function useToolCollapsedDetailSettings() {
    const density = useTranscriptDensity();
    const defaultLevel = useSetting('toolViewDetailLevelDefault');
    const localControlLevel = useSetting('toolViewDetailLevelDefaultLocalControl');
    const perToolLevels = useSetting('toolViewDetailLevelByToolName');
    return {
        toolViewDetailLevelDefault: applyTranscriptDensityOverlay('toolViewDetailLevelDefault', defaultLevel, density),
        toolViewDetailLevelDefaultLocalControl: applyTranscriptDensityOverlay('toolViewDetailLevelDefaultLocalControl', localControlLevel, density),
        toolViewDetailLevelByToolName: applyTranscriptDensityOverlay('toolViewDetailLevelByToolName', perToolLevels, density),
    };
}

export function useToolCardDisplaySettings(): ToolCardDisplaySettings {
    return {
        ...useToolCollapsedDetailSettings(),
        toolViewExpandedDetailLevelDefault: useSetting('toolViewExpandedDetailLevelDefault'),
        toolViewExpandedDetailLevelByToolName: useSetting('toolViewExpandedDetailLevelByToolName'),
        toolViewTapAction: useSetting('toolViewTapAction'),
        permissionPromptSurface: useSetting('permissionPromptSurface'),
    };
}

export function useToolFeedRowDisplaySettings(): ToolViewDisplaySettings {
    return {
        ...useToolCardDisplaySettings(),
        toolViewTimelineFeedDefaultExpanded: useSetting('toolViewTimelineFeedDefaultExpanded'),
    };
}
