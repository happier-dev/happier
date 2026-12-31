import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

import { resolveComposerCardContentInsetX } from '@/components/sessions/agentInput/composerContentInset';
import { RowStatusLine } from '@/components/ui/status/RowStatusLine';
import { t } from '@/text';

import { resolveRecipientLabel } from './recipientOptions';

/**
 * A message to a chosen recipient that can't be reached isn't sent, and never goes to somebody else instead.
 * `refuse` answers whether this send stops here; `notice` then says so until the recipient changes or is back.
 */
export function useUnreachableRecipientRefusal(params: Readonly<{
    recipient: ParticipantRecipientV1 | null;
    unreachable: boolean;
    ended?: boolean;
}>): Readonly<{ refuse: () => boolean; notice: React.ReactElement | null }> {
    const { recipient, unreachable } = params;
    const { theme } = useUnistyles();
    const { width } = useWindowDimensions();
    const [refused, setRefused] = React.useState(false);
    React.useEffect(() => {
        if (!unreachable) setRefused(false);
    }, [unreachable]);
    const refuse = React.useCallback(() => {
        if (unreachable) setRefused(true);
        return unreachable;
    }, [unreachable]);
    const name = !recipient ? null
        : recipient.kind === 'agent_team_broadcast' ? recipient.teamId : resolveRecipientLabel([], recipient);
    return {
        refuse,
        notice: refused && unreachable && name !== null ? (
            <View accessibilityLiveRegion="polite" style={{ paddingHorizontal: resolveComposerCardContentInsetX(theme, width) }}>
                <RowStatusLine testID="session-recipient-unreachable" tone="bad" numberOfLines={3} text={t(params.ended ? 'session.participants.recipientEnded' : 'session.participants.recipientUnreachable', { name })} />
            </View>
        ) : null,
    };
}
