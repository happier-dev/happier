import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { SpecimenCover, SpecimenLadder } from './designSystemSpecimens.js';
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

it('L-R4-2 the cover’s primary button reads in both modes: undeclared on-primary ink is measured on the accent', () => {
    const northstar = (kind: 'light' | 'dark', paper: string, ink: string) => ({ id: kind, name: kind, kind, tokens: {
        '--sc-paper': paper, '--sc-ink': ink, '--sc-accent': '#D7F675',
    } });
    const modes = [northstar('light', '#F6F7EE', '#192E29'), northstar('dark', '#172820', '#F6F7EE')];
    const buttonInk = (palette: ReturnType<typeof specimenPalette>) => {
        const container = document.createElement('div');
        container.innerHTML = renderToStaticMarkup(<SpecimenCover palette={palette} />);
        return (container.firstElementChild as HTMLElement).style.getPropertyValue('--x-acc-ink');
    };
    // Lime takes dark ink on light paper too, never the light paper colour.
    expect(buttonInk(specimenPalette(modes, 'light'))).toBe('#111111');
    expect(buttonInk(specimenPalette(modes, 'dark'))).toBe('#111111');
    // A system that names its on-primary colour keeps it.
    const declared = [{ ...modes[0]!, tokens: { ...modes[0]!.tokens, '--sc-on-primary': '#203020' } }];
    expect(buttonInk(specimenPalette(declared, 'light'))).toBe('#203020');
});
