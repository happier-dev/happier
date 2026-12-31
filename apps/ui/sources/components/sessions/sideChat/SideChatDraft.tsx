import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SideChatCurrentUiRouteV1 } from '@happier-dev/protocol/actions/clientDispatchV1';

import { readSideChatRendererId, subscribeSideChatRendererId } from '@/components/appShell/currentUiContext/sideChatCurrentUiRoute';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { ReportComposerBandHeightContext } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { NewSessionEmbeddedHostProvider, type NewSessionEmbeddedHost, type NewSessionHostParams } from '@/components/sessions/new/navigation/newSessionHost';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionRecordAssociationKey } from '@/sync/domains/session/listing/recordHistory';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

const noSubject = () => null;
const noSubjectSubscription = () => () => {};

export function SideChatDraft(props: Readonly<{
    scope: ServerAccountScope;
    recordPin?: SideChatCurrentUiRouteV1['recordPin'];
    params?: NewSessionHostParams;
    onCreated: (address: SessionAddress) => void | Promise<void>;
    onComposerAgentChange: NonNullable<NewSessionEmbeddedHost['onComposerAgentChange']>;
    withdrawn: boolean;
}>) {
    const { scope, recordPin, onCreated, onComposerAgentChange } = props;
    const rendererId = React.useSyncExternalStore(subscribeSideChatRendererId, readSideChatRendererId, () => null);
    // An empty composer asks about the item this chat stands beside, the one its context chip names. A seeded
    // draft keeps the subject it was made from.
    const contextReader = useOptionalCurrentUiContextReader();
    const keepsOwnSubject = !recordPin && props.params?.draftId !== undefined;
    const subjectReader = props.withdrawn || keepsOwnSubject ? null : contextReader;
    const readSubject = React.useCallback(() =>
        subjectReader?.readCurrentUiContext(recordPin, scope)?.entity?.label ?? null, [subjectReader, recordPin, scope]);
    const subject = React.useSyncExternalStore(subjectReader?.subscribe ?? noSubjectSubscription, readSubject, noSubject);
    const initial = React.useMemo(() => ({
        spawnServerId: scope.serverId, ...props.params, draftServerId: scope.serverId, draftAccountId: scope.accountId,
    }), [props.params, scope]);
    const { host: embedded } = useNewSessionEmbeddedHostState(initial);
    // The composer and its notices stand at the foot at their natural height; a floating window's minimum holds them.
    const reportComposerBandHeight = React.useContext(ReportComposerBandHeightContext);
    const measureComposerBand = React.useCallback((event: LayoutChangeEvent) => reportComposerBandHeight?.(event.nativeEvent.layout.height),
        [reportComposerBandHeight]);
    const handoff = React.useCallback<NewSessionEmbeddedHost['onHandedOff']>((href) => {
        const route = typeof href === 'string' ? matchWorkspaceDestinationRoute(href.split(/[?#]/, 1)[0]!) : null;
        const id = typeof href === 'object' && href.pathname === '/session/[id]' ? href.params?.id
            : route?.routeKey === 'session/[id]' ? route.params.id : null;
        const serverId = typeof href === 'string' ? new URLSearchParams(href.split('?', 2)[1]).get('serverId') : href.params?.serverId;
        const address = normalizeSessionAddress(serverId ?? scope.serverId, id);
        if (address) return onCreated(address);
    }, [onCreated, scope.serverId]);
    const host = React.useMemo<NewSessionEmbeddedHost>(() => ({
        ...embedded, kind: 'sideChat', createdSessionPresentation: 'inPlace', onHandedOff: handoff, demanded: !props.withdrawn,
        sideChatUiRouteV1: { rendererId, ...(recordPin ? { recordPin } : {}) }, onComposerAgentChange,
        ...(recordPin ? {
            resolveRecordAssociationKey: (targetScope, signal) => resolveSessionRecordAssociationKey({
                scope: targetScope,
                record: recordPin,
                signal,
            }),
        } : {}),
    }), [embedded, handoff, onComposerAgentChange, props.withdrawn, recordPin, rendererId]);

    return <View style={styles.root} testID="side-chat-new">
        {/* Nothing has been said yet: the composer stands at the foot, where the chat it becomes keeps it
            (side-chats-anywhere-1206, every docked and sheet scene), over the empty transcript region. */}
        <View onLayout={measureComposerBand}>
            <PluginSurfaceFocusEligibilityProvider active={!props.withdrawn} presentationActive={!props.withdrawn} currentUiContextActive={false}>
                <NewSessionEmbeddedHostProvider host={host}>
                    <React.Suspense fallback={null}><NewSessionScreenEntry presentation="embedded"
                        inputPlaceholder={subject ? t('newSession.seededInputPlaceholder', { subject }) : undefined} /></React.Suspense>
                </NewSessionEmbeddedHostProvider>
            </PluginSurfaceFocusEligibilityProvider>
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, minHeight: 0, justifyContent: 'flex-end', paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s12 },
}));
