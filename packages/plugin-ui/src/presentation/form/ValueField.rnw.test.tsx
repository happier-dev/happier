import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb, type RnwMount } from '../../rnwMount.testSupport.js';
import { HappierValueField, type HappierValueFieldProps } from './ValueField.js';

const mounts: RnwMount[] = [];
afterEach(() => {
  for (const mount of mounts.splice(0)) mount.unmount();
});

function mount(props: Partial<HappierValueFieldProps> = {}) {
  const view = mountThroughReactNativeWeb(
    <HappierValueField
      label="Width" lead="W" value="10px" number={{}}
      colors={{ text: '#111', lead: '#666', fill: '#eee', focusFill: '#fff', focusRing: '#07f' }}
      {...props}
    />,
  );
  mounts.push(view);
  const input = view.container.querySelector('input')!;
  const lead = [...view.container.querySelectorAll('div')].find((node) => node.textContent === 'W' && node.children.length === 0)!;
  return { input, lead };
}

function type(input: HTMLInputElement, text: string) {
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function key(input: HTMLInputElement, key: string, shiftKey = false) {
  return input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, shiftKey }));
}

function mouse(target: EventTarget, name: string, x: number) {
  target.dispatchEvent(new MouseEvent(name, { bubbles: true, clientX: x, button: 0, buttons: name === 'mouseup' ? 0 : 1 }));
}

describe('HappierValueField', () => {
  it.each(['Enter', 'blur'])('writes the typed value once on %s and preserves its whitespace', (event) => {
    const onCommit = vi.fn();
    const { input } = mount({ onCommit });
    act(() => type(input, ' 12px '));
    expect(onCommit).not.toHaveBeenCalled();
    act(() => {
      if (event === 'Enter') key(input, 'Enter');
      input.blur();
    });
    expect(onCommit.mock.calls).toEqual([[' 12px ']]);
  });

  it('steps once per arrow, moves ten steps with Shift, and does not commit again on blur', () => {
    const onCommit = vi.fn();
    const { input } = mount({ onCommit, number: { min: 0, max: 30, step: 2 } });
    act(() => input.focus());
    act(() => key(input, 'ArrowUp'));
    act(() => key(input, 'ArrowDown', true));
    act(() => input.blur());
    expect(onCommit.mock.calls).toEqual([['12px'], ['0px']]);
    expect(input.value).toBe('0px');
  });

  it('keeps a typed number inside its bounds, and shows the saved value again when nothing changed', () => {
    const onCommit = vi.fn();
    const { input } = mount({ value: '100', number: { min: 0, max: 100 }, onCommit });
    act(() => type(input, '103'));
    act(() => input.blur());
    expect(input.value).toBe('100');
    expect(onCommit).not.toHaveBeenCalled();
    act(() => type(input, '-5'));
    act(() => input.blur());
    expect(onCommit.mock.calls).toEqual([['0']]);
  });

  it('can step back before the caller acknowledges the previous step', () => {
    const onCommit = vi.fn();
    const { input } = mount({ onCommit });
    act(() => input.focus());
    act(() => key(input, 'ArrowUp'));
    act(() => key(input, 'ArrowDown'));
    act(() => input.blur());
    expect(onCommit.mock.calls).toEqual([['11px'], ['10px']]);
  });

  it('keeps the precision of fractional bounds on an integer value', () => {
    const onCommit = vi.fn();
    const { input } = mount({ value: '1', number: { min: 0.1 }, onCommit });
    act(() => {
      input.focus();
      key(input, 'ArrowDown');
    });
    expect(onCommit.mock.calls).toEqual([['0.1']]);
  });

  it('restores the saved text on Escape before the field loses focus', () => {
    const onCommit = vi.fn();
    const { input } = mount({ onCommit });
    act(() => {
      type(input, '88px');
      key(input, 'Escape');
    });
    expect(input.value).toBe('10px');
    expect(document.activeElement).toBe(input);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('leaves a compound value alone when an arrow is pressed', () => {
    const onCommit = vi.fn();
    const { input } = mount({ value: '10px 20px', onCommit });
    act(() => {
      input.focus();
      expect(key(input, 'ArrowUp')).toBe(true);
      input.blur();
    });
    expect(input.value).toBe('10px 20px');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('keeps a number read-only and leaves its arrow keys available to the browser', () => {
    const { input } = mount();
    expect(input.readOnly).toBe(true);
    act(() => {
      input.focus();
      expect(key(input, 'ArrowUp')).toBe(true);
      input.blur();
    });
    expect(input.value).toBe('10px');
  });

  it('previews during a pull, shows the final value immediately and writes only on release', () => {
    const onCommit = vi.fn();
    const onPreview = vi.fn();
    const { input, lead } = mount({ onCommit, onPreview });
    act(() => {
      mouse(lead, 'mousedown', 20);
      mouse(lead, 'mousemove', 28);
      mouse(lead, 'mousemove', 32);
    });
    expect(onPreview.mock.calls).toEqual([['12px'], ['13px']]);
    expect(onCommit).not.toHaveBeenCalled();
    act(() => mouse(lead, 'mouseup', 32));
    expect(input.value).toBe('13px');
    expect(onCommit.mock.calls).toEqual([['13px']]);
  });

  it('restores the original value on a cancelled pull and can pull again', () => {
    const onCommit = vi.fn();
    const onPreview = vi.fn();
    const { input, lead } = mount({ onCommit, onPreview });
    act(() => {
      mouse(lead, 'mousedown', 20);
      mouse(lead, 'mousemove', 28);
      mouse(lead, 'contextmenu', 28);
      mouse(lead, 'mouseup', 28);
    });
    expect(onPreview.mock.calls).toEqual([['12px'], ['10px']]);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe('10px');
    act(() => {
      mouse(lead, 'mousedown', 20);
      mouse(lead, 'mousemove', 16);
      mouse(lead, 'mouseup', 16);
    });
    expect(onCommit.mock.calls).toEqual([['9px']]);
  });
});
