import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createInitialHappierListMultiSelectionState,
  createHappierListMultiSelectionStore,
  reduceHappierListMultiSelection,
  resolveHappierListMultiSelectionKeyboardIntent,
  resolveHappierListMultiSelectionPointerAction,
  resolveHappierListMultiSelectionRange,
  resolveHappierPointerPlatform,
  type HappierListMultiSelectionState,
} from './multiSelection.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function selectedKeys(state: HappierListMultiSelectionState): string[] {
  return Array.from(state.selectedKeys).sort();
}

describe('reduceHappierListMultiSelection', () => {
  it('keeps selected-key subscribers quiet through search and publishes actual selection changes', () => {
    const keys = Array.from({ length: 200 }, (_, index) => `task:${index}`);
    const store = createHappierListMultiSelectionStore({ scopeKey: 'tasks', visibleOrderedKeys: keys });
    let previous = store.getSnapshot().selectedKeys;
    let selectionPublications = 0;
    store.subscribe(() => {
      const current = store.getSnapshot().selectedKeys;
      if (current !== previous) selectionPublications++;
      previous = current;
    });
    store.setVisibleRows({ visibleOrderedKeys: keys.slice(0, 1), eligibleKeys: keys });
    expect(store.getSnapshot().visibleOrderedKeys).toEqual([keys[0]]);
    expect(selectionPublications).toBe(0);
    store.toggle(keys[0]!);
    expect(selectionPublications).toBe(1);
    store.setVisibleRows({ visibleOrderedKeys: keys, eligibleKeys: keys });
    expect(selectionPublications).toBe(1);
    expect([...store.getSnapshot().selectedKeys]).toEqual([keys[0]]);
    store.setVisibleRows({ visibleOrderedKeys: keys.slice(1), eligibleKeys: keys.slice(1) });
    expect(selectionPublications).toBe(2);
    expect(store.getSnapshot().count).toBe(0);
  });

  it('ranges across occurrences and selects each entity once while focusing only the target copy', () => {
    const store = createHappierListMultiSelectionStore({
      scopeKey: 'mirrors',
      visibleOrderedKeys: ['attention:a', 'base:b', 'base:a', 'base:c'],
      entityKeysByOccurrenceKey: new Map([['attention:a', 'a'], ['base:b', 'b'], ['base:a', 'a'], ['base:c', 'c']]),
    });
    store.replaceWith('base:a');
    store.selectRange('base:c');
    expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'c']);
    expect(store.getSnapshot().anchorKey).toBe('base:a');
    expect(store.getSnapshot().focusedKey).toBe('base:c');
    expect(store.getRowSnapshot('attention:a')).toBe('1:1:0');
    expect(store.getRowSnapshot('base:a')).toBe('1:1:0');
    expect(store.getRowSnapshot('base:c')).toBe('1:1:1');
    store.selectRange('attention:a');
    expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
    store.toggle('base:a');
    expect([...store.getSnapshot().selectedKeys]).toEqual(['b']);
    expect(store.getRowSnapshot('attention:a')).toBe('1:0:0');
    expect(store.getRowSnapshot('base:a')).toBe('1:0:1');
    store.selectAllVisible();
    expect(store.getSnapshot().count).toBe(3);
  });

  it('preserves entity selection when a mirror disappears and keeps equivalent row publications silent', () => {
    const entities = new Map([['attention:a', 'a'], ['base:a', 'a'], ['base:b', 'b']]);
    const store = createHappierListMultiSelectionStore({
      scopeKey: 'mirrors', visibleOrderedKeys: ['attention:a', 'base:a', 'base:b'], entityKeysByOccurrenceKey: entities,
    });
    store.replaceWith('attention:a');
    const listener = vi.fn();
    store.subscribe(listener);
    store.updateScope({
      scopeKey: 'mirrors', visibleOrderedKeys: ['attention:a', 'base:a', 'base:b'], entityKeysByOccurrenceKey: new Map(entities),
    });
    expect(listener).not.toHaveBeenCalled();
    store.updateScope({
      scopeKey: 'mirrors', visibleOrderedKeys: ['base:a', 'base:b'],
      entityKeysByOccurrenceKey: new Map([['base:a', 'a'], ['base:b', 'b']]),
    });
    expect([...store.getSnapshot().selectedKeys]).toEqual(['a']);
    expect(store.getSnapshot().focusedKey).toBe('base:a');
    store.toggle('a');
    expect(store.getSnapshot().count).toBe(0);
  });

  it('extends from the surviving copy of the range anchor when the shortcut is hidden', () => {
    const visibleOrderedKeys = ['shortcut:b', 'base:a', 'base:x', 'base:b', 'base:c'];
    const entityKeysByOccurrenceKey = new Map([
      ['shortcut:b', 'b'], ['base:a', 'a'], ['base:x', 'x'], ['base:b', 'b'], ['base:c', 'c'],
    ]);
    const store = createHappierListMultiSelectionStore({ scopeKey: 'sessions', visibleOrderedKeys, entityKeysByOccurrenceKey });
    store.replaceWith('base:a');
    store.toggle('shortcut:b');
    const beforeCollapse = store.getSnapshot().selectedKeys;
    const visibleKeysAfterCollapse = visibleOrderedKeys.slice(1);
    store.updateScope({
      scopeKey: 'sessions',
      visibleOrderedKeys: visibleKeysAfterCollapse,
      entityKeysByOccurrenceKey: new Map(visibleKeysAfterCollapse.map((key) => [key, entityKeysByOccurrenceKey.get(key)!])),
    });
    expect(store.getSnapshot().selectedKeys).toBe(beforeCollapse);
    const focusAfterCollapse = store.getSnapshot().focusedKey;
    store.selectRange('base:c');
    expect([...store.getSnapshot().selectedKeys]).toEqual(['b', 'c']);
    expect(focusAfterCollapse).toBe('base:b');
  });

  it('preserves opaque selection keys exactly, including whitespace and empty strings', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: [' key ', 'key', ''],
    });

    state = reduceHappierListMultiSelection(state, { type: 'selectAllVisible' });

    expect(Array.from(state.selectedKeys)).toEqual([' key ', 'key', '']);
    expect(state.visibleOrderedKeys).toEqual([' key ', 'key', '']);
  });

  it('replaces selection and tracks the range anchor separately from current focus', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'b' });

    expect(state.isSelectionMode).toBe(true);
    expect(selectedKeys(state)).toEqual(['b']);
    expect(state.anchorKey).toBe('b');
    expect(state.focusedKey).toBe('b');
    expect(state.version).toBe(1);
  });

  it('extends a range from the anchor without losing the anchor', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c', 'd'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'b' });
    state = reduceHappierListMultiSelection(state, { type: 'selectRange', targetKey: 'd' });

    expect(selectedKeys(state)).toEqual(['b', 'c', 'd']);
    expect(state.anchorKey).toBe('b');
    expect(state.focusedKey).toBe('d');
    expect(state.version).toBe(2);
  });

  it('keeps a surviving selected range anchor when the toggled row is removed', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c', 'd'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'b' });
    state = reduceHappierListMultiSelection(state, { type: 'toggle', key: 'a' });
    state = reduceHappierListMultiSelection(state, { type: 'toggle', key: 'd' });
    state = reduceHappierListMultiSelection(state, { type: 'toggle', key: 'd' });

    expect(selectedKeys(state)).toEqual(['a', 'b']);
    expect(state.anchorKey).toBe('a');
    expect(state.focusedKey).toBe('d');

    state = reduceHappierListMultiSelection(state, { type: 'selectRange', targetKey: 'c' });
    expect(selectedKeys(state)).toEqual(['a', 'b', 'c']);
  });

  it('adds a disjoint range when requested', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c', 'd', 'e'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'a' });
    state = reduceHappierListMultiSelection(state, { type: 'toggle', key: 'e' });
    state = reduceHappierListMultiSelection(state, { type: 'selectRange', targetKey: 'd', add: true });

    expect(selectedKeys(state)).toEqual(['a', 'd', 'e']);
    expect(state.anchorKey).toBe('e');
    expect(state.focusedKey).toBe('d');
  });

  it('selects all visible eligible keys and ignores ineligible rows', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c'],
      eligibleKeys: ['a', 'c'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'selectAllVisible' });

    expect(selectedKeys(state)).toEqual(['a', 'c']);
    expect(state.anchorKey).toBe('a');
  });

  it('replaces selection from a result set and prunes ineligible keys', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c'],
      eligibleKeys: ['a', 'c'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'selectAllVisible' });
    state = reduceHappierListMultiSelection(state, { type: 'setSelectedKeys', keys: ['b', 'c'] });

    expect(state.isSelectionMode).toBe(true);
    expect(selectedKeys(state)).toEqual(['c']);
    expect(state.anchorKey).toBe('c');
    expect(state.focusedKey).toBe('c');
  });

  it('exits selection mode when result replacement has no remaining keys', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'selectAllVisible' });
    state = reduceHappierListMultiSelection(state, { type: 'setSelectedKeys', keys: [] });

    expect(state.isSelectionMode).toBe(false);
    expect(selectedKeys(state)).toEqual([]);
    expect(state.anchorKey).toBeNull();
    expect(state.focusedKey).toBeNull();
  });

  it('exits selection mode when toggling the final selected key off', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'a' });
    state = reduceHappierListMultiSelection(state, { type: 'toggle', key: 'a' });

    expect(state.isSelectionMode).toBe(false);
    expect(selectedKeys(state)).toEqual([]);
    expect(state.anchorKey).toBeNull();
    expect(state.focusedKey).toBeNull();
  });

  it('preserves selected keys hidden by collapsed groups when they remain eligible in scope', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b', 'c'],
      eligibleKeys: ['a', 'b', 'c'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'a' });
    state = reduceHappierListMultiSelection(state, { type: 'toggle', key: 'c' });
    state = reduceHappierListMultiSelection(state, {
      type: 'setVisibleOrder',
      visibleOrderedKeys: ['b'],
      eligibleKeys: ['a', 'b', 'c'],
    });

    expect(state.isSelectionMode).toBe(true);
    expect(selectedKeys(state)).toEqual(['a', 'c']);
    expect(state.anchorKey).toBe('c');
    expect(state.focusedKey).toBeNull();
  });

  it('exits selection mode when eligibility pruning removes every selected key', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b'],
      eligibleKeys: ['a', 'b'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'a' });
    state = reduceHappierListMultiSelection(state, {
      type: 'setVisibleOrder',
      visibleOrderedKeys: ['b'],
      eligibleKeys: ['b'],
    });

    expect(state.isSelectionMode).toBe(false);
    expect(selectedKeys(state)).toEqual([]);
    expect(state.anchorKey).toBeNull();
    expect(state.focusedKey).toBeNull();
  });

  it('keeps remaining selected keys from bulk results even when their rows are currently collapsed', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['b'],
      eligibleKeys: ['a', 'b', 'c'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'setSelectedKeys', keys: ['a', 'c'] });

    expect(state.isSelectionMode).toBe(true);
    expect(selectedKeys(state)).toEqual(['a', 'c']);
    expect(state.anchorKey).toBeNull();
    expect(state.focusedKey).toBeNull();
  });

  it('does not enter selection mode when select-all has no eligible visible keys', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a'],
      eligibleKeys: [],
    });

    state = reduceHappierListMultiSelection(state, { type: 'selectAllVisible' });

    expect(state.isSelectionMode).toBe(false);
    expect(selectedKeys(state)).toEqual([]);
    expect(state.anchorKey).toBeNull();
    expect(state.focusedKey).toBeNull();
  });

  it('clears selection when scope changes instead of relying on route changes', () => {
    let state = createInitialHappierListMultiSelectionState({
      scopeKey: 'scope-a',
      visibleOrderedKeys: ['a', 'b'],
    });

    state = reduceHappierListMultiSelection(state, { type: 'replace', key: 'a' });
    state = reduceHappierListMultiSelection(state, {
      type: 'resetScope',
      scopeKey: 'scope-b',
      visibleOrderedKeys: ['a', 'b'],
    });

    expect(state.scopeKey).toBe('scope-b');
    expect(state.isSelectionMode).toBe(false);
    expect(selectedKeys(state)).toEqual([]);
    expect(state.anchorKey).toBeNull();
  });
});

