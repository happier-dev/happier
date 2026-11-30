import { expect, it } from 'vitest';
import { resolveSelectionBarActions, selectionBarPlacementItems } from './selectionBarPlacement';

it('describes the rendered menu placement and carries the verb glyph and shortcut', () => {
    const glyph = 'copy-glyph';
    const items = selectionBarPlacementItems([
        { id: 'copy', label: 'Copy', renderIcon: () => glyph, shortcutCommandId: 'copy', onPress() {} },
        { id: 'save', label: 'Save', renderIcon: () => null, onPress() {} },
    ], { overflowIds: ['copy'], inMenuLabel: 'In ⋯', shortcutLabels: { copy: 'Ctrl+C' }, iconColor: 'ink', iconSize: 20 });
    expect(items[0].glyph).toBe(glyph);
    expect(items[0].placementNote).toBe('In ⋯ · Ctrl+C');
    expect(items[1].placementNote).toBeUndefined();
    expect(items[0].defaultPlacement).toBe('pinned');
});

it('keeps surface defaults, honors order and overflow, and refuses hidden verbs', () => {
    const actions = [{ id: 'copy', label: 'Copy', renderIcon: () => null, onPress() {} },
        { id: 'export', label: 'Export', renderIcon: () => null, placement: 'menu' as const, onPress() {} }];
    expect(resolveSelectionBarActions(actions).map(a => [a.id, a.placement])).toEqual([['copy', 'inline'], ['export', 'menu']]);
    expect(resolveSelectionBarActions(actions, { orderedIds: ['export', 'copy'], placements: { export: 'pinned', copy: 'overflow' } })
        .map(a => [a.id, a.placement])).toEqual([['export', 'inline'], ['copy', 'menu']]);
    expect(resolveSelectionBarActions(actions, { orderedIds: [], placements: { copy: 'hidden', export: 'hidden' } })
        .map(a => [a.id, a.placement])).toEqual([['copy', 'inline'], ['export', 'menu']]);
});
