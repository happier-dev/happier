// @vitest-environment jsdom
// @vitest-environment-options {"resources":"usable","runScripts":"outside-only"}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

it('shows a readable busy status before Studio JavaScript runs', async () => {
    document.open();
    const loaded = new Promise<void>(resolve => window.addEventListener('load', () => resolve(), { once: true }));
    document.write(readFileSync(join(import.meta.dirname, 'index.html'), 'utf8'));
    document.close();
    await loaded;

    expect(getComputedStyle(document.body).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(document.querySelector('[role="status"][aria-busy="true"]')?.textContent).toMatch(/\S/u);
});

it('keeps a notice above the bar for a drawing', () => {
    const status = document.querySelector<HTMLElement>('#status')!;
    const editor = document.createElement('div');
    document.querySelector('#work')!.append(editor);
    status.textContent = 'The drawing was not cleared.';
    const plain = parseFloat(getComputedStyle(status).bottom);
    editor.className = 'dce-markbar';
    expect(parseFloat(getComputedStyle(status).bottom)).toBeGreaterThan(plain);
});
