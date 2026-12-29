import { readFileSync } from 'node:fs';
import path from 'node:path';

import { extractLiterals, isDoNotTranslate, type LocaleLiteral } from './localeLiterals';
import { englishModuleLiterals, partitionTranslationMap, satelliteModuleFiles, SOURCE_FILE, translationMapKey } from './translationMapSource';

/**
 * Check a filled translation map BEFORE it is written into a locale file.
 *
 *   pnpm run i18n:locale:verify -- --translations /tmp/fr.json
 *
 * A translation can fail in ways neither the typecheck nor the integrity test will ever see,
 * because the file still compiles and still has the right keys:
 *
 *   whitespace   Many strings are fragments either side of a `${...}` hole. `" and "` coming back
 *                as `"et"` glues two words to the interpolated value.
 *   interpolation A stray `${` in the translation breaks the build; a translated placeholder name
 *                breaks the sentence at runtime.
 *   code         A localised `--force`, path or CLI invocation is a command that does not run.
 *   newlines     A dropped `\n` collapses a multi-line alert into one line.
 *
 * Every one of these was observed while translating this app into French, which is why they are
 * checked mechanically rather than reviewed by eye across thousands of strings.
 *
 * Keys namespaced `<module>::<key>` are checked against the English block of that shared module.
 */

type Problem = { kind: string; key: string; en: string; translated: unknown };

function readArg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
}

function checkTranslation(en: string, key: string, translated: unknown, problems: Problem[]): void {
    const push = (kind: string): void => void problems.push({ kind, key, en, translated });

    if (typeof translated !== 'string') { push('not-a-string'); return; }
    // Fragment boundaries are part of the sentence, not formatting.
    if (/^\s/.test(en) !== /^\s/.test(translated)) push('leading-whitespace');
    if (/\s$/.test(en) !== /\s$/.test(translated)) push('trailing-whitespace');
    // `${` in a translation is a defect when the translator invented it — but a few English
    // strings document the template syntax and carry a literal `${VAR}` of their own, which the
    // translation must keep (the shipped es/fr do). Anything reaching here is inert text: a real
    // template hole was already split into fragments around it.
    const holes = (text: string): string[] => (text.match(/\$\{[^}]*\}/g) ?? []).slice().sort();
    const enHoles = holes(en);
    const translatedHoles = holes(translated);
    if (enHoles.length === 0) {
        if (translated.includes('${')) push('interpolation-introduced');
    } else if (enHoles.join('\u0000') !== translatedHoles.join('\u0000')) {
        push('interpolation-renamed');
    }
    if ((en.match(/\n/g)?.length ?? 0) !== (translated.match(/\n/g)?.length ?? 0)) push('newline-count');
    if (isDoNotTranslate(en) && translated !== en) push('code-modified');
}

export function findTranslationProblems(
    literals: readonly LocaleLiteral[],
    translations: Readonly<Record<string, unknown>>,
    modules: ReadonlyMap<string, readonly LocaleLiteral[]> = new Map(),
): { problems: Problem[]; missing: string[] } {
    const sources = new Map<string | null, readonly LocaleLiteral[]>([[null, literals], ...modules]);
    const partitions = partitionTranslationMap(translations);
    const problems: Problem[] = [];
    const missing = new Map<LocaleLiteral, string>();

    for (const [module, source] of sources) {
        for (const literal of source) {
            if (!isDoNotTranslate(literal.text) && !missing.has(literal)) {
                missing.set(literal, translationMapKey(module, literal.key));
            }
        }
    }

    for (const [module, bucket] of partitions) {
        const byKey = new Map(sources.get(module)?.map((literal) => [literal.key, literal]));
        for (const [key, translated] of bucket) {
            const rawKey = translationMapKey(module, key);
            const literal = byKey.get(key);
            if (!literal) {
                problems.push({ kind: 'unknown-key', key: rawKey, en: '', translated });
                continue;
            }
            missing.delete(literal);
            checkTranslation(literal.text, rawKey, translated, problems);
        }
    }

    return { problems, missing: [...missing.values()] };
}

// Importable for tests; the CLI only runs when this file is the entry point.
function main(): void {
    const translationsPath = readArg('translations');
    if (!translationsPath) {
        console.error('usage: validateTranslationMap.ts --translations <file> [--source <locale.ts>]');
        process.exit(1);
    }

    const sourceFile = readArg('source') ?? SOURCE_FILE;
    const fileName = path.basename(sourceFile);
    const source = readFileSync(sourceFile, 'utf8');
    const literals = extractLiterals(source, fileName);
    const modules = new Map<string, readonly LocaleLiteral[]>();
    for (const { module, file } of satelliteModuleFiles(source, sourceFile)) {
        modules.set(module, englishModuleLiterals(extractLiterals(readFileSync(file, 'utf8'), path.basename(file))));
    }
    // A standalone --source module can still be checked using its own qualified keys.
    if (fileName !== path.basename(SOURCE_FILE)) {
        modules.set(path.parse(fileName).name, englishModuleLiterals(literals));
    }
    const translations = JSON.parse(readFileSync(translationsPath, 'utf8')) as Record<string, unknown>;
    const { problems, missing } = findTranslationProblems(literals, translations, modules);

    const byKind = new Map<string, number>();
    for (const problem of problems) byKind.set(problem.kind, (byKind.get(problem.kind) ?? 0) + 1);

    console.log(`translated  : ${Object.keys(translations).length}`);
    console.log(`untranslated: ${missing.length} (these will render as English)`);
    for (const [kind, count] of [...byKind].sort((left, right) => right[1] - left[1])) {
        console.log(`${kind.padEnd(24)}: ${count}`);
    }
    for (const problem of problems.slice(0, 20)) {
        console.log(`  [${problem.kind}] ${problem.key}\n     en: ${JSON.stringify(problem.en)}\n     tr: ${JSON.stringify(problem.translated)}`);
    }

    // Missing strings are a coverage report, not an error — a partial locale renders English and is a
    // legitimate intermediate state. A malformed one is not.
    process.exit(problems.length > 0 ? 1 : 0);
}

if (require.main === module) main();
