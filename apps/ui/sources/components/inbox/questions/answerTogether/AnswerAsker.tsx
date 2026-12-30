import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import type { QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useSessionSelector } from '@/sync/store/hooks';

/** Who asked, and so where the answer goes: the Session's agent mark and its name. */
export function AnswerAsker({ member }: Readonly<{ member: QuestionSetMember }>) {
    const { theme } = useUnistyles();
    const { sessionId, serverId } = member.address;
    const stored = useSessionSelector(sessionId, serverId, session => session?.metadata ?? null);
    const agentId = resolveAgentIdFromSessionMetadata(member.session?.metadata ?? stored);
    return (
        <View style={styles.asker}>
            {agentId ? <SessionAgentCatalogIdentityIcon agentId={agentId} machineId={null} serverId={serverId} size={ICON_SIZE.sm} />
                : <Icon name="chat-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            <Text variant="body" numberOfLines={1} style={styles.name}>{member.sessionTitle}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    asker: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1, minWidth: 0 },
    name: { flexShrink: 1, color: theme.colors.text.secondary },
}));
