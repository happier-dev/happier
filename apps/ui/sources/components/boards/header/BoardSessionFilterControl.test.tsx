import * as React from 'react';
import { expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { CollectionFilterMenu } from '@happier-dev/plugin-ui/components';
import { applyWorkBoardIntentV1, createWorkBoardV1, type WorkBoardIntentV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { renderScreen } from '@/dev/testkit';
import { buildSessionListFilterQueryHomes } from '@/components/sessions/shell/search/sessionListViewFilters';
import { fromStoredSessionListFilter } from '@/components/sessions/shell/search/storedSessionListFilter';

import { BoardSessionFilterControl } from './BoardSessionFilterControl';

it('keeps new Homes in a Board after editing Started by or resetting its filter', async () => {
    const defaultFilter = normalizeSessionListFilterV1();
    let board = createWorkBoardV1({ id: 'board', name: 'Board' });
    const dispatch = (intent: WorkBoardIntentV1) => {
        const saved = applyWorkBoardIntentV1({ v: 1, boards: [board] }, intent);
        if (saved.status !== 'applied') throw new Error('Expected the Board filter to save');
        board = saved.boards.boards[0]!;
    };
    const control = (mountedServerIds: readonly string[]) => <BoardSessionFilterControl board={board}
        filter={board.source.filter ?? defaultFilter}
        homes={{ activeServerId: 'home-a', mountedServerIds, isHomeMounted: id => mountedServerIds.includes(id) }}
        dispatch={dispatch} />;
    const screen = await renderScreen(control(['home-a']));
    const mountedHomeServerIds = ['home-a', 'home-b'];
    const queriedHomes = () => buildSessionListFilterQueryHomes(
        fromStoredSessionListFilter(board.source.filter!, mountedHomeServerIds),
        { storage: 'active', includeInactive: false, mountedHomeServerIds },
    ).map(({ serverId }) => serverId);
    const menu = (): React.ComponentProps<typeof CollectionFilterMenu>['filter'] => screen.findAllByType(CollectionFilterMenu)
        .find(node => node.props.testID === 'board-session-filter-open')!.props.filter;
    try {
        await act(async () => menu().onChange({ type: 'add', condition: { fieldId: 'startedBy', operator: 'is', values: ['you'] } }));
        expect(board.source.filter?.startedBy).toEqual(['you']);
        expect(queriedHomes()).toEqual(mountedHomeServerIds);

        await screen.update(control(mountedHomeServerIds));
        const homes = menu().model.rows.find(row => row.fieldId === 'homeServerIds');
        const onlyHomeA = { fieldId: 'homeServerIds', operator: 'is' as const, values: ['home-a'] };
        await act(async () => menu().onChange(homes
            ? { type: 'change', rowId: homes.id, condition: onlyHomeA }
            : { type: 'add', condition: onlyHomeA }));
        expect(queriedHomes()).toEqual(['home-a']);

        await screen.update(control(['home-a']));
        await act(async () => menu().onChange({ type: 'clear' }));
        expect(queriedHomes()).toEqual(mountedHomeServerIds);
    } finally { await screen.unmount(); }
});
