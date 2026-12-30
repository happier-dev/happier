import { resolveHappierRovingSelection, type HappierRovingEntry } from './semantics.js';

/**
 * The ONE keyed multi-selection rule for a Happier collection.
 *
 * It is the state machine the sessions list has owned since multi-select
 * shipped, lifted here so the public `List` can offer it as an opt-in
 * capability and every list — app or plugin — reaches the same answer. There is
 * no second reducer: `apps/ui`'s sessions selection module is an adapter over
 * this owner, and a plugin list opts in through `List`'s `selection.multiple`.
 *
 * Three facts are deliberately separate and none derives from another:
 *
 * - `selectedKeys` is what a bulk action acts on;
 * - `anchorKey` is where a range extension measures from;
 * - `focusedKey` is where the reader is.
 *
 * Lists with mirrored rows provide `entityKeysByOccurrenceKey`: visible order,
 * anchor and focus address occurrences, while selected/eligible keys address
 * entities. Without that projection each row key is its own entity key.
 *
 * Only the collection owner may drive `setVisibleOrder`/`resetScope`, because
 * only it can see the rows a virtualizer has not mounted. `eligibleKeys` is the
 * larger set a selection may SURVIVE in while `visibleOrderedKeys` is the
 * smaller set navigation and range extension address, so narrowing a search
 * query does not silently drop rows the reader already chose.
 */
export type HappierListMultiSelectionKey = string;

export type HappierListMultiSelectionState = Readonly<{
  isSelectionMode: boolean;
  selectedKeys: ReadonlySet<HappierListMultiSelectionKey>;
  anchorKey: HappierListMultiSelectionKey | null;
  focusedKey: HappierListMultiSelectionKey | null;
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[];
  /** Optional rendered-copy identity; selection membership remains entity-keyed. */
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>;
  eligibleKeys: ReadonlySet<HappierListMultiSelectionKey>;
  scopeKey: string;
  version: number;
}>;

/** The state above plus the one derived fact every consumer reads. */
export type HappierListMultiSelectionSnapshot = HappierListMultiSelectionState & Readonly<{
  count: number;
}>;

export type CreateHappierListMultiSelectionStateInput = Readonly<{
  scopeKey: string;
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[];
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>;
  eligibleKeys?: readonly HappierListMultiSelectionKey[] | ReadonlySet<HappierListMultiSelectionKey> | null;
}>;

export type HappierListMultiSelectionAction =
  | Readonly<{ type: 'enter'; key?: HappierListMultiSelectionKey | null }>
  | Readonly<{ type: 'exit' }>
  | Readonly<{ type: 'clear' }>
  | Readonly<{ type: 'replace'; key: HappierListMultiSelectionKey }>
  | Readonly<{ type: 'toggle'; key: HappierListMultiSelectionKey }>
  | Readonly<{ type: 'selectRange'; targetKey: HappierListMultiSelectionKey; add?: boolean }>
  | Readonly<{ type: 'selectAllVisible' }>
  | Readonly<{ type: 'setSelectedKeys'; keys: readonly HappierListMultiSelectionKey[] }>
  | Readonly<{ type: 'setFocusedKey'; key: HappierListMultiSelectionKey | null }>
  | Readonly<{
      type: 'setVisibleOrder';
      visibleOrderedKeys: readonly HappierListMultiSelectionKey[];
      entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>;
      eligibleKeys?: readonly HappierListMultiSelectionKey[] | ReadonlySet<HappierListMultiSelectionKey> | null;
    }>
  | Readonly<{
      type: 'resetScope';
      scopeKey: string;
      visibleOrderedKeys: readonly HappierListMultiSelectionKey[];
      entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>;
      eligibleKeys?: readonly HappierListMultiSelectionKey[] | ReadonlySet<HappierListMultiSelectionKey> | null;
    }>;

function readKeys(
  keys: readonly HappierListMultiSelectionKey[] | ReadonlySet<HappierListMultiSelectionKey> | null | undefined,
): HappierListMultiSelectionKey[] {
  return Array.from(keys ?? []);
}

function createEligibleKeys(
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[],
  eligibleKeys: readonly HappierListMultiSelectionKey[] | ReadonlySet<HappierListMultiSelectionKey> | null | undefined,
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>,
): ReadonlySet<HappierListMultiSelectionKey> {
  if (!eligibleKeys) return new Set(visibleOrderedKeys.map((key) => readEntityKey(key, entityKeysByOccurrenceKey)));
  return new Set(readKeys(eligibleKeys));
}

function readEntityKey(
  key: HappierListMultiSelectionKey,
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>,
): HappierListMultiSelectionKey {
  return entityKeysByOccurrenceKey?.get(key) ?? key;
}

function resolveOccurrenceKey(state: HappierListMultiSelectionState, key: HappierListMultiSelectionKey): HappierListMultiSelectionKey {
  if (!state.entityKeysByOccurrenceKey || state.entityKeysByOccurrenceKey.has(key)) return key;
  return state.visibleOrderedKeys.find((candidate) => readEntityKey(candidate, state.entityKeysByOccurrenceKey) === key) ?? key;
}

