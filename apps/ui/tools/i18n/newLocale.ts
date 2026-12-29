import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { applyTranslations, extractLiterals, findRoundTripMismatches, isDoNotTranslate } from './localeLiterals';
import { replaceLocaleBlock } from './satelliteModules';
import {
    englishModuleLiterals, partitionTranslationMap, satelliteModuleFiles, SOURCE_FILE, SOURCE_LOCALE,
    translationMapKey, TRANSLATIONS_DIR,
} from './translationMapSource';

/**
 * Author a new locale, or retranslate an existing one, without hand-editing a 13k-line file.
 *
 *   pnpm run i18n:locale:extract -- --locale fr --out /tmp/fr.todo.json
 *   …fill in the translations…
 *   pnpm run i18n:locale:build   -- --locale fr --translations /tmp/fr.json --out /tmp/fr.preview.ts
 *   pnpm run i18n:locale:build   -- --locale fr --translations /tmp/fr.json
 *
 * Keys are `<key path>#<occurrence>`, so `build` re-extracts from the CURRENT source and matches by
 * key rather than by position — English can move underneath a half-finished translation without
 * silently pairing a translated string with the wrong English one.
 *
 * THIS APP SPLITS ITS COPY ACROSS TWO PLACES, and both are handled here:
 *
 *   - `en.ts`, the main tree.
 *   - shared modules (`*Translations.ts`) holding one block per locale, which the locale files
 *     mount by assignment or spread. Some of those modules carry their own English, so that English
 *     is NOT in `en.ts` at all. A locale built only from `en.ts` renders English for those whole
 *     domains — silently, because the runtime fallback finds the module's `en` block.
 *
 * `extract` therefore offers strings from `en.ts` AND from each module, namespacing module keys as
 * `<module>::<key>`; `build` writes the locale file and inserts a block into each module.
 */

type ExtractManifest = {
    locale: string;
    entries: { key: string; en: string }[];
    withheld: number;
    /** Shared modules this locale must also gain a block in. */
    modules: string[];
};

function readArg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
}

function requireArg(name: string): string {
    const value = readArg(name);
    if (!value) throw new Error(`missing --${name}`);
    return value;
}

function capitalise(locale: string): string {
    const compact = locale.replace(/-/g, '');
    return compact.charAt(0).toUpperCase() + compact.slice(1);
}

function runExtract(): void {
    const locale = requireArg('locale');
    const outPath = readArg('out') ?? path.join(TRANSLATIONS_DIR, `${locale}.todo.json`);

    const source = readFileSync(SOURCE_FILE, 'utf8');
    const literals = extractLiterals(source, `${SOURCE_LOCALE}.ts`);
    const mismatches = findRoundTripMismatches(source, literals);
    if (mismatches.length > 0) {
        throw new Error(
            `${SOURCE_LOCALE}.ts does not round-trip (${mismatches.length} strings change value). ` +
                'Fix tools/i18n/localeLiterals.ts before rewriting any locale file.',
        );
    }

    const entries = literals
        .filter((literal) => !isDoNotTranslate(literal.text))
        .map((literal) => ({ key: literal.key, en: literal.text }));
    const mainOffered = entries.length;
    let withheld = literals.length - mainOffered;

    const modules: string[] = [];
    for (const { module, file } of satelliteModuleFiles(source, SOURCE_FILE)) {
        const moduleSource = readFileSync(file, 'utf8');
        const moduleLiterals = englishModuleLiterals(extractLiterals(moduleSource, `${module}.ts`));
        if (moduleLiterals.length === 0) continue;
        modules.push(module);
        for (const literal of moduleLiterals) {
            if (isDoNotTranslate(literal.text)) { withheld += 1; continue; }
            entries.push({ key: translationMapKey(module, literal.key), en: literal.text });
        }
    }

    const manifest: ExtractManifest = { locale, entries, withheld, modules };
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 1)}\n`);
    console.log(`offered ${entries.length} strings (${withheld} withheld as code/paths/glue) -> ${outPath}`);
    console.log(`  of which from shared modules: ${entries.length - mainOffered} across ${modules.length} module(s)`);
}

/**
 * `en.ts` is both a locale AND the file that DEFINES the shape contract (`DeepTranslationShape`,
 * `TranslationStructure`). A locale file only consumes that contract, so the header and footer are
 * rewritten while the lines between them are left exactly as the translation left them.
 *
 * The satellite references are re-pointed too: a locale file built from `en.ts` would otherwise
 * still read `someTranslations.en` and render English for that whole subtree.
 */
function toLocaleModule(translated: string, locale: string, modules: readonly string[]): string {
    let output = translated;

    if (!/^import type \{ TranslationStructure \}/.test(output)) {
        output = `import type { TranslationStructure } from "../_types";\n\n${output}`;
    }

    const exportAnchor = new RegExp(`export const ${SOURCE_LOCALE}(?:: TranslationStructure)? = \\{`);
    if (!exportAnchor.test(output)) {
        throw new Error(`anchor \`export const ${SOURCE_LOCALE} = {\` not found — en.ts changed shape`);
    }
    const localeConst = locale.replace(/-/g, '');
    output = output.replace(exportAnchor, `export const ${localeConst}: TranslationStructure = {`);

    if (modules.length > 0) {
        const pattern = new RegExp(`\\b(${modules.join('|')})\\.${SOURCE_LOCALE}\\b`, 'g');
        output = output.replace(pattern, `$1.${localeConst}`);
    }

    const tailAnchor = output.indexOf('type DeepTranslationShape<T> =');
    if (tailAnchor === -1) throw new Error('anchor `type DeepTranslationShape` not found — en.ts changed shape');
    return `${output.slice(0, tailAnchor).replace(/\s*$/, '\n')}\nexport type Translations${capitalise(locale)} = typeof ${localeConst};\n`;
}

