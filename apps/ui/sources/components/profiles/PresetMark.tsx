import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';

/** Happier's own Presets have their own glyph; every other Preset shares one (lab settings:a, presetEditor:a). */
const BUILT_IN_PRESET_ICONS: Readonly<Record<string, IconName>> = {
    [DEFAULT_SESSION_PRESET_ID]: 'code',
    'builtin:work': 'briefcase',
};

export function presetIconName(presetId?: string | null): IconName {
    return (presetId ? BUILT_IN_PRESET_ICONS[presetId] : undefined) ?? 'sliders-horizontal';
}

/** A Preset's mark, the same wherever Presets are listed or named. */
export function PresetMark(props: Readonly<{ presetId?: string | null; size?: number }>) {
    const { theme } = useUnistyles();
    return <Icon name={presetIconName(props.presetId)} size={props.size ?? ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}