describe('resolveHappierListMultiSelectionRange', () => {
  const visibleKeys = ['a', 'b', 'c', 'd'];

  it('resolves forward and backward inclusive ranges over visible keys', () => {
    expect(resolveHappierListMultiSelectionRange({
      visibleOrderedKeys: visibleKeys,
      anchorKey: 'b',
      targetKey: 'd',
    })).toEqual(['b', 'c', 'd']);

    expect(resolveHappierListMultiSelectionRange({
      visibleOrderedKeys: visibleKeys,
      anchorKey: 'd',
      targetKey: 'b',
    })).toEqual(['b', 'c', 'd']);
  });

  it('falls back to the target when the anchor is missing', () => {
    expect(resolveHappierListMultiSelectionRange({
      visibleOrderedKeys: visibleKeys,
      anchorKey: 'missing',
      targetKey: 'c',
    })).toEqual(['c']);
  });

  it('filters ineligible keys from the resolved span', () => {
    expect(resolveHappierListMultiSelectionRange({
      visibleOrderedKeys: visibleKeys,
      anchorKey: 'a',
      targetKey: 'd',
      eligibleKeys: new Set(['a', 'c', 'd']),
    })).toEqual(['a', 'c', 'd']);
  });

  it('returns an empty range when the target is not visible or eligible', () => {
    expect(resolveHappierListMultiSelectionRange({
      visibleOrderedKeys: visibleKeys,
      anchorKey: 'a',
      targetKey: 'missing',
    })).toEqual([]);

    expect(resolveHappierListMultiSelectionRange({
      visibleOrderedKeys: visibleKeys,
      anchorKey: 'a',
      targetKey: 'b',
      eligibleKeys: new Set(['a']),
    })).toEqual([]);
  });
});

