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
            // A module may name its key's base once (`const KEY = 'x.y'`) and write `${KEY}.title`: the base is no key itself.
            const bases = new Map<string, string>();
            const baseNodes = new Set<ts.Node>();
            function markBase(node: ts.Expression): void {
                if (ts.isConditionalExpression(node)) { markBase(node.whenTrue); markBase(node.whenFalse); } else baseNodes.add(node);
            }
            function collectBases(node: ts.Node): void {
                if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
                    && source.text.includes(`\${${node.name.text}}`)) {
                    if (ts.isStringLiteralLike(node.initializer) && node.initializer.text.startsWith(prefix)) bases.set(node.name.text, node.initializer.text);
                    markBase(node.initializer);
                }
                ts.forEachChild(node, collectBases);
            }
            function collect(node: ts.Node): void {
                if (ts.isStringLiteralLike(node) && node.text.startsWith(prefix) && !baseNodes.has(node)) keys.add(node.text);
                if (ts.isTemplateExpression(node) && !baseNodes.has(node)) {
                    const parts = node.templateSpans.map(({ expression, literal }) =>
                        ts.isIdentifier(expression) && bases.has(expression.text) ? `${bases.get(expression.text)}${literal.text}` : null);
                    const key = node.head.text === '' && parts.every(part => part !== null) ? parts.join('') : null;
                    if (key?.startsWith(prefix)) keys.add(key);
                }
                ts.forEachChild(node, collect);
            }
            collectBases(source);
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
