// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as Monaco from 'monaco-editor';
import { createBundledHighlighter } from 'shiki/core';
import { bundledLanguages, type BundledLanguage } from 'shiki/langs';
import { createThemeFixture } from '@/dev/testkit/fixtures/themeFixtures';
import { buildHappierShikiTheme } from '../highlighting/shiki/buildHappierShikiTheme';
import { createShikiRegexEngine } from '../highlighting/shiki/createShikiRegexEngine.web';

import { buildMonacoEditorThemeData, resolveCodeEditorTheme, resolveCodeSelectionColor } from './editorTheme';

const colors = {
    accent: { blue: '#0a84ff' },
    border: { default: 'rgba(0, 0, 0, 0.08)' },
    surface: { base: '#fafafa', inset: '#f6f8fa', elevated: '#ffffff' },
    syntax: {
        default: '#24292f', keyword: '#cf222e', string: '#0a3069',
        comment: '#6e7781', number: '#0550ae', function: '#8250df',
    },
    text: { primary: '#1c1c1e', tertiary: 'rgba(60, 60, 67, 0.6)' },
};

describe('buildMonacoEditorThemeData', () => {
    it('hands Monaco hex colors only, because it paints any other expression solid red', () => {
        const theme = buildMonacoEditorThemeData(resolveCodeEditorTheme(createThemeFixture({ dark: false, colors })));

        expect(theme.colors['editorIndentGuide.background1']).toBe('#00000014');
        expect(theme.colors['editorLineNumber.foreground']).toBe('#3c3c4399');
        for (const value of Object.values(theme.colors)) expect(value).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/u);
    });

    it('paints floating widgets (the completion list) opaque even when the page paints the editor transparent', () => {
        const editorTheme = resolveCodeEditorTheme(createThemeFixture({ dark: false, colors }), { backgroundColor: 'transparent' });

        expect(buildMonacoEditorThemeData(editorTheme).colors['editorWidget.background']).toBe('#ffffff');
    });

    it('keeps the sticky scroll header opaque over the code scrolling under it, edged by an ink hairline', () => {
        // The page paints the editor see-through (glass); Monaco would inherit that for its sticky header,
        // so the line scrolling beneath showed through the pinned one.
        const editorTheme = resolveCodeEditorTheme(createThemeFixture({ dark: false, colors }), { backgroundColor: 'rgba(255, 255, 255, 0.5)' });
        const themeColors = buildMonacoEditorThemeData(editorTheme).colors;

        expect(themeColors['editorStickyScroll.background']).toMatch(/^#[0-9a-f]{6}$/u);
        expect(themeColors['editorStickyScrollGutter.background']).toBe(themeColors['editorStickyScroll.background']);
        expect(themeColors['editorStickyScroll.shadow']).toBe('#00000000');
        expect(themeColors['editorStickyScroll.border']).toBe('#00000014');
    });

    it('paints the selection as a light wash of the focus blue, not the solid accent (ask A1)', () => {
        const editorTheme = resolveCodeEditorTheme(createThemeFixture({ dark: false, colors }));

        expect(editorTheme.selectionColor).toBe(resolveCodeSelectionColor('#0a84ff'));
        expect(buildMonacoEditorThemeData(editorTheme).colors['editor.selectionBackground']).toBe('#0a84ff1f');
    });
});

type JsonTokenizer = Readonly<{
    getInitialState(): unknown;
    tokenize(line: string, state: unknown): { tokens: ReadonlyArray<{ startIndex: number; scopes: string }> };
}>;
type MonacoTokenRule = Readonly<{ token: string; foreground?: string }>;
type MonacoColorTheme = Readonly<{
    getColor(id: string): { toString(): string } | undefined;
    tokenTheme: Readonly<{
        _match(token: string): Readonly<{ _foreground: number; _fontStyle: number }>;
        getColorMap(): ReadonlyArray<{ toString(): string } | undefined>;
    }>;
}>;
type MonacoThemeService = Readonly<{
    defineTheme(name: string, data: Omit<ReturnType<typeof buildMonacoEditorThemeData>, 'inherit'> & { inherit: boolean }): void;
    setTheme(name: string): void;
    getColorTheme(): MonacoColorTheme;
}>;

