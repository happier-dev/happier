import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { WorkBoardArtifactSummaryV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';

import { useDestinationGlobalParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { CollectionList, CollectionNavigationRow, CollectionRows, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

import { BoardsInboxBoundary } from './BoardsInboxBoundary';
import { BOARDS_ROUTE, createBoardRoute, isFilteredBoardRoute, readOpenBoardId } from './boardsRoutes';
import { describeBoardSummaryCounts, describeBoardSummaryLine, hasWorkBoardContent } from './model/boardCards';
import { useBoardLiveSummary } from './model/useBoardContent';
import { useDispatchWorkBoardIntent, useWorkBoardReadState, useWorkBoardSaveState, useWorkBoardSummaries, useWorkBoards } from './model/useWorkBoards';
import { resolveCollectionSaveFailure } from './model/boardSaveFailure';
import { workBoardIntentBoardId } from './model/workBoardSaveQueue';
import { BoardSaveFailureLine } from './BoardSaveFailureLine';
import { BoardReadState } from './BoardReadState';

/**
 * The Boards destination's column (lab `boards-B1`): your boards, the open one selected, with one live
 * line each — who needs you and how many items it holds ("3 need you · 9 items"); search finds a board
 * by name behind its magnifier, and the title row's "+" (the phone bar's too) makes a new board. Only the open
 * destination's column is mounted. A board with no source reads nothing; the others read their own membership/status summaries, sharing one Inbox work projection only while one of them shows
 * Needs you.
 */

/** A board's row while it has a source: its live line, with the collection's trouble dot while it needs you. */
const LiveBoardRow = React.memo(function LiveBoardRow(props: Readonly<{ board: WorkBoardV1; selected: boolean; onPress: () => void }>) {
    const summary = useBoardLiveSummary(props.board);
    const line = describeBoardSummaryLine(summary);
    return (
        <CollectionNavigationRow
            testID={`boards-column:board:${props.board.id}`}
            href={createBoardRoute(props.board.id)}
            title={props.board.name}
            subtitle={line.text}
            subtitleLeading={line.needYou > 0
                ? <View testID={`boards-column:board:${props.board.id}:need-you`} style={collectionListStyles.troubleDot} />
                : undefined}
            selected={props.selected}
            onPress={props.onPress}
        />
    );
});

/** Opens a Board from the collection; a collection that is the page itself stays behind it. */
function useOpenBoard(retainList: boolean): (boardId: string) => void {
    const router = useRouter();
    const push = retainList ? router.pushRetainingCurrent : router.push;
    return React.useCallback((boardId: string) => push(createBoardRoute(boardId) as never), [push]);
}

const BoardRow = React.memo(function BoardRow(props: Readonly<{
    summary: WorkBoardArtifactSummaryV1;
    board: WorkBoardV1 | null;
    selected: boolean;
    retainList: boolean;
}>) {
    const { board, summary } = props;
    const openBoard = useOpenBoard(props.retainList);
    const onPress = React.useCallback(() => openBoard(summary.id), [summary.id, openBoard]);
    const commands = useCurrentUiContextLocalCommands([{ key: 'open', title: summary.name, invoke: onPress }], { contextKey: summary.id, unbound: 'local' });
    const open = React.useCallback(() => { void commands.invoke('open'); }, [commands.invoke]);
    if (board && hasWorkBoardContent(board)) return <LiveBoardRow board={board} selected={props.selected} onPress={open} />;
    return (
        <CollectionNavigationRow
            testID={`boards-column:board:${summary.id}`}
            href={createBoardRoute(summary.id)}
            title={summary.name}
            // Unread, the row says what its saved layout holds; read and empty, that it is hand-picked and empty.
            subtitle={board ? `${t('boards.meta.handPicked')} · ${t('boards.meta.empty')}` : describeBoardSummaryCounts(summary.counts, summary.source.sections)}
            selected={props.selected}
            onPress={open}
        />
    );
});

/** Creates a board and opens it. */
export function useCreateBoard(): () => void {
    const router = useRouter();
    const dispatch = useDispatchWorkBoardIntent();
    return React.useCallback(() => {
        const id = randomUUID();
        void dispatch({ kind: 'create', board: { id, name: t('boards.defaultName') } });
        router.push(createBoardRoute(id) as never);
    }, [dispatch, router]);
}

/**
 * Boards with no board yet: the invitation to make one. Said once, wherever the destination's first screen is:
 * the page beside the column, or the column itself when it is the page (a phone).
 */
export function BoardsEmptyState(props: Readonly<{ testID: string }>) {
    const createBoard = useCreateBoard();
    return (
        <EmptyState
            testID={props.testID}
            layout="page"
            scene="emptyBoard"
            title={t('boards.index.title')}
            subtitle={t('boards.index.body')}
            primaryAction={{ label: t('boards.newBoard'), onPress: createBoard, testID: `${props.testID}:new`, shortcutCommandId: 'session.new' }}
        />
    );
}

// On the phone main screen each board is a page row led by the Boards mark (owner 11-11).
const BOARDS_PHONE_PAGE = Object.freeze({ backTestID: 'boards-column:back', rowMark: 'squares-four' as const });

export const BoardsColumn = React.memo(function BoardsColumn(props: Readonly<{
    /** `page`: the column is the destination's first screen (a phone, or a collapsed column). */
    surface?: 'plane' | 'page';
}>) {
    const pathname = usePathname();
    const bodies = useWorkBoards().boards;
    const bodiesById = React.useMemo(() => new Map(bodies.map((board) => [board.id, board] as const)), [bodies]);
    const boards = useWorkBoardSummaries();
    const [query, setQuery] = React.useState('');
    const needle = query.trim().toLowerCase();
    const matchingBoards = React.useMemo(
        () => (needle ? boards.filter((board) => board.name.toLowerCase().includes(needle)) : boards),
        [boards, needle],
    );
    const createBoard = useCreateBoard();
    // Beside a page, /boards shows the first board, so its row is selected; as the page itself (a phone main
    // screen) nothing is open yet, and a filtered view is no saved board, so nothing is selected.
    const filtered = useDestinationGlobalParamsSelector(isFilteredBoardRoute);
    const openId = readOpenBoardId(pathname) ?? (pathname === BOARDS_ROUTE && props.surface !== 'page' && !filtered ? boards[0]?.id ?? null : null);
    // A refused save for a board that is not open (a delete the person was sent back from) is said here;
    // the open board says its own.
    const failure = resolveCollectionSaveFailure(useWorkBoardSaveState(), openId);
    const openBoard = useOpenBoard(props.surface === 'page');
    const failedBoardId = failure ? workBoardIntentBoardId(failure.intent) : null;
    const failedBoardName = failure?.intent.kind === 'create' ? failure.intent.board.name : boards.find((board) => board.id === failedBoardId)?.name;
    const create = React.useMemo(() => ({ label: t('boards.newBoard'), testID: 'boards-column:new', onPress: createBoard }), [createBoard]);
    const search = React.useMemo(
        () => ({ value: query, onChangeText: setQuery, placeholder: t('common.search'), testID: 'boards-column:search', collapsible: true as const }),
        [query],
    );
    const empty = useWorkBoardReadState().status === 'ready' && boards.length === 0;
    return (
        <View testID="boards-column" style={styles.column}>
            {failure ? (
                <View style={styles.failure}>
                    <BoardSaveFailureLine testID="boards-column:save-failed" failure={failure} openBoard={failedBoardId ? {
                        label: failedBoardName ? t('session.detailsPanel.openTabA11y', { title: failedBoardName }) : t('common.open'),
                        onPress: () => openBoard(failedBoardId),
                    } : undefined} />
                </View>
            ) : null}
            <CollectionList
                testID="boards-column:list"
                surface={props.surface ?? 'plane'}
                phonePage={props.surface === 'page' ? BOARDS_PHONE_PAGE : null}
                title={t('boards.title')}
                create={create}
                search={search}
            >
                <BoardReadState place="column" size="line" retained={boards.length > 0} />
                {/* The board rows share Inbox membership without mounting its detail rows. */}
                <BoardsInboxBoundary boards={matchingBoards}>
                    {matchingBoards.length > 0 ? <CollectionRows>
                        {matchingBoards.map((summary) => <BoardRow key={summary.id} summary={summary}
                            board={bodiesById.get(summary.id) ?? null} selected={openId === summary.id}
                            retainList={props.surface === 'page'} />)}
                    </CollectionRows> : null}
                </BoardsInboxBoundary>
                {/* Beside the page, the page says it (BoardsIndex); as the page itself, the column does. */}
                {empty && props.surface === 'page' ? <BoardsEmptyState testID="boards-column:empty" /> : null}
            </CollectionList>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    column: {
        flex: 1,
        minHeight: 0,
    },
    failure: {
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s8,
    },
}));
