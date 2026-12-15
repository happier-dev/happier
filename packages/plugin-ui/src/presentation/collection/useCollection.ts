import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { I18nManager, Platform } from 'react-native';

import { useOptionalHappierUiLocalization } from '../../environment/context.js';
import type { PluginUiEphemeralSharedScope } from '../../hostApi/ephemeralSharedScope.public.js';
import { createCollectionExpansion } from './expansion.js';
import {
  HAPPIER_COLLECTION_WINDOW_COMPLETE,
  deriveHappierCollectionTree,
  resolveHappierCollectionInitialKey,
  resolveHappierCollectionKeyCommand,
  resolveHappierCollectionSpatialFocus,
  type HappierCollectionDraftTitleStore,
  type HappierCollectionGrouping,
  type HappierCollectionKey,
  type HappierCollectionSection,
  type HappierCollectionTree,
  type HappierCollectionVisitMemory,
  type HappierCollectionWindow,
} from './collectionModel.js';
import { useHappierCollectionLayout, type HappierCollectionLayoutState } from './collectionLayout.js';
import type { HappierCollectionPresentation } from './collectionTable.js';
import {
  HAPPIER_LIST_MULTI_SELECTION_INERT_SNAPSHOT,
  createHappierListMultiSelectionStore,
  readHappierPointerModifiers,
  resolveHappierListMultiSelectionKeyboardIntent,
  resolveHappierPointerPlatform,
  type HappierListMultiSelectionSnapshot,
  type HappierListMultiSelectionStore,
} from './multiSelection.js';

/** A draft being added: a key that is not a persisted id, titled from the draft store. */
export type HappierCollectionDraftInput = Readonly<{
  key: HappierCollectionKey;
  /** Shown until the editor publishes a name ("New ACP agent"). */
  placeholder: string;
  titles: HappierCollectionDraftTitleStore;
}>;

export type HappierCollectionDraft = HappierCollectionDraftInput & Readonly<{ open: boolean }>;

export type HappierCollectionModelInput<Item> = Readonly<{
  items: readonly Item[];
  /** Stable identity, mandatory. */
  keyOf: (item: Item) => HappierCollectionKey;
  groups?: HappierCollectionGrouping<Item>;
  order?: (left: Item, right: Item) => number;
  filter?: (item: Item) => boolean;
  window?: HappierCollectionWindow;
  /** `multiple` is the existing multi-selection reducer and store, unchanged. */
  selection?: 'none' | 'single' | 'multiple';
  /** Controlled by the caller's route; the model never pushes history. */
  openKey: HappierCollectionKey | null;
  /** The caller navigates; a new `openKey` is the answer. */
  onOpenChange: (key: HappierCollectionKey | null) => void;
  /** Rows may peek (expand in place) where the presentation allows it. */
  expandable?: boolean;
  /**
   * Nesting: the item's parent row in the same group. The table draws a parent's children under it while it
   * is open; the list draws owners only. Siblings keep the order the caller gives (`items`, then `order`).
   */
  parentKey?: (item: Item) => HappierCollectionKey | null;
  /** The parents open when the Collection mounts (a remembered tree); later changes are the reader's. */
  initialOpenBranches?: readonly HappierCollectionKey[];
  /** Use a caller-owned choice when the same tree is shown in several Collections. */
  branches?: Readonly<{
    open: ReadonlySet<HappierCollectionKey>;
    onOpenChange: (key: HappierCollectionKey, open: boolean) => void;
  }>;
  /**
   * Wide screens always have a selection: the last visited item, else the first. The model records
   * each opened item here. `ready: false` holds the landing until the items are known, so "first" is
   * never a guess.
   */
  initialSelection?: Readonly<{ memory: HappierCollectionVisitMemory<HappierCollectionKey>; ready?: boolean }>;
  /** Stable logical view shared by sibling surfaces of this plugin occurrence. Omit for mount-local scroll. */
  retainedViewport?: Readonly<{ scope: PluginUiEphemeralSharedScope | null; key: string }>;
  /** The draft being added, while its route is open. */
  draft?: HappierCollectionDraftInput | null;
}>;

export type HappierCollectionViewport = Readonly<{
  offsetRef: { current: number };
  horizontalOffsetRef: { current: number };
  anchorRef: { current: HappierCollectionKey | null };
}>;

