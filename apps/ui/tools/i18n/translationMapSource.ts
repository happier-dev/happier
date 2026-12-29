import { existsSync } from 'node:fs';
import path from 'node:path';

import type { LocaleLiteral } from './localeLiterals';
import { findSatelliteReferences } from './satelliteModules';

export const SOURCE_LOCALE = 'en';
export const TRANSLATIONS_DIR = path.join(__dirname, '../../sources/text/translations');
export const SOURCE_FILE = path.join(TRANSLATIONS_DIR, `${SOURCE_LOCALE}.ts`);

const MODULE_KEY_SEPARATOR = '::';

export function satelliteModuleFiles(source: string, sourceFile: string): { module: string; file: string }[] {
    const references = findSatelliteReferences(source, SOURCE_LOCALE, path.basename(sourceFile));
    const modules = new Set(references.map((reference) => reference.module));
    return [...modules]
        .map((module) => ({ module, file: path.join(path.dirname(sourceFile), `${module}.ts`) }))
        // Extension consts declared inside the locale file have no module of their own.
        .filter(({ file }) => existsSync(file));
}

export function englishModuleLiterals(literals: readonly LocaleLiteral[]): LocaleLiteral[] {
    return literals.filter(({ key }) => /^@(en|english)\./.test(key) || /^@[^.]+\.en\./.test(key));
}

export function translationMapKey(module: string | null, key: string): string {
    return module === null ? key : `${module}${MODULE_KEY_SEPARATOR}${key}`;
}

export function partitionTranslationMap<T>(translations: Readonly<Record<string, T>>): Map<string | null, Map<string, T>> {
    const partitions = new Map<string | null, Map<string, T>>();
    for (const [rawKey, value] of Object.entries(translations)) {
        const separator = rawKey.indexOf(MODULE_KEY_SEPARATOR);
        const module = separator === -1 ? null : rawKey.slice(0, separator);
        const key = separator === -1 ? rawKey : rawKey.slice(separator + MODULE_KEY_SEPARATOR.length);
        const bucket = partitions.get(module) ?? new Map<string, T>();
        bucket.set(key, value);
        partitions.set(module, bucket);
    }
    return partitions;
}
