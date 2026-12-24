import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

describe('detached theme stylesheet security boundary', () => {
    let browser: Browser;
    let page: Page;
    const requests: string[] = [];
    beforeAll(async () => {
        const bundle = await build({
            entryPoints: [fileURLToPath(new URL('./themeStylesheet.web.ts', import.meta.url))],
            bundle: true, write: false, format: 'iife', globalName: 'themeSheet', platform: 'browser',
        });
        browser = await chromium.launch({ headless: true });
        page = await browser.newPage();
        page.on('request', (request) => requests.push(request.url()));
        await page.route('**/*', (route) => route.abort());
        await page.setContent('<html><head><base href="https://theme-sentinel.invalid/"></head><body><div data-surface="user-bubble" data-part="root" data-secret="fixture">Text</div></body></html>');
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
    });
    afterAll(async () => { await browser?.close(); });

    it('keeps the runtime dark palette when default CSS is reapplied', async () => {
        await page.emulateMedia({ colorScheme: 'light' });
        const paint = await page.evaluate(() => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            const palette = document.createElement('style');
            palette.textContent = ':root { --primary: #222222; --canvas: #f5f5f5; } :root.dark { --primary: #efefef; --canvas: #141212; } [data-surface] { color: var(--primary); background: var(--canvas); }';
            document.head.append(palette);
            // The runtime has already selected Dark. A repeated selection is a no-op there.
            document.documentElement.classList.add('dark');
            api.applyThemeStylesheet(null, 'dark');
            api.applyThemeStylesheet(null, 'dark');
            const style = getComputedStyle(document.querySelector('[data-surface]')!);
            const result = { color: style.color, background: style.backgroundColor };
            palette.remove();
            document.documentElement.classList.remove('dark');
            return result;
        });
        expect(paint).toEqual({ color: 'rgb(239, 239, 239)', background: 'rgb(20, 18, 18)' });
    });

    it('makes zero requests from detached parsing through attachment, replacement and recovery', async () => {
        const result = await page.evaluate(async () => {
            // The script bundle exposes the real adapter in this browser realm.
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            const host = 'https://theme-sentinel.invalid/';
            const source = `@import "${host}import";
                @font-face { font-family: probe; src: url(${host}font); }
                @property --probe { syntax: "<image>"; inherits: false; initial-value: url(${host}registered); }
                @media (min-width:0px) { @import "${host}nested-import"; [data-secret="fixture"] { --image: url("${host}custom"); background-image: var(--image); cursor: URL('${host}cursor'), auto; } }
                @supports selector(:is(*)) { [data-surface] { margin: 7px; } }
                @keyframes probe { from { background-image: url(${host}keyframe); opacity: .2; } to { opacity: 1; } }
                [data-surface="user-bubble"] { color: rgb(12, 34, 56); padding: 13px; background-image: image-set("${host}set" 1x); animation: probe 1s linear infinite; font-family: probe; border: 1px solid; border-image-source: var(--probe); border-image-slice: 1; }
                [data-surface="user-bubble"] { background-image: url(relative.png); &[data-part] { background-image: url(//theme-sentinel.invalid/nested); } }
                @unknown { [data-secret] { background-image: url(${host}unknown); } }`;
            const first = api.applyThemeStylesheet({ source }, 'dark');
            const element = document.querySelector('[data-surface]')!;
            const style = getComputedStyle(element);
            const paint = { color: style.color, padding: style.paddingTop, margin: style.marginTop, background: style.backgroundImage };
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            const count = document.adoptedStyleSheets.length;
            api.applyThemeStylesheet({ source: '[data-surface] { padding: 17px; background-image: linear-gradient(red, blue); }' }, 'light');
            const replacement = getComputedStyle(element).paddingTop;
            const replacementCount = document.adoptedStyleSheets.length;
            api.applyThemeStylesheet(null, 'light');
            return { first, paint, count, replacement, replacementCount, cleared: document.adoptedStyleSheets.length, dark: document.documentElement.classList.contains('dark') };
        });
        expect(result.first.available).toBe(true);
        expect(result.first.stripped.length).toBeGreaterThan(0);
        expect(result.paint).toEqual({ color: 'rgb(12, 34, 56)', padding: '13px', margin: '7px', background: 'none' });
        expect(result.count).toBe(1);
        expect(result.replacement).toBe('17px');
        expect(result.replacementCount).toBe(1);
        expect(result.cleared).toBe(0);
        expect(result.dark).toBe(false);
        expect(requests).toEqual([]);
        const outcome = await page.evaluate(async () => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            const svg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://theme-sentinel.invalid/svg"/><style>@import "https://theme-sentinel.invalid/style"; @font-face { font-family: probe; src: url(https://theme-sentinel.invalid/svg-font); } text { font-family: probe; }</style><text x="0" y="12">fixture</text></svg>');
            const result = api.applyThemeStylesheet({ source: `[data-surface] { background-image: url("data:image/svg+xml,${svg}"); filter: url(#local); }` }, 'light');
            const background = getComputedStyle(document.querySelector('[data-surface]')!).backgroundImage;
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            return { result, background };
        });
        expect(outcome.result.available).toBe(true);
        expect(outcome.background).toContain('data:image/svg+xml');
        expect(requests).toEqual([]);
        const results = await page.evaluate(() => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            const values = [
                'url(HTTPS://theme-sentinel.invalid/upper)',
                'url("//theme-sentinel.invalid/protocol")',
                'url(../relative)', 'url(file:///fixture)', 'url(blob:fixture)', 'url(javascript:fixture)',
                'url(/**/https://theme-sentinel.invalid/comment/**/)',
                'url(d/**/ata:relative)',
                'url(/**/data:relative)',
                'url(" data:relative")',
                'image("https://theme-sentinel.invalid/image")',
                'src("https://theme-sentinel.invalid/source")',
                '-webkit-image-set(url(https://theme-sentinel.invalid/set) 1x)',
            ];
            const outcomes = values.map((value) => {
                const result = api.applyThemeStylesheet({ source: `[data-secret] { --probe: ${value}; background-image: var(--probe); padding: 19px; }` }, 'light');
                const style = getComputedStyle(document.querySelector('[data-surface]')!);
                return { available: result.available, background: style.backgroundImage, padding: style.paddingTop };
            });
            const escaped = api.applyThemeStylesheet({ source: String.raw`[data-secret] { --probe: u\72l(https://theme-sentinel.invalid/escaped); background-image: var(--probe, u\72l(https://theme-sentinel.invalid/fallback)); --future: future-color(20%); } [data-se\63ret] { p\61 dding: 91px; } [data-secret]::before { content: "\2014"; }` }, 'light');
            const element = document.querySelector('[data-surface]')!;
            const style = getComputedStyle(element);
            return { outcomes, escaped, padding: style.paddingTop, future: style.getPropertyValue('--future'),
                content: getComputedStyle(element, '::before').content, sheets: document.adoptedStyleSheets.length };
        });
        expect(results.outcomes.every((value) => value.available && value.background === 'none' && value.padding === '19px')).toBe(true);
        expect(results.escaped.available).toBe(true);
        expect(results.escaped.stripped.length).toBeGreaterThan(0);
        expect(results.padding).toBe('91px');
        expect(results.future).toBe('future-color(20%)');
        expect(results.content).toBe('"—"');
        expect(results.sheets).toBe(1);
        expect(requests).toEqual([]);
    });

    it('strips fetching shorthands whose longhands CSSOM leaves pending var() substitution', async () => {
        const outcome = await page.evaluate(async () => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            const host = 'https://theme-sentinel.invalid/';
            const result = api.applyThemeStylesheet({ source: `:root { --c: red; }
                [data-surface] { background: var(--c) url(${host}shorthand-var) no-repeat; padding: 23px; }
                [data-surface]::before { content: "x"; list-style: var(--c) url(${host}liststyle); display: list-item; }
                [data-part] { border: 1px solid; mask: var(--c, ) url(${host}maskvar); border-image: var(--c) url(${host}borderimage) 1; margin: 5px; }` }, 'light');
            const style = getComputedStyle(document.querySelector('[data-surface]')!);
            const paint = { padding: style.paddingTop, margin: style.marginTop, background: style.backgroundImage };
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            return { result, paint };
        });
        expect(outcome.result.available).toBe(true);
        expect(outcome.result.stripped.map((entry) => entry.property).sort()).toEqual(['background', 'border-image', 'list-style', 'mask']);
        expect(outcome.result.sanitizedCss).not.toContain('theme-sentinel');
        expect(outcome.paint).toEqual({ padding: '23px', margin: '5px', background: 'none' });
        expect(requests).toEqual([]);
    });

    it('strips a @namespace rule instead of failing the whole shareable theme', async () => {
        const result = await page.evaluate(() => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            return api.applyThemeStylesheet({ source: '@namespace svg url(http://www.w3.org/2000/svg); [data-surface] { padding: 29px; }' }, 'light');
        });
        expect(result.available).toBe(true);
        expect(result.stripped.some((entry) => entry.rule.includes('@namespace'))).toBe(true);
        expect(await page.locator('[data-surface]').evaluate(element => getComputedStyle(element).paddingTop)).toBe('29px');
        expect(requests).toEqual([]);
    });

    it('shows an authored background instead of the surface material painted above it', async () => {
        const paints = await page.evaluate(() => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            const material = '<div data-happy-glass-backdrop="true" style="background: rgb(9, 9, 9)"></div>';
            const stage = document.createElement('div');
            stage.innerHTML = `<div data-surface="sidebar" data-part="root">${material}</div>
                <div data-surface="menu" data-part="root"><div data-happy-glass-reach="true">${material}</div><div class="nested">${material}</div></div>
                <div data-surface="toast" data-part="root">${material}</div>`;
            document.body.append(stage);
            const shown = () => Array.from(stage.querySelectorAll('[data-happy-glass-backdrop]'), layer => getComputedStyle(layer).backgroundColor);
            const theme = api.applyThemeStylesheet({ source: `@media (min-width: 0px) { [data-surface="sidebar"] { &[data-part="root"] { background: var(--missing, red); } } }
                [data-surface="toast"] { padding: 3px; }` }, 'light');
            const themed = shown();
            api.applyThemeStylesheet({ source: '', personal: '[data-surface="menu"] { background-color: rgb(1, 2, 3); }' }, 'light');
            const personal = shown();
            api.applyThemeStylesheet(null, 'light');
            const cleared = shown();
            stage.remove();
            return { themed, personal, cleared, css: theme.sanitizedCss };
        });
        const clear = 'rgba(0, 0, 0, 0)'; const material = 'rgb(9, 9, 9)';
        expect(paints.themed).toEqual([clear, material, material, material]);
        expect(paints.personal).toEqual([material, clear, material, material]);
        expect(paints.cleared).toEqual([material, material, material, material]);
        expect(paints.css).not.toContain('happy-glass');
    });

    it('layers personal CSS after shareable rules and applies its imports and URLs', async () => {
        await page.route('**/personal.css', route => route.fulfill({ contentType: 'text/css',
            body: '[data-surface] { padding: 22px; }' }));
        const importRequested = page.waitForRequest('**/personal.css');
        const imageRequested = page.waitForRequest('**/personal.png');
        const applied = await page.evaluate(() => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            return api.applyThemeStylesheet({ source: '[data-surface] { padding: 11px; }',
                personal: '@import "personal.css"; [data-surface] { background-image: url(personal.png); }' }, 'light');
        });
        expect(applied.available).toBe(true);
        await Promise.all([importRequested, imageRequested]);
        await expect.poll(() => page.locator('[data-surface]').evaluate(element => getComputedStyle(element).paddingTop)).toBe('22px');
        await page.evaluate(() => {
            const api = (globalThis as unknown as { themeSheet: typeof import('./themeStylesheet.web') }).themeSheet;
            api.applyThemeStylesheet(null, 'light');
        });
        expect(await page.locator('[data-surface]').evaluate(element => getComputedStyle(element).paddingTop)).toBe('0px');
    });
});