function runBuild(): void {
    const locale = requireArg('locale');
    const localeConst = locale.replace(/-/g, '');
    const translations = JSON.parse(readFileSync(requireArg('translations'), 'utf8')) as Record<string, string>;

    const partitions = partitionTranslationMap(translations);
    const mainTranslations = Object.fromEntries(partitions.get(null) ?? []);

    const source = readFileSync(SOURCE_FILE, 'utf8');
    const literals = extractLiterals(source, `${SOURCE_LOCALE}.ts`);
    const known = new Set(literals.map((literal) => literal.key));
    const unknown = Object.keys(mainTranslations).filter((key) => !known.has(key));
    if (unknown.length > 0) {
        // Almost always means the map was built against an older en.ts and a key moved or was
        // renamed. Silently dropping those would ship English in their place.
        throw new Error(
            `${unknown.length} translated keys no longer exist in ${SOURCE_LOCALE}.ts. Re-run extract and remap.\n` +
                unknown.slice(0, 10).map((key) => `  ${key}`).join('\n'),
        );
    }

    const modules = satelliteModuleFiles(source, SOURCE_FILE);
    const { output, applied } = applyTranslations(source, literals, mainTranslations);
    const outPath = readArg('out') ?? path.join(TRANSLATIONS_DIR, `${locale}.ts`);
    writeFileSync(outPath, toLocaleModule(output, locale, modules.map((entry) => entry.module)));

    const offered = literals.filter((literal) => !isDoNotTranslate(literal.text));
    const covered = offered.filter((literal) => typeof mainTranslations[literal.key] === 'string').length;
    console.log(`rewrote ${applied} of ${literals.length} literals -> ${outPath}`);
    console.log(`translatable coverage: ${covered}/${offered.length}`);

    // `--out` is a preview of the locale file only; leave the shared modules alone.
    if (readArg('out')) {
        console.log(`preview only — ${modules.length} shared module(s) NOT modified; re-run without --out to write them.`);
        return;
    }

    for (const { module, file } of modules) {
        const moduleTranslation = partitions.get(module);
        if (!moduleTranslation) {
            console.log(`WARNING ${module}: no translations supplied — this locale will render English for that domain.`);
            continue;
        }
        const moduleSource = readFileSync(file, 'utf8');
        const updated = replaceLocaleBlock(moduleSource, SOURCE_LOCALE, localeConst, Object.fromEntries(moduleTranslation), `${module}.ts`);
        if (updated === moduleSource) {
            console.log(`${module}: already has '${localeConst}'`);
            continue;
        }
        writeFileSync(file, updated);
        console.log(`${module}: inserted '${localeConst}' (${moduleTranslation.size} strings)`);
    }

    console.log('Next: register the locale in _all.ts, i18n.ts and i18n.integrity.test.ts.');
}

const command = process.argv[2];
if (command === 'extract') runExtract();
else if (command === 'build') runBuild();
else {
    console.error('usage: newLocale.ts extract --locale <code> [--out <file>]');
    console.error('       newLocale.ts build   --locale <code> --translations <file> [--out <file>]');
    process.exit(1);
}
