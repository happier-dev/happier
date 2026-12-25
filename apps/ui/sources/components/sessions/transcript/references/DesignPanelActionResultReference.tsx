import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { useSessionCompanionRevealPort } from '@/components/sessions/companion/presentation/SessionCompanionRevealPort';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { readTranscriptDesignPanelReference } from './transcriptToolResultCardModel';

/** The designs themselves are a card on the Session's Board; this row says so where they were asked for, and opens it. */
export const DesignPanelActionResultReference = React.memo(function DesignPanelActionResultReference(props: Readonly<{
    tool: ToolCall; sessionId?: string; serverId?: string;
}>) {
    const { theme } = useUnistyles();
    const panel = React.useMemo(() => readTranscriptDesignPanelReference(props.tool), [props.tool]);
    const revealBoardItem = useSessionCompanionRevealPort(normalizeSessionAddress(props.serverId, props.sessionId))?.revealBoardItem;
    if (!panel) return null;
    return <View style={styles.row}>
        <SurfaceCard padding="none" style={styles.card}>
            <Item
                testID="transcript-design-panel"
                icon={<Icon name="layout" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                title={t('sessionBoard.companion.actions.designExploration')}
                subtitle={panel.brief || undefined}
                subtitleLines={1}
                detail={revealBoardItem ? t('sessionBoard.companion.actions.openOnBoard') : undefined}
                mode={revealBoardItem ? 'interactive' : 'info'}
                onPress={revealBoardItem ? () => revealBoardItem(panel.itemId) : undefined}
            />
        </SurfaceCard>
    </View>;
});

const styles = StyleSheet.create((theme) => ({
    row: { paddingTop: theme.space.s8 },
    card: { overflow: 'hidden' },
}));
