import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { StatusPill } from '@/components/ui/status/StatusPill';

/** The lab's gold chip: the supporter wash with its own ink, led by the filled star. */
export function GoldChip(props: Readonly<{ label: string }>) {
    const { theme } = useUnistyles();
    return (
        <StatusPill
            variant="neutral"
            hideDot
            leading={<Icon name="star" weight="fill" size={12} color={theme.colors.supporter.accent} />}
            foregroundColor={theme.colors.supporter.onTint}
            style={{ backgroundColor: theme.colors.supporter.tint }}
            label={props.label}
            labelVariant="phrase"
        />
    );
}
