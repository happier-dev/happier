import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import parse from 'css-tree/parser';
import { isThemeSurfaceAddress } from '@happier-dev/plugin-sdk/ui';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

import { prepareThemeCss, prepareThemeProfileCss, getThemeCssWebOnlyRules } from './prepareThemeCss';
import { acquireThemeCssParser } from './cssTreeBoundary';

// The third-party parser boundary delegates to the real parser while counting work.
vi.mock('css-tree/parser', async (importOriginal) => {
    const actual = await importOriginal<typeof import('css-tree/parser')>();
    return { default: vi.fn(actual.default) };
});
afterEach(() => vi.clearAllMocks());
beforeAll(acquireThemeCssParser);

describe('theme CSS native projection and coverage', () => {
    it('acquires the parser only on demand in the compiled startup graph', async () => {
        const sourceGraph = {
            conditions: ['happier-source'],
            loader: { '.ttf': 'dataurl' as const },
        };
        const compiled = await build({
            ...sourceGraph,
            entryPoints: [fileURLToPath(new URL('./cssTreeBoundary.ts', import.meta.url))],
            bundle: true, write: false, format: 'iife', globalName: 'cssBoundary', platform: 'browser', metafile: true,
            plugins: [{ name: 'observe-parser-acquisition', setup(builder) {
                builder.onLoad({ filter: /css-tree[\\/]lib[\\/]parser[\\/]index\.js$/ }, async ({ path }) => ({
                    contents: `globalThis.parserLoads++;\n${await readFile(path, 'utf8')}`, loader: 'js',
                }));
            } }],
        });
        const realm = { parserLoads: 0 };
        runInNewContext(`${compiled.outputFiles[0].text}\nglobalThis.cssBoundary = cssBoundary;`, realm);
        expect(realm.parserLoads).toBe(0);
        const boundary = (realm as typeof realm & { cssBoundary: typeof import('./cssTreeBoundary') }).cssBoundary;
        // Acquisition is an explicit asynchronous operation, before synchronous AST projection.
        await boundary.acquireThemeCssParser();
        expect(boundary.parseThemeCss('[data-surface=composer]{padding:8px}').type).toBe('StyleSheet');
        expect(realm.parserLoads).toBe(1);
        await boundary.acquireThemeCssParser();
        expect(realm.parserLoads).toBe(1);
        expect(Object.keys(compiled.metafile.inputs).some(path => /css-tree[\\/]lib[\\/](lexer|data)[\\/]/.test(path))).toBe(false);
        const split = await build({
            ...sourceGraph,
            entryPoints: [fileURLToPath(new URL('./cssTreeBoundary.ts', import.meta.url))],
            bundle: true, write: false, splitting: true, format: 'esm', platform: 'browser',
            outdir: '/theme-css-acquisition', metafile: true,
        });
        const outputs = split.metafile.outputs;
        const startup = Object.keys(outputs).find(path => outputs[path].entryPoint?.endsWith('cssTreeBoundary.ts'))!;
        const eagerChunks = new Set([startup]);
        for (const path of eagerChunks) {
            for (const edge of outputs[path].imports) {
                if (edge.kind !== 'dynamic-import' && outputs[edge.path]) eagerChunks.add(edge.path);
            }
        }
        const containsParser = (output: (typeof outputs)[string]) =>
            Object.keys(output.inputs).some(path => /css-tree[\\/]lib[\\/]parser[\\/]/.test(path));
        expect(Object.values(outputs).some(containsParser)).toBe(true);
        expect([...eagerChunks].some(path => containsParser(outputs[path]))).toBe(false);
    });
    it('keeps assistant Markdown children web-only while retaining native root styling', () => {
        const children = ['paragraph', 'heading', 'link', 'quote', 'list'];
        expect(children.every(part => isThemeSurfaceAddress('assistant-text', part))).toBe(true);
        const prepared = prepareThemeCss([
            '[data-surface="assistant-text"]{opacity:.5}',
            ...children.map(part => `[data-surface="assistant-text"][data-part="${part}"]{color:red;padding:8px}`),
        ].join('\n'));
        expect(prepared.light['assistant-text']).toEqual({ root: { base: { opacity: .5 }, states: {} } });
        expect(prepared.coverage).toMatchObject({ total: 6, native: 1, webOnly: 5 });
    });
    it('navigates Which rules using authored ranges from the retained preparation', () => {
        const source = '[data-surface=composer]{padding:8px}\n[data-surface=composer]::before{content:"x"}\n[data-surface=composer]{backdrop-filter:blur(2px)}';
        const prepared = prepareThemeProfileCss({ css: source });
        const summary = prepared.coverage;
        const rules = getThemeCssWebOnlyRules(prepared);
        expect(summary).toMatchObject({ total: 3, native: 1, webOnly: 2 });
        expect(rules).toHaveLength(summary.webOnly);
        expect(rules.map(rule => rule.range.line)).toEqual([2, 3]);
        for (const rule of rules) {
            expect(source.slice(rule.range.start, rule.range.end)).toContain(rule.selector);
            expect(prepared.detailedCoverage.rules[rule.ruleIndex]).toBe(rule);
        }
        expect(parse).toHaveBeenCalledTimes(1);
    });
    it('shares one lazy preparation between facts and application of the retained profile body', () => {
        const profile = { css: '[data-surface=composer]{padding:8px} /* retained body */' };
        const facts = prepareThemeProfileCss(profile);
        const application = prepareThemeProfileCss(profile);
        expect(parse).not.toHaveBeenCalled();
        expect(facts.coverage.native).toBe(1);
        expect(application.light.composer?.root?.base.paddingTop).toBe(8);
        expect(parse).toHaveBeenCalledTimes(1);
        expect(application).toBe(facts);
    });
    it('shares compilation across cloned profiles and metadata changes while CSS changes prepare again', () => {
        const profile = { css: '[data-surface=composer]{padding:19px}', name: 'Original' };
        const facts = prepareThemeProfileCss(profile);
        expect(facts.coverage.native).toBe(1);
        const selectedProfile = { ...profile, id: 'selected-profile' };
        const renamedProfile = { ...profile, name: 'Renamed', updatedAt: 'later' };
        const selected = prepareThemeProfileCss(selectedProfile);
        const renamed = prepareThemeProfileCss(renamedProfile);
        expect(selected.light.composer?.root?.base.paddingTop).toBe(19);
        expect(renamed.dark.composer?.root?.base.paddingTop).toBe(19);
        expect(selected).toBe(facts);
        expect(renamed).toBe(facts);
        expect(parse).toHaveBeenCalledTimes(1);
        const changed = prepareThemeProfileCss({ ...profile, css: profile.css.replace('19px', '21px') });
        expect(changed.light.composer?.root?.base.paddingTop).toBe(21);
        expect(parse).toHaveBeenCalledTimes(2);
    });
    it('does no native parsing for source-only web application or empty projections', () => {
        const source = '[data-surface=composer]{padding:8px}';
        expect(prepareThemeCss(source).source).toBe(source);
        const empty = prepareThemeCss(' \n ');
        expect(empty.light).toEqual({});
        expect(empty.dark).toEqual({});
        expect(empty.coverage).toEqual({ total: 0, native: 0, webOnly: 0, affectedSurfaces: [], hides: [] });
        expect(empty.detailedCoverage.rules).toEqual([]);
        expect(parse).not.toHaveBeenCalled();
    });

    it('shares one lazy parse and stable projections across appearances, summary and detail', () => {
        const prepared = prepareThemeCss('[data-surface=composer]{padding:8px} /* projection identity */');
        expect(parse).not.toHaveBeenCalled();
        const light = prepared.light;
        const dark = prepared.dark;
        const summary = prepared.coverage;
        const detail = prepared.detailedCoverage;
        expect(parse).toHaveBeenCalledTimes(1);
        expect(prepared.light).toBe(light);
        expect(prepared.dark).toBe(dark);
        expect(prepared.coverage).toBe(summary);
        expect(prepared.detailedCoverage).toBe(detail);
        expect(summary).not.toHaveProperty('rules');
        expect(detail.rules).toHaveLength(1);
    });

    it('resolves shorthand, important, specificity, source order and semantic states before rendering', () => {
        const prepared = prepareThemeCss(`
            [data-surface=session-row]{padding:8px 12px!important;opacity:.8;border-radius:4px 8px 12px 16px}
            [data-state=selected][data-surface=session-row]{padding-left:20px;opacity:.4}
            .dark [data-surface=session-row]{opacity:.6}
            :root:not(.dark) [data-surface=session-row]{opacity:.7}
            [data-surface=session-row][data-state=default]{border-width:4px}
            [data-surface=composer][data-part=toolbar]{margin:3px;display:none}
            [data-part=toolbar][data-surface=composer]{display:flex}
        `);
        expect(prepared.light['session-row']?.root?.base).toMatchObject({
            opacity: .7, paddingTop: 8, paddingRight: 12, paddingBottom: 8, paddingLeft: 12,
            borderTopWidth: 4, borderTopLeftRadius: 4, borderTopRightRadius: 8,
            borderBottomRightRadius: 12, borderBottomLeftRadius: 16,
        });
        expect(prepared.light['session-row']?.root?.states.selected).toMatchObject({ paddingLeft: 12, opacity: .7 });
        expect(prepared.light['session-row']?.root?.states.selected).not.toHaveProperty('borderTopWidth');
        expect(prepared.dark['session-row']?.root?.base.opacity).toBe(.6);
        expect(prepared.light.composer?.toolbar?.base).toMatchObject({ marginTop: 3, display: 'flex' });
        expect(prepared.light.composer?.root).toBeUndefined();
        expect(prepared.coverage.hides).toEqual([]);
    });

    it('normalizes CSS property casing before conversion and cascade', () => {
        const prepared = prepareThemeCss('[data-surface=composer]{PADDING:8px;Padding-Left:3px;OPACITY:.5}');
        expect(prepared.light.composer?.root?.base).toMatchObject({ paddingTop: 8, paddingLeft: 3, opacity: .5 });
        expect(prepared.coverage).toMatchObject({ total: 1, native: 1, webOnly: 0 });
    });

    it('applies supported declarations from mixed rules but counts the whole rule web only', () => {
        const source = ':root{--accent:red}.dark{--accent:blue}[data-surface=composer]{padding:8px;backdrop-filter:blur(4px)}';
        const prepared = prepareThemeCss(source);
        expect(prepared.light.composer?.root?.base.paddingTop).toBe(8);
        expect(prepared.coverage).toMatchObject({ total: 1, native: 0, webOnly: 1,
            affectedSurfaces: [{ surface: 'composer', part: 'root' }] });
        expect(prepared.detailedCoverage.rules[0]?.reasons).toContainEqual(expect.objectContaining({
            kind: 'property', property: 'backdrop-filter',
        }));
    });

    it('rejects unsupported selector branches, conditional rules and unregistered addresses without leaking styles', () => {
        const prepared = prepareThemeCss(`
            .other,[data-surface=composer]{padding:99px}
            @media(min-width:10px){[data-surface=composer]{padding:88px}}
            [data-surface=composer][data-part=missing]{padding:77px}
            [data-surface=session-row][data-state=hover]{opacity:.2}
        `);
        expect(prepared.light).toEqual({});
        expect(prepared.coverage).toEqual({ total: 4, native: 0, webOnly: 4, affectedSurfaces: [], hides: [] });
        expect(prepared.detailedCoverage.rules[1]?.reasons).toContainEqual(expect.objectContaining({ kind: 'condition' }));
    });

    it('reports only final hidden states and appearances with their declaration range', () => {
        const source = '[data-surface=session-row]{display:none}[data-surface=session-row][data-state=selected]{display:flex}.dark [data-surface=user-bubble]{display:none}';
        const prepared = prepareThemeCss(source);
        expect(prepared.coverage.hides.map(({ address, mode }) => ({ address, mode }))).toEqual([
            { address: { surface: 'session-row', part: 'root', state: 'default' }, mode: 'both' },
            { address: { surface: 'user-bubble', part: 'root' }, mode: 'dark' },
        ]);
        for (const hide of prepared.coverage.hides) expect(source.slice(hide.range.start, hide.range.end)).toBe('display:none');
    });

    it('reports hidden web shell hooks without projecting native styles for them', () => {
        const source = '[data-surface=settings-page],[data-surface=session-row]{display:none}'
            + '.dark [data-surface=settings-page]{display:flex}';
        const prepared = prepareThemeCss(source);
        expect(prepared.coverage).toMatchObject({
            native: 0,
            webOnly: 2,
            hides: [
                { address: { surface: 'settings-page', part: 'root' }, mode: 'light' },
                { address: { surface: 'session-row', part: 'root' }, mode: 'both' },
            ],
        });
        expect(prepared.light).not.toHaveProperty('settings-page');
        expect(prepared.dark['session-row']?.root?.base.display).toBe('none');
    });

    // PLAN.md native CSS parser/nesting ruling: unresolved blocks count once.
    it.each([
        '& [data-surface=composer]{padding:2px;& [data-part=toolbar]{opacity:.4}}',
        'a:hover{opacity:.5;b:focus{opacity:.3}}',
    ])('preserves one authored range for unresolved nesting: %s', (nested) => {
        const source = `[data-surface=session-row]{padding:1px;${nested}}[data-surface=user-bubble]{opacity:.7}`;
        const prepared = prepareThemeCss(source);
        expect(prepared.coverage).toMatchObject({ total: 3, native: 2, webOnly: 1 });
        expect(prepared.light['session-row']?.root?.base.paddingTop).toBe(1);
        expect(prepared.light['user-bubble']?.root?.base.opacity).toBe(.7);
        const entry = prepared.detailedCoverage.rules[1]!;
        expect(entry.native).toBe(false);
        expect(source.slice(entry.range.start, entry.range.end)).toBe(nested);
    });

    it('keeps syntax fragments on their parent rule without inventing qualified rules', () => {
        const source = '[data-surface=composer]{padding:1px;broken}';
        const prepared = prepareThemeCss(source);
        expect(prepared.coverage).toMatchObject({ total: 1, native: 0, webOnly: 1 });
        expect(prepared.light.composer?.root?.base.paddingTop).toBe(1);
        const reason = prepared.detailedCoverage.rules[0]?.reasons.find((item) => item.kind === 'syntax');
        expect(source.slice(reason!.range.start, reason!.range.end)).toBe('broken');
    });

    it('does not treat custom-property blocks or quoted braces as nested rules', () => {
        const prepared = prepareThemeCss('[data-surface=composer]{--x:{a:b};content:"{";padding:2px}');
        expect(prepared.coverage).toMatchObject({ total: 1, native: 0, webOnly: 1 });
        expect(prepared.light.composer?.root?.base.paddingTop).toBe(2);
    });

    it('screens resources before native conversion and retains authored removal diagnostics', () => {
        const source = '[data-surface=composer]{padding:2px;background:url(https://sentinel.invalid/a)}';
        const prepared = prepareThemeCss(source);
        expect(prepared.light.composer?.root?.base.paddingTop).toBe(2);
        expect(prepared.light.composer?.root?.base).not.toHaveProperty('backgroundColor');
        expect(prepared.coverage).toMatchObject({ total: 1, native: 0, webOnly: 1 });
        const removal = prepared.detailedCoverage.stripped[0]!;
        expect(source.slice(removal.range.start, removal.range.end)).toBe('background:url(https://sentinel.invalid/a)');
    });

    it('preserves harmless escapes and screens decoded resource values only for shareable CSS', () => {
        const source = String.raw`@import "https://sentinel.invalid/theme.css";
            @font-face { font-family: custom; src: url(https://sentinel.invalid/font); }
            [data-sur\66 ace=composer] {
                padding: 5px;
                content: "\2014";
                --future: future-color(20%);
                background-image: u\72l(https://sentinel.invalid/image);
            }`;
        const shareable = prepareThemeCss(source);
        const personal = prepareThemeCss(source, 'personal');
        expect(shareable.light.composer?.root?.base.paddingTop).toBe(5);
        expect(shareable.detailedCoverage.stripped.map(({ range }) => source.slice(range.start, range.end)))
            .toEqual(expect.arrayContaining([
                expect.stringContaining('@import'),
                expect.stringContaining('@font-face'),
                expect.stringContaining('background-image'),
            ]));
        expect(shareable.detailedCoverage.stripped).toHaveLength(3);
        expect(personal.light.composer?.root?.base.paddingTop).toBe(5);
        expect(personal.detailedCoverage.stripped).toEqual([]);
        expect(personal.detailedCoverage.rules.filter(rule => !rule.native).map(rule => rule.selector))
            .toEqual(expect.arrayContaining([expect.stringContaining('@import'), expect.stringContaining('@font-face')]));
    });
});
