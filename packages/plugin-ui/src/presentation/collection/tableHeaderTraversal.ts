import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';
import type { View } from 'react-native';

import type { MountedRowTraversal } from './mountedRowTraversal.js';

/** The titles of one table's header share one Tab stop; absent on native and where no table header is drawn. */
export const TableHeaderTraversalContext = createContext<MountedRowTraversal | null>(null);

/** Titles stand side by side. Up and Down stay with the title's own order menu. */
const TITLE_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

type BoundColumn = Readonly<{ title: HTMLElement; edge: HTMLElement | null; sorted: boolean; release: () => void }>;

/** The column's own control, and the edge that resizes it. */
function readHeaderCell(cell: unknown): Readonly<{ title: HTMLElement; edge: HTMLElement | null }> | null {
  if (typeof HTMLElement === 'undefined' || !(cell instanceof HTMLElement)) return null;
  const controls = [...cell.querySelectorAll<HTMLElement>('[tabindex], button')];
  const edge = controls.find(control => control.getAttribute('role') === 'slider') ?? null;
  const title = controls.find(control => control !== edge);
  return title === undefined ? null : { title, edge };
}

function bindColumn(traversal: MountedRowTraversal, title: HTMLElement, edge: HTMLElement | null, sorted: boolean): BoundColumn {
  // Left and Right resize from the edge, so it joins the Tab order only beside the title that holds the stop.
  const item = traversal.row(sorted, isTabStop => { if (edge !== null) edge.tabIndex = isTabStop ? 0 : -1; });
  const onFocus = () => item.onFocus();
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !TITLE_KEYS.has(event.key) || !item.onKeyDown(event.key, event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  title.tabIndex = -1;
  if (edge !== null) edge.tabIndex = -1;
  item.register(title);
  title.addEventListener('focus', onFocus);
  title.addEventListener('keydown', onKeyDown);
  edge?.addEventListener('focus', onFocus);
  return { title, edge, sorted, release() {
    title.removeEventListener('focus', onFocus);
    title.removeEventListener('keydown', onKeyDown);
    edge?.removeEventListener('focus', onFocus);
    item.register(null);
  } };
}

/** One column's place in its header's Tab stop; the returned ref goes on the column's header cell. */
export function useTableHeaderStop(sorted: boolean): RefObject<View | null> {
  const traversal = useContext(TableHeaderTraversalContext);
  const cell = useRef<View | null>(null);
  const bound = useRef<BoundColumn | null>(null);
  // A column can gain or lose its sort or its edge in any commit; an unchanged one keeps its place.
  useLayoutEffect(() => {
    const controls = traversal === null ? null : readHeaderCell(cell.current);
    const held = bound.current;
    if (held !== null && controls !== null && held.title === controls.title && held.edge === controls.edge && held.sorted === sorted) return;
    held?.release();
    bound.current = traversal === null || controls === null ? null : bindColumn(traversal, controls.title, controls.edge, sorted);
  });
  useLayoutEffect(() => () => {
    bound.current?.release();
    bound.current = null;
  }, []);
  return cell;
}
