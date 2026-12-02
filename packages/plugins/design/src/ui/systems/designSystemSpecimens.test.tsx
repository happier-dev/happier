import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { SpecimenLadder } from './designSystemSpecimens.js';
import { specimenPalette } from './designSystemsModel.js';

it('M-4 shows named alias colours and contrast while identifying absent roles', () => {
    const palette = specimenPalette([{ id: 'light', name: 'Light', kind: 'light', tokens: {
        '--sc-paper': '#FFFFFF', '--sc-card': '#EEEEEE', '--sc-quiet': '#666666', '--sc-ink': '#111111',
    } }], 'light');
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(<SpecimenLadder palette={palette} />);
    const rows = new Map([...container.querySelectorAll('.st')].map(row => [row.querySelector('span')?.textContent, row]));
    expect(rows.get('Background')?.textContent).toBe('Background#FFFFFF');
    expect(rows.get('Card')?.textContent).toBe('Card1.2');
    expect(rows.get('Muted')?.textContent).toBe('Muted5.7 · AA');
    expect(rows.get('Foreground')?.textContent).toBe('Foreground18.9 · AAA');
    expect(rows.get('Border')?.textContent).toBe('BorderNot set');
});
