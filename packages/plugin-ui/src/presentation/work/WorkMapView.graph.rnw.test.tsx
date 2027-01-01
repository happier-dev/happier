import { act, type ReactNode } from 'react';
import { Text } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierWorkMapView } from './WorkMapView.js';
import { buildHappierWorkMap } from './workMap.js';

const map = buildHappierWorkMap({
  relationships: 'authored',
  nodes: [
    { nodeId: 'draft', label: 'Draft', parentNodeId: null, column: 0 },
    { nodeId: 'review', label: 'Review', parentNodeId: null, column: 1 },
    { nodeId: 'publish', label: 'Publish', parentNodeId: null, column: 2 },
  ],
});
const edges = [{ from: 'review', to: 'publish' }];
const refusal = 'Publishing has already begun';
const removeLabel = 'Remove dependency';

function renderInSurface(children: ReactNode) {
  return (
    <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({}))}>
      {children}
    </HappierUiEnvironmentProvider>
  );
}

function setGraphWidth(container: HTMLElement, width: number) {
  const frame = container.querySelector('[data-testid="flow"]') as HTMLElement & {
    __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
  };
  act(() => frame.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 900 } } }));
}

function mountEditor({ precise = true, phone = false }: { precise?: boolean; phone?: boolean } = {}) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: precise ? query === '(pointer: fine)' || query === '(hover: hover)'
      : query === '(pointer: coarse)' || query === '(hover: none)',
  }));
  const onConnect = vi.fn();
  const onDisconnect = vi.fn();
  const onOpen = vi.fn();
  const mounted = mountThroughReactNativeWeb(renderInSurface(
    <HappierWorkMapView
      layout="graph" map={map} edges={edges} selectedNodeId={null} testIDPrefix="flow"
      accessibilityLabelForNode={(node) => node.label}
      onConnect={onConnect} onDisconnect={onDisconnect}
      renderSubtitle={(node) => <Text>{`Before ${node.label}`}</Text>}
      {...(phone ? { onOpen } : {})}
      refuse={(_from, to) => to === 'publish' ? refusal : null} removeLabel={removeLabel}
    />,
  ));
  setGraphWidth(mounted.container, phone ? 390 : 1100);
  return {
    ...mounted,
    onConnect,
    onDisconnect,
    onOpen,
    find: <T extends HTMLElement | SVGElement = HTMLElement>(suffix: string) =>
      mounted.container.querySelector<T>(`[data-testid="flow-${suffix}"]`),
    unmount() {
      mounted.unmount();
      vi.unstubAllGlobals();
    },
  };
}

function key(element: Element, value: string) {
  act(() => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: value, bubbles: true, cancelable: true,
  })));
}

function pointer(element: EventTarget, name: string, point: { x: number; y: number }, pointerType = 'mouse') {
  // jsdom has no layout or native pointer capture. Dispatch real bubbling DOM events to the app.
  const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
  act(() => element.dispatchEvent(event));
}

function canvasPoint(canvas: HTMLElement, card: HTMLElement) {
  // Read the positions the real graph painted. Supply the browser bounds jsdom cannot measure.
  const width = Number.parseFloat(getComputedStyle(canvas).width);
  const height = Number.parseFloat(getComputedStyle(canvas).height);
  canvas.getBoundingClientRect = () => new DOMRect(30, 70, width, height);
  const point = { x: 30, y: 70 };
  for (let item: HTMLElement | null = card; item && item !== canvas; item = item.parentElement) {
    const style = getComputedStyle(item);
    point.x += Number.parseFloat(style.left) || 0;
    point.y += Number.parseFloat(style.top) || 0;
  }
  return { x: point.x + 30, y: point.y + 20 };
}

