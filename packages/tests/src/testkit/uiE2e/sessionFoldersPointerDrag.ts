import type { ElementHandle, Page } from '@playwright/test';
import { sessionListRowTestId } from './sessionListRowTestId';

export type DragDispatchResult = Readonly<{
  scrollTopBefore: number;
  /** Where the list stood while the pointer was held over the target, just before the drop. */
  scrollTopAtDrop: number;
}>;

/** Hold the pointer at that edge of the list until its own edge scrolling brings the target into view. */
type SessionTreeDragScrollDuringDrag = 'to-top' | 'to-bottom';
type Point = Readonly<{ x: number; y: number }>;

// The test loader wraps named inner functions in a helper the page does not have, so page callbacks keep none.

/** The nearest scrolling ancestor of the row: the Session list. */
async function findSessionListScroller(page: Page, sourceTestId: string): Promise<ElementHandle<Element>> {
  const handle = await page.getByTestId(sourceTestId).evaluateHandle((element) => {
    let current = element.parentElement;
    while (current && !(current.scrollHeight > current.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(current).overflowY))) {
      current = current.parentElement;
    }
    return current ?? document.scrollingElement;
  });
  const scroller = handle.asElement();
  if (!scroller) throw new Error(`no scrolling list around ${sourceTestId}`);
  return scroller;
}

async function readVisibleDropOverlay(page: Page): Promise<boolean> {
  return (await capturePaintedRect(page, 'session-list-drop-overlay-line')) !== null
    || (await capturePaintedRect(page, 'session-list-drop-overlay-outline')) !== null;
}

/** Holds the carried row at the list's edge until the list stops scrolling, as a person does to reach a far row. */
async function holdAtListEdge(page: Page, scroller: ElementHandle<Element>, edge: SessionTreeDragScrollDuringDrag): Promise<void> {
  const box = await scroller.boundingBox();
  if (!box) throw new Error('the Session list has no box');
  const x = box.x + box.width / 2;
  const y = edge === 'to-top' ? box.y + 6 : box.y + box.height - 6;
  await page.mouse.move(x, y, { steps: 8 });
  const deadline = Date.now() + 30_000;
  let last = await scroller.evaluate((element) => element.scrollTop);
  let still = 0;
  while (still < 5) {
    if (Date.now() > deadline) throw new Error('the Session list never stopped scrolling at its edge');
    await page.waitForTimeout(150);
    const next = await scroller.evaluate((element) => element.scrollTop);
    still = next === last ? still + 1 : 0;
    last = next;
  }
}

function pointForBox(box: Readonly<{ x: number; y: number; width: number; height: number }>, edge: 'top' | 'middle' | 'bottom'): Point {
  const y = edge === 'top'
    ? box.y + 4
    : edge === 'bottom'
      ? box.y + box.height - 4
      : box.y + box.height / 2;
  return {
    x: box.x + Math.min(Math.max(box.width * 0.5, 8), Math.max(box.width - 8, 8)),
    y,
  };
}

async function dispatchSessionTreePointerDrag(page: Page, params: Readonly<{
  sourceTestId: string;
  targetTestId: string;
  targetEdge: 'top' | 'middle' | 'bottom';
  scrollDuringDrag?: SessionTreeDragScrollDuringDrag;
  requireDropOverlay?: boolean;
  /** Runs while the pointer is held over the target, before the drop. */
  onHold?: (pointer: Point) => Promise<void>;
}>): Promise<DragDispatchResult> {
  const source = page.getByTestId(params.sourceTestId);
  await source.scrollIntoViewIfNeeded();
  await source.hover();
  const sourceBox = await source.boundingBox();
  if (!sourceBox) throw new Error(`missing ${params.sourceTestId}`);

  const scroller = await findSessionListScroller(page, params.sourceTestId);
  const scrollTopBefore = await scroller.evaluate((element) => element.scrollTop);
  const sourcePoint = pointForBox(sourceBox, 'middle');
  await page.mouse.move(sourcePoint.x, sourcePoint.y);
  await page.mouse.down();
  await page.waitForTimeout(45);
  await page.mouse.move(sourcePoint.x + 2, sourcePoint.y + 12, { steps: 4 });
  await page.waitForTimeout(70);

  if (params.scrollDuringDrag) await holdAtListEdge(page, scroller, params.scrollDuringDrag);

  const targetBox = await page.getByTestId(params.targetTestId).boundingBox();
  if (!targetBox) {
    await page.mouse.up();
    throw new Error(`missing ${params.targetTestId}`);
  }
  const targetPoint = pointForBox(targetBox, params.targetEdge);
  await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 15 });
  await page.waitForTimeout(220);
  await page.mouse.move(targetPoint.x + 1, targetPoint.y);
  await page.waitForTimeout(100);

  if (params.requireDropOverlay && !(await readVisibleDropOverlay(page))) {
    await page.mouse.up();
    throw new Error(`drag did not resolve a visible drop overlay before releasing on ${params.targetTestId}`);
  }

  await params.onHold?.(targetPoint);
  const scrollTopAtDrop = await scroller.evaluate((element) => element.scrollTop);

  await page.mouse.up();
  await page.waitForTimeout(430);
  await scroller.dispose();
  return { scrollTopBefore, scrollTopAtDrop };
}

