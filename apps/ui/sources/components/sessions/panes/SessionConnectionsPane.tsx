import * as React from 'react';
import { View } from 'react-native';
import { CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/channels-protocol/v1';

import {
    PaneHeaderSlotHandleProvider, PaneHeaderSlotProvider, PaneHeaderSlotScope,
    usePaneHeaderSlotContent, usePaneHeaderSlotHandle, usePublishedPaneHeaderContent,
    type PaneHeaderLineSegment, type PaneHeaderSlotHandle,
} from '@/components/appShell/panes/paneHeaderSlot';
import type { RightSidebarTabDefinition } from '@/components/appShell/rightSidebar/rightSidebarBuiltinTabs';
import { PluginSurfacePlacementHost } from '@/components/plugins/surfaces';
import type { BoundPluginSurfaceBinding } from '@/components/plugins/surfaces/boundPluginSurfaceController';
import { SessionSkillsPane } from '@/components/sessions/capabilities/SessionSkillsPane';
import type { useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { SessionConnectionAccounts } from './SessionConnectionAccounts';

type DestinationProps = Readonly<{
    address: SessionAddress;
    tabs: readonly RightSidebarTabDefinition[];
    runtime: ReturnType<typeof useSessionPluginRuntime>;
    active: boolean;
    binding: BoundPluginSurfaceBinding;
}>;

const CHANNELS_SLOT = 'session-connections-channels';
const CONVERSATION_VIEWPORT = { height: 310, minHeight: 0 } as const;
const NO_FACTS: readonly PaneHeaderLineSegment[] = [];

export function SessionConnectionsPaneContent(props: Readonly<{
    conversations: React.ReactNode;
    linkAction?: React.ReactNode;
    mcp: React.ReactNode;
    accounts: React.ReactNode;
}>) {
    return <ItemList testID="session-connections"><SidePaneInspectorSections>
        <ItemGroup testID="session-connections.conversations" title={t('sessionWork.connections.conversations')}
            action={props.linkAction} description={t('sessionWork.connections.conversationsDescription')}>
            {props.conversations}
        </ItemGroup>
        {props.mcp}
        {props.accounts}
    </SidePaneInspectorSections></ItemList>;
}
export function SessionConnectionsHeader(props: Readonly<{ conversations: readonly PaneHeaderLineSegment[]; mcpCount: number | null }>) {
    const segments = props.mcpCount === null ? props.conversations : [
        ...props.conversations, t('sessionWork.connections.mcpCount', { count: props.mcpCount }),
    ];
    usePaneHeaderSlotContent({ line: segments.length > 0 ? { segments } : null });
    return null;
}

function SessionConnectionsLiveContent(props: DestinationProps & Readonly<{ header: PaneHeaderSlotHandle }>) {
    const { address, runtime } = props;
    const tab = props.tabs.find(tab => tab.owner === 'plugin' && tab.plugin.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
        && tab.placement.binding.targetKind === 'session');
    const channelHeader = usePublishedPaneHeaderContent(CHANNELS_SLOT);
    const [mcpCount, setMcpCount] = React.useState<number | null>(null);
    return <>
        <PaneHeaderSlotHandleProvider handle={props.header}>
            <SessionConnectionsHeader conversations={channelHeader?.line?.segments ?? NO_FACTS} mcpCount={mcpCount} />
        </PaneHeaderSlotHandleProvider>
        <SessionConnectionsPaneContent linkAction={channelHeader?.action}
            conversations={tab?.owner === 'plugin' && !tab.disabledReason ? <View style={CONVERSATION_VIEWPORT}>
                <PaneHeaderSlotScope slotKey={CHANNELS_SLOT}>
                    <PluginSurfacePlacementHost placement={tab.placement} sessionId={address.sessionId}
                        machineId={runtime.machineId} serverId={runtime.serverId} pluginUiProjection={runtime.pluginUiProjection}
                        projectionInteractionEnabled={runtime.phase === 'current' && runtime.interactionEnabled === true}
                        platform={runtime.platform} binding={props.active ? props.binding : undefined} />
                </PaneHeaderSlotScope>
            </View> : <Item mode="info" title={tab?.disabledReason ?? t('sessionWork.connections.conversationsUnavailable')} />}
            mcp={<SessionSkillsPane {...address} kind="mcp" presentation="connections" onMcpCount={setMcpCount} />}
            accounts={<SessionConnectionAccounts address={address} active={props.active} />} />
    </>;
}

/** Rehost the Channels renderer and its header actions through the same plugin runtime as its own tab. */
export function SessionConnectionsPane(props: DestinationProps) {
    const header = usePaneHeaderSlotHandle();
    return <PaneHeaderSlotProvider><SessionConnectionsLiveContent {...props} header={header} /></PaneHeaderSlotProvider>;
}
