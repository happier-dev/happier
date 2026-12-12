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
          collapsed={false}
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
});