type CollectionViewports = Map<HappierCollectionPresentation, Map<string | undefined, HappierCollectionViewport>>;

export type HappierCollectionActions = Readonly<{
  focus: (key: HappierCollectionKey, viewport?: HappierCollectionViewport) => void;
  requestFocus: (key: HappierCollectionKey) => void;
  consumeFocusRequest: (request: Readonly<{ key: string }>) => void;
  toggleExpanded: (key: HappierCollectionKey) => void;
  /** Opens or closes a nested parent row (never its peek). */
  setBranchOpen: (key: HappierCollectionKey, open: boolean) => void;
  open: (key: HappierCollectionKey) => void;
  close: () => void;
  /** Dispatches one of the list presentation's keys; `true` when the key was the Collection's. */
  handleKey: (key: string) => boolean;
  navigate: (input: Readonly<{
    key: string;
    from: string;
    /** Viewport position resolved by the active presentation's virtualizer. */
    pageTargetKey?: string;
    presentation: 'table' | 'list' | 'board' | 'grid';
    /** This rendered row offers the table's Space peek. */
    peek?: boolean;
    columns?: number;
    /** The grid's drawn rows of keys, when they break before `columns` (compact tiles). */
    gridRows?: readonly (readonly string[])[];
    event?: unknown;
    store?: HappierListMultiSelectionStore | null;
    eligibleKeys?: readonly string[];
    /** Controlled single choice consumes navigation without opening the row. */
    onValueChange?: (key: string) => void;
  }>) => boolean;
  showColumn: (key: string) => void;
}>;

export type HappierCollectionModel<Item> = Readonly<{
  /** The caller's identity rule, so a presentation keys its cells exactly as the model does. */
  keyOf: (item: Item) => HappierCollectionKey;
  sections: readonly HappierCollectionSection<Item>[];
  /** How many groups the axis declares, whichever of them hold rows now; 0 when the items are not grouped. */
  declaredGroupCount: number;
  /** Every reachable key in traversal order, the draft first. */
  keys: readonly HappierCollectionKey[];
  window: HappierCollectionWindow;
  focusKey: HappierCollectionKey | null;
  /** New request identity means a physical move; observing focus does not create a request. */
  focusRequest: Readonly<{ key: string }> | null;
  boardColumnKey: string | null;
  /** Viewport facts by presentation and column, held by the Collection's viewport owner. */
  viewport: (view: HappierCollectionPresentation, columnKey?: string) => HappierCollectionViewport;
  selection: HappierListMultiSelectionSnapshot | null;
  selectionStore: HappierListMultiSelectionStore | null;
  /** Rows peeking in place. */
  expanded: ReadonlySet<HappierCollectionKey>;
  /** Key-local Peek subscription, sharing the expanded set above. */
  useExpanded: (key: HappierCollectionKey) => boolean;
  /** Each row's place in its group's tree; `null` unless the input nests (`parentKey`). */
  tree: HappierCollectionTree | null;
  /** The nested parents the reader opened (a narrowing filter also holds some open: `tree` node `held`). */
  openBranches: ReadonlySet<HappierCollectionKey>;
  openKey: HappierCollectionKey | null;
  draft: HappierCollectionDraft | null;
  /** Measured once by the split geometry, read by everyone; `null` outside one. */
  layout: HappierCollectionLayoutState | null;
  /** Where a wide Collection with nothing open should land, for the caller to navigate to. */
  landingKey: HappierCollectionKey | null;
  actions: HappierCollectionActions;
}>;

const EMPTY_EXPANDED: ReadonlySet<HappierCollectionKey> = new Set();
const identityKey = (key: HappierCollectionKey) => key;

/**
 * Records the item a Collection's route opens in its visit memory, which the wide-screen landing
 * reads. A layout mounted beside the list and in the pushed (narrow) page alike calls it with the
 * route's item, so a visit counts whichever composition opened it. `keyOf` gives the visit's
 * identity, so re-renders do not re-record.
 */