export async function dragSessionToTarget(page: Page, params: Readonly<{
  serverId: string;
  sessionId: string;
  targetTestId: string;
  targetEdge: 'top' | 'middle' | 'bottom';
  scrollDuringDrag?: SessionTreeDragScrollDuringDrag;
}>): Promise<DragDispatchResult> {
  return dispatchSessionTreePointerDrag(page, {
    sourceTestId: sessionListRowTestId(params.serverId, params.sessionId),
    targetTestId: params.targetTestId,
    targetEdge: params.targetEdge,
    scrollDuringDrag: params.scrollDuringDrag,
    requireDropOverlay: true,
  });
}

export async function dragFolderToTarget(page: Page, params: Readonly<{
  sourceFolderId: string;
  targetTestId: string;
  targetEdge: 'top' | 'middle' | 'bottom';
  requireDropOverlay?: boolean;
}>): Promise<void> {
  await dispatchSessionTreePointerDrag(page, {
    sourceTestId: `session-folder-header-${params.sourceFolderId}`,
    targetTestId: params.targetTestId,
    targetEdge: params.targetEdge,
    requireDropOverlay: params.requireDropOverlay !== false,
  });
}

/** A DOM rect captured inside the browser (`getBoundingClientRect` shape). */
export type CapturedRect = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}>;

/**
 * Geometry observed at the held mid-drag pointer position, just before the drop is committed: the single
 * viewport-level drop overlay must draw its indicator at the pointer's target row, even after the list scrolled.
 */
export type DragGeometryProbe = Readonly<{
  /** Final pointer position (viewport coordinates) held before the drop. */
  pointer: Point;
  /** The drop overlay indicator line rect while visible mid-drag. */
  overlayLine: CapturedRect | null;
  /** The drop overlay nest outline rect while visible mid-drag. */
  overlayOutline: CapturedRect | null;
  /** The row/header rect under the held pointer (the intended target). */
  targetRect: CapturedRect | null;
}> & DragDispatchResult;

/** The element's rect, or null when it is absent or not painted (the overlay keeps its idle parts at opacity 0). */
async function capturePaintedRect(page: Page, testId: string): Promise<CapturedRect | null> {
  return page.evaluate((testId) => {
    const element = document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(testId)}"]`);
    if (!element) return null;
    const opacity = Number.parseFloat(window.getComputedStyle(element).opacity || '1');
    const { x, y, width, height, top, bottom, left, right } = element.getBoundingClientRect();
    if (opacity <= 0.01 || (width <= 0 && height <= 0)) return null;
    return { x, y, width, height, top, bottom, left, right };
  }, testId);
}

/** `dragSessionToTarget`, also reporting where the drop indicator was drawn while the pointer was held at the target. */
export async function dragSessionWithGeometryProbe(page: Page, params: Readonly<{
  serverId: string;
  sessionId: string;
  targetTestId: string;
  targetEdge: 'top' | 'middle' | 'bottom';
  scrollDuringDrag?: SessionTreeDragScrollDuringDrag;
}>): Promise<DragGeometryProbe> {
  const held: Array<Omit<DragGeometryProbe, keyof DragDispatchResult>> = [];
  const drag = await dispatchSessionTreePointerDrag(page, {
    sourceTestId: sessionListRowTestId(params.serverId, params.sessionId),
    targetTestId: params.targetTestId,
    targetEdge: params.targetEdge,
    scrollDuringDrag: params.scrollDuringDrag,
    onHold: async (pointer) => {
      const [overlayLine, overlayOutline, targetRect] = await Promise.all([
        capturePaintedRect(page, 'session-list-drop-overlay-line'),
        capturePaintedRect(page, 'session-list-drop-overlay-outline'),
        capturePaintedRect(page, params.targetTestId),
      ]);
      held.push({ pointer, overlayLine, overlayOutline, targetRect });
    },
  });
  const [atTarget] = held;
  if (!atTarget) throw new Error(`the drag never held over ${params.targetTestId}`);
  return { ...atTarget, ...drag };
}