function setsEqual(
  left: ReadonlySet<HappierListMultiSelectionKey>,
  right: ReadonlySet<HappierListMultiSelectionKey>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

const eligibleDerivedFromVisible = new WeakMap<HappierListMultiSelectionState, boolean>();

function markEligibleDerivedFromVisible(
  state: HappierListMultiSelectionState,
  derived: boolean,
): HappierListMultiSelectionState {
  if (derived) eligibleDerivedFromVisible.set(state, true);
  return state;
}

function arraysEqual(
  left: readonly HappierListMultiSelectionKey[],
  right: readonly HappierListMultiSelectionKey[],
): boolean {
  if (left === right) return true;
  const len = left.length;
  if (len !== right.length) return false;
  for (let i = 0; i < len; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function entityMappingsEqualForVisible(
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[],
  left?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>,
  right?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>,
): boolean {
  if (left === right) return true;
  for (let i = 0; i < visibleOrderedKeys.length; i += 1) {
    const key = visibleOrderedKeys[i]!;
    if (readEntityKey(key, left) !== readEntityKey(key, right)) return false;
  }
  return true;
}

function canShortCircuitSetVisibleOrder(
  state: HappierListMultiSelectionState,
  action: Extract<HappierListMultiSelectionAction, { type: 'setVisibleOrder' }>,
): boolean {
  if (!arraysEqual(state.visibleOrderedKeys, action.visibleOrderedKeys)) return false;
  if (!entityMappingsEqualForVisible(action.visibleOrderedKeys, state.entityKeysByOccurrenceKey, action.entityKeysByOccurrenceKey)) {
    return false;
  }
  if (!action.eligibleKeys) {
    if (eligibleDerivedFromVisible.get(state) !== true) return false;
  } else if (action.eligibleKeys instanceof Set) {
    if (!setsEqual(state.eligibleKeys, action.eligibleKeys)) return false;
  } else {
    return false;
  }
  for (const key of state.selectedKeys) {
    if (!state.eligibleKeys.has(key)) return false;
  }
  const entityMap = action.entityKeysByOccurrenceKey;
  if (state.selectedKeys.size > 0) {
    if (!state.isSelectionMode) return false;
    if (state.anchorKey === null || !state.selectedKeys.has(readEntityKey(state.anchorKey, entityMap))) {
      const firstSelected = firstSelectedVisibleKey(state.selectedKeys, state.visibleOrderedKeys, entityMap);
      if (state.anchorKey !== firstSelected) return false;
    }
    if (state.focusedKey === null
      || !state.eligibleKeys.has(readEntityKey(state.focusedKey, entityMap))
      || !state.visibleOrderedKeys.includes(state.focusedKey)) {
      const firstSelected = firstSelectedVisibleKey(state.selectedKeys, state.visibleOrderedKeys, entityMap);
      if (state.focusedKey !== firstSelected) return false;
    }
  } else {
    if (state.anchorKey !== null) return false;
    if (state.focusedKey !== null
      && (!state.eligibleKeys.has(readEntityKey(state.focusedKey, entityMap))
        || !state.visibleOrderedKeys.includes(state.focusedKey))) {
      return false;
    }
  }
  return true;
}

function isEligible(
  state: HappierListMultiSelectionState,
  key: HappierListMultiSelectionKey | null,
): key is HappierListMultiSelectionKey {
  return typeof key === 'string' && state.eligibleKeys.has(readEntityKey(key, state.entityKeysByOccurrenceKey));
}

function firstSelectedVisibleKey(
  selectedKeys: ReadonlySet<HappierListMultiSelectionKey>,
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[],
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>,
): HappierListMultiSelectionKey | null {
  for (const key of visibleOrderedKeys) {
    if (selectedKeys.has(readEntityKey(key, entityKeysByOccurrenceKey))) return key;
  }
  return null;
}

function pruneState(
  state: HappierListMultiSelectionState,
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[],
  eligibleKeys: ReadonlySet<HappierListMultiSelectionKey>,
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>,
): Pick<HappierListMultiSelectionState, 'selectedKeys' | 'anchorKey' | 'focusedKey'> {
  const selectedKeys = new Set<HappierListMultiSelectionKey>();
  for (const key of state.selectedKeys) {
    if (eligibleKeys.has(key)) selectedKeys.add(key);
  }
  const restoreOccurrence = (key: HappierListMultiSelectionKey | null) => {
    if (key === null) return null;
    const entityKey = state.entityKeysByOccurrenceKey?.get(key);
    if (entityKey === undefined
      || (readEntityKey(key, entityKeysByOccurrenceKey) === entityKey && visibleOrderedKeys.includes(key))) return key;
    return visibleOrderedKeys.find((candidate) => readEntityKey(candidate, entityKeysByOccurrenceKey) === entityKey) ?? key;
  };
  const anchor = restoreOccurrence(state.anchorKey);
  const focus = state.focusedKey === state.anchorKey ? anchor : restoreOccurrence(state.focusedKey);
  const anchorKey = anchor !== null && selectedKeys.has(readEntityKey(anchor, entityKeysByOccurrenceKey))
    ? anchor
    : firstSelectedVisibleKey(selectedKeys, visibleOrderedKeys, entityKeysByOccurrenceKey);
  const focusedKey = focus !== null
    && eligibleKeys.has(readEntityKey(focus, entityKeysByOccurrenceKey))
    && visibleOrderedKeys.includes(focus)
    ? focus
    : firstSelectedVisibleKey(selectedKeys, visibleOrderedKeys, entityKeysByOccurrenceKey);
  return { selectedKeys, anchorKey, focusedKey };
}

function commit(
  state: HappierListMultiSelectionState,
  next: Omit<HappierListMultiSelectionState, 'version'>,
  derivedEligible?: boolean,
): HappierListMultiSelectionState {
  // Visible order and focus can change without changing what bulk actions act
  // on. Preserve that independently subscribed fact across those publications.
  const selectedKeys = setsEqual(state.selectedKeys, next.selectedKeys) ? state.selectedKeys : next.selectedKeys;
  const same = state.isSelectionMode === next.isSelectionMode
    && state.scopeKey === next.scopeKey
    && state.anchorKey === next.anchorKey
    && state.focusedKey === next.focusedKey
    && arraysEqual(state.visibleOrderedKeys, next.visibleOrderedKeys)
    && entityMappingsEqualForVisible(next.visibleOrderedKeys, state.entityKeysByOccurrenceKey, next.entityKeysByOccurrenceKey)
    && setsEqual(state.eligibleKeys, next.eligibleKeys)
    && state.selectedKeys === selectedKeys;
  if (same) return state;
  const committed: HappierListMultiSelectionState = {
    ...next,
    selectedKeys,
    version: state.version + 1,
  };
  const nextDerived = derivedEligible !== undefined
    ? derivedEligible
    : (eligibleDerivedFromVisible.get(state) === true
      && state.visibleOrderedKeys === next.visibleOrderedKeys
      && state.eligibleKeys === next.eligibleKeys
      && state.entityKeysByOccurrenceKey === next.entityKeysByOccurrenceKey);
  return markEligibleDerivedFromVisible(committed, nextDerived);
}

export function createInitialHappierListMultiSelectionState(
  input: CreateHappierListMultiSelectionStateInput,
): HappierListMultiSelectionState {
  const visibleOrderedKeys = readKeys(input.visibleOrderedKeys);
  return markEligibleDerivedFromVisible({
    isSelectionMode: false,
    selectedKeys: new Set(),
    anchorKey: null,
    focusedKey: null,
    visibleOrderedKeys,
    entityKeysByOccurrenceKey: input.entityKeysByOccurrenceKey,
    eligibleKeys: createEligibleKeys(visibleOrderedKeys, input.eligibleKeys, input.entityKeysByOccurrenceKey),
    scopeKey: input.scopeKey,
    version: 0,
  }, !input.eligibleKeys);
}

export function reduceHappierListMultiSelection(
  state: HappierListMultiSelectionState,
  action: HappierListMultiSelectionAction,
): HappierListMultiSelectionState {
  switch (action.type) {
    case 'enter': {
      const key = action.key == null ? null : resolveOccurrenceKey(state, action.key);
      const selectedKeys = isEligible(state, key)
        ? new Set<HappierListMultiSelectionKey>([readEntityKey(key, state.entityKeysByOccurrenceKey)])
        : new Set<HappierListMultiSelectionKey>();
      const anchorKey = selectedKeys.size > 0 ? key : null;
      return commit(state, {
        ...state,
        isSelectionMode: true,
        selectedKeys,
        anchorKey,
        focusedKey: anchorKey,
      });
    }
    case 'exit':
    case 'clear':
      return commit(state, {
        ...state,
        isSelectionMode: false,
        selectedKeys: new Set(),
        anchorKey: null,
        focusedKey: null,
      });
    case 'replace': {
      if (!isEligible(state, action.key)) return state;
      const occurrenceKey = resolveOccurrenceKey(state, action.key);
      return commit(state, {
        ...state,
        isSelectionMode: true,
        selectedKeys: new Set([readEntityKey(occurrenceKey, state.entityKeysByOccurrenceKey)]),
        anchorKey: occurrenceKey,
        focusedKey: occurrenceKey,
      });
    }
    case 'toggle': {
      if (!isEligible(state, action.key)) return state;
      const occurrenceKey = resolveOccurrenceKey(state, action.key);
      const entityKey = readEntityKey(occurrenceKey, state.entityKeysByOccurrenceKey);
      const selectedKeys = new Set(state.selectedKeys);
      const removed = selectedKeys.delete(entityKey);
      if (!removed) selectedKeys.add(entityKey);
      const nextAnchorKey = selectedKeys.size === 0
        ? null
        : removed
          ? firstSelectedVisibleKey(selectedKeys, state.visibleOrderedKeys, state.entityKeysByOccurrenceKey)
          : occurrenceKey;
      return commit(state, {
        ...state,
        isSelectionMode: selectedKeys.size > 0,
        selectedKeys,
        anchorKey: nextAnchorKey,
        // The row the reader toggled remains the current cursor even when it is
        // no longer selected. Anchor and focus are deliberately separate facts.
        focusedKey: selectedKeys.size > 0 ? occurrenceKey : null,
      });
    }
    case 'selectRange': {
      const targetKey = resolveOccurrenceKey(state, action.targetKey);
      const anchorKey = state.anchorKey
        && isEligible(state, state.anchorKey)
        && state.visibleOrderedKeys.includes(state.anchorKey)
        ? state.anchorKey
        : null;
      const range = resolveHappierListMultiSelectionRange({
        visibleOrderedKeys: state.visibleOrderedKeys,
        anchorKey,
        targetKey,
        eligibleKeys: state.eligibleKeys,
        entityKeysByOccurrenceKey: state.entityKeysByOccurrenceKey,
      });
      if (range.length === 0) return state;
      const selectedKeys = action.add === true
        ? new Set(state.selectedKeys)
        : new Set<HappierListMultiSelectionKey>();
      for (const key of range) selectedKeys.add(key);
      return commit(state, {
        ...state,
        isSelectionMode: true,
        selectedKeys,
        anchorKey: anchorKey ?? targetKey,
        focusedKey: targetKey,
      });
    }
    case 'selectAllVisible': {
      const selectedKeys = new Set<HappierListMultiSelectionKey>();
      for (const key of state.visibleOrderedKeys) {
        const entityKey = readEntityKey(key, state.entityKeysByOccurrenceKey);
        if (state.eligibleKeys.has(entityKey)) selectedKeys.add(entityKey);
      }
      const firstKey = firstSelectedVisibleKey(selectedKeys, state.visibleOrderedKeys, state.entityKeysByOccurrenceKey);
      return commit(state, {
        ...state,
        isSelectionMode: selectedKeys.size > 0,
        selectedKeys,
        anchorKey: firstKey,
        focusedKey: firstKey,
      });
    }
    case 'setSelectedKeys': {
      const requested = new Set(readKeys(action.keys));
      const selectedKeys = new Set<HappierListMultiSelectionKey>();
      for (const key of requested) {
        if (state.eligibleKeys.has(key)) selectedKeys.add(key);
      }
      const firstKey = firstSelectedVisibleKey(selectedKeys, state.visibleOrderedKeys, state.entityKeysByOccurrenceKey);
      return commit(state, {
        ...state,
        isSelectionMode: selectedKeys.size > 0,
        selectedKeys,
        anchorKey: firstKey,
        focusedKey: firstKey,
      });
    }
    case 'setFocusedKey': {
      const focusedKey = isEligible(state, action.key) ? resolveOccurrenceKey(state, action.key) : null;
      return commit(state, {
        ...state,
        focusedKey,
      });
    }
    case 'setVisibleOrder': {
      if (canShortCircuitSetVisibleOrder(state, action)) {
        return state;
      }
      const visibleOrderedKeys = readKeys(action.visibleOrderedKeys);
      const eligibleKeys = createEligibleKeys(visibleOrderedKeys, action.eligibleKeys, action.entityKeysByOccurrenceKey);
      const pruned = pruneState(state, visibleOrderedKeys, eligibleKeys, action.entityKeysByOccurrenceKey);
      return commit(state, {
        ...state,
        // An explicitly entered, still-empty selection survives inventory refreshes.
        // Pruning the last selected entity continues to leave selection mode.
        isSelectionMode: pruned.selectedKeys.size > 0 || (state.isSelectionMode && state.selectedKeys.size === 0),
        visibleOrderedKeys,
        entityKeysByOccurrenceKey: action.entityKeysByOccurrenceKey,
        eligibleKeys,
        ...pruned,
      }, !action.eligibleKeys);
    }
    case 'resetScope': {
      if (action.scopeKey === state.scopeKey) {
        return reduceHappierListMultiSelection(state, {
          type: 'setVisibleOrder',
          visibleOrderedKeys: action.visibleOrderedKeys,
          eligibleKeys: action.eligibleKeys,
          entityKeysByOccurrenceKey: action.entityKeysByOccurrenceKey,
        });
      }
      const visibleOrderedKeys = readKeys(action.visibleOrderedKeys);
      const eligibleKeys = createEligibleKeys(visibleOrderedKeys, action.eligibleKeys, action.entityKeysByOccurrenceKey);
      return commit(state, {
        isSelectionMode: false,
        selectedKeys: new Set(),
        anchorKey: null,
        focusedKey: null,
        visibleOrderedKeys,
        entityKeysByOccurrenceKey: action.entityKeysByOccurrenceKey,
        eligibleKeys,
        scopeKey: action.scopeKey,
      }, !action.eligibleKeys);
    }
    default:
      return state;
  }
}

export type HappierListMultiSelectionRangeInput = Readonly<{
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[];
  anchorKey: HappierListMultiSelectionKey | null;
  targetKey: HappierListMultiSelectionKey;
  eligibleKeys?: ReadonlySet<HappierListMultiSelectionKey> | null;
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>;
}>;

function isRangeKeyEligible(
  key: HappierListMultiSelectionKey,
  eligibleKeys: ReadonlySet<HappierListMultiSelectionKey> | null | undefined,
): boolean {
  return !eligibleKeys || eligibleKeys.has(key);
}

/**
 * The contiguous visible run between the anchor and the target, ineligible rows
 * dropped. With no anchor the target alone is the range, which is what makes a
 * Shift extension before any anchor exists behave like an ordinary pick rather
 * than selecting from the top of the list.
 * A mirrored span returns each eligible entity once.
 */
export function resolveHappierListMultiSelectionRange(
  input: HappierListMultiSelectionRangeInput,
): HappierListMultiSelectionKey[] {
  if (!input.visibleOrderedKeys.includes(input.targetKey)) return [];
  const entityKey = (key: string) => readEntityKey(key, input.entityKeysByOccurrenceKey);
  if (!isRangeKeyEligible(entityKey(input.targetKey), input.eligibleKeys)) return [];

  const anchorIndex = input.anchorKey ? input.visibleOrderedKeys.indexOf(input.anchorKey) : -1;
  const targetIndex = input.visibleOrderedKeys.indexOf(input.targetKey);
  if (targetIndex < 0) return [];
  if (anchorIndex < 0) return [entityKey(input.targetKey)];

  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  return [...new Set(input.visibleOrderedKeys
    .slice(start, end + 1)
    .map(entityKey)
    .filter((key) => isRangeKeyEligible(key, input.eligibleKeys)))];
}

/**
 * The platforms this monorepo's pointer/keyboard rules distinguish. It is the
 * same vocabulary React Native's own `Platform.OS` uses, so the collection owner
 * reads it from the mounted platform rather than taking it as an author prop,
 * and `apps/ui`'s keyboard platform is assignable to it unchanged.
 */
export type HappierPointerPlatform = 'macos' | 'ios' | 'windows' | 'linux' | 'android' | 'web';

export type HappierListMultiSelectionPointerAction = 'open' | 'toggle' | 'selectRange';

export type HappierListMultiSelectionPointerInput = Readonly<{
  isSelectionMode: boolean;
  platform: HappierPointerPlatform;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}>;

function isApplePlatform(platform: HappierPointerPlatform): boolean {
  return platform === 'macos' || platform === 'ios';
}

/**
 * Command-click belongs to destination navigation, even during selection.
 * Shift extends from the anchor. Once selection mode is on, an unmodified
 * activation toggles rather than opens: the reader is choosing a set, and
 * opening a detail mid-selection would discard the set they were building.
 */
export function resolveHappierListMultiSelectionPointerAction(
  input: HappierListMultiSelectionPointerInput,
): HappierListMultiSelectionPointerAction {
  const commandModifier = isApplePlatform(input.platform) ? input.metaKey : input.ctrlKey;
  if (commandModifier) return 'open';
  if (input.shiftKey) return 'selectRange';
  if (input.isSelectionMode) return 'toggle';
  return 'open';
}

/**
 * The keyboard half of the same rule, resolved over the collection's flattened
 * traversal order.
 *
 * Only the collection owner can answer this: `Shift+ArrowDown` extends from the
 * anchor to the row AFTER the cursor, and the row that key event reached cannot
 * see the row below it when the virtualizer has not mounted it. `null` means the
 * key is not a multi-selection key and the ordinary roving owner keeps it.
 */
export type HappierListMultiSelectionKeyboardIntent =
  | Readonly<{ kind: 'toggleFocused' }>
  | Readonly<{ kind: 'selectAllVisible' }>
  | Readonly<{ kind: 'exit' }>
  | Readonly<{ kind: 'extendRange'; toIndex: number }>;

export type HappierListMultiSelectionKeyboardInput = Readonly<{
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  platform: HappierPointerPlatform;
  entries: readonly HappierRovingEntry[];
  currentIndex: number;
  rtl: boolean;
}>;

function nextEnabledIndex(
  entries: readonly HappierRovingEntry[],
  fromIndex: number,
  step: number,
): number | null {
  for (let index = fromIndex + step; index >= 0 && index < entries.length; index += step) {
    if (entries[index]?.disabled !== true) return index;
  }
  return null;
}

export function resolveHappierListMultiSelectionKeyboardIntent(
  input: HappierListMultiSelectionKeyboardInput,
): HappierListMultiSelectionKeyboardIntent | null {
  const commandModifier = isApplePlatform(input.platform) ? input.metaKey : input.ctrlKey;
  if (input.key === 'Escape') return { kind: 'exit' };
  if (commandModifier && (input.key === 'a' || input.key === 'A') && !input.shiftKey) {
    return { kind: 'selectAllVisible' };
  }
  // Space is the platform's own "choose this row" key in a multi-selectable
  // listbox. It is claimed here only while the capability is mounted, so a
  // single-select List keeps handing Space to the row's own activation.
  if (!input.ctrlKey && !input.metaKey
    && (input.key === ' ' || input.key === 'Spacebar' || input.key.toLowerCase() === 'x')) return { kind: 'toggleFocused' };
  if (!input.shiftKey) return null;
  if (input.currentIndex < 0) return null;
  if (input.key === 'Home' || input.key === 'End') {
    const toIndex = resolveHappierRovingSelection({ ...input, enterFromNone: true });
    return toIndex === null ? null : { kind: 'extendRange', toIndex };
  }
  const step = input.key === 'ArrowDown' || (input.key === 'ArrowRight' && !input.rtl) || (input.key === 'ArrowLeft' && input.rtl)
    ? 1
    : input.key === 'ArrowUp' || (input.key === 'ArrowLeft' && !input.rtl) || (input.key === 'ArrowRight' && input.rtl)
      ? -1
      : 0;
  if (step === 0) return null;
  const toIndex = nextEnabledIndex(input.entries, input.currentIndex, step);
  return toIndex === null ? null : { kind: 'extendRange', toIndex };
}

export type HappierPointerModifiers = Readonly<{
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}>;

const NO_MODIFIERS: HappierPointerModifiers = Object.freeze({
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
});

function readModifierFlag(source: Readonly<Record<string, unknown>>, name: string): boolean {
  return source[name] === true;
}

/**
 * The modifier keys carried by one press or key event.
 *
 * React Native Web puts them on the synthetic event, a raw DOM event carries
 * them directly, and a native press event has none at all. Reading all three
 * shapes here — rather than at each call site — is what keeps "was Shift held"
 * one answer instead of one per platform, and an event without modifiers is a
 * plain activation rather than a crash.
 */
export function readHappierPointerModifiers(event: unknown): HappierPointerModifiers {
  if (typeof event !== 'object' || event === null) return NO_MODIFIERS;
  const candidate = event as Readonly<Record<string, unknown>>;
  const shiftKey = readModifierFlag(candidate, 'shiftKey');
  const ctrlKey = readModifierFlag(candidate, 'ctrlKey');
  const metaKey = readModifierFlag(candidate, 'metaKey');
  if (shiftKey || ctrlKey || metaKey) return { shiftKey, ctrlKey, metaKey };
  const nativeEvent = candidate['nativeEvent'];
  if (typeof nativeEvent !== 'object' || nativeEvent === null) return { shiftKey, ctrlKey, metaKey };
  const native = nativeEvent as Readonly<Record<string, unknown>>;
  return {
    shiftKey: readModifierFlag(native, 'shiftKey'),
    ctrlKey: readModifierFlag(native, 'ctrlKey'),
    metaKey: readModifierFlag(native, 'metaKey'),
  };
}

const POINTER_PLATFORMS: ReadonlySet<string> = new Set<HappierPointerPlatform>([
  'macos',
  'ios',
  'windows',
  'linux',
  'android',
  'web',
]);

/**
 * Whether the browser is running on Apple hardware.
 *
 * `Platform.OS` collapses every desktop browser to `web`, so the modifier rule
 * has no way to tell a Mac from a PC without asking the browser itself. This is
 * the one place that asks, and `apps/ui`'s keyboard runtime reads the same
 * answer through `resolveHappierPointerPlatform` — otherwise a reader would get
 * Command for shortcuts and Control for selection in the very same window.
 */
function isAppleWebPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/iu.test(navigator.platform);
}

/**
 * The mounted platform, narrowed to the vocabulary the modifier rule uses.
 *
 * A browser resolves to an effective desktop platform, because Control is not a
 * neutral default there: on a Mac, Control+click IS the context-menu gesture,
 * so treating every browser as non-Apple leaves multi-selection unreachable in
 * Safari and Chrome on macOS.
 *
 * An unrecognised platform still resolves to `web`, whose command modifier is
 * Control — the same choice every non-Apple desktop makes — rather than
 * refusing to resolve a selection gesture at all.
 */
export function resolveHappierPointerPlatform(platformOs: string): HappierPointerPlatform {
  if (platformOs === 'web') return isAppleWebPlatform() ? 'macos' : 'windows';
  return POINTER_PLATFORMS.has(platformOs) ? platformOs as HappierPointerPlatform : 'web';
}

/** Everything a consumer may ask the selection to do. */
export type HappierListMultiSelectionActions = Readonly<{
  /** Turn selection mode on, optionally with one row already chosen. */
  enter: (preselectKey?: HappierListMultiSelectionKey | null) => void;
  exit: () => void;
  clear: () => void;
  replaceWith: (key: HappierListMultiSelectionKey) => void;
  toggle: (key: HappierListMultiSelectionKey) => void;
  selectRange: (targetKey: HappierListMultiSelectionKey) => void;
  addRange: (targetKey: HappierListMultiSelectionKey) => void;
  selectAllVisible: () => void;
  setSelectedKeys: (keys: readonly HappierListMultiSelectionKey[]) => void;
  setFocusedKey: (key: HappierListMultiSelectionKey | null) => void;
  isSelected: (key: HappierListMultiSelectionKey) => boolean;
}>;

export type HappierListMultiSelectionRowsInput = Readonly<{
  visibleOrderedKeys: readonly HappierListMultiSelectionKey[];
  entityKeysByOccurrenceKey?: ReadonlyMap<HappierListMultiSelectionKey, HappierListMultiSelectionKey>;
  eligibleKeys?: readonly HappierListMultiSelectionKey[] | ReadonlySet<HappierListMultiSelectionKey> | null;
}>;

export type HappierListMultiSelectionStore = HappierListMultiSelectionActions & Readonly<{
  getSnapshot: () => HappierListMultiSelectionSnapshot;
  /** A row's three facts as one primitive, so a row re-renders only on its own change. */
  getRowSnapshot: (key: HappierListMultiSelectionKey) => string;
  subscribe: (listener: () => void) => () => void;
  /** Key-scoped subscription: wakes only when this row's snapshot can change. */
  subscribeRow?: (key: HappierListMultiSelectionKey, listener: () => void) => () => void;
  /**
   * The rows the collection currently shows, in traversal order.
   *
   * The MOUNTED COLLECTION owns this call. Only it can see the rows its
   * virtualizer has not mounted, which is what makes range extension and
   * select-all agree with what the reader can actually reach. A consumer that
   * has no such collection supplies rows through `updateScope` instead; the two
   * are mutually exclusive by construction, never two writers.
   */
  setVisibleRows: (params: HappierListMultiSelectionRowsInput) => void;
  /** A new scope clears the selection; the same scope only re-syncs the rows. */
  updateScope: (params: HappierListMultiSelectionRowsInput & Readonly<{ scopeKey: string }>) => void;
}>;

/**
 * The row primitive a store with no selection reports: not in selection mode,
 * not selected, not the selection cursor. It is a named constant rather than a
 * literal at each inert call site so the format has exactly one author.
 */
export const HAPPIER_LIST_MULTI_SELECTION_INERT_ROW_SNAPSHOT = '0:0:0';

/** The three facts a row's primitive encodes, decoded by its own author. */
export type HappierListMultiSelectionRowFlags = Readonly<{
  isSelectionMode: boolean;
  isSelected: boolean;
  isFocused: boolean;
}>;

const ROW_SNAPSHOT_STRINGS = [
  '0:0:0', '0:0:1', '0:1:0', '0:1:1',
  '1:0:0', '1:0:1', '1:1:0', '1:1:1',
] as const;

const PARSED_ROW_SNAPSHOT_FLAGS: Readonly<Record<string, HappierListMultiSelectionRowFlags>> = Object.freeze({
  '0:0:0': Object.freeze({ isSelectionMode: false, isSelected: false, isFocused: false }),
  '0:0:1': Object.freeze({ isSelectionMode: false, isSelected: false, isFocused: true }),
  '0:1:0': Object.freeze({ isSelectionMode: false, isSelected: true, isFocused: false }),
  '0:1:1': Object.freeze({ isSelectionMode: false, isSelected: true, isFocused: true }),
  '1:0:0': Object.freeze({ isSelectionMode: true, isSelected: false, isFocused: false }),
  '1:0:1': Object.freeze({ isSelectionMode: true, isSelected: false, isFocused: true }),
  '1:1:0': Object.freeze({ isSelectionMode: true, isSelected: true, isFocused: false }),
  '1:1:1': Object.freeze({ isSelectionMode: true, isSelected: true, isFocused: true }),
});

/**
 * Decode one row primitive.
 *
 * The encoding is deliberately a single comparable string so a row subscribes to
 * its own three facts rather than to the snapshot, and it is decoded here so the
 * format has one author instead of one per binding.
 */
export function parseHappierListMultiSelectionRowSnapshot(
  rowSnapshot: string,
): HappierListMultiSelectionRowFlags {
  const known = PARSED_ROW_SNAPSHOT_FLAGS[rowSnapshot];
  if (known !== undefined) return known;
  const [modeFlag, selectedFlag, focusedFlag] = rowSnapshot.split(':');
  return {
    isSelectionMode: modeFlag === '1',
    isSelected: selectedFlag === '1',
    isFocused: focusedFlag === '1',
  };
}

export const HAPPIER_LIST_MULTI_SELECTION_INERT_SNAPSHOT: HappierListMultiSelectionSnapshot = Object.freeze({
  isSelectionMode: false,
  selectedKeys: new Set<HappierListMultiSelectionKey>(),
  anchorKey: null,
  focusedKey: null,
  visibleOrderedKeys: [],
  eligibleKeys: new Set<HappierListMultiSelectionKey>(),
  scopeKey: '',
  version: 0,
  count: 0,
});

/** The one derived fact, added where the state is committed rather than at each reader. */
export function toHappierListMultiSelectionSnapshot(
  state: HappierListMultiSelectionState,
): HappierListMultiSelectionSnapshot {
  return { ...state, count: state.selectedKeys.size };
}

/**
 * The subscribable store over the reducer above.
 *
 * It is React-free on purpose: `apps/ui`'s sessions list and this package's
 * `List` capability both bind it, and putting it beside the state machine is
 * what keeps the snapshot shape, the row primitive and the version rule one
 * answer rather than one per consumer.
 */
export function createHappierListMultiSelectionStore(
  input: CreateHappierListMultiSelectionStateInput,
): HappierListMultiSelectionStore {
  const listeners = new Set<() => void>();
  const rowListeners = new Map<HappierListMultiSelectionKey, Set<() => void>>();
  let state = createInitialHappierListMultiSelectionState(input);
  let snapshot = toHappierListMultiSelectionSnapshot(state);

  const notifyRowKey = (key: HappierListMultiSelectionKey) => {
    const keyListeners = rowListeners.get(key);
    if (!keyListeners) return;
    for (const listener of keyListeners) listener();
  };

  const notifyAffectedRows = (
    previous: HappierListMultiSelectionState,
    next: HappierListMultiSelectionState,
  ) => {
    if (rowListeners.size === 0) return;
    if (
      previous.isSelectionMode !== next.isSelectionMode
      || previous.entityKeysByOccurrenceKey !== next.entityKeysByOccurrenceKey
    ) {
      for (const keyListeners of rowListeners.values()) {
        for (const listener of keyListeners) listener();
      }
      return;
    }

    const notifiedKeys = new Set<HappierListMultiSelectionKey>();
    const notifyOnce = (key: HappierListMultiSelectionKey | null) => {
      if (key === null || notifiedKeys.has(key)) return;
      notifiedKeys.add(key);
      notifyRowKey(key);
    };

    if (previous.focusedKey !== next.focusedKey) {
      notifyOnce(previous.focusedKey);
      notifyOnce(next.focusedKey);
    }

    if (previous.selectedKeys !== next.selectedKeys) {
      const entityMap = next.entityKeysByOccurrenceKey;
      if (entityMap !== undefined) {
        for (const [occurrenceKey] of rowListeners) {
          if (notifiedKeys.has(occurrenceKey)) continue;
          const entityKey = readEntityKey(occurrenceKey, entityMap);
          if (previous.selectedKeys.has(entityKey) !== next.selectedKeys.has(entityKey)) {
            notifyOnce(occurrenceKey);
          }
        }
      } else if (rowListeners.size < previous.selectedKeys.size + next.selectedKeys.size) {
        for (const [key] of rowListeners) {
          if (notifiedKeys.has(key)) continue;
          if (previous.selectedKeys.has(key) !== next.selectedKeys.has(key)) {
            notifyOnce(key);
          }
        }
      } else {
        for (const key of previous.selectedKeys) {
          if (!next.selectedKeys.has(key)) notifyOnce(key);
        }
        for (const key of next.selectedKeys) {
          if (!previous.selectedKeys.has(key)) notifyOnce(key);
        }
      }
    }
  };

  const dispatch = (action: HappierListMultiSelectionAction) => {
    const previousState = state;
    const nextState = reduceHappierListMultiSelection(previousState, action);
    if (nextState === previousState) return;
    state = nextState;
    snapshot = toHappierListMultiSelectionSnapshot(state);
    for (const listener of listeners) listener();
    notifyAffectedRows(previousState, nextState);
  };

  return {
    getSnapshot: () => snapshot,
    getRowSnapshot: (key) => {
      const bits = (state.isSelectionMode ? 4 : 0)
        | (state.selectedKeys.has(readEntityKey(key, state.entityKeysByOccurrenceKey)) ? 2 : 0)
        | (state.focusedKey === key ? 1 : 0);
      return ROW_SNAPSHOT_STRINGS[bits]!;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeRow: (key, listener) => {
      let bucket = rowListeners.get(key);
      if (bucket === undefined) {
        bucket = new Set();
        rowListeners.set(key, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) rowListeners.delete(key);
      };
    },
    setVisibleRows: (params) => dispatch({
      type: 'setVisibleOrder',
      visibleOrderedKeys: params.visibleOrderedKeys,
      eligibleKeys: params.eligibleKeys,
      entityKeysByOccurrenceKey: params.entityKeysByOccurrenceKey,
    }),
    updateScope: (params) => dispatch({
      type: 'resetScope',
      scopeKey: params.scopeKey,
      visibleOrderedKeys: params.visibleOrderedKeys,
      eligibleKeys: params.eligibleKeys,
      entityKeysByOccurrenceKey: params.entityKeysByOccurrenceKey,
    }),
    enter: (preselectKey) => dispatch({ type: 'enter', key: preselectKey }),
    exit: () => dispatch({ type: 'exit' }),
    clear: () => dispatch({ type: 'clear' }),
    replaceWith: (key) => dispatch({ type: 'replace', key }),
    toggle: (key) => dispatch({ type: 'toggle', key }),
    selectRange: (targetKey) => dispatch({ type: 'selectRange', targetKey }),
    addRange: (targetKey) => dispatch({ type: 'selectRange', targetKey, add: true }),
    selectAllVisible: () => dispatch({ type: 'selectAllVisible' }),
    setSelectedKeys: (keys) => dispatch({ type: 'setSelectedKeys', keys }),
    setFocusedKey: (key) => dispatch({ type: 'setFocusedKey', key }),
    isSelected: (key) => state.selectedKeys.has(readEntityKey(key, state.entityKeysByOccurrenceKey)),
  };
}