export function useHappierCollectionVisit<Visit>(
  record: ((visit: Visit) => void) | null,
  visit: Visit | null,
  keyOf: (visit: Visit) => string,
): void {
  const key = visit === null ? null : keyOf(visit);
  const visitRef = useRef(visit);
  visitRef.current = visit;
  useEffect(() => {
    if (record !== null && visitRef.current !== null) record(visitRef.current);
  }, [key, record]);
}
const noopSubscribe = () => () => {};
const readInertSnapshot = () => HAPPIER_LIST_MULTI_SELECTION_INERT_SNAPSHOT;

function useCollectionViewports(retention: HappierCollectionModelInput<unknown>['retainedViewport']): CollectionViewports {
  const scope = retention?.scope ?? null;
  const key = retention?.key;
  const [local] = useState<CollectionViewports>(() => new Map());
  const [retained, setRetained] = useState<Readonly<{
    scope: PluginUiEphemeralSharedScope; key: string; viewports: CollectionViewports;
  }> | null>(null);
  useLayoutEffect(() => {
    if (scope === null || key === undefined) {
      setRetained(null);
      return;
    }
    const lease = scope.acquire(`@happier-dev/plugin-ui/collection-viewport/v1/${key}`, () => {
      const value: CollectionViewports = new Map();
      return { value, retainWhenIdle: true, dispose: () => value.clear() };
    });
    setRetained(lease === null ? null : { scope, key, viewports: lease.value });
    return lease?.release;
  }, [scope, key]);
  return retained !== null && retained.scope === scope && retained.key === key ? retained.viewports : local;
}

/**
 * The headless Collection model (COLLECTION.md §2). It owns the Collection's facts — sections,
 * window, focus, selection, the expanded set, the open item and the layout — and nothing about how a
 * presentation draws them. The open item is the caller's route; a drop or an action is the caller's.
 */
