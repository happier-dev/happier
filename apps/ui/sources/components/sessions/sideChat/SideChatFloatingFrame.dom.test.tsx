/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';

import { SideChatFloatingFrame } from './SideChatFloatingFrame.web';

function dispatchPointer(target: EventTarget, type: string, init: Partial<PointerEventInit>) {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const event = new EventCtor(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
  Object.defineProperty(event, 'isPrimary', { value: init.isPrimary ?? true });
  target.dispatchEvent(event);
}

describe('SideChatFloatingFrame (web) commit cost contract', () => {
  const viewport: FrameRect = { x: 0, y: 0, width: 1200, height: 800 };
  const initialRect: FrameRect = { x: 100, y: 100, width: 420, height: 480 };

  it('suppresses zero-delta drag-end commits and emits one commit for a real move', async () => {
    const onCommit = vi.fn();
    const onFocus = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    function Harness() {
      const headerRef = React.useRef<HTMLDivElement>(null);
      return (
        <SideChatFloatingFrame
          rect={initialRect}
          viewport={viewport}
          order={1}
          minWidth={320}
          minHeight={200}
          headerHeight={40}
          dragRegionRef={headerRef}
          onFocus={onFocus}
          onCommit={onCommit}
        >
          <div ref={headerRef} data-testid="drag-header">
            Header
          </div>
        </SideChatFloatingFrame>
      );
    }

    try {
      await act(async () => root.render(<Harness />));
      const header = container.querySelector<HTMLElement>('[data-testid="drag-header"]')!;
      const frame = header.parentElement!;
      const initialTransform = frame.style.transform;
      frame.setPointerCapture = vi.fn();

      // Zero-delta pointer click on drag header must NOT commit geometry.
      await act(async () => {
        dispatchPointer(header, 'pointerdown', { button: 0, clientX: 150, clientY: 120, pointerId: 1 });
        dispatchPointer(header, 'pointerup', { button: 0, clientX: 150, clientY: 120, pointerId: 1 });
      });
      expect(onCommit).toHaveBeenCalledTimes(0);

      // Real non-zero move commits exactly once with the updated rect.
      await act(async () => {
        dispatchPointer(header, 'pointerdown', { button: 0, clientX: 150, clientY: 120, pointerId: 2 });
        dispatchPointer(header, 'pointermove', { button: 0, clientX: 190, clientY: 145, pointerId: 2 });
        dispatchPointer(header, 'pointercancel', { pointerId: 3, isPrimary: false });
        dispatchPointer(header, 'pointerup', { button: 0, clientX: 190, clientY: 145, pointerId: 2 });
      });
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith({ x: 140, y: 125, width: 420, height: 480 });

      await act(async () => {
        dispatchPointer(header, 'pointerdown', { button: 0, clientX: 150, clientY: 120, pointerId: 4 });
        dispatchPointer(header, 'pointermove', { button: 0, clientX: 220, clientY: 200, pointerId: 4 });
        dispatchPointer(header, 'pointercancel', { pointerId: 4 });
      });
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(frame.style.transform).toBe(initialTransform);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
  it('resizes from its edges on one axis and from its corners on both, keeping the opposite edges', async () => {
    const onCommit = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function Harness() {
      const headerRef = React.useRef<HTMLDivElement>(null);
      return (
        <SideChatFloatingFrame rect={initialRect} viewport={viewport} order={1}
          minWidth={320} minHeight={200} headerHeight={40} dragRegionRef={headerRef} onFocus={vi.fn()} onCommit={onCommit}>
          <div ref={headerRef}>Header</div>
        </SideChatFloatingFrame>
      );
    }
    const drag = async (edge: string, dx: number, dy: number, pointerId: number) => {
      const handle = container.querySelector<HTMLElement>(`[data-floating-window-resize="${edge}"]`);
      expect(handle, edge).not.toBeNull();
      handle!.setPointerCapture = vi.fn();
      await act(async () => {
        dispatchPointer(handle!, 'pointerdown', { button: 0, clientX: 300, clientY: 300, pointerId });
        dispatchPointer(handle!, 'pointermove', { button: 0, clientX: 300 + dx, clientY: 300 + dy, pointerId });
        dispatchPointer(handle!, 'pointerup', { button: 0, clientX: 300 + dx, clientY: 300 + dy, pointerId });
      });
      return onCommit.mock.calls.at(-1)?.[0];
    };
    try {
      await act(async () => root.render(<Harness />));
      // Every edge and corner offers a resize, with the cursor that names its direction.
      for (const [edge, cursor] of [['e', 'ew-resize'], ['w', 'ew-resize'], ['s', 'ns-resize'], ['n', 'ns-resize'],
        ['se', 'nwse-resize'], ['nw', 'nwse-resize'], ['ne', 'nesw-resize'], ['sw', 'nesw-resize']] as const) {
        expect(container.querySelector<HTMLElement>(`[data-floating-window-resize="${edge}"]`)?.style.cursor, edge).toBe(cursor);
      }
      expect(await drag('e', 50, 70, 1)).toEqual({ x: 100, y: 100, width: 470, height: 480 });
      expect(await drag('s', 50, -30, 2)).toEqual({ x: 100, y: 100, width: 420, height: 450 });
      expect(await drag('w', -40, 0, 3)).toEqual({ x: 60, y: 100, width: 460, height: 480 });
      expect(await drag('n', 0, 30, 4)).toEqual({ x: 100, y: 130, width: 420, height: 450 });
      expect(await drag('se', 20, 20, 5)).toEqual({ x: 100, y: 100, width: 440, height: 500 });
      expect(onCommit).toHaveBeenCalledTimes(5);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
