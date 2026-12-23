/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Rect } from '@/components/ui/code/editor/codeEditorTypes';
import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

// Real RNW, Popover placement and portal; the window size and the unstyled theme cross the test boundary.
const viewport = vi.hoisted(() => ({ width: 1024, height: 768 }));
vi.mock('react-native', async () => ({
  ...(await vi.importActual<typeof import('react-native-web')>(
    'react-native-web',
  )),
  useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
  Dimensions: {
    get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    addEventListener: () => ({ remove: () => {} }),
  },
}));
vi.mock('react-native-reanimated', async () =>
  (
    await import('@/dev/testkit/mocks/reanimated')
  ).createReanimatedWebHostsMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { SelectionToolbar } = await import('./SelectionToolbar');
const { PopoverBoundaryProvider } = await import('@/components/ui/popover');

/** jsdom has no layout: every box, the toolbar included, measures 360 × this. */
const BAR_HEIGHT = 40;

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** Where the toolbar is shown, read from the placed popover panel. */
async function placeToolbar(
  anchor: Rect,
  keepClear?: readonly Rect[],
): Promise<{ top: number; bottom: number; left: number; right: number }> {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, 360, BAR_HEIGHT),
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <SelectionToolbar
        anchor={anchor}
        keepClear={keepClear}
        onAsk={() => {}}
        onCopy={() => {}}
      />,
    ),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const panel = document.querySelector<HTMLElement>('[id^="popover-"]');
  expect(panel?.style.opacity).toBe('1');
  const top = Number.parseFloat(panel!.style.top);
  const shownTop = Number.isFinite(top)
    ? top
    : viewport.height - Number.parseFloat(panel!.style.bottom) - BAR_HEIGHT;
  const left = Number.parseFloat(panel!.style.left);
  const right = Number.parseFloat(panel!.style.right);
  const shownLeft = Number.isFinite(left) ? left : viewport.width - right - 360;
  await act(async () => root.unmount());
  return { top: shownTop, bottom: shownTop + BAR_HEIGHT, left: shownLeft, right: shownLeft + 360 };
}

/** Line 3 of a code editor at 1440: the selection's first character and its one line. */
const SELECTION = { x: 600, y: 225, width: 0, height: 22 };
/** The editor's Find box, docked at the top right of the same editor. */
const FIND_BOX = { x: 640, y: 152, width: 380, height: 34 };

describe('selection toolbar placement', () => {
  it('rises above the selection when nothing of the surface holds that band', async () => {
    const shown = await placeToolbar(SELECTION);
    expect(shown.bottom).toBeLessThanOrEqual(SELECTION.y);
  });

  it("hangs below the selection when the surface's Find box holds the band above it", async () => {
    const shown = await placeToolbar(SELECTION, [FIND_BOX]);
    expect(shown.top).toBeGreaterThanOrEqual(SELECTION.y + SELECTION.height);
  });

  it('grows into the editor when its full width fits beside the selection', async () => {
    const shown = await placeToolbar(SELECTION);
    expect(shown.left).toBe(SELECTION.x);
  });

  it('flips when its full width does not fit beside the selection', async () => {
    const nearRight = { ...SELECTION, x: 900 };
    const shown = await placeToolbar(nearRight);
    expect(shown.right).toBe(nearRight.x + 1);
  });

  it('clears the whole selection, not only its first line, when there is no room above', async () => {
    // Two selected lines at the window's top edge: the toolbar flips below the second line.
    const nearTop = { x: 600, y: 20, width: 0, height: 44 };
    const shown = await placeToolbar(nearTop);
    expect(shown.top).toBeGreaterThanOrEqual(nearTop.y + nearTop.height);
  });
});


describe('selection toolbar width', () => {
  it('keeps German Copy inside the split editor when the centered selection sits under Find', async () => {
    const editor = { x: 620, y: 120, width: 400, height: 560 };
    const selection = { x: 820, y: 225, width: 0, height: 22 };
    const find = { x: 680, y: 152, width: 320, height: 34 };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measuredRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'split-editor') {
        return new DOMRect(editor.x, editor.y, editor.width, editor.height);
      }
      if (this.id.startsWith('popover-')) return new DOMRect(0, 0, editor.width, BAR_HEIGHT);
      return measuredRect.call(this);
    });
    function ToolbarInEditor({ hasSelection }: { hasSelection: boolean }) {
      const boundary = React.useRef<HTMLDivElement>(null);
      return <div ref={boundary} data-testid="split-editor">
        <PopoverBoundaryProvider axis="horizontal" boundaryRef={boundary}>
          <SelectionToolbar
            anchor={hasSelection ? selection : null}
            keepClear={[find]}
            actions={[
              { id: 'selection-scope', label: 'Im Projekt nach Auswahl suchen', icon: 'sparkle', onPress: () => {} },
              { id: 'selection-comment', label: 'Zeilen kommentieren', icon: 'chat', onPress: () => {} },
            ]}
            onCopy={() => {}}
          />
        </PopoverBoundaryProvider>
      </div>;
    }
    try {
      await act(async () => root.render(<ToolbarInEditor hasSelection={false} />));
      await act(async () => root.render(<ToolbarInEditor hasSelection />));
      await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[id^="popover-"]')?.style.opacity).toBe('1'));
      const layout = await measureWebLayout(document.body, { viewport, edgeProbeTestIds: ['selection-toolbar-copy'] });
      const toolbar = layout.rect('selection-toolbar');
      const copy = layout.rect('selection-toolbar-copy');
      expect(toolbar.top).toBeGreaterThanOrEqual(selection.y + selection.height);
      expect(toolbar.left).toBeGreaterThanOrEqual(editor.x);
      expect(toolbar.right).toBeLessThanOrEqual(editor.x + editor.width);
      expect(copy.right).toBeLessThanOrEqual(toolbar.right);
      expect(copy.receivesPointerAtEdges?.right).toBe(true);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('keeps the complete Copy action visible beside long surface action labels', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <SelectionToolbar
          anchor={{ x: 150, y: 225, width: 0, height: 22 }}
          actions={[
            { id: 'selection-scope', label: 'Im aktuellen Projekt nach dieser Auswahl suchen', icon: 'sparkle', onPress: () => {} },
            { id: 'selection-comment', label: 'Ausgewählte Zeilen kommentieren', icon: 'chat', onPress: () => {} },
          ]}
          onCopy={() => {}}
        />,
      ));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      const layout = await measureWebLayout(document.body, { viewport });
      const toolbar = layout.rect('selection-toolbar');
      const copy = layout.rect('selection-toolbar-copy');
      expect(copy.right).toBeLessThanOrEqual(toolbar.right);
      expect(toolbar.right).toBeLessThanOrEqual(viewport.width);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
