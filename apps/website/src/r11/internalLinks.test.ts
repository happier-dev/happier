import { expect, it } from 'vitest';
import { ROUTES } from '../routes';

const sources = import.meta.glob<string>(['./data/*.js', './home/**/*.{js,ts}', './scenes/**/*.js', './pages/**/*.{js,ts}', '!./**/*.test.ts'], { query: '?raw', import: 'default', eager: true });

/** The build refuses a link to a page it did not write, but only at its very end; this says so in seconds. */
it('links only to pages that exist', () => {
    const pages = new Set(ROUTES.map((route) => route.path));
    const missing = Object.entries(sources).flatMap(([file, text]) =>
        [...text.matchAll(/["'](\/(?:features|use-cases|agents|vs|store|tools)\/[a-z0-9-]+)(?:#[\w-]+)?["']/g)].filter(([, path]) => !pages.has(path!)).map(([, path]) => `${file}: ${path}`));
    expect(Object.keys(sources).length).toBeGreaterThan(200);
    expect(missing).toEqual([]);
});
