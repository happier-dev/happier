import * as React from 'react';
import { CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/channels-protocol/v1';

import type { RightSidebarTabDefinition } from '@/components/appShell/rightSidebar/rightSidebarBuiltinTabs';
import { PluginRightSidebarCountState, type PluginRightSidebarCountDescriptor } from '@/components/appShell/rightSidebar/rightSidebarPluginCount';
import { PluginContextualResourceStoreProvider } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { CONNECTED_SERVICES_AUTH_CHIP_KEY } from '@/components/sessions/agentInput/definitions/createConnectedServicesAuthActionChip';
import { SessionSkillsPane } from '@/components/sessions/capabilities/SessionSkillsPane';
import type { useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { requestRegisteredSessionComposerActionChip } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { Item } from '@/components/ui/lists/Item';
import { ItemList } from '@/components/ui/lists/ItemList';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

export function SessionConnectionsDestination(props: Readonly<{
    address: SessionAddress;
    tabs: readonly RightSidebarTabDefinition[];
    runtime: ReturnType<typeof useSessionPluginRuntime>;
    active: boolean;
    onRevealComposer: () => void;
    onSelectTab: (id: string) => void;
}>) {
    const { address, runtime } = props;
    const conversations = props.tabs.find(tab => tab.owner === 'plugin'
        && tab.plugin.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
        && tab.placement.binding.targetKind === 'session' && !tab.disabledReason);
    const attention = props.active && conversations?.owner === 'plugin' && conversations.countResourceId
        ? { tab: conversations, runtime, sessionId: address.sessionId } : undefined;
    return <SessionConnectionsPane address={address} onRevealComposer={props.onRevealComposer}
        onOpenConversations={conversations ? () => props.onSelectTab(conversations.id) : undefined}
        conversationAttention={attention} />;
}

function SessionConnectionsPane(props: Readonly<{
    address: SessionAddress;
    onOpenConversations?: () => void;
    conversationAttention?: PluginRightSidebarCountDescriptor;
    onRevealComposer: () => void;
}>) {
    const openAccounts = () => {
        props.onRevealComposer();
        requestRegisteredSessionComposerActionChip(props.address, CONNECTED_SERVICES_AUTH_CHIP_KEY);
    };
    const conversationRow = (count = 0) => <Item title={t('sessionWork.connections.conversations')}
        detail={count > 0 ? t('sessionWork.connections.conversationAttention', { count }) : undefined}
        onPress={props.onOpenConversations} />;
    return <ItemList testID="session-connections">
        {props.onOpenConversations ? props.conversationAttention ? (
            <PluginContextualResourceStoreProvider>
                <PluginRightSidebarCountState descriptor={props.conversationAttention}>
                    {count => conversationRow(count ?? 0)}
                </PluginRightSidebarCountState>
            </PluginContextualResourceStoreProvider>
        ) : conversationRow() : null}
        <SessionSkillsPane {...props.address} kind="mcp" presentation="embedded" />
        <Item title={t('sessionWork.connections.accounts')} onPress={openAccounts} />
    </ItemList>;
}
