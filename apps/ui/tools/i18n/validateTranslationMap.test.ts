import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { findTranslationProblems } from './validateTranslationMap';
import type { LocaleLiteral } from './localeLiterals';

/**
 * The interpolation check exists to catch a `${` the translator INVENTED, because that either
 * breaks the build or silently swallows the rest of the sentence. A handful of English strings
 * document the template syntax to the user and contain a literal `${VAR}` of their own — those the
 * translation has to keep, and both the shipped Spanish and French do
 * ("Valor o ${ENV_VAR}", "Valeur ou ${ENV_VAR}").
 *
 * A literal reaching this check can never be a real interpolation hole: a template literal is split
 * into fragments around its holes before it gets here, so a surviving `${` is inert text.
 */
function literal(key: string, text: string): LocaleLiteral {
    return { key, kind: 'string', delim: "'", start: 0, end: text.length, text, raw: text };
}

describe('findTranslationProblems', () => {
    it('flags an interpolation the translation introduced', () => {
        const { problems } = findTranslationProblems([literal('a#0', 'Store a value')], {
            'a#0': 'Speichere einen ${wert}',
        });
        expect(problems.map((p) => p.kind)).toContain('interpolation-introduced');
    });

    it('allows a literal ${VAR} the English already documents', () => {
        const literals = [
            literal('a#0', 'Store a value (supports ${VAR} templates)'),
            literal('b#0', 'Value or ${ENV_VAR}'),
        ];
        const { problems } = findTranslationProblems(literals, {
            'a#0': 'Einen Wert speichern (unterstützt ${VAR}-Templates)',
            'b#0': 'Wert oder ${ENV_VAR}',
        });
        expect(problems).toEqual([]);
    });

    it('still flags a translation that mangles the documented placeholder name', () => {
        const { problems } = findTranslationProblems([literal('a#0', 'Value or ${ENV_VAR}')], {
            'a#0': 'Wert oder ${UMGEBUNGSVARIABLE}',
        });
        expect(problems.map((p) => p.kind)).toContain('interpolation-renamed');
    });
});

it('validates full namespace keys through the translation verifier', () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-translation-map-'));
    try {
        const source = join(root, 'en.ts');
        const alpha = join(root, 'alpha.ts');
        const map = join(root, 'translations.json');
        writeFileSync(source, 'export const en = { title: "Main ${MAIN}", a: alpha.en, b: { ...beta.en } };');
        writeFileSync(alpha, 'const en = { title: "Alpha ${ALPHA}", count: "Count", omitted: "English fallback" }; export const alpha = { en };');
        writeFileSync(join(root, 'beta.ts'), 'const en = { title: "Beta ${BETA}" }; export const beta = { en };');

        function verify(entries: Record<string, unknown>, sourceFile = source) {
            writeFileSync(map, JSON.stringify(entries));
            const result = spawnSync(process.execPath, [
                '--import', 'tsx', join(__dirname, 'validateTranslationMap.ts'), '--source', sourceFile, '--translations', map,
            ], { encoding: 'utf8' });
            if (result.error) throw result.error;
            return result;
        }

        const translations = {
            'alpha::@en.title#0': 'Premier ${ALPHA}',
            'beta::@en.title#0': 'Second ${BETA}',
        };
        const valid = verify(translations);
        const invalid = verify({
            ...translations,
            'alpha::@en.removed#0': 'Removed',
            'beta::@en.count#0': 'Wrong module',
            'unknown::@en.title#0': 'Wrong namespace ${MAIN}',
            'alpha::@en.count#0': 3,
        });

        expect(valid.status, valid.stderr + valid.stdout).toBe(0);
        expect.soft(valid.stdout).toContain('untranslated: 3 (these will render as English)');
        expect.soft(invalid.status, invalid.stderr + invalid.stdout).toBe(1);
        expect(invalid.stdout.match(/^  \[.*$/gm)?.sort()).toEqual([
            '  [not-a-string] alpha::@en.count#0',
            '  [unknown-key] alpha::@en.removed#0',
            '  [unknown-key] beta::@en.count#0',
            '  [unknown-key] unknown::@en.title#0',
        ]);

        const standalone = verify({ 'alpha::@en.title#0': translations['alpha::@en.title#0'] }, alpha);
        expect(standalone.status, standalone.stderr + standalone.stdout).toBe(0);
        expect(standalone.stdout).toContain('untranslated: 2 (these will render as English)');
    } finally {
        rmSync(root, { force: true, recursive: true });
    }
});