describe('resolveHappierListMultiSelectionPointerAction', () => {
  it('keeps a plain row press as navigation outside selection mode', () => {
    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: 'macos',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    })).toBe('open');
  });

  it('leaves platform command-click to navigation even with a live selection', () => {
    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: true,
      platform: 'macos',
      shiftKey: false,
      ctrlKey: false,
      metaKey: true,
    })).toBe('open');

    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: 'windows',
      shiftKey: true,
      ctrlKey: true,
      metaKey: false,
    })).toBe('open');
  });

  it('reads the command modifier from the platform rather than the key name', () => {
    // Control-click on macOS is the context-menu gesture, never a selection
    // toggle; on Windows it asks the navigation owner for a new tab.
    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: 'macos',
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
    })).toBe('open');

    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: 'windows',
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
    })).toBe('open');
  });

  it('selects ranges with shift and toggles plain row presses once already in selection mode', () => {
    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: 'windows',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
    })).toBe('selectRange');

    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: true,
      platform: 'windows',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    })).toBe('toggle');
  });
});

describe('resolveHappierListMultiSelectionKeyboardIntent', () => {
  const entries = [
    { disabled: false },
    { disabled: true },
    { disabled: false },
    { disabled: false },
  ] as const;

  function intent(input: Partial<Parameters<typeof resolveHappierListMultiSelectionKeyboardIntent>[0]>) {
    return resolveHappierListMultiSelectionKeyboardIntent({
      key: 'a',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      platform: 'macos',
      entries,
      currentIndex: 0,
      rtl: false,
      ...input,
    });
  }

  it('claims Space as the multi-selectable listbox choose key', () => {
    expect(intent({ key: ' ' })).toEqual({ kind: 'toggleFocused' });
    expect(intent({ key: 'Spacebar' })).toEqual({ kind: 'toggleFocused' });
  });

  it('toggles with x without claiming modified shortcuts', () => {
    expect(intent({ key: 'x' })).toEqual({ kind: 'toggleFocused' });
    expect(intent({ key: 'X', shiftKey: true })).toEqual({ kind: 'toggleFocused' });
    expect(intent({ key: 'x', metaKey: true })).toBeNull();
    expect(intent({ key: 'x', ctrlKey: true })).toBeNull();
  });

  it('extends a range over the DISABLED row rather than stopping at it', () => {
    // Only the collection owner can answer this: the row the key event reached
    // cannot see that index 1 is skipped and index 2 is the real next stop.
    expect(intent({ key: 'ArrowDown', shiftKey: true, currentIndex: 0 })).toEqual({
      kind: 'extendRange',
      toIndex: 2,
    });
  });

  it('mirrors horizontal extension under RTL', () => {
    expect(intent({ key: 'ArrowLeft', shiftKey: true, currentIndex: 0, rtl: true })).toEqual({
      kind: 'extendRange',
      toIndex: 2,
    });
    expect(intent({ key: 'ArrowRight', shiftKey: true, currentIndex: 2, rtl: true })).toEqual({
      kind: 'extendRange',
      toIndex: 0,
    });
  });

  it('extends to the first or last eligible row with Shift+Home/End', () => {
    expect(intent({ key: 'Home', shiftKey: true, currentIndex: 2 })).toEqual({ kind: 'extendRange', toIndex: 0 });
    expect(intent({ key: 'End', shiftKey: true, currentIndex: 2 })).toEqual({ kind: 'extendRange', toIndex: 3 });
    expect(intent({ key: 'End', shiftKey: true, currentIndex: -1 })).toBeNull();
  });

  it('stops at the collection edge instead of wrapping a range around it', () => {
    expect(intent({ key: 'ArrowUp', shiftKey: true, currentIndex: 0 })).toBeNull();
    expect(intent({ key: 'ArrowDown', shiftKey: true, currentIndex: 3 })).toBeNull();
  });

  it('resolves select-all and exit from the platform command modifier', () => {
    expect(intent({ key: 'a', metaKey: true, platform: 'macos' })).toEqual({ kind: 'selectAllVisible' });
    expect(intent({ key: 'a', ctrlKey: true, platform: 'macos' })).toBeNull();
    expect(intent({ key: 'A', ctrlKey: true, platform: 'windows' })).toEqual({ kind: 'selectAllVisible' });
    expect(intent({ key: 'Escape' })).toEqual({ kind: 'exit' });
  });

  it('leaves unmodified navigation keys to the collection roving owner', () => {
    expect(intent({ key: 'ArrowDown' })).toBeNull();
    expect(intent({ key: 'Home' })).toBeNull();
    expect(intent({ key: 'Enter' })).toBeNull();
  });
});

