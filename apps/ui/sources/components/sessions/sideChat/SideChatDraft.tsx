import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_ICON_BUTTON_SIZE } from '@happier-dev/plugin-ui/presentation';
import type { SideChatCurrentUiRouteV1 } from '@happier-dev/protocol/actions/clientDispatchV1';

import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { NewSessionEmbeddedHostProvider, type NewSessionEmbeddedHost, type NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionRecordAssociationKey } from '@/sync/domains/session/listing/recordHistory';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

export function SideChatDraft(props: Readonly<{
    scope: ServerAccountScope;
    route: SideChatCurrentUiRouteV1;
    params?: NewSessionHostParams;
    onCreated: (address: SessionAddress) => void;
    onClose: () => void;
}>) {
    const { scope, route, onCreated } = props;
    const initial = React.useMemo(() => ({
        spawnServerId: scope.serverId, ...props.params, draftServerId: scope.serverId, draftAccountId: scope.accountId,
    }), [props.params, scope]);
    const { host: embedded } = useNewSessionEmbeddedHostState(initial);
    const handoff = React.useCallback<NewSessionEmbeddedHost['onHandedOff']>((href) => {
        const route = typeof href === 'string' ? matchWorkspaceDestinationRoute(href.split(/[?#]/, 1)[0]!) : null;
        const id = typeof href === 'object' && href.pathname === '/session/[id]' ? href.params?.id
            : route?.routeKey === 'session/[id]' ? route.params.id : null;
        const serverId = typeof href === 'string' ? new URLSearchParams(href.split('?', 2)[1]).get('serverId') : href.params?.serverId;
        const address = normalizeSessionAddress(serverId ?? scope.serverId, id);
        if (address) onCreated(address);
    }, [onCreated, scope.serverId]);
    const host = React.useMemo<NewSessionEmbeddedHost>(() => ({
        ...embedded, createdSessionPresentation: 'inPlace', onHandedOff: handoff, demanded: true, sideChatUiRouteV1: route,
        ...(route.recordPin && route.recordPin.kind !== 'artifact-draft' ? {
            resolveRecordAssociationKey: (targetScope, signal) =>
                resolveSessionRecordAssociationKey({ scope: targetScope, record: route.recordPin!, signal }),
        } : {}),
    }), [embedded, handoff, route]);

    return <View style={styles.root} testID="side-chat-new">
        <View style={styles.header}>
            <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={1}>{t('sideChat.new')}</Text>
            <IconButton iconName="x" variant="plain" accessibilityLabel={t('common.close')} onPress={props.onClose} />
        </View>
        {/* Nothing has been said yet: the composer stands at the foot, where the chat it becomes keeps it
            (side-chats-anywhere-1206, every docked and sheet scene), over the empty transcript region. */}
        <View style={styles.body}>
            <View>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive={false}>
                    <NewSessionEmbeddedHostProvider host={host}>
                        <React.Suspense fallback={null}><NewSessionScreenEntry presentation="embedded" /></React.Suspense>
                    </NewSessionEmbeddedHostProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </View>
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    title: { color: theme.colors.text.primary },
    root: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.base },
    body: { flex: 1, minHeight: 0, justifyContent: 'flex-end' },
    header: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        minHeight: HAPPIER_ICON_BUTTON_SIZE + theme.space.s16,
        paddingLeft: theme.space.s12, paddingRight: theme.space.s4, borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.divider,
    },
}));
