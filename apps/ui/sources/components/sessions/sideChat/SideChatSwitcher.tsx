import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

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
import type { SelectableMenuItem } from '@/components/ui/forms/dropdown/selectableMenuTypes';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { getSessionName, getSessionStatus, getSessionSubtitle } from '@/utils/sessions/sessionUtils';
import type { SideChatTarget } from './SideChatProvider';
import { presentSideChatOpenResult } from './openSideChatFromUi';
import type { SideChatOpenResult } from './sideChatPresentation';
import { SIDE_CHAT_SHEET_LARGE } from './sideChatSheetDetent';
import { useSideChatRecordHistory } from './useSideChatRecordHistory';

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
    action: SelectableMenuItem;
    render: (action: SelectableMenuItem) => React.ReactNode;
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
        title: session ? getSessionName(session, address.serverId, { snapshotOnly: true }) : t('session.untitled'),
        subtitle,
        left: session ? <SessionAgentCatalogIdentityIcon
            agentId={readSessionRowPresentationAgentId(session) ?? ''}
            machineId={session.metadata?.machineId ?? null}
            serverId={address.serverId}
            size={18}
            color={theme.colors.text.secondary}
        /> : <Icon name="chat-circle" size={18} color={theme.colors.text.secondary} />,
    });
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
        if (presentSideChatOpenResult(await (record ? open(target, record) : open(target)))) onClose();
    }, [onClose, open]);
    const actions = React.useMemo<readonly DropdownMenuItem[]>(() => [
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
            keepWhileSearching: true,
            title: t('sideChat.openExistingSession'),
            icon: <Icon name="chat-circle" size={16} color={color} />,
            submenu: { items: [], sheetHeader: 'none', renderContent: ({ maxHeight, requestClose }) =>
                <ExistingSessionPicker serverId={serverId} maxHeight={maxHeight} onSelect={choose} onClose={requestClose} /> },
        },
        {
            id: 'bot',
            testID: 'side-chat-switcher-open-bot',
            keepWhileSearching: true,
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
    const titleAddresses = React.useMemo(() => [...forRecord, ...activeChats, ...recentChats], [forRecord, activeChats, recentChats]);
    const titles = useSessionDisplayNameProjections(titleAddresses, React.useCallback((session: Parameters<typeof getSessionName>[0] | null) =>
        session ? getSessionName(session, session.serverId, { snapshotOnly: true }) : t('session.untitled'), []));
    const rows = React.useMemo(() => {
        const targets = new Map<string, Readonly<{ address: SideChatTarget; record?: CurrentUiContextRecordRef }>>();
        const titlesByAddress = new Map(titleAddresses.map((address, index) => [sessionAddressKey(address), titles[index]!]));
        const items: DropdownMenuItem[] = [];
        const add = (name: string, category: string, addresses: readonly SideChatTarget[], record?: CurrentUiContextRecordRef) => {
            for (const address of addresses) {
                const id = `${name}:${sessionAddressKey(address)}`;
                targets.set(id, { address: { serverId: address.serverId, sessionId: address.sessionId }, record });
                items.push({ id, title: titlesByAddress.get(sessionAddressKey(address))!, category, testID: `side-chat-switcher-${name}-${address.sessionId}` });
            }
        };
        add('record', t('sideChat.forThisRecord'), forRecord, recordRef ?? undefined);
        if (history?.failed || history?.nextCursor) items.push({
            id: 'record-more', category: t('sideChat.forThisRecord'),
            title: t(history.failed ? 'common.retry' : 'common.more'),
            testID: 'side-chat-switcher-record-more', disabled: history.loading,
        });
        add('active', t('sideChat.active'), activeChats);
        add('recent', t('sideChat.recent'), recentChats);
        return { items, targets };
    }, [activeChats, forRecord, history?.failed, history?.loading, history?.nextCursor, recentChats, recordRef, titleAddresses, titles]);
    const items = React.useMemo(() => [...rows.items, ...actions], [actions, rows]);
    const renderItem = React.useCallback((item: SelectableMenuItem, render: (item: SelectableMenuItem) => React.ReactNode) => {
        const target = rows.targets.get(item.id);
        return target ? <SwitcherRow address={target.address} action={item} render={render} /> : render(item);
    }, [rows]);
    const handleSelect = React.useCallback((id: string) => {
        const target = rows.targets.get(id);
        if (target) { void choose(target.address, target.record); return; }
        if (id === 'record-more') { if (history?.failed) history.retry(); else history?.loadNext(); return; }
        if (id === 'new') onNew?.();
        if (id === 'new-for-record' && recordRef) onNew?.(recordRef);
    }, [choose, history, onNew, recordRef, rows]);
    return <DropdownMenu
        testID="side-chat-switcher"
        open
        popoverAnchorRef={anchorRef}
        popoverAccessibilityLabel={t('sideChat.title')}
        popoverPhonePresentation="sheet"
        popoverSheetHeightFraction={SIDE_CHAT_SHEET_LARGE}
        search
        searchPlaceholder={t('sideChat.findSessionOrBot')}
        matchTriggerWidth={false}
        maxWidthCap={BOTS_ROSTER_WIDTH_PX}
        placement="bottom"
        items={items}
        renderItem={renderItem}
        closeOnSelect={false}
        showCategoryTitles
        separateCategories
        onOpenChange={handleOpenChange}
        onSelect={handleSelect}
    />;
}