export function useHappierCollection<Item>(input: HappierCollectionModelInput<Item>): HappierCollectionModel<Item> {
  const { items, keyOf, groups, order, filter, parentKey } = input;
  const previousTree = useRef<HappierCollectionTree | null>(null);
  const { sections, tree } = useMemo(
    () => deriveHappierCollectionTree({
      items, keyOf, ...(groups ? { groups } : {}), ...(order ? { order } : {}), ...(filter ? { filter } : {}),
      ...(parentKey ? { parentKey } : {}),
    }, previousTree.current),
    [filter, groups, items, keyOf, order, parentKey],
  );
  useLayoutEffect(() => { previousTree.current = tree; }, [tree]);
  const draftInput = input.draft ?? null;
  const itemKeys = useMemo(
    () => sections.flatMap((section) => section.items.map(keyOf)),
    [keyOf, sections],
  );
  const draftKey = draftInput?.key ?? null;
  const keys = useMemo(
    () => (draftKey === null ? itemKeys : [draftKey, ...itemKeys]),
    [draftKey, itemKeys],
  );

  // ---- selection: the existing store; Collection supplies its one eligible-row inventory ----
  const multiple = input.selection === 'multiple';
  const [selectionStore] = useState<HappierListMultiSelectionStore | null>(
    () => (multiple ? createHappierListMultiSelectionStore({ scopeKey: 'collection', visibleOrderedKeys: [] }) : null),
  );
  const selectionSnapshot = useSyncExternalStore(
    selectionStore?.subscribe ?? noopSubscribe,
    selectionStore?.getSnapshot ?? readInertSnapshot,
    selectionStore?.getSnapshot ?? readInertSnapshot,
  );

  // ---- focus and peek: two facts that never derive from selection ----
  const [focusKey, setFocusKey] = useState<HappierCollectionKey | null>(null);
  const [focusRequest, setFocusRequest] = useState<Readonly<{ key: string }> | null>(null);
  const [boardColumnKey, showColumn] = useState<string | null>(null);
  const viewports = useCollectionViewports(input.retainedViewport);
  const viewport = useCallback((view: HappierCollectionPresentation, columnKey?: string) => {
    let columns = viewports.get(view);
    if (columns === undefined) { columns = new Map(); viewports.set(view, columns); }
    let current = columns.get(columnKey);
    if (current === undefined) {
      current = { offsetRef: { current: 0 }, horizontalOffsetRef: { current: 0 }, anchorRef: { current: null } };
      columns.set(columnKey, current);
    }
    return current;
  }, [viewports]);
  const [expansion] = useState(createCollectionExpansion);
  const expanded = useSyncExternalStore(expansion.subscribe, expansion.getSnapshot, expansion.getSnapshot);
  const [localOpenBranches, setOpenBranches] = useState<ReadonlySet<HappierCollectionKey>>(
    () => (input.initialOpenBranches === undefined ? EMPTY_EXPANDED : new Set(input.initialOpenBranches)),
  );
  const openBranches = input.branches?.open ?? localOpenBranches;
  const onBranchOpenChange = input.branches?.onOpenChange;
  const setBranchOpen = useCallback((key: HappierCollectionKey, isOpen: boolean) => {
    if (onBranchOpenChange) {
      onBranchOpenChange(key, isOpen);
      return;
    }
    setOpenBranches((current) => {
      if (current.has(key) === isOpen) return current;
      const next = new Set(current);
      if (isOpen) next.add(key);
      else next.delete(key);
      return next;
    });
  }, [onBranchOpenChange]);
  const expandable = input.expandable === true;

  // ---- the open item is the route's ----
  const openKey = input.openKey;
  const onOpenChangeRef = useRef(input.onOpenChange);
  onOpenChangeRef.current = input.onOpenChange;
  const memory = input.initialSelection?.memory ?? null;
  useHappierCollectionVisit(memory?.record ?? null, openKey === draftKey ? null : openKey, identityKey);

  const layout = useHappierCollectionLayout();
  const landingReady = input.initialSelection?.ready !== false;
  const landingKey = memory !== null && landingReady && openKey === null && layout?.mode === 'split'
    ? resolveHappierCollectionInitialKey({ keys: itemKeys, lastVisited: memory.read() })
    : null;

  const localization = useOptionalHappierUiLocalization();
  const rtl = localization ? localization.direction === 'rtl' : I18nManager.isRTL;
  const commandInputRef = useRef({ keys, focusKey, openKey, expandable, rtl });
  commandInputRef.current = { keys, focusKey, openKey, expandable, rtl };

  const focus = useCallback((key: HappierCollectionKey, viewport?: HappierCollectionViewport) => {
    if (viewport !== undefined) viewport.anchorRef.current = key;
    commandInputRef.current.focusKey = key;
    setFocusKey(key);
    selectionStore?.setFocusedKey(key);
  }, [selectionStore]);
  const requestFocus = useCallback((key: HappierCollectionKey) => {
    focus(key);
    setFocusRequest({ key });
  }, [focus]);
  const consumeFocusRequest = useCallback((request: Readonly<{ key: string }>) => {
    setFocusRequest(current => current === request ? null : current);
  }, []);
  const toggleExpanded = expansion.toggle;
  const open = useCallback((key: HappierCollectionKey) => onOpenChangeRef.current(key), []);
  const close = useCallback(() => onOpenChangeRef.current(null), []);
  const handleKey = useCallback((key: string) => {
    const command = resolveHappierCollectionKeyCommand({ key, ...commandInputRef.current });
    if (command === null) return false;
    if (command.kind === 'focus') focus(command.key);
    else if (command.kind === 'toggleExpanded') toggleExpanded(command.key);
    else if (command.kind === 'open') open(command.key);
    else close();
    return true;
  }, [close, focus, open, toggleExpanded]);
  const navigate = useCallback((input: Parameters<HappierCollectionActions['navigate']>[0]) => {
    const eligible = input.eligibleKeys === undefined ? null : new Set(input.eligibleKeys);
    const sectionKeys = sections.map(section => section.items.map(keyOf));
    const allKeys = sectionKeys.flat();
    const navigationKeys = allKeys.filter(key => eligible === null || eligible.has(key));
    const from = commandInputRef.current.focusKey !== null && navigationKeys.includes(commandInputRef.current.focusKey)
      ? commandInputRef.current.focusKey : input.from;
    const store = input.onValueChange === undefined ? input.store ?? selectionStore : null;
    const selectionSnapshot = store?.getSnapshot();
    const selectionKeys = selectionSnapshot === undefined ? null : new Set(selectionSnapshot.visibleOrderedKeys);
    const modifiers = readHappierPointerModifiers(input.event);
    // A mounted selection capability does not enter bulk selection on idle
    // table Space. The presentation supplies whether this row can really peek.
    if (input.peek === true && (input.key === ' ' || input.key === 'Spacebar')
      && !modifiers.shiftKey && !modifiers.ctrlKey && !modifiers.metaKey
      && selectionSnapshot?.isSelectionMode !== true && input.onValueChange === undefined) {
      toggleExpanded(from);
      return true;
    }
    const intent = store === null ? null : resolveHappierListMultiSelectionKeyboardIntent({
      key: input.key, ...modifiers, platform: resolveHappierPointerPlatform(Platform.OS),
      entries: allKeys.map(key => ({ disabled: (eligible !== null && !eligible.has(key))
        || (selectionKeys !== null && !selectionKeys.has(key)) })), currentIndex: allKeys.indexOf(from), rtl,
    });
    if (intent !== null && intent.kind !== 'extendRange' && (intent.kind !== 'exit' || store?.getSnapshot().isSelectionMode)) {
      if (intent.kind === 'exit') store?.exit();
      else if (intent.kind === 'selectAllVisible') store?.selectAllVisible();
      else if (intent.kind === 'toggleFocused') store?.toggle(from);
      return true;
    }
    // After peek and selection decline them, activation belongs to the row.
    if (input.key === 'Enter' || input.key === ' ' || input.key === 'Spacebar') {
      if (input.onValueChange === undefined || !navigationKeys.includes(from)) return false;
      input.onValueChange(from);
      return true;
    }
    const next = intent?.kind === 'extendRange' ? allKeys[intent.toIndex] ?? null
      : resolveHappierCollectionSpatialFocus({ key: input.key, from, sections: sectionKeys,
        ...(input.pageTargetKey === undefined ? {} : { pageTargetKey: input.pageTargetKey }),
        presentation: input.presentation, ...(input.columns === undefined ? {} : { columns: input.columns }),
        ...(input.gridRows === undefined ? {} : { gridRows: input.gridRows }),
        ...(eligible === null ? {} : { eligibleKeys: eligible }), listNavigationKeys: input.onValueChange === undefined, rtl });
    if (next === null) return false;
    input.onValueChange?.(next);
    if (intent?.kind === 'extendRange' && store !== null) {
      const snapshot = store.getSnapshot();
      if (snapshot.count === 0) store.replaceWith(from);
      store.selectRange(next);
    }
    commandInputRef.current.focusKey = next;
    focus(next);
    store?.setFocusedKey(next);
    setFocusRequest({ key: next });
    return true;
  }, [focus, keyOf, rtl, sections, selectionStore, toggleExpanded]);
  const actions = useMemo<HappierCollectionActions>(
    () => ({ focus, requestFocus, consumeFocusRequest, toggleExpanded, setBranchOpen, open, close, handleKey, navigate, showColumn }),
    [close, consumeFocusRequest, focus, handleKey, navigate, open, requestFocus, setBranchOpen, toggleExpanded],
  );

  const draft = useMemo<HappierCollectionDraft | null>(
    () => (draftInput === null ? null : { ...draftInput, open: draftInput.key === openKey }),
    [draftInput, openKey],
  );

  return {
    keyOf,
    sections,
    declaredGroupCount: groups?.axis.length ?? 0,
    keys,
    window: input.window ?? HAPPIER_COLLECTION_WINDOW_COMPLETE,
    focusKey,
    focusRequest,
    boardColumnKey,
    viewport,
    selection: selectionStore === null ? null : selectionSnapshot,
    selectionStore,
    expanded,
    useExpanded: expansion.useExpanded,
    tree,
    openBranches,
    openKey,
    draft,
    layout,
    landingKey,
    actions,
  };
}

/** A new view entry restores once; ordinary renders and data refreshes do not request another scroll. */
export function useHappierCollectionViewport<Item>(model: HappierCollectionModel<Item>, view: HappierCollectionPresentation, columnKey?: string) {
  const viewport = model.viewport(view, columnKey);
  // Stable across refreshes, but a remounted scroller reads the latest observed offset, not the entry's old one.
  const scrollRequest = useMemo(() => ({ get offset() { return viewport.offsetRef.current; } }), [viewport]);
  return { viewport, scrollRequest };
}