describe('Work Map graph editing', () => {
  it('shows the picture hint while dragging and sends each drop to the writer once', () => {
    const mounted = mountEditor();
    try {
      const handle = mounted.find('connect-review')!;
      expect(handle).not.toBeNull();
      const canvas = mounted.find('graph-canvas')!;
      const draft = mounted.find('node-draft')!;
      const review = mounted.find('node-review')!;
      const publish = mounted.find('node-publish')!;
      const start = canvasPoint(canvas, review);
      const allowed = canvasPoint(canvas, draft);
      const denied = canvasPoint(canvas, publish);

      pointer(handle, 'pointerdown', start);
      pointer(draft, 'pointermove', allowed);
      expect(mounted.find<SVGPathElement>('live-edge')?.getAttribute('d')).toMatch(/^M.*C/);
      // The reason's line is kept free for the whole gesture, also over a card that takes the connection.
      const note = () => mounted.container.querySelector('[role="status"]')!;
      expect(getComputedStyle(note()).position).not.toBe('absolute');
      expect(note().textContent).toBe('\u00A0');
      pointer(draft, 'pointerup', allowed);
      expect(getComputedStyle(note()).position).toBe('absolute');
      pointer(draft, 'pointerup', allowed);
      expect(mounted.onConnect.mock.calls).toEqual([['review', 'draft']]);
      expect(mounted.find('live-edge')).toBeNull();

      pointer(handle, 'pointerdown', start);
      pointer(publish, 'pointermove', denied);
      expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe(refusal);
      expect(mounted.find('graph-scroll')?.querySelector('[role="status"]')).toBeNull();
      expect(getComputedStyle(mounted.container.querySelector('[role="status"]')!).position).not.toBe('absolute');
      pointer(publish, 'pointerup', denied);
      pointer(publish, 'pointerup', denied);
      expect(mounted.onConnect.mock.calls).toEqual([['review', 'draft'], ['review', 'publish']]);
      expect(mounted.find('live-edge')).toBeNull();
      expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe('');
    } finally {
      mounted.unmount();
    }
  });

  it('draws with C and the arrow keys, finishes with Enter and cancels with Escape', () => {
    const mounted = mountEditor();
    try {
      const draft = mounted.find('node-draft')!;
      const review = mounted.find('node-review')!;
      act(() => draft.focus());
      key(draft, 'c');
      expect(mounted.find('live-edge')).not.toBeNull();
      key(draft, 'ArrowRight');
      expect(document.activeElement).toBe(review);
      key(review, 'Escape');
      expect(mounted.find('live-edge')).toBeNull();
      expect(mounted.onConnect).not.toHaveBeenCalled();

      key(review, 'C');
      key(review, 'ArrowLeft');
      expect(document.activeElement).toBe(draft);
      key(draft, 'Enter');
      expect(mounted.onConnect.mock.calls).toEqual([['review', 'draft']]);
      expect(mounted.find('live-edge')).toBeNull();

      const publish = mounted.find('node-publish')!;
      act(() => review.focus());
      key(review, 'C');
      key(review, 'ArrowRight');
      expect(document.activeElement).toBe(publish);
      expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe(refusal);
      key(publish, 'Enter');
      expect(mounted.onConnect.mock.calls).toEqual([['review', 'draft'], ['review', 'publish']]);
      expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe('');
    } finally {
      mounted.unmount();
    }
  });

  it('offers one removal action on a selected edge, and removes an edge on Delete', () => {
    const mounted = mountEditor();
    try {
      const edge = mounted.find<SVGPathElement>('edge-review-publish')!;
      expect(mounted.find('remove-edge')).toBeNull();
      act(() => edge.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      const remove = mounted.find<HTMLButtonElement>('remove-edge')!;
      expect(remove.textContent).toBe(removeLabel);
      act(() => remove.click());
      expect(mounted.onDisconnect.mock.calls).toEqual([['review', 'publish']]);
      expect(mounted.find('remove-edge')).toBeNull();

      act(() => edge.focus());
      expect(document.activeElement).toBe(edge);
      key(edge, 'Delete');
      expect(mounted.onDisconnect.mock.calls).toEqual([['review', 'publish'], ['review', 'publish']]);
    } finally {
      mounted.unmount();
    }
  });

  it('reaches with Tab only the lines of the card the keyboard is on', () => {
    const mounted = mountEditor();
    try {
      const line = mounted.find<SVGPathElement>('edge-review-publish')!;
      expect(line.getAttribute('tabindex')).toBe('-1');
      act(() => mounted.find('node-review')!.focus());
      expect(line.getAttribute('tabindex')).toBe('0');
      act(() => line.focus());
      expect(line.getAttribute('tabindex')).toBe('0');
      act(() => mounted.find('node-publish')!.focus());
      expect(line.getAttribute('tabindex')).toBe('-1');
    } finally {
      mounted.unmount();
    }
  });

  it('leaves connection handles off a touch map and ignores touch on a hybrid device', () => {
    const touch = mountEditor({ precise: false });
    try {
      expect(touch.find('connect-review')).toBeNull();
    } finally {
      touch.unmount();
    }

    const hybrid = mountEditor();
    try {
      const review = hybrid.find('node-review')!;
      const canvas = hybrid.find('graph-canvas')!;
      const draft = hybrid.find('node-draft')!;
      const start = canvasPoint(canvas, review);
      const end = canvasPoint(canvas, draft);
      pointer(hybrid.find('connect-review')!, 'pointerdown', start, 'touch');
      pointer(draft, 'pointermove', end, 'touch');
      pointer(draft, 'pointerup', end, 'touch');
      expect(hybrid.find('live-edge')).toBeNull();
      expect(hybrid.onConnect).not.toHaveBeenCalled();
    } finally {
      hybrid.unmount();
    }
  });

  it('stacks phone tasks, displays caller copy, and opens the task without graph editing controls', () => {
    const mounted = mountEditor({ precise: false, phone: true });
    try {
      const canvas = mounted.find('graph-canvas')!;
      const draft = mounted.find('node-draft')!;
      const review = mounted.find('node-review')!;
      const draftPoint = canvasPoint(canvas, draft);
      const reviewPoint = canvasPoint(canvas, review);
      expect(reviewPoint.x).toBe(draftPoint.x);
      expect(reviewPoint.y).toBeGreaterThan(draftPoint.y);
      expect(review.textContent).toContain('Before Review');
      expect(mounted.find('connect-review')).toBeNull();
      expect(mounted.find('edge-review-publish')).toBeNull();
      act(() => review.click());
      expect(mounted.onOpen.mock.calls.map(([node]) => node.nodeId)).toEqual(['review']);
    } finally {
      mounted.unmount();
    }
  });

  it('moves focus from a hidden task to its group when the group folds', async () => {
    const phasedMap = buildHappierWorkMap({
      relationships: 'authored',
      nodes: [
        { nodeId: 'build', label: 'Build', group: true, parentNodeId: null, column: 0 },
        { nodeId: 'draft', label: 'Draft', parentNodeId: 'build', column: 0 },
      ],
    });
    const flow = (openGroupIds: ReadonlySet<string>) => renderInSurface(
      <HappierWorkMapView layout="graph" map={phasedMap} selectedNodeId={null} testIDPrefix="flow"
        accessibilityLabelForNode={(node) => node.label} openGroupIds={openGroupIds} onToggleGroup={vi.fn()} />,
    );
    const mounted = mountThroughReactNativeWeb(flow(new Set(['build'])));
    const card = (id: string) => mounted.container.querySelector<HTMLElement>(`[data-testid="flow-node-${id}"]`);
    try {
      act(() => card('draft')!.focus());
      expect(document.activeElement).toBe(card('draft'));
      await mounted.render(flow(new Set()));
      expect(card('draft')).toBeNull();
      expect(document.activeElement).toBe(card('build'));
    } finally {
      mounted.unmount();
    }
  });
});

describe('Work Map graph viewport', () => {
  it('mounts nearby cards as a 250-task graph scrolls and reveals an off-window keyboard target', () => {
    const largeMap = buildHappierWorkMap({
      relationships: 'authored',
      nodes: Array.from({ length: 250 }, (_, index) => ({
        nodeId: `task-${index}`, label: `Task ${index}`, parentNodeId: null, column: 0,
      })),
    });
    const mounted = mountThroughReactNativeWeb(renderInSurface(
      <HappierWorkMapView layout="graph" map={largeMap} selectedNodeId={null} testIDPrefix="flow"
        accessibilityLabelForNode={(node) => node.label} />,
    ));
    setGraphWidth(mounted.container, 1100);
    const card = (index: number) => mounted.container.querySelector<HTMLElement>(`[data-testid="flow-node-task-${index}"]`);
    try {
      const scroll = mounted.container.querySelector<HTMLElement>('[data-testid="flow-graph-scroll"]')!;
      expect(scroll).not.toBeNull();
      expect(card(0)).not.toBeNull();
      expect(card(100)).toBeNull();
      expect(card(249)).toBeNull();
      act(() => {
        scroll.scrollTop = 100 * 52;
        scroll.dispatchEvent(new Event('scroll'));
      });
      expect(card(0)).toBeNull();
      expect(card(100)).not.toBeNull();
      expect(card(249)).toBeNull();

      let next = 101;
      while (card(next) !== null) next++;
      const lastVisible = card(next - 1)!;
      act(() => lastVisible.focus());
      key(lastVisible, 'ArrowDown');
      expect(card(next)).not.toBeNull();
      expect(document.activeElement).toBe(card(next));
    } finally {
      mounted.unmount();
    }
  });
});
