// @vitest-environment jsdom
import { act, Profiler, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { inlineDesignCascade } from '../../artifacts/designCode.js';
import { importDesignHtml } from '../../artifacts/designMarkup.js';
import { DesignFrameV1Schema, editLayers } from '../../artifacts/designWorkV1.js';
import { DesignFillRow } from './designFillEditor.js';

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const tokens = {
  '--sc-card': '#ffffff',
  '--sc-primary': '#1f6feb',
  '--sc-radius': '12px',
};
type Patch = Record<string, string | null>;

/** The real row inside a host that applies each patch to its styles, as the Work does after `set_styles`. */
async function mount(
  initial: Record<string, string>,
  options: { readOnly?: boolean } = {},
) {
  const container = document.createElement('div');
  container.className = 'dce';
  document.body.append(container);
  const patches: Patch[] = [];
  /** The canvas preview calls, in order; `null` ends the preview. */
  const previews: Array<Record<string, string> | null> = [];
  const commits = vi.fn();
  function Host() {
    const [styles, setStyles] = useState(initial);
    const onPatch = (patch: Patch) => {
      patches.push(patch);
      setStyles((current) => {
        const next = { ...current };
        for (const [property, value] of Object.entries(patch)) {
          if (value === null) delete next[property];
          else next[property] = value;
        }
        return next;
      });
    };
    return (
      <Profiler id="fill" onRender={commits}>
        <DesignFillRow
          styles={styles}
          tokens={tokens}
          {...(options.readOnly ? {} : { onPatch, onPreview: (preview: Record<string, string> | null) => { previews.push(preview); } })}
        />
      </Profiler>
    );
  }
  const root = createRoot(container);
  await act(async () => root.render(<Host />));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const dialog = () =>
    container.querySelector<HTMLElement>('[role="dialog"][aria-label="Fill"]');
  const kind = (name: string) =>
    [...dialog()!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (button) => button.textContent === name,
    )!;
  const row = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Fill"]')!;
  return {
    container,
    patches,
    previews,
    commits,
    dialog,
    kind,
    row,
    open: () => act(async () => row().click()),
    press: (element: Element) =>
      act(async () => (element as HTMLElement).click()),
  };
}

function pointer(type: string, target: EventTarget, x: number, y = 0) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    buttons: type === 'pointerup' ? 0 : 1,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  target.dispatchEvent(event);
}

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.focus();
    input.blur();
  });
}

function boxed(element: Element, left: number, width: number) {
  element.getBoundingClientRect = () => ({
    left,
    width,
    top: 0,
    height: 10,
    right: left + width,
    bottom: 10,
    x: left,
    y: 0,
    toJSON: () => ({}),
  });
}

