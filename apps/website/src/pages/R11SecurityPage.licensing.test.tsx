// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { App } from '../App';

it('links the Security page and its footer to the published licensing guide', () => {
    const markup = renderToStaticMarkup(<App path="/security" />);
    const page = new DOMParser().parseFromString(markup, 'text/html');
    const licensingGuide = 'https://github.com/happier-dev/happier/blob/main/legal/LICENSING.md';

    const licenceLinks = (region: string) => [...page.querySelectorAll<HTMLAnchorElement>(`${region} a`)]
        .filter(link => /licensing/i.test(link.textContent ?? ''))
        .map(link => link.href);

    expect(licenceLinks('footer')).toEqual([licensingGuide]);
    expect(licenceLinks('main')).toEqual([licensingGuide]);
});

it('links the front page licence tile to the published licensing guide', () => {
    const markup = renderToStaticMarkup(<App path="/" />);
    const page = new DOMParser().parseFromString(markup, 'text/html');
    const licenceTile = [...page.querySelectorAll<HTMLAnchorElement>('main .proof a')]
        .find(link => link.querySelector('b')?.textContent === 'MIT');

    expect(licenceTile?.href).toBe('https://github.com/happier-dev/happier/blob/main/legal/LICENSING.md');
});
