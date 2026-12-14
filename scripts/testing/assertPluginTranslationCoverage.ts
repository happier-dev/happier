import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { readPluginTranslationResources } from './readPluginTranslationResources.js';

type TranslationSourceScope = Readonly<{ sourceRoot: URL; prefix: string }>;

export function collectStaticTranslationKeys(scopes: readonly TranslationSourceScope[]): Set<string> {
    const keys = new Set<string>();

    for (const { sourceRoot, prefix } of scopes) {
        for (const path of readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })) {
            if (!/\.tsx?$/u.test(path) || /(?:^|\.)(?:test|spec|d)\.tsx?$/u.test(path)) continue;

            const source = ts.createSourceFile(path, readFileSync(new URL(path, sourceRoot), 'utf8'), ts.ScriptTarget.Latest);
            function collect(node: ts.Node): void {
                if (ts.isStringLiteralLike(node) && node.text.startsWith(prefix)) keys.add(node.text);
                ts.forEachChild(node, collect);
            }
            collect(source);
        }
    }
    return keys;
}

export function assertPluginTranslationCoverage(
    packageRoot: URL,
    manifest: NonNullable<Parameters<typeof readPluginTranslationResources>[1]>,
    scopes: readonly TranslationSourceScope[],
): void {
    const keys = collectStaticTranslationKeys(scopes);
    assert(keys.size > 0, 'Expected static translation keys');
    const translations = readPluginTranslationResources(packageRoot, manifest);
    const missing = [...keys].sort().flatMap(key => {
        const locales = Object.entries(translations).filter(([, messages]) => !messages[key]?.trim());
        return locales.length ? [`${key} (${locales.map(([locale]) => locale).join(', ')})`] : [];
    });
    assert.equal(missing.length, 0, `Missing locale entries:\n${missing.join('\n')}`);
}