describe('Fill editor', () => {
  it('ends the row with the colour’s opacity, which a new colour keeps', async () => {
    const f = await mount({ background: 'var(--sc-card)' });
    const opacity = () => f.container.querySelector<HTMLInputElement>('input[aria-label="Fill opacity"]')!;
    expect(opacity().value).toBe('100');
    await typeInto(opacity(), '40');
    expect(f.patches.at(-1)).toEqual({ background: 'color-mix(in srgb, var(--sc-card) 40%, transparent)' });
    expect(f.row().textContent).toContain('--card');
    expect(opacity().value).toBe('40');
    await f.open();
    await f.press([...f.dialog()!.querySelectorAll('[role="menuitemradio"]')].find((row) => row.textContent?.includes('--primary'))!);
    expect(f.patches.at(-1)).toEqual({ background: 'color-mix(in srgb, var(--sc-primary) 40%, transparent)' });
    await typeInto(opacity(), '100');
    expect(f.patches.at(-1)).toEqual({ background: 'var(--sc-primary)' });
  });

  it('names the fill on its row and switches Token | Solid | Linear | Radial | Conic, one set_styles each', async () => {
    const f = await mount({ background: 'var(--sc-card)' });
    expect(f.row().textContent).toContain('--card');
    await f.open();
    expect(f.dialog()).not.toBeNull();
    expect(f.kind('Token').getAttribute('aria-checked')).toBe('true');
    await f.press(f.kind('Linear'));
    expect(f.patches.at(-1)).toEqual({
      background:
        'linear-gradient(180deg, var(--sc-card) 0%, transparent 100%)',
    });
    expect(f.row().textContent).toContain('Linear · 180°');
    await f.press(
      [...f.dialog()!.querySelectorAll('button')].find(
        (button) => button.textContent === '45°',
      )!,
    );
    expect(f.patches.at(-1)).toEqual({
      background:
        'linear-gradient(45deg, var(--sc-card) 0%, transparent 100%)',
    });
    await typeInto(
      f.dialog()!.querySelector<HTMLInputElement>('input[aria-label="Angle"]')!,
      '212',
    );
    expect(f.patches.at(-1)).toEqual({
      background:
        'linear-gradient(212deg, var(--sc-card) 0%, transparent 100%)',
    });
    await f.press(f.kind('Conic'));
    expect(f.patches.at(-1)).toEqual({
      background:
        'conic-gradient(from 212deg at 50% 50%, var(--sc-card) 0%, transparent 100%)',
    });
    await f.press(f.kind('Radial'));
    expect(f.patches.at(-1)).toEqual({
      background:
        'radial-gradient(circle at 50% 50%, var(--sc-card) 0%, transparent 100%)',
    });
    expect(f.dialog()!.querySelector('input[aria-label="Angle"]')).toBeNull();
    await f.press(f.kind('Solid'));
    expect(f.patches.at(-1)).toEqual({ background: '#ffffff' });
    await f.press(f.kind('Token'));
    const rows = [
      ...f
        .dialog()!
        .querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ];
    expect(rows.map((row) => row.textContent)).not.toEqual(
      expect.arrayContaining([expect.stringContaining('--radius')]),
    );
    await f.press(rows.find((row) => row.textContent?.includes('--primary'))!);
    expect(f.patches.at(-1)).toEqual({ background: 'var(--sc-primary)' });
    expect(f.patches).toHaveLength(7);
  });

  it('a gradient in background-image keeps its colour layer: Solid clears the gradient and writes the colour where it lives', async () => {
    const f = await mount({
      'background-image': 'linear-gradient(90deg, red 0%, blue 100%)',
      'background-color': '#000000',
    });
    expect(f.row().textContent).toContain('Linear · 90°');
    await f.open();
    await f.press(f.kind('Solid'));
    expect(f.patches).toEqual([
      { 'background-image': 'none', 'background-color': 'red' },
    ]);
  });

  it.each(['Solid', 'Token'])('replaces a class gradient with %s over the inline colour layer', async (kind) => {
    const tree = importDesignHtml('<div class="card" style="background-color: black">Card</div>');
    const layerId = tree.roots[0]!;
    const gradient = 'linear-gradient(90deg, red 0%, blue 100%)';
    const frame = DesignFrameV1Schema.parse({
      frameId: 'card', frameRevision: 1, styles: {}, layerTree: tree,
      stylesheet: `.card { background-image: ${gradient} }`,
    });
    const effective = (next: typeof frame) => inlineDesignCascade(next).get(layerId)!;
    const f = await mount(effective(frame));
    await f.open();
    await f.press(f.kind(kind));
    if (kind === 'Token') {
      const row = [...f.dialog()!.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('--primary'))!;
      await f.press(row);
    }
    const edited = editLayers(frame, [{ op: 'set_styles', nodeId: layerId, styles: f.patches[0]! }], 2);
    const reopened = DesignFrameV1Schema.parse(JSON.parse(JSON.stringify(edited.frame)));
    const expected = {
      'background-image': 'none',
      'background-color': kind === 'Solid' ? 'red' : 'var(--sc-primary)',
    };
    expect(effective(reopened)).toMatchObject(expected);
    const undo = editLayers(reopened, edited.inverse, 3);
    expect(effective(undo.frame)).toMatchObject({
      'background-image': gradient, 'background-color': 'black',
    });
    expect(effective(editLayers(undo.frame, undo.inverse, 4).frame)).toMatchObject(expected);
  });

  it('edits stops in place: a press on the bar adds one, each row edits its position, colour or token, and removes it', async () => {
    const f = await mount({
      background: 'linear-gradient(90deg, #000000 0%, #ffffff 100%)',
    });
    await f.open();
    const bar = f
      .dialog()!
      .querySelector<HTMLElement>('[data-design-fill-bar]')!;
    boxed(bar, 100, 200);
    await act(async () => {
      pointer('pointerdown', bar, 150);
      pointer('pointerup', window, 150);
    });
    expect(f.patches.at(-1)).toEqual({
      background:
        'linear-gradient(90deg, #000000 0%, color-mix(in srgb, #000000, #ffffff 25%) 25%, #ffffff 100%)',
    });
    const position = f
      .dialog()!
      .querySelector<HTMLInputElement>('input[aria-label="Stop 2 position"]')!;
    await typeInto(position, '40');
    expect(f.patches.at(-1)!.background).toBe(
      'linear-gradient(90deg, #000000 0%, color-mix(in srgb, #000000, #ffffff 25%) 40%, #ffffff 100%)',
    );
    await f.press(
      f.dialog()!.querySelector('button[aria-label="Stop 3 token"]')!,
    );
    await f.press(
      [
        ...f
          .dialog()!
          .querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
      ].find((row) => row.textContent?.includes('--primary'))!,
    );
    expect(f.patches.at(-1)!.background).toBe(
      'linear-gradient(90deg, #000000 0%, color-mix(in srgb, #000000, #ffffff 25%) 40%, var(--sc-primary) 100%)',
    );
    await f.press(
      f.dialog()!.querySelector('button[aria-label="Remove stop 2"]')!,
    );
    expect(f.patches.at(-1)!.background).toBe(
      'linear-gradient(90deg, #000000 0%, var(--sc-primary) 100%)',
    );
    // Two stops are the least a gradient has.
    expect(
      f.dialog()!.querySelector('button[aria-label^="Remove stop"]'),
    ).toBeNull();
  });

  it('steps a numeric stop by ten with Shift and clamps it to the existing stop range', async () => {
    const f = await mount({ background: 'linear-gradient(90deg, #000000 0%, #ffffff 95%)' });
    await f.open();
    const position = f.dialog()!.querySelector<HTMLInputElement>('input[aria-label="Stop 2 position"]')!;
    await act(async () => {
      position.focus();
      position.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowUp', shiftKey: true }));
      position.blur();
    });
    expect(f.patches).toEqual([{ background: 'linear-gradient(90deg, #000000 0%, #ffffff 100%)' }]);
  });

  it('previews an angle-field pull on the canvas and clears that preview on cancel or commit', async () => {
    const f = await mount({ background: 'linear-gradient(90deg, #000000 0%, #ffffff 100%)' });
    await f.open();
    const angle = f.dialog()!.querySelector<HTMLInputElement>('input[aria-label="Angle"]')!;
    const lead = angle.closest('.dce-f')!.querySelector('i')!;
    const mouse = (name: string, clientX: number) => lead.dispatchEvent(new MouseEvent(name, {
      bubbles: true, clientX, button: 0, buttons: name === 'mouseup' ? 0 : 1,
    }));
    await act(async () => {
      mouse('mousedown', 20);
      mouse('mousemove', 28);
    });
    expect(f.previews.at(-1)).toEqual({ background: 'linear-gradient(92deg, #000000 0%, #ffffff 100%)' });
    expect(f.patches).toEqual([]);
    await act(async () => {
      mouse('contextmenu', 28);
      mouse('mouseup', 28);
    });
    expect(f.previews.at(-1)).toBeNull();
    expect(f.patches).toEqual([]);
    expect(angle.value).toBe('90');

    await act(async () => {
      mouse('mousedown', 20);
      mouse('mousemove', 28);
      mouse('mouseup', 28);
    });
    expect(f.previews.at(-1)).toBeNull();
    expect(f.patches).toEqual([{ background: 'linear-gradient(92deg, #000000 0%, #ffffff 100%)' }]);
    expect(angle.value).toBe('92');
  });

  it('a stop drag and a dial drag preview with no React commit and write once on release; the angle field follows', async () => {
    const f = await mount({
      background: 'linear-gradient(90deg, #000000 0%, #ffffff 100%)',
    });
    await f.open();
    const bar = f
      .dialog()!
      .querySelector<HTMLElement>('[data-design-fill-bar]')!;
    boxed(bar, 100, 200);
    const stop = f
      .dialog()!
      .querySelector<HTMLElement>('[aria-label="Stop 1"]')!;
    const before = f.commits.mock.calls.length;
    await act(async () => {
      pointer('pointerdown', stop, 100);
      for (let x = 102; x <= 160; x += 2) pointer('pointermove', window, x);
    });
    expect(f.commits.mock.calls.length).toBe(before);
    expect(stop.style.left).toBe('30%');
    expect(f.patches).toEqual([]);
    // The canvas previews the same gradient live, through the editor's in-place layer preview.
    expect(f.previews.at(-1)).toEqual({ background: 'linear-gradient(90deg, #000000 30%, #ffffff 100%)' });
    await act(async () => pointer('pointerup', window, 160));
    // The preview ends before the one write, so the committed value is what the canvas then draws.
    expect(f.previews.at(-1)).toBeNull();
    expect(f.patches).toEqual([
      { background: 'linear-gradient(90deg, #000000 30%, #ffffff 100%)' },
    ]);

    const dial = f
      .dialog()!
      .querySelector<HTMLElement>('[role="slider"][aria-label="Angle dial"]')!;
    dial.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 40,
      height: 40,
      right: 40,
      bottom: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const angle = f
      .dialog()!
      .querySelector<HTMLInputElement>('input[aria-label="Angle"]')!;
    expect(angle.getAttribute('data-design-gradient-follow')).toBe(
      'background',
    );
    const settled = f.commits.mock.calls.length;
    await act(async () => {
      pointer('pointerdown', dial, 40, 20);
      pointer('pointermove', window, 20, 40);
    });
    expect(f.commits.mock.calls.length).toBe(settled);
    expect(angle.value).toBe('180');
    expect(f.row().textContent).toContain('Linear · 180°');
    expect(f.previews.at(-1)).toEqual({ background: 'linear-gradient(180deg, #000000 30%, #ffffff 100%)' });
    await act(async () => pointer('pointerup', window, 20, 40));
    expect(f.previews.at(-1)).toBeNull();
    expect(f.patches.at(-1)).toEqual({
      background: 'linear-gradient(180deg, #000000 30%, #ffffff 100%)',
    });
    expect(f.patches).toHaveLength(2);
  });

  it('closing the editor mid-drag ends the canvas preview and writes nothing', async () => {
    const f = await mount({ background: 'linear-gradient(90deg, #000000 0%, #ffffff 100%)' });
    await f.open();
    const bar = f.dialog()!.querySelector<HTMLElement>('[data-design-fill-bar]')!;
    boxed(bar, 100, 200);
    const stop = f.dialog()!.querySelector<HTMLElement>('[aria-label="Stop 1"]')!;
    await act(async () => { pointer('pointerdown', stop, 100); pointer('pointermove', window, 160); });
    expect(f.previews.at(-1)).not.toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(f.dialog()).toBeNull();
    expect(f.previews.at(-1)).toBeNull();
    await act(async () => pointer('pointerup', window, 160));
    expect(f.patches).toEqual([]);
  });

  it('is read-only for a viewer: the row shows the fill and opens nothing', async () => {
    const f = await mount(
      {
        background: 'conic-gradient(from 90deg at 50% 50%, red 0%, blue 100%)',
      },
      { readOnly: true },
    );
    expect(f.row().textContent).toContain('Conic · 90°');
    expect(f.row().disabled).toBe(true);
  });
});
