import * as React from 'react';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { TRANSCRIPT_SETTINGS } from '@/components/settings/session/transcriptSettings';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import {
    TRANSCRIPT_DENSITY_PREFERENCES,
    resolveTranscriptDensity,
    type TranscriptDensity,
    type TranscriptDensityPreference,
} from '@/sync/domains/settings/transcriptDensity';
import { t } from '@/text';

import { useWindowDeviceType } from './useTranscriptDensity';

/** The choice's order wherever it is offered: Compact · Auto · Full. */
const DENSITY_CHOICE_ORDER: readonly TranscriptDensityPreference[] = ['compact', 'auto', 'full'];

export function transcriptDensityChoiceLabel(preference: TranscriptDensityPreference): string {
    switch (preference) {
        case 'compact': return t('session.transcriptDensity.compact');
        case 'auto': return t('session.transcriptDensity.auto');
        case 'full': return t('session.transcriptDensity.full');
    }
}

/** What Auto means on this device now, in words. */
export function transcriptDensityAutoMeaning(density: TranscriptDensity): string {
    return density === 'compact' ? t('session.transcriptDensity.autoMeansCompact') : t('session.transcriptDensity.autoMeansFull');
}

/** The density preference of this device, what it and Auto resolve to now, and the one writer every surface uses. */
export function useTranscriptDensityChoice(): Readonly<{
    preference: TranscriptDensityPreference;
    density: TranscriptDensity;
    autoDensity: TranscriptDensity;
    setPreference: (next: TranscriptDensityPreference) => void;
}> {
    const preference = useLocalSetting('transcriptDensity');
    const autoDensity = resolveTranscriptDensity('auto', useWindowDeviceType());
    const density = resolveTranscriptDensity(preference, autoDensity === 'compact' ? 'phone' : 'tablet');
    // Every surface writes through the setting's Action (`transcript.density`), the path an agent uses too.
    const { setSetting } = useSettingActionFeedback();
    const setPreference = React.useCallback((next: TranscriptDensityPreference) => {
        void setSetting(TRANSCRIPT_SETTINGS.settings.density, next);
    }, [setSetting]);
    return React.useMemo(() => ({ preference, density, autoDensity, setPreference }), [autoDensity, density, preference, setPreference]);
}

/** The session ⋯ menu's density row id; each segment's id is `<row id>:<preference>`. */
export const TRANSCRIPT_DENSITY_MENU_ID = 'header.transcriptDensity';

/** The ⋯ menu row (#996): what the transcript shows, one segmented choice, and what Auto means here. */
export function buildTranscriptDensityMenuItem(input: Readonly<{
    preference: TranscriptDensityPreference;
    autoDensity: TranscriptDensity;
    /** The row's mark, in the menu's icon ink. */
    icon?: DropdownMenuItem['icon'];
}>): DropdownMenuItem {
    return {
        id: TRANSCRIPT_DENSITY_MENU_ID,
        ...(input.icon === undefined ? {} : { icon: input.icon }),
        title: t('session.transcriptDensity.menuTitle'),
        subtitle: `${t('session.transcriptDensity.menuSubtitle')} · ${transcriptDensityAutoMeaning(input.autoDensity)}`,
        segments: {
            options: DENSITY_CHOICE_ORDER.map((preference) => ({
                id: `${TRANSCRIPT_DENSITY_MENU_ID}:${preference}`,
                label: transcriptDensityChoiceLabel(preference),
            })),
            selectedId: `${TRANSCRIPT_DENSITY_MENU_ID}:${input.preference}`,
        },
    };
}

/** The preference a density segment chose, or null for any other menu id. */
export function readTranscriptDensityMenuSelection(actionId: string): TranscriptDensityPreference | null {
    if (!actionId.startsWith(`${TRANSCRIPT_DENSITY_MENU_ID}:`)) return null;
    const value = actionId.slice(TRANSCRIPT_DENSITY_MENU_ID.length + 1);
    return (TRANSCRIPT_DENSITY_PREFERENCES as readonly string[]).includes(value) ? value as TranscriptDensityPreference : null;
}