describe('resolveHappierPointerPlatform', () => {
  it('resolves a browser on Apple hardware to the Command modifier rule', () => {
    // `Platform.OS` collapses every desktop browser to `web`. Resolving that to
    // a Control-modifier platform is not a neutral default on a Mac: Control+
    // click IS the context-menu gesture there, so multi-selection would be
    // unreachable in Safari and Chrome on macOS.
    vi.stubGlobal('navigator', { platform: 'MacIntel' });

    expect(resolveHappierPointerPlatform('web')).toBe('macos');
    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: resolveHappierPointerPlatform('web'),
      shiftKey: false,
      ctrlKey: false,
      metaKey: true,
    })).toBe('open');
  });

  it('keeps a non-Apple browser on the Control modifier rule', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });

    expect(resolveHappierPointerPlatform('web')).toBe('windows');
    expect(resolveHappierListMultiSelectionPointerAction({
      isSelectionMode: false,
      platform: resolveHappierPointerPlatform('web'),
      shiftKey: false,
      ctrlKey: true,
      metaKey: false,
    })).toBe('open');
  });

  it('passes a mounted native platform through and falls back for an unknown one', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });

    expect(resolveHappierPointerPlatform('ios')).toBe('ios');
    expect(resolveHappierPointerPlatform('android')).toBe('android');
    expect(resolveHappierPointerPlatform('macos')).toBe('macos');
    expect(resolveHappierPointerPlatform('windows')).toBe('windows');
    expect(resolveHappierPointerPlatform('linux')).toBe('linux');
    expect(resolveHappierPointerPlatform('vision')).toBe('web');
  });

  it('treats a runtime without a browser navigator as non-Apple rather than failing', () => {
    vi.stubGlobal('navigator', undefined);

    expect(resolveHappierPointerPlatform('web')).toBe('windows');
  });
});
