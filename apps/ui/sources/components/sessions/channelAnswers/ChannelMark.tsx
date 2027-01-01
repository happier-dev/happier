import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { Icon } from '@/components/ui/icons/Icon';

/** The channel an answer goes through: its own mark, or an envelope for mail and where nobody recorded it. */
export function ChannelMark(props: Readonly<{ channel: string | null; size?: number }>) {
    const { theme } = useUnistyles();
    const size = props.size ?? 14;
    return props.channel === null || props.channel === 'email' ? <Icon name="envelope" size={size} color={theme.colors.text.secondary} />
        : <InstalledPluginMarkById pluginId={`happier.channel.${props.channel}`} size={size} />;
}
