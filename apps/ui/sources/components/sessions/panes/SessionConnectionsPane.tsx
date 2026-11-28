import * as React from 'react';
import type { PluginUiResourceReference } from '@happier-dev/plugin-ui/hostApi';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { PluginContextualResourceStoreProvider, type PluginContextualResourceBinding } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { CONNECTED_SERVICES_AUTH_CHIP_KEY } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { SessionSkillsPane } from '@/components/sessions/capabilities/SessionSkillsPane';
import { ComposerControlResourceState } from '@/components/sessions/composer/ComposerControlResourceState';
import { requestRegisteredSessionComposerActionChip } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

/**
 * The Session's Connections tab (lab session-orchestration R6 C1): who it talks to, what it uses, who it acts as.
 * Three titled sections, each saying what it is for; Conversations opens the Channels plugin's own section and speaks
 * only when one needs the person.
 */
export function SessionConnectionsPane(props: Readonly<{
    address: SessionAddress;
    onOpenConversations?: () => void;
    conversationAttention?: Readonly<{ binding: PluginContextualResourceBinding; resource: PluginUiResourceReference }>;
    onRevealComposer: () => void;
}>) {
    const { theme } = useUnistyles();
    const openAccounts = () => {
        props.onRevealComposer();
        requestRegisteredSessionComposerActionChip(props.address, CONNECTED_SERVICES_AUTH_CHIP_KEY);
    };
    const conversationRow = (count = 0) => <Item testID="session-connections.conversations.open"
        title={t('sessionWork.connections.allConversations')}
        icon={<Icon name="chat-circle-dots" size={18} color={theme.colors.text.secondary} />}
        subtitle={count > 0 ? <Text variant="meta" emphasis="medium" style={styles.attention}>
            {t('sessionWork.connections.conversationAttention', { count })}
        </Text> : undefined}
        onPress={props.onOpenConversations} />;
    return <ItemList testID="session-connections">
        {props.onOpenConversations ? (
            <ItemGroup testID="session-connections.conversations" title={t('sessionWork.connections.conversations')}
                description={t('sessionWork.connections.conversationsDescription')}>
                {props.conversationAttention ? (
                    <PluginContextualResourceStoreProvider>
                        <ComposerControlResourceState {...props.conversationAttention}>
                            {state => conversationRow(state?.count)}
                        </ComposerControlResourceState>
                    </PluginContextualResourceStoreProvider>
                ) : conversationRow()}
            </ItemGroup>
        ) : null}
        <ItemGroup testID="session-connections.mcp" title={t('capabilities.session.mcpServers')}
            description={t('sessionWork.connections.mcpDescription')}>
            <SessionSkillsPane {...props.address} kind="mcp" presentation="embedded" />
        </ItemGroup>
        <ItemGroup testID="session-connections.accounts" title={t('sessionWork.connections.accounts')}
            description={t('sessionWork.connections.accountsDescription')}>
            <Item testID="session-connections.accounts.open" title={t('connectedServices.authChip.popoverTitle')}
                icon={<Icon name="path" size={18} color={theme.colors.text.secondary} />}
                onPress={openAccounts} />
        </ItemGroup>
    </ItemList>;
}

const styles = StyleSheet.create((theme) => ({
    attention: {
        color: theme.colors.state.attention.textForeground,
    },
}));
