import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { readPluginTranslationResources } from '../../../../scripts/testing/readPluginTranslationResources.js';
import { PLUGIN_MANIFEST } from './manifest.js';

it('packages a translation for every static Workbench message in every supported locale', () => {
    const sourceRoot = new URL('./', import.meta.url);
    const keys = new Set<string>();

    for (const path of readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/u.test(path) || /(?:^|\.)(?:test|spec|d)\.tsx?$/u.test(path)) continue;

        const source = ts.createSourceFile(path, readFileSync(new URL(path, sourceRoot), 'utf8'), ts.ScriptTarget.Latest);
        function collect(node: ts.Node): void {
            if (ts.isStringLiteralLike(node) && node.text.startsWith('plugins.database.')) keys.add(node.text);
            ts.forEachChild(node, collect);
        }
        collect(source);
    }

    expect(keys.size).toBeGreaterThan(0);
    const translations = readPluginTranslationResources(new URL('../', import.meta.url), PLUGIN_MANIFEST);
    const missing = [...keys].sort().flatMap(key => {
        const locales = Object.entries(translations).filter(([, messages]) => !messages[key]?.trim());
        return locales.length ? [`${key} (${locales.map(([locale]) => locale).join(', ')})`] : [];
    });
    expect(missing, `${missing.length} Workbench message keys have incomplete locale coverage`).toEqual([]);
});
