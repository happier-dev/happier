import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { BOTS_ROSTER_WIDTH_PX, BotsPopoverContent } from '@/components/sessions/bots/BotsPopoverContent';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { PagedSessionSelectionList } from '@/components/sessions/selection/PagedSessionSelectionList';
import { createOpenSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { isReadableSessionSelectionCandidate } from '@/components/sessions/selection/sessionSelectionCandidates';
import { useSessionListRowViewModelInput } from '@/components/sessions/shell/row/useSessionListRowViewModelInput';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { ActionListSection, type ActionListItemContent } from '@/components/ui/lists/ActionListSection';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveSideChatFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { getSessionName, getSessionStatus, getSessionSubtitle } from '@/utils/sessions/sessionUtils';
import type { SideChatTarget } from './SideChatProvider';
import { isSideChatOpenPresented, type SideChatOpenResult } from './sideChatPresentation';
import { useSideChatRecordHistory } from './useSideChatRecordHistory';

const styles = StyleSheet.create(theme => ({
    divider: {
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.colors.border.divider,
        marginHorizontal: theme.space.s12,
    },
}));

export type SideChatSwitcherProps = Readonly<{
    anchorRef: React.RefObject<unknown>;
    onClose: () => void;
    active: readonly SideChatTarget[];
    recents: readonly SideChatTarget[];
    serverId: string;
    onNew?: (recordRef?: CurrentUiContextRecordRef) => void;
    open: (target: SideChatTarget, recordRef?: CurrentUiContextRecordRef) => Promise<SideChatOpenResult>;
    recordRef?: CurrentUiContextRecordRef | null;
    recordScope?: ServerAccountScope | null;
}>;

const SwitcherRow = React.memo(function SwitcherRow({ address, action, render }: Readonly<{
    address: SideChatTarget;
    action: ActionListItemContent;
    render: (action: ActionListItemContent) => React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const gate = useLayoutPresentationSignal();
    const { session } = useSessionListRowViewModelInput(
        React.useMemo(() => ({ type: 'session' as const, serverId: address.serverId, sessionId: address.sessionId }), [address.serverId, address.sessionId]), gate);
    if (session && !isReadableSessionSelectionCandidate(session)) return null;
    const status = session ? getSessionStatus(session) : null;
    const subtitle = session
        ? [status?.statusText, getSessionSubtitle(session, address.serverId)].filter(Boolean).join(' · ')
        : undefined;
    return render({
        ...action,
        label: session ? getSessionName(session, address.serverId, { snapshotOnly: true }) : t('session.untitled'),
        subtitle,
        icon: session ? <SessionAgentCatalogIdentityIcon
            agentId={readSessionRowPresentationAgentId(session) ?? ''}
            machineId={session.metadata?.machineId ?? null}
            serverId={address.serverId}
            size={18}
            color={theme.colors.text.secondary}
        /> : <Icon name="chat-circle" size={18} color={theme.colors.text.secondary} />,
    });
});

const SwitcherGroup = React.memo(function SwitcherGroup({ title, name, addresses, onSelect, more }: Readonly<{
    title: string;
    name: string;
    addresses: readonly SideChatTarget[];
    onSelect: (address: SideChatTarget) => void;
    more?: ActionListItemContent;
}>) {
    const actions = React.useMemo(() => addresses.map(address => ({
        id: sessionAddressKey(address),
        testID: `side-chat-switcher-${name}-${address.sessionId}`,
        label: '',
        onPress: () => onSelect(address),
        renderItem: (action: ActionListItemContent, render: (action: ActionListItemContent) => React.ReactNode) =>
            <SwitcherRow address={address} action={action} render={render} />,
    })), [addresses, name, onSelect]);
    const allActions = React.useMemo(() => (more ? [...actions, more] : actions), [actions, more]);
    if (allActions.length === 0) return null;
    return <ActionListSection title={title} actions={allActions} />;
});

function ExistingSessionPicker({ serverId, maxHeight, onSelect, onClose }: Readonly<{
    serverId: string;
    maxHeight: number;
    onSelect: (target: SideChatTarget) => void;
    onClose: () => void;
}>) {
    const readPage = React.useMemo(() => createOpenSessionPageReader(serverId), [serverId]);
    return <PagedSessionSelectionList readPage={readPage} title={t('sideChat.openExistingSession')}
        testID="side-chat-session-picker" searchPlaceholder={t('sideChat.searchSessions')}
        emptyStateLabel={t('sideChat.noSessions')} rowPresentation="inline" liveRowDetails
        layout="popover" maxHeight={maxHeight} onSelectSession={onSelect} onRequestClose={onClose} />;
}

/** The shell and each chat header anchor the same menu and nested pickers. */
export function SideChatSwitcher(props: SideChatSwitcherProps) {
    const { recordRef, recordScope } = props;
    if (!recordRef || !recordScope || recordRef.kind === 'artifact-draft') return <SideChatSwitcherContent {...props} />;
    return <SideChatSwitcherWithHistory {...props} scope={recordScope} record={recordRef}
        key={JSON.stringify([recordScope.serverId, recordScope.accountId, recordRef.kind, recordRef.id])} />;
}

function SideChatSwitcherWithHistory({ scope, record, ...props }: SideChatSwitcherProps & Readonly<{
    scope: ServerAccountScope;
    record: CurrentUiContextRecordRef;
}>) {
    const history = useSideChatRecordHistory(scope, record);
    return <SideChatSwitcherContent {...props} history={history} />;
}

function SideChatSwitcherContent({ active, anchorRef, onClose, onNew, open, recents, recordRef, history, serverId }: SideChatSwitcherProps & Readonly<{
    history?: ReturnType<typeof useSideChatRecordHistory>;
}>) {
    const { theme } = useUnistyles();
    const color = theme.colors.text.secondary;
    const isRecordingVisible = useSessionRecordingVisibility();
    const recordRows = history?.rows;
    const { forRecord, activeChats, recentChats } = React.useMemo(() => {
        const shown = new Set<string>();
        const admit = (rows: readonly SideChatTarget[]) => rows.filter(address => {
            if (address.serverId !== serverId || !isRecordingVisible(address)) return false;
            const key = sessionAddressKey(address);
            if (shown.has(key)) return false;
            shown.add(key);
            return true;
        });
        return {
            forRecord: recordRef && recordRows ? admit(recordRows) : [],
            activeChats: admit(active),
            recentChats: admit(recents),
        };
    }, [active, isRecordingVisible, recents, recordRef, recordRows, serverId]);
    const choose = React.useCallback(async (target: SideChatTarget, record?: CurrentUiContextRecordRef) => {
        const result = await (record ? open(target, record) : open(target));
        if (isSideChatOpenPresented(result)) onClose();
        else if (result.status === 'unavailable') Modal.alert(t('common.error'), resolveSideChatFailureMessage(result.reason));
    }, [onClose, open]);
    const chooseForRecord = React.useCallback(({ serverId, sessionId }: SideChatTarget) => {
        choose({ serverId, sessionId }, recordRef ?? undefined);
    }, [choose, recordRef]);
    const items = React.useMemo<readonly DropdownMenuItem[]>(() => [
        ...(onNew ? [{
            id: 'new',
            testID: 'side-chat-switcher-new',
            title: t('sideChat.new'),
            icon: <Icon name="plus" size={16} color={color} />,
            keepMenuOpen: true,
        }] : []),
        ...(onNew && (recordRef?.kind === 'artifact' || recordRef?.kind === 'artifact-draft') ? [{
            id: 'new-for-record',
            testID: 'side-chat-switcher-new-for-record',
            title: t('sideChat.new'),
            subtitle: t('sideChat.forThisRecord'),
            icon: <Icon name="plus" size={16} color={color} />,
            keepMenuOpen: true,
        }] : []),
        {
            id: 'existing-session',
            testID: 'side-chat-switcher-open-session',
            title: t('sideChat.openExistingSession'),
            icon: <Icon name="chat-circle" size={16} color={color} />,
            submenu: { items: [], sheetHeader: 'none', renderContent: ({ maxHeight, requestClose }) =>
                <ExistingSessionPicker serverId={serverId} maxHeight={maxHeight} onSelect={choose} onClose={requestClose} /> },
        },
        {
            id: 'bot',
            testID: 'side-chat-switcher-open-bot',
            title: t('sideChat.openBot'),
            icon: <Icon name={BOTS_GLYPH} size={16} color={color} />,
            submenu: { items: [], sheetHeader: 'none', renderContent: ({ maxHeight, requestClose }) =>
                <BotsPopoverContent close={requestClose} maxHeight={maxHeight}
                    chooseSession={{ serverId, onSelect: choose }} /> },
        },
    ], [choose, color, onNew, recordRef, serverId]);
    const handleOpenChange = React.useCallback((next: boolean) => {
        if (!next) onClose();
    }, [onClose]);
    const handleSelect = React.useCallback((id: string) => {
        if (id === 'new') onNew?.();
        if (id === 'new-for-record' && recordRef) onNew?.(recordRef);
    }, [onNew, recordRef]);
    const recordMore = React.useMemo<ActionListItemContent | undefined>(() => (
        history?.failed
            ? { id: 'retry', label: t('common.retry'), onPress: history.retry }
            : history?.nextCursor
                ? { id: 'more', testID: 'side-chat-switcher-record-more',
                    label: t('common.more'), disabled: history.loading, onPress: history.loadNext }
                : undefined
    ), [history?.failed, history?.loadNext, history?.loading, history?.nextCursor, history?.retry]);
    const leadingContent = React.useMemo(() => {
        const hasRows = forRecord.length + activeChats.length + recentChats.length > 0;
        if (!hasRows && !recordMore) return null;
        return <>
            <SwitcherGroup name="record" title={t('sideChat.forThisRecord')} addresses={forRecord} onSelect={chooseForRecord}
                more={recordMore} />
            <SwitcherGroup name="active" title={t('sideChat.active')} addresses={activeChats} onSelect={choose} />
            <SwitcherGroup name="recent" title={t('sideChat.recent')} addresses={recentChats} onSelect={choose} />
            {hasRows ? <View style={styles.divider} /> : null}
        </>;
    }, [activeChats, choose, chooseForRecord, forRecord, recentChats, recordMore]);
    return <DropdownMenu
        testID="side-chat-switcher"
        open
        popoverAnchorRef={anchorRef}
        popoverAccessibilityLabel={t('sideChat.title')}
        popoverPhonePresentation="sheet"
        matchTriggerWidth={false}
        maxWidthCap={BOTS_ROSTER_WIDTH_PX}
        placement="bottom"
        items={items}
        leadingContent={leadingContent}
        onOpenChange={handleOpenChange}
        onSelect={handleSelect}
    />;
}