describe('the Monaco theme resolved by Monaco itself', () => {
    let monaco: typeof Monaco;
    let jsonTokenizer: JsonTokenizer;
    let createThemeService: () => MonacoThemeService;
    let builtInRules: Readonly<Record<'light' | 'dark', readonly MonacoTokenRule[]>>;
    let registeredColorIds: readonly string[];

    beforeAll(async () => {
        // jsdom lacks these browser services, which Monaco reads while it loads; nothing is rendered here.
        window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList);
        document.queryCommandSupported ??= () => false;
        vi.stubGlobal('CSS', { escape: (value: string) => value });
        // Loading the whole editor registers every colour its widgets read.
        monaco = await import('monaco-editor');
        const json = await vi.importActual<{ createTokenizationSupport(supportComments: boolean): JsonTokenizer }>('monaco-editor/languages/features/json/tokenization.js');
        jsonTokenizer = json.createTokenizationSupport(false);
        const service = await vi.importActual<{ StandaloneThemeService: new () => MonacoThemeService }>('monaco-editor/editor/standalone/browser/standaloneThemeService.js');
        const themes = await vi.importActual<Record<'vs' | 'vs_dark', { rules: readonly MonacoTokenRule[] }>>('monaco-editor/editor/standalone/common/themes.js');
        const platform = await vi.importActual<{ Registry: { as(id: string): { getColors(): readonly { id: string }[] } } }>('monaco-editor/platform/registry/common/platform.js');
        createThemeService = () => new service.StandaloneThemeService();
        // Copied before any theme is defined: an inheriting theme appends its own default to these arrays.
        builtInRules = { light: [...themes.vs.rules], dark: [...themes.vs_dark.rules] };
        registeredColorIds = platform.Registry.as('base.contributions.colors').getColors().map(({ id }) => id);
    }, 60_000);

    function load(scheme: 'light' | 'dark', overrides: { inherit?: boolean } = {}): MonacoColorTheme {
        const editorTheme = resolveCodeEditorTheme(createThemeFixture({ dark: scheme === 'dark', colors }));
        const service = createThemeService();
        service.defineTheme(editorTheme.monacoThemeName, { ...buildMonacoEditorThemeData(editorTheme), ...overrides });
        service.setTheme(editorTheme.monacoThemeName);
        return service.getColorTheme();
    }

    function roleOf(theme: MonacoColorTheme, token: string): string {
        return roleOfColor(String(theme.tokenTheme.getColorMap()[theme.tokenTheme._match(token)._foreground]));
    }

    function roleOfColor(painted: string): string {
        return Object.entries(colors.syntax).find(([, color]) => color === painted)?.[0] ?? painted;
    }

    async function tokenizeWithMonaco(code: string, language: string): Promise<ReadonlyArray<{ offset: number; type: string }>> {
        // Monaco starts its JSON tokenizer only for a mounted editor, so its module is called directly.
        if (language === 'json') return jsonTokenizer.tokenize(code, jsonTokenizer.getInitialState()).tokens.map(({ startIndex, scopes }) => ({ offset: startIndex, type: scopes }));
        await monaco.editor.colorize(code, language, {});
        return monaco.editor.tokenize(code, language)[0]!;
    }

    it.each(['light', 'dark'] as const)('paints every token Monaco has its own %s colour for in a Happier syntax colour', (scheme) => {
        const theme = load(scheme);
        const tokens = builtInRules[scheme].map(({ token }) => token);

        expect(tokens).toContain('string.sql');
        expect(tokens.map((token) => [token, roleOf(theme, token)]).filter(([, role]) => !(role! in colors.syntax))).toEqual([]);
    });

    it.each(['light', 'dark'] as const)('draws the same code in the colour the read view draws it (%s)', async (scheme) => {
        // Monaco's name for the word, the language, a line of code, and the word. Both engines and both themes are real.
        const samples: ReadonlyArray<readonly [monacoToken: string, language: BundledLanguage, code: string, word: string]> = [
            ['string.sql', 'sql', "SELECT a FROM t WHERE b = 'open'", 'open'],
            ['operator.sql', 'sql', 'SELECT a FROM t LEFT JOIN u', 'JOIN'],
            ['predefined.sql', 'sql', 'SELECT COUNT(a) FROM t', 'COUNT'],
            ['keyword.sql', 'sql', 'SELECT a FROM t', 'SELECT'],
            ['string.ts', 'typescript', "const a = 'x';", 'x'],
            ['regexp.ts', 'typescript', 'const a = /abc/;', 'abc'],
            ['number.hex.ts', 'typescript', 'const a = 0x1f;', '0x1f'],
            ['type.identifier.ts', 'typescript', 'class User {}', 'User'],
            ['identifier.ts', 'typescript', 'const value = 1;', 'value'],
            ['string.key.json', 'json', '{ "name": "value" }', 'name'],
            ['string.value.json', 'json', '{ "name": "value" }', 'value'],
            ['keyword.json', 'json', '{ "name": null }', 'null'],
            ['tag.html', 'html', '<div class="card">', 'div'],
            ['attribute.name.html', 'html', '<div class="card">', 'class'],
            ['attribute.value.html', 'html', '<div class="card">', 'card'],
            ['delimiter.html', 'html', '<div class="card">', '<'],
            ['metatag.html', 'html', '<!DOCTYPE html>', 'DOCTYPE'],
            ['metatag.content.html', 'html', '<!DOCTYPE html>', 'html'],
            ['delimiter.xml', 'xml', '<note id="a">', '<'],
            ['attribute.name.css', 'css', '.card { margin: 10px auto; }', 'margin'],
            ['attribute.value.css', 'css', '.card { margin: 10px auto; }', 'auto'],
            ['attribute.value.number.css', 'css', '.card { margin: 10px auto; }', '10'],
            ['attribute.value.unit.css', 'css', '.card { margin: 10px auto; }', 'px'],
            ['attribute.value.hex.css', 'css', '.card { color: #ff0000; }', 'ff0000'],
            ['attribute.value.scss', 'scss', '.card { margin: auto; }', 'auto'],
            ['attribute.value.less', 'less', '.card { margin: auto; }', 'auto'],
            ['type.yaml', 'yaml', 'service: web', 'service'],
            ['annotation.java', 'java', '@Override', 'Override'],
            ['tag.python', 'python', '@cached', 'cached'],
            ['metatag.shell', 'shell', '#!/usr/bin/env bash', '/usr/bin/env'],
            ['attribute.name.shell', 'shell', 'grep -v a', '-v'],
            ['metatag.ini', 'ini', '[section]', 'section'],
            ['key.ini', 'ini', 'name = value', 'name'],
            ['namespace.instance.identifier.ruby', 'ruby', '@name = 1', 'name'],
            ['namespace.instance.identifier.ruby', 'ruby', '@@name = 1', 'name'],
            ['variable.php', 'php', '<?php $name = 1;', 'name'],
        ];
        const monacoTheme = load(scheme);
        const readTheme = buildHappierShikiTheme({ id: `read-${scheme}`, type: scheme, colors });
        const highlighter = await createBundledHighlighter({ langs: bundledLanguages, themes: {}, engine: createShikiRegexEngine })({
            themes: [readTheme], langs: [...new Set(samples.map(([, language]) => language))],
        });

        const drawn = [];
        for (const [, language, code, word] of samples) {
            const at = code.indexOf(word);
            const token = (await tokenizeWithMonaco(code, language)).filter(({ offset }) => offset <= at).at(-1)!.type;
            const read = highlighter.codeToTokensBase(code, { lang: language, theme: readTheme.name! })[0]!.filter(({ offset }) => offset <= at).at(-1)!;
            drawn.push({ token, editor: roleOf(monacoTheme, token), read: roleOfColor(read.color!.toLowerCase()) });
        }
        highlighter.dispose();

        // The names prove each sample still reaches the rule it is here for.
        expect(drawn.map(({ token }) => token)).toEqual(samples.map(([monacoToken]) => monacoToken));
        expect(drawn.filter(({ editor, read }) => editor !== read)).toEqual([]);
    }, 60_000);

    it('gives a language server name the role the read view gives it', () => {
        const theme = load('light');

        // Typed with their modifiers, as Monaco receives them.
        expect(['class.declaration', 'method', 'property', 'variable.readonly'].map((token) => roleOf(theme, token)))
            .toEqual(['function', 'function', 'function', 'default']);
    });

    it('keeps Markdown emphasis italic and strong text bold', () => {
        const { tokenTheme } = load('light');

        expect(tokenTheme._match('emphasis.md')._fontStyle).toBe(1);
        expect(tokenTheme._match('strong.md')._fontStyle).toBe(2);
    });

    it.each(['light', 'dark'] as const)('leaves no %s editor colour to change with Monaco\'s own theme', (scheme) => {
        // Widgets, find, suggestions, brackets and selections: each either is ours or is Monaco's registered default.
        const own = load(scheme);
        const inheriting = load(scheme, { inherit: true });
        const changed = registeredColorIds.filter((id) => String(own.getColor(id)) !== String(inheriting.getColor(id)));

        expect(registeredColorIds).toContain('editorSuggestWidget.background');
        expect(changed).toEqual([]);
    });
});
