// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  DesignAlignBar,
  DesignAutoLayoutPad,
  designAutoLayoutCell,
} from './designArrangeControls.js';
import { DesignBrandLockSection } from './designBrandLock.js';
import { DesignImageSection, designCropWindow } from './designImageSection.js';
import { DesignVectorSections } from './designVectorSection.js';

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});
const roots: Array<{ root: Root; container: HTMLElement }> = [];
afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

function render(node: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  act(() => root.render(node));
  const named = (name: string) =>
    container.querySelector<HTMLElement>(`[aria-label="${name}"]`);
  const radio = (group: string, text: string) =>
    [
      ...(named(group)?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ??
        []),
    ].find(
      (button) =>
        (button.getAttribute('aria-label') ?? button.textContent) === text,
    )!;
  const press = (element: HTMLElement | null | undefined) =>
    act(() => element!.click());
  const type = (name: string, value: string) =>
    act(() => {
      const input = named(name) as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
  return { container, named, radio, press, type };
}

describe('Align & Distribute bar', () => {
  it('names each arrangement and hands it to the canvas, with distribute needing three layers', () => {
    const onArrange = vi.fn();
    const two = render(<DesignAlignBar count={2} onArrange={onArrange} />);
    two.press(two.named('Align left'));
    two.press(two.named('Align vertical centres'));
    expect(onArrange.mock.calls).toEqual([['left'], ['middle']]);
    expect(
      (two.named('Distribute horizontally') as HTMLButtonElement).disabled,
    ).toBe(true);
    const three = render(<DesignAlignBar count={3} onArrange={onArrange} />);
    three.press(three.named('Distribute vertically'));
    expect(onArrange).toHaveBeenLastCalledWith('vertical');
  });
});

describe('Auto layout alignment pad', () => {
  it.each([
    ['row-reverse', 'Top right', 'Top left'],
    ['column-reverse', 'Bottom left', 'Top left'],
    ['column-reverse !important', 'Bottom left', 'Top left'],
  ])('highlights and writes physical edges for %s', (direction, initial, target) => {
    const styles = { display: 'flex', 'flex-direction': direction, 'justify-content': 'flex-start', 'align-items': 'flex-start' };
    const onPatch = vi.fn();
    const pad = render(<DesignAutoLayoutPad styles={styles} onPatch={onPatch} />);
    expect(pad.radio('Alignment', initial).getAttribute('aria-checked')).toBe('true');
    pad.press(pad.radio('Alignment', target));
    expect(onPatch).toHaveBeenCalledExactlyOnceWith({ 'justify-content': 'flex-end', 'align-items': 'flex-start' });
    const reopened = render(<DesignAutoLayoutPad styles={{ ...styles, ...onPatch.mock.calls[0]![0] }} />);
    expect(reopened.radio('Alignment', target).getAttribute('aria-checked')).toBe('true');
  });

  it('reads and writes justify-content on the main axis and align-items across it', () => {
    expect(
      designAutoLayoutCell({
        display: 'flex',
        'justify-content': 'flex-end',
        'align-items': 'center',
      }),
    ).toEqual({ x: 2, y: 1 });
    expect(
      designAutoLayoutCell({
        display: 'flex',
        'flex-direction': 'column',
        'justify-content': 'center',
      }),
    ).toEqual({ x: 0, y: 1 });
    expect(
      designAutoLayoutCell({
        display: 'flex',
        'justify-content': 'space-between',
      }),
    ).toEqual({ x: undefined, y: 0 });
    const onPatch = vi.fn();
    const row = render(
      <DesignAutoLayoutPad styles={{ display: 'flex' }} onPatch={onPatch} />,
    );
    expect(
      row.radio('Alignment', 'Top left').getAttribute('aria-checked'),
    ).toBe('true');
    row.press(row.radio('Alignment', 'Bottom right'));
    expect(onPatch).toHaveBeenLastCalledWith({
      'justify-content': 'flex-end',
      'align-items': 'flex-end',
    });
    const column = render(
      <DesignAutoLayoutPad
        styles={{ display: 'flex', 'flex-direction': 'column' }}
        onPatch={onPatch}
      />,
    );
    column.press(column.radio('Alignment', 'Bottom center'));
    expect(onPatch).toHaveBeenLastCalledWith({
      'justify-content': 'flex-end',
      'align-items': 'center',
    });
    const grid = render(
      <DesignAutoLayoutPad styles={{ display: 'grid' }} onPatch={onPatch} />,
    );
    grid.press(grid.radio('Alignment', 'Center right'));
    expect(onPatch).toHaveBeenLastCalledWith({
      'justify-items': 'end',
      'align-items': 'center',
    });
  });
});

describe('Image framing', () => {
  const image = { width: 1600, height: 1000 };
  it('writes Cover or Contain as object-fit and the focal point as object-position', () => {
    const onPatch = vi.fn();
    const view = render(
      <DesignImageSection
        styles={{}}
        src={null}
        box={{ width: 296, height: 296 }}
        onPatch={onPatch}
      />,
    );
    // An image without object-fit fills its box: neither choice is claimed until one is picked.
    expect(view.radio('Fit', 'Cover').getAttribute('aria-checked')).toBe(
      'false',
    );
    view.press(view.radio('Fit', 'Contain'));
    expect(onPatch).toHaveBeenLastCalledWith({ 'object-fit': 'contain' });
    expect(
      view.radio('Focal point', 'Middle center').getAttribute('aria-checked'),
    ).toBe('true');
    view.press(view.radio('Focal point', 'Middle right'));
    expect(onPatch).toHaveBeenLastCalledWith({ 'object-position': '100% 50%' });
    const placed = render(
      <DesignImageSection
        styles={{ 'object-position': 'left top' }}
        src={null}
        box={image}
        onPatch={onPatch}
      />,
    );
    expect(
      placed.radio('Focal point', 'Top left').getAttribute('aria-checked'),
    ).toBe('true');
    expect(placed.container.textContent).toContain('Top left');
  });

  it('shows the authored cover crop and lets a nearby preset replace it in one press', () => {
    const onPatch = vi.fn();
    const view = render(<DesignImageSection
      styles={{ 'object-fit': 'cover', 'object-position': '25% 80%' }}
      src="blob:test"
      box={{ width: 296, height: 296 }}
      onPatch={onPatch}
    />);
    const photo = view.container.querySelector('img')!;
    Object.defineProperties(photo, {
      naturalWidth: { value: image.width },
      naturalHeight: { value: image.height },
    });
    act(() => photo.dispatchEvent(new Event('load')));
    expect(view.container.querySelector<HTMLElement>('.crop')!.style.left).toBe('9.38%');
    const bottomLeft = view.radio('Focal point', 'Bottom left');
    expect(bottomLeft.getAttribute('aria-checked')).toBe('false');
    view.press(bottomLeft);
    expect(onPatch).toHaveBeenCalledExactlyOnceWith({ 'object-position': '0% 100%' });
  });

  it('draws the live crop window the frame shows of the image', () => {
    // A 1.6 image in a square box under Cover keeps 62.5 % of its width, slid to the focal point.
    expect(
      designCropWindow(image, { width: 296, height: 296 }, 'cover', {
        x: 100,
        y: 50,
      }),
    ).toEqual({ left: 37.5, top: 0, width: 62.5, height: 100 });
    expect(
      designCropWindow(image, { width: 296, height: 296 }, 'cover', {
        x: 0,
        y: 50,
      }),
    ).toMatchObject({ left: 0 });
    expect(
      designCropWindow(image, { width: 296, height: 296 }, 'contain', {
        x: 100,
        y: 50,
      }),
    ).toEqual({ left: 0, top: 0, width: 100, height: 100 });
  });

  it('offers Replace only where the image can be swapped', () => {
    const onReplace = vi.fn();
    const view = render(
      <DesignImageSection
        styles={{}}
        src={null}
        box={null}
        onPatch={vi.fn()}
        onReplace={onReplace}
      />,
    );
    view.press(view.named('Replace image'));
    expect(onReplace).toHaveBeenCalledTimes(1);
    const readOnly = render(
      <DesignImageSection styles={{}} src={null} box={null} />,
    );
    expect(readOnly.named('Replace image')).toBeNull();
    expect(readOnly.radio('Fit', 'Contain').disabled).toBe(true);
  });
});

describe('SVG Stroke and Fill', () => {
  const arrow = {
    fill: 'none',
    stroke: 'var(--sc-accent)',
    'stroke-width': '6px',
    'stroke-linecap': 'round',
  };
  it('steps the width, picks caps and writes a dashed stroke as stroke-dasharray and stroke-dashoffset', () => {
    const onPatch = vi.fn();
    const view = render(
      <DesignVectorSections
        styles={arrow}
        attributes={{}}
        tokens={{ '--sc-accent': '#E2603A' }}
        onPatch={onPatch}
      />,
    );
    view.press(view.named('Thicker'));
    expect(onPatch).toHaveBeenLastCalledWith({ 'stroke-width': '7px' });
    view.press(view.named('Thinner'));
    expect(onPatch).toHaveBeenLastCalledWith({ 'stroke-width': '5px' });
    view.press(view.radio('Caps', 'Square caps'));
    expect(onPatch).toHaveBeenLastCalledWith({ 'stroke-linecap': 'square' });
    expect(view.named('Dash')).toBeNull();
    view.press(view.radio('Stroke style', 'Dashed'));
    expect(onPatch).toHaveBeenLastCalledWith({
      'stroke-dasharray': '14 10',
      'stroke-dashoffset': '0',
    });
    expect((view.named('Fill') as HTMLInputElement).value).toBe('None');
  });

  it('edits Dash, Gap and Offset of a dashed stroke and returns to Solid', () => {
    const onPatch = vi.fn();
    const view = render(
      <DesignVectorSections
        styles={{ ...arrow, 'stroke-dasharray': '14 10' }}
        attributes={{}}
        tokens={{}}
        onPatch={onPatch}
      />,
    );
    expect(
      view.radio('Stroke style', 'Dashed').getAttribute('aria-checked'),
    ).toBe('true');
    view.type('Gap', '6');
    expect(onPatch).toHaveBeenLastCalledWith({
      'stroke-dasharray': '14 6',
      'stroke-dashoffset': '0',
    });
    view.type('Offset', '4');
    expect(onPatch).toHaveBeenLastCalledWith({
      'stroke-dasharray': '14 10',
      'stroke-dashoffset': '4',
    });
    view.press(view.radio('Stroke style', 'Solid'));
    expect(onPatch).toHaveBeenLastCalledWith({
      'stroke-dasharray': 'none',
    });
  });

  it('removes the vector fill to None', () => {
    const onPatch = vi.fn();
    const view = render(
      <DesignVectorSections
        styles={{ fill: '#D9D9DE', stroke: 'none' }}
        attributes={{}}
        tokens={{}}
        onPatch={onPatch}
      />,
    );
    view.press(view.named('Remove fill'));
    expect(onPatch).toHaveBeenLastCalledWith({ fill: 'none' });
  });
});

describe('Brand lock', () => {
  it('moves the lock choice by keyboard and keeps the arrow away from the canvas', () => {
    const onLock = vi.fn();
    const onCanvasArrow = vi.fn();
    render(<div onKeyDown={onCanvasArrow}><DesignBrandLockSection lock={null} onLock={onLock} /></div>);
    const choices = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const unlocked = choices.find(button => button.textContent === 'Unlocked')!;
    const styleLocked = choices.find(button => button.textContent === 'Style locked')!;
    unlocked.focus();
    act(() => unlocked.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
    expect(onLock).toHaveBeenLastCalledWith('content');
    expect(document.activeElement).toBe(styleLocked);
    expect(onCanvasArrow).not.toHaveBeenCalled();
  });

  it('writes data-design-lock through one choice, and unlocks only where the host confirms it', () => {
    const onLock = vi.fn();
    const view = render(<DesignBrandLockSection lock={null} onLock={onLock} />);
    view.press(view.radio('Keep unchanged', 'Style locked'));
    expect(onLock).toHaveBeenLastCalledWith('content');
    view.press(view.radio('Keep unchanged', 'Full lock'));
    expect(onLock).toHaveBeenLastCalledWith('full');
    const locked = render(
      <DesignBrandLockSection lock="full" onLock={onLock} />,
    );
    expect(
      locked.radio('Keep unchanged', 'Full lock').getAttribute('aria-checked'),
    ).toBe('true');
    expect(locked.radio('Keep unchanged', 'Unlocked').disabled).toBe(true);
    const unlockable = render(
      <DesignBrandLockSection lock="full" onLock={onLock} onUnlock={vi.fn()} />,
    );
    expect(unlockable.radio('Keep unchanged', 'Unlocked').disabled).toBe(false);
  });
});
