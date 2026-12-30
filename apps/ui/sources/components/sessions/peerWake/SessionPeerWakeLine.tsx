import * as React from 'react';
import { useWindowDimensions } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { resolveComposerCardContentInsetX } from '@/components/sessions/agentInput/composerContentInset';
import { Text } from '@/components/ui/text/Text';
import type { SessionPeerWakePresentation } from './useSessionPeerWake';

/** The quiet line beside a chosen Session: its name where it isn't the open one, what sending does and who pays. */
export function SessionPeerWakeLine(props: Readonly<{
    wake: SessionPeerWakePresentation;
    name?: string;
    /** Above the composer's card the line starts over the field's first letter. */
    composerInset?: boolean;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const { width } = useWindowDimensions();
    return (
        <Text testID={props.testID} variant="meta" style={{
            color: theme.colors.text.secondary,
            flexShrink: 1,
            ...(props.composerInset ? { paddingHorizontal: resolveComposerCardContentInsetX(theme, width) } : {}),
        }}>
            {[props.name, props.wake.effect, props.wake.payer].filter(Boolean).join(' · ')}
        </Text>
    );
}
