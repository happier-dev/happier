import { act, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierInputField, type HappierInputFieldDescriptor } from './InputField.js';

const theme = createSurfaceContext().theme;

function mountField(field: HappierInputFieldDescriptor, initial: unknown) {
  const changes = vi.fn();
  function Form() {
    const [value, setValue] = useState(initial);
    return <HappierInputField field={field} value={value}
      onChange={(next) => { changes(next); setValue(next); }} testID={field.path} theme={theme} />;
  }
  const view = mountThroughReactNativeWeb(<Form />);
  const input = (testId: string) => view.container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  const edit = async (testId: string, value: string) => {
    const target = input(testId);
    expect(target).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value);
      target.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const press = async (testId: string) => {
    const target = view.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
    expect(target).not.toBeNull();
    await act(async () => target.click());
  };
  return { view, changes, input, edit, press };
}

describe('typed structured form controls', () => {
  it('edits a period in local date and time and preserves an untouched instant exactly', async () => {
    const from = new Date(2026, 9, 3, 10, 15, 5, 120).getTime();
    const to = new Date(2026, 9, 7, 11, 0).getTime();
    const { view, changes, input, edit } = mountField({ path: 'range', title: 'Period', widget: 'date_range' }, { from, to });
    try {
      expect(input('range-from-date-input')?.value).toBe('2026-10-03');
      await edit('range-to-date-input', '2026-10-08');
      expect(changes).toHaveBeenLastCalledWith({ from, to: new Date(2026, 9, 8, 11, 0).getTime() });
    } finally { view.unmount(); }
  });

  it('shows midnight for the selected Board dates and lets the person edit or clear it', async () => {
    const { view, changes, input, edit } = mountField({ path: 'range', title: 'Period', widget: 'date_range' }, undefined);
    const from = new Date(2026, 11, 20).getTime();
    const to = new Date(2026, 11, 25).getTime();
    try {
      await edit('range-from-date-input', '2026-12-20');
      await edit('range-to-date-input', '2026-12-25');
      expect(input('range-from-time-input').value).toBe('00:00');
      expect(input('range-to-time-input').value).toBe('00:00');
      expect(changes).toHaveBeenLastCalledWith({ from, to });
      await edit('range-to-time-input', '06:30');
      expect(changes).toHaveBeenLastCalledWith({ from, to: new Date(2026, 11, 25, 6, 30).getTime() });
      await edit('range-to-time-input', '');
      expect(input('range-to-time-input').value).toBe('');
      expect(changes).toHaveBeenLastCalledWith({ from, to: { date: '2026-12-25', time: '' } });
    } finally { view.unmount(); }
  });

  it('edits ordered query bindings with exact integer values and can use the saved defaults again', async () => {
    const { view, changes, input, edit, press } = mountField({ path: 'parameters', title: 'Query parameters', widget: 'database_values' },
      [{ type: 'integer', value: '9007199254740993' }, { type: 'boolean', value: false }]);
    try {
      expect(input('parameters-1-value')?.value).toBe('9007199254740993');
      await edit('parameters-1-value', '9007199254740994');
      expect(changes).toHaveBeenLastCalledWith([{ type: 'integer', value: '9007199254740994' }, { type: 'boolean', value: false }]);
      await press('parameters-reset');
      expect(changes).toHaveBeenLastCalledWith(undefined);
    } finally { view.unmount(); }
  });

  it.each(['1.5', '0.05', '-2.5'])('keeps the typed floating-point text while entering %s one character at a time', async (text) => {
    const { view, changes, input, edit } = mountField({ path: 'parameters', title: 'Query parameters', widget: 'database_values' },
      [{ type: 'float', value: 0 }]);
    const testId = 'parameters-1-value';
    try {
      await edit(testId, '');
      for (const character of text) {
        await edit(testId, input(testId).value + character);
      }
      expect(input(testId).value).toBe(text);
      expect(changes).toHaveBeenLastCalledWith([{ type: 'float', value: Number(text) }]);
    } finally { view.unmount(); }
  });
});
