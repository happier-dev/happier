import { expect, it } from 'vitest';
import { resolveSelectionBarActions } from './selectionBarPlacement';

it('keeps surface defaults, honors order and overflow, and refuses hidden verbs', () => {
    const actions = [{ id: 'copy', label: 'Copy', renderIcon: () => null, onPress() {} },
        { id: 'export', label: 'Export', renderIcon: () => null, placement: 'menu' as const, onPress() {} }];
    expect(resolveSelectionBarActions(actions).map(a => [a.id, a.placement])).toEqual([['copy', 'inline'], ['export', 'menu']]);
    expect(resolveSelectionBarActions(actions, { orderedIds: ['export', 'copy'], placements: { export: 'pinned', copy: 'overflow' } })
        .map(a => [a.id, a.placement])).toEqual([['export', 'inline'], ['copy', 'menu']]);
    expect(resolveSelectionBarActions(actions, { orderedIds: [], placements: { copy: 'hidden', export: 'hidden' } })
        .map(a => [a.id, a.placement])).toEqual([['copy', 'inline'], ['export', 'menu']]);
});
