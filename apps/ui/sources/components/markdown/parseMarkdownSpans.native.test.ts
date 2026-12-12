import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from '@babel/core';
import { expect, it } from 'vitest';

import * as markdownLinkPolicy from './markdownLinkPolicy';
import * as markdownSyntax from './markdownSyntax';
import type { parseMarkdownSpans as Parse } from './parseMarkdownSpans';

const appRequire = createRequire(import.meta.url);

it('parses styled spans with the native regex transform and Hermes matchAll', () => {
    const filename = fileURLToPath(new URL('./parseMarkdownSpans.ts', import.meta.url));
    const compiled = transformSync(readFileSync(filename, 'utf8'), {
        filename, babelrc: false, configFile: false,
        plugins: [
            appRequire.resolve('@babel/plugin-transform-typescript'),
            appRequire.resolve('@babel/plugin-transform-modules-commonjs'),
            // Applied by @react-native/babel-preset for Hermes; Vitest otherwise runs native named groups.
            appRequire.resolve('@babel/plugin-transform-named-capturing-groups-regex'),
        ],
    });
    if (!compiled?.code) throw new Error('Could not compile parseMarkdownSpans');
    const module = { exports: {} as { parseMarkdownSpans: typeof Parse } };
    const requireBoundary = (request: string): unknown => {
        if (request === './markdownLinkPolicy') return markdownLinkPolicy;
        if (request === './markdownSyntax') return markdownSyntax;
        throw new Error(`Unexpected parseMarkdownSpans dependency: ${request}`);
    };
    new Function('require', 'module', 'exports', compiled.code)(requireBoundary, module, module.exports);

    // Hermes has no RegExp species: matchAll iterates a plain RegExp copy, bypassing Babel's group-adding exec.
    const species = Object.getOwnPropertyDescriptor(RegExp, Symbol.species)!;
    Object.defineProperty(RegExp, Symbol.species, { configurable: true, get: () => undefined });
    try {
        expect(module.exports.parseMarkdownSpans('**[site](https://example.com)** and `x`', false)).toEqual([
            { text: 'site', url: 'https://example.com', styles: ['bold'] },
            { text: ' and ', url: null, styles: [] },
            { text: 'x', url: null, styles: ['code'] },
        ]);
    } finally {
        Object.defineProperty(RegExp, Symbol.species, species);
    }
});
