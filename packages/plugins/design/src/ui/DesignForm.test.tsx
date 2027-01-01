// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

import { DesignForm } from './DesignForm.js';

function mount() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    const submitted: string[] = [];
    onTestFinished(() => { act(() => root.unmount()); element.remove(); vi.unstubAllGlobals(); });
    act(() => root.render(<DesignForm onSubmit={form => submitted.push(String(new FormData(form).get('name')))}>
        <input name="name" required aria-label="Name" />
        <button type="submit">Save</button>
    </DesignForm>));
    const input = element.querySelector('input')!;
    return { element, input, submitted };
}

it('submits from the submit button and from Enter inside a frame that blocks native form submission', () => {
    const { element, input, submitted } = mount();
    input.value = 'Pricing';
    act(() => element.querySelector('button')!.click());
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(submitted).toEqual(['Pricing', 'Pricing']);
});

it('keeps the form constraints: an empty required field does not submit', () => {
    const { element, submitted } = mount();
    act(() => element.querySelector('button')!.click());
    expect(submitted).toEqual([]);
});