/** Long-task timing summary captured around an interaction. */
export type LongTaskSummary = Readonly<{
  /** Total count of `longtask` PerformanceEntry records observed. */
  count: number;
  /** Sum of all long-task durations, in ms. */
  totalMs: number;
  /** Longest single long-task duration, in ms. */
  maxMs: number;
}>;

/**
 * Drives a session drag while a `PerformanceObserver` records `longtask`
 * entries on the main thread, returning a coarse long-task summary.
 *
 * This is the optional, intentionally forgiving perf probe from Phase 7: it
 * exists to catch a *catastrophic* main-thread regression (the pre-fix drag
 * measured ~1742 ms of blocking across 14 long tasks). Precise FPS / frame
 * timing belongs in manual QA — CI thresholds here must stay generous so the
 * probe never flakes on shared/slow runners.
 */
export async function dragSessionWithLongTaskProbe(page: Page, params: Readonly<{
  serverId: string;
  sessionId: string;
  targetTestId: string;
  targetEdge: 'top' | 'middle' | 'bottom';
}>): Promise<Readonly<{ drag: DragDispatchResult; longTasks: LongTaskSummary }>> {
  const longTaskSupported = await page.evaluate(() => {
    try {
      return typeof PerformanceObserver !== 'undefined'
        && PerformanceObserver.supportedEntryTypes?.includes('longtask') === true;
    } catch {
      return false;
    }
  });

  if (longTaskSupported) {
    await page.evaluate(() => {
      const w = window as unknown as {
        __happierLongTasks?: number[];
        __happierLongTaskObserver?: PerformanceObserver;
      };
      w.__happierLongTasks = [];
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          w.__happierLongTasks?.push(entry.duration);
        }
      });
      observer.observe({ entryTypes: ['longtask'] });
      w.__happierLongTaskObserver = observer;
    });
  }

  const drag = await dragSessionToTarget(page, {
    serverId: params.serverId,
    sessionId: params.sessionId,
    targetTestId: params.targetTestId,
    targetEdge: params.targetEdge,
  });

  const longTasks = await page.evaluate(() => {
    const w = window as unknown as {
      __happierLongTasks?: number[];
      __happierLongTaskObserver?: PerformanceObserver;
    };
    w.__happierLongTaskObserver?.disconnect();
    const durations = w.__happierLongTasks ?? [];
    const totalMs = durations.reduce((sum, value) => sum + value, 0);
    const maxMs = durations.reduce((max, value) => Math.max(max, value), 0);
    return { count: durations.length, totalMs, maxMs };
  });

  return { drag, longTasks };
}

/**
 * The visible session-row order, top-to-bottom, captured from the DOM.
 *
 * Each entry is a supplied Session id matched through its canonical base
 * occurrence, ordered by on-screen vertical position. Used to prove the frozen-surface
 * contract: while a drag is active the visible row order must not reorder, even
 * if a background sync update lands.
 */
export async function readVisibleSessionRowOrder(page: Page, params: Readonly<{ serverId: string; sessionIds: readonly string[] }>): Promise<readonly string[]> {
  const sessionIdsByTestId = Object.fromEntries(params.sessionIds.map((sessionId) => [sessionListRowTestId(params.serverId, sessionId), sessionId]));
  return page.evaluate((sessionIdsByTestId) => {
    const prefix = 'session-list-item-';
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`),
    );
    return nodes
      .map((node) => ({
        id: sessionIdsByTestId[node.getAttribute('data-testid') ?? ''],
        y: node.getBoundingClientRect().top,
      }))
      .filter((entry): entry is { id: string; y: number } => typeof entry.id === 'string')
      .sort((a, b) => a.y - b.y)
      .map((entry) => entry.id);
  }, sessionIdsByTestId);
}
