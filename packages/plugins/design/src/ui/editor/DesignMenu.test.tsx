// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesignMenu } from './DesignMenu.js';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no layout engine: element boxes are the boundary, stubbed by class.
const boxes: Record<
  string,
  { left: number; top: number; width: number; height: number }
> = {};
const rect = ({ left, top, width, height }: (typeof boxes)[string]) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

function mount(side?: 'below' | 'beside', inRoleDialog = false, windowWidth = 1440, windowHeight = 900, role: 'menu' | 'dialog' = 'dialog') {
  const host = document.createElement('div');
  host.innerHTML = inRoleDialog ? '<div class="dce-rail r" role="dialog"></div>' : '<div class="dce-rail r"></div>';
  document.body.append(host);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      const box = Object.entries(boxes).find(([selector]) =>
        this.matches(selector),
      );
      return rect(box?.[1] ?? { left: 0, top: 0, width: 0, height: 0 });
    },
  );
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(
    windowWidth,
  );
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(
    windowHeight,
  );
  const root = createRoot(host.firstElementChild!);
  act(() =>
    root.render(
      <DesignMenu
        label="Shadow"
        role={role}
        trigger="Edit"
        triggerClassName="t"
        menuClassName="m"
        align="end"
        side={side}
      >
        {() => <p>body</p>}
      </DesignMenu>,
    ),
  );
  act(() => host.querySelector<HTMLButtonElement>('button.t')!.click());
  const menu = host.querySelector<HTMLElement>(`[role="${role}"][aria-label="Shadow"]`)!;
  return {
    menu,
    done: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of Object.keys(boxes)) delete boxes[key];
});

describe('DesignMenu placement', () => {
  it('consumes Escape so the enclosing sheet keeps its draft', () => {
    const { menu, done } = mount();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => menu.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(menu.isConnected).toBe(false);
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Shadow"]')!;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    done();
  });

  it('keeps menus fixed inside an inspector role dialog', () => {
    const { menu, done } = mount(undefined, true);
    expect(menu.style.position).toBe('fixed');
    done();
  });

  it('opens beside the inspector rail, level with its trigger', () => {
    boxes['.dce-rail'] = { left: 1144, top: 0, width: 296, height: 900 };
    boxes['button.t'] = { left: 1380, top: 390, width: 24, height: 24 };
    boxes['.m'] = { left: 0, top: 0, width: 248, height: 300 };
    const { menu, done } = mount('beside');
    expect(menu.style.position).toBe('fixed');
    expect(menu.style.right).toBe(`${1440 - 1144 + 8}px`);
    expect(menu.style.top).toBe('390px');
    done();
  });

  it('a menu that would run off the bottom of the window opens above its trigger instead', () => {
    boxes['button.t'] = { left: 1380, top: 650, width: 24, height: 24 };
    boxes['.m'] = { left: 0, top: 0, width: 232, height: 290 };
    const { menu, done } = mount();
    expect(menu.style.top).toBe(`${650 - 4 - 290}px`);
    done();
  });

  it('beside the rail, a tall menu slides up to stay inside the window', () => {
    boxes['.dce-rail'] = { left: 1144, top: 0, width: 296, height: 900 };
    boxes['button.t'] = { left: 1380, top: 700, width: 24, height: 24 };
    boxes['.m'] = { left: 0, top: 0, width: 248, height: 300 };
    const { menu, done } = mount('beside');
    expect(menu.style.top).toBe(`${900 - 8 - 300}px`);
    done();
  });

  it('lets the last action scroll into reach when the entire menu is taller than the frame', () => {
    boxes['button.t'] = { left: 180, top: 90, width: 24, height: 24 };
    boxes['.m'] = { left: 0, top: 0, width: 192, height: 317 };
    const { menu, done } = mount('below', false, 640, 280, 'menu');
    const top = Number.parseFloat(menu.style.top);
    expect(top + Number.parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(document.documentElement.clientHeight);
    expect(menu.style.overflowY).toBe('auto');
    act(() => menu.dispatchEvent(new Event('scroll')));
    expect(menu.isConnected).toBe(true);
    done();
  });

  it('an end-aligned menu wider than the room left of its trigger slides back inside a narrow window', () => {
    boxes['button.t'] = { left: 180, top: 300, width: 24, height: 24 };
    boxes['.m'] = { left: 0, top: 0, width: 250, height: 120 };
    const { menu, done } = mount('below', false, 322);
    expect([menu.style.left, menu.style.right]).toEqual(['8px', 'auto']);
    done();
  });

  it('beside falls back to below when the rail leaves no room on its left (phone)', () => {
    boxes['.dce-rail'] = { left: 0, top: 400, width: 390, height: 444 };
    boxes['button.t'] = { left: 340, top: 450, width: 24, height: 24 };
    boxes['.m'] = { left: 0, top: 0, width: 248, height: 200 };
    const { menu, done } = mount('beside');
    expect(menu.style.top).toBe(`${450 + 24 + 4}px`);
    expect(menu.style.right).toBe(`${1440 - 364}px`);
    done();
  });
});
