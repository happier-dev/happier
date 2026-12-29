// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { NewSessionDockMoveFrame, type NewSessionDockMove } from './NewSessionDockMoveFrame.web';
import { resolveNewSessionDockMoveGeometry } from './newSessionDockMove';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The dock rests at x 400, y 600 and is 600 x 280 in a 1440 x 900 window; its card starts 100 below its top.
const SEAT = { x: 400, y: 600, width: 600, height: 280 };
const AVAILABLE = { x: 0, y: 0, width: 1440, height: 900 };

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let move: NewSessionDockMove | null = null;
let lifts: boolean[] = [];

function Dock(props: Readonly<{ enabled?: boolean }>) {
  const card = React.useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = React.useState<NewSessionDockMove | null>(null);
  move = offset;
  return (
    <NewSessionDockMoveFrame enabled={props.enabled !== false} seat={SEAT} geometry={resolveNewSessionDockMoveGeometry(SEAT, AVAILABLE, offset)} offset={offset}
      cardRef={card} onMove={setOffset} onLifted={(next) => { lifts.push(next); }}>
      <div data-testid="name-line">Release captain<button type="button" data-testid="delete">Delete</button><div role="radio" data-testid="choice">From build box</div></div>
      <div ref={card} data-testid="card">Prompt</div>
    </NewSessionDockMoveFrame>
  );
}

const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const pointer = (type: string, target: Element, x: number, y: number) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
  return React.act(async () => { target.dispatchEvent(event); });
};
const drag = async (id: string, dx: number, dy: number) => {
  const target = byId(id);
  await pointer('pointerdown', target, 700, 620);
  await pointer('pointermove', target, 700 + dx, 620 + dy);
  await pointer('pointerup', target, 700 + dx, 620 + dy);
};

beforeEach(async () => {
  vi.stubGlobal('requestAnimationFrame', (paint: FrameRequestCallback) => { paint(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  move = null;
  lifts = [];
  vi.unstubAllGlobals();
});

it('moves by the space above its card and stays where it is left', async () => {
  await React.act(async () => root.render(<Dock />));
  await drag('name-line', -120, -200);
  expect(move).toEqual({ x: -120, y: -200 });
  expect(lifts).toEqual([true, false]);
  // A second drag continues from there.
  await drag('name-line', 20, 0);
  expect(move).toEqual({ x: -100, y: -200 });
});

it('never leaves the window, whichever way it is pulled', async () => {
  await React.act(async () => root.render(<Dock />));
  await drag('name-line', -5000, -5000);
  expect(move).toEqual({ x: -SEAT.x, y: -SEAT.y });
  await drag('name-line', 9000, 9000);
  expect(move).toEqual({ x: AVAILABLE.width - SEAT.width - SEAT.x, y: AVAILABLE.height - SEAT.height - SEAT.y });
});

it('returns to its seat when dropped back on it, or on a double click', async () => {
  await React.act(async () => root.render(<Dock />));
  await drag('name-line', -120, -200);
  await drag('name-line', 115, 195);
  expect(move).toBeNull();
  await drag('name-line', -120, -200);
  await React.act(async () => { byId('name-line').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(move).toBeNull();
});

it('leaves the card, its controls and a phone dock alone', async () => {
  await React.act(async () => root.render(<Dock />));
  await drag('card', -120, -200);
  expect(move).toBeNull();
  await drag('choice', -120, -200);
  await drag('delete', -120, -200);
  expect(move).toBeNull();
  await React.act(async () => root.render(<Dock enabled={false} />));
  await drag('name-line', -120, -200);
  expect(move).toBeNull();
});
