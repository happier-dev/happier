import { expect, it, onTestFinished } from 'vitest';
import { clearTempData } from '@/utils/sessions/tempDataStore';
import { listSessionSelectionBarDescriptors } from './bulkSessionComposerEntry';
import { takeBulkSessionComposerSeed } from './bulkSessionComposerHandoff';
import { SESSION_BULK_ACTION_IDS } from '@/components/sessions/actions/sessionBulkActionTypes';
import { resolveSelectionBarActions } from '@/components/ui/selection/selectionBarPlacement';
import { resolveHappierSelectionActionBarLayout } from '@happier-dev/plugin-ui/presentation';

it('keeps the same inline verbs when a second selection adds Mark as unread, while allowing it to be pinned', () => {
    const first = { key: 'first', sessionId: 'first', active: true, canStop: true, canArchive: true, readState: 'unread' as const };
    const second = { ...first, key: 'second', sessionId: 'second', readState: 'read' as const };
    const entriesFor = (targets: (typeof first | typeof second)[]) => listSessionSelectionBarDescriptors({
        targets, tagsEnabled: true, moveEnabled: true, composeTitle: 'Compose',
        seed: { targets: targets.map(target => ({ serverId: 'home', sessionId: target.sessionId })) }, onNavigate() {},
    }).map(entry => ({ ...entry, label: entry.title, renderIcon: () => null, onPress() {} }));
    const one = entriesFor([first]);
    const two = entriesFor([first, second]);
    const inlineIds = (actions: typeof one) => {
        const resolved = [...resolveSelectionBarActions(actions), {
            id: 'customize-bar', label: 'Customize bar', renderIcon: () => null, placement: 'menu' as const, onPress() {},
        }];
        const inlineCount = resolved.filter(action => action.placement !== 'menu').length;
        // Synthetic measurements: a 100px count/dismiss frame and 44px glyph slots, including ⋯.
        return resolveHappierSelectionActionBarLayout({
            actions: resolved, containerWidth: 390, labeledWidth: 1000,
            glyphWidth: 100 + (inlineCount + 1) * 44, glyphSlotWidth: 44, canHideLabels: true,
        }).inline.map(action => action.id);
    };
    expect(inlineIds(one)).toContain(SESSION_BULK_ACTION_IDS.pin);
    expect(inlineIds(two)).toEqual(inlineIds(one));
    expect(resolveSelectionBarActions(two).filter(action => action.placement === 'menu').map(action => action.id))
        .toEqual([SESSION_BULK_ACTION_IDS.markRead, SESSION_BULK_ACTION_IDS.markUnread]);
    expect(resolveSelectionBarActions(two, { orderedIds: [], placements: { [SESSION_BULK_ACTION_IDS.markUnread]: 'pinned' } })
        .find(action => action.id === SESSION_BULK_ACTION_IDS.markUnread)?.placement).toBe('inline');
});

it('places Compose beside existing mutations and navigates through a temp handoff', () => {
    onTestFinished(clearTempData);
    const navigations: string[] = [];
    const targets = [{ key: 'home:session', serverId: 'home', sessionId: 'session', active: true, canStop: true }];
    const seed = { targets: [{ serverId: 'home', sessionId: 'session' }] };
    const entries = listSessionSelectionBarDescriptors({ targets, tagsEnabled: false, moveEnabled: false,
        composeTitle: 'Compose', seed, onNavigate: dataId => navigations.push(dataId) });
    expect(entries[0]).toMatchObject({ kind: 'navigation', id: 'compose' });
    expect(entries).toContainEqual(expect.objectContaining({ id: 'ui.session.stop' }));
    const navigation = entries.find(entry => 'kind' in entry && entry.kind === 'navigation');
    if (navigation && 'kind' in navigation) navigation.onPress();
    expect(navigations).toHaveLength(1);
    expect(takeBulkSessionComposerSeed(navigations[0]!)).toEqual(seed);
});
