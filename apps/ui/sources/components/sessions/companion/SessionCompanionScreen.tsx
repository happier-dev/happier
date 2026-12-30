import * as React from 'react';
import { applySessionCompanionHumanIntent } from './presentation/sessionCompanionHumanAction';
import { I18nManager, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { usePaneHeaderSlotContent } from '@/components/appShell/panes/paneHeaderSlot';
import { useMountedSessionBoardController } from '@/components/sessions/board/SessionBoardControllerProvider';
import { PhoneBodyRowsProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SCM_SESSION_REFRESH_INTERVAL_MS } from '@/scm/scmStatusSync';
import { useScmSessionAutoRefresh } from '@/scm/refresh/useScmSessionAutoRefresh';
import { t } from '@/text';
import { useIsTablet } from '@/utils/platform/responsive';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { useSessionWidgetSurface } from '@/components/widgets/surface/useWidgetInputsEditor';

import { SessionCompanionContent } from './SessionCompanionContent';
import { buildSessionCompanionMenuActions } from './sessionCompanionMenu';
import { SessionCompanionAddControl } from './picker/SessionCompanionAddControl';
import { useSessionCompanionBoardAdd } from './picker/useSessionCompanionBoardAdd';
import type { SessionCompanionItemRefV1 } from './state/sessionCompanionPreference';
import { useSessionCompanionController } from './state/useSessionCompanionController';
import type { SessionSummaryDestinationHandlers } from './summary/SessionSummaryCard';

const stylesheet = StyleSheet.create(() => ({
    root: { flex: 1, minHeight: 0 },
}));

/**
 * The host-owned full-height Companion destination in the mobile Cockpit.
 *
 * It renders the SAME Companion body the wide rail does — one content owner, one
 * widget host — inside the existing Cockpit chrome. It adds no navigator, no
 * sheet lifecycle and no mobile-only Companion implementation.
 */
type SessionCompanionScreenProps = Readonly<{
    sessionId: string;
    address: SessionAddress;
    onRevealBoardItem: (itemId: string) => void;
    onRequestClose: () => void;
    summaryDestinations?: SessionSummaryDestinationHandlers;
}>;

export const SessionCompanionScreen = React.memo(function SessionCompanionScreen(
    props: SessionCompanionScreenProps,
) {
    const styles = stylesheet;
    const mountedBoard = useMountedSessionBoardController(props.address);
    const session = useSessionViewShellSession(props.sessionId, props.address.serverId);
    // A phone can open Overview before the chat, whose composer otherwise asks for the repository's state.
    useScmSessionAutoRefresh({ sessionId: props.sessionId, serverId: props.address.serverId, intervalMs: SCM_SESSION_REFRESH_INTERVAL_MS });
    const controller = useSessionCompanionController({
        sessionId: props.sessionId,
        serverId: props.address.serverId,
        presentation: 'full',
        // The full surface IS this screen; it never re-navigates to itself.
        openFullSurface: () => {},
    });
    const mutateCompanion = React.useCallback((intent: Parameters<typeof applySessionCompanionHumanIntent>[0]['intent']) =>
        applySessionCompanionHumanIntent({ address: props.address, intent }), [props.address]);
    const addBoard = useSessionCompanionBoardAdd(mountedBoard);
    const addItem = React.useCallback(async (item: SessionCompanionItemRefV1) => {
        const outcome = await mutateCompanion({
            kind: 'companion.item.add',
            item,
        });
        if (!outcome) throw new Error('session_companion_write_refused');
    }, [mutateCompanion]);
    const boardSnapshot = mountedBoard?.binding.status === 'ready' ? mountedBoard.binding.snapshot : null;
    const companionSurface = useSessionWidgetSurface({ owner: 'companion', serverId: props.address.serverId,
        sessionId: props.sessionId, session });
    const navAddBinding = React.useMemo(() => ({
        ...addBoard,
        refs: controller.preference.items,
        snapshot: boardSnapshot,
        addItem,
        context: companionSurface.context,
    }), [addBoard, addItem, boardSnapshot, companionSurface.context, controller.preference.items]);
    const manageBoardItemPlugin = React.useCallback((itemId: string) => {
        if (!mountedBoard?.controller.supports('item.managePlugin')) return;
        void mountedBoard.controller.run({ kind: 'item.managePlugin', itemId });
    }, [mountedBoard]);
    const canManageBoardItemPlugin = mountedBoard?.controller.supports('item.managePlugin') === true;
    const menuActions = React.useMemo(
        () => buildSessionCompanionMenuActions({
            preference: controller.preference,
            layoutDirection: I18nManager.isRTL ? 'rtl' : 'ltr',
            setEdge: (edge) => { mutateCompanion({
                kind: 'companion.edge.set',
                edge,
            }); },
            setDensity: (density) => { mutateCompanion({
                kind: 'companion.density.set',
                density,
            }); },
            // This surface is always full height, so collapse/expand would be
            // controls with no observable effect; they are absent, not disabled.
            setCollapsed: () => {},
            hide: () => { void mutateCompanion({ kind: 'companion.hide' }).then(applied => { if (applied) props.onRequestClose(); }); },
        }).filter((action) => action.id !== 'collapse' && action.id !== 'expand'),
        [controller.preference, mutateCompanion, props.onRequestClose],
    );

    // The cockpit's large title is the one heading (session-tabs lab Cp). Beside the chat the Companion tells it
    // where it lives (a phone shows it alone), and hands it the one menu (side, size, Hide).
    const wide = useIsTablet();
    const empty = controller.preference.items.length === 0;
    // Phone (lab CAp): + in the header opens the same picker as the rail's "Add to Companion" row.
    // The side, size and Hide options go to the header's one ⋯ (pane header slot contract), so a
    // Companion beside the chat (side panel) or on a phone never draws a second ⋯.
    const ready = controller.availability === 'ready';
    const headerAction = React.useMemo(() => (ready ? (
        <SessionCompanionAddControl
            binding={navAddBinding}
            variant="icon"
            testID="session-companion-screen-add"
        />
    ) : null), [navAddBinding, ready]);
    const headerLine = React.useMemo(() => wide ? {
        segments: [t(empty ? 'sessionBoard.companion.pane.justForYou' : 'sessionBoard.companion.pane.besideChat')],
    } : null, [empty, wide]);
    usePaneHeaderSlotContent(React.useMemo(
        () => ({ line: headerLine, action: headerAction, ...(ready ? { menuActions } : {}) }),
        [headerAction, headerLine, menuActions, ready],
    ));

    if (!session) {
        return (
            <SurfaceStateCard
                testID="session-companion-screen-loading"
                kind="loading"
                title={t('sessionBoard.board.loading.title')}
                reason={t('sessionBoard.board.loading.reason')}
                accessibilitySemantics="status"
            />
        );
    }

    if (controller.availability !== 'ready') {
        return (
            <SurfaceStateCard replacesContent
                testID="session-companion-screen-unavailable"
                kind="unavailable"
                title={t('sessionBoard.board.unavailable.title')}
                reason={t('sessionBoard.board.unavailable.reason')}
                diagnosticCode="session_companion_preference_realm_unavailable"
                accessibilitySemantics="status"
            />
        );
    }

    return (
        <View style={styles.root} testID="session-companion-screen">
            <PhoneBodyRowsProvider active={!wide}><SessionCompanionContent
                session={session}
                serverId={props.address.serverId}
                controller={controller}
                boardBinding={mountedBoard?.binding ?? null}
                {...(mountedBoard?.pluginRuntime ? { pluginRuntime: mountedBoard.pluginRuntime } : {})}
                {...(mountedBoard
                    ? { resolveSourceAvailability: mountedBoard.controller.resolveSourceAvailability }
                    : {})}
                {...(mountedBoard?.callerHostedHtmlRuntime
                    ? { callerHostedHtmlRuntime: mountedBoard.callerHostedHtmlRuntime }
                    : {})}
                {...(props.summaryDestinations ? { summaryDestinations: props.summaryDestinations } : {})}
                onRevealBoardItem={props.onRevealBoardItem}
                {...(canManageBoardItemPlugin ? { onManageBoardItemPlugin: manageBoardItemPlugin } : {})}
                addBinding={addBoard}
                addPlacement="external"
                presentation="full"
            /></PhoneBodyRowsProvider>
        </View>
    );
});
