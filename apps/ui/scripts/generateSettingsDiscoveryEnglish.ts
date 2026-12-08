import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILT_IN_SETTINGS_METADATA_V1 } from '@happier-dev/protocol/actions/settings/builtInSettingsMetadata';
import type { PortableSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { en } from '../sources/text/translations/en';

const output = fileURLToPath(new URL('../../../packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts', import.meta.url));
const declarations: readonly PortableSettingDeclarationV1[] = BUILT_IN_SETTINGS_METADATA_V1;

export function renderSettingsDiscoveryEnglish(): string {
    const titlesByKey = new Map<string, Set<string>>();
    for (const row of declarations) {
        const titles = titlesByKey.get(row.titleKey) ?? new Set<string>();
        titles.add(row.title);
        titlesByKey.set(row.titleKey, titles);
    }

    const resolve = (key: string) => {
        const value = key.split('.').reduce<unknown>((node, part) => node && typeof node === 'object'
            ? (node as Record<string, unknown>)[part] : undefined, en);
        return typeof value === 'string' ? value : undefined;
    };
    const labels = new Map<string, string>();
    const titleAliases = new Map<string, string>();
    const add = (key: string, fallback?: string) => {
        const translation = resolve(key);
        if (translation !== undefined && translation !== fallback) labels.set(key, translation);
    };
    for (const row of declarations) {
        // A shared heading key cannot name individually titled commands or contributed rows.
        const title = resolve(row.titleKey);
        if (titlesByKey.get(row.titleKey)?.size === 1 && title !== undefined && title !== row.title) {
            titleAliases.set(row.titleKey, title);
        }
        if (row.descriptionKey) add(row.descriptionKey, row.description);
        for (const key of row.keywordKeys ?? []) add(key);
        if (row.sectionTitleKey) add(row.sectionTitleKey);
    }
    const render = (name: string, values: Map<string, string>) =>
        `export const ${name}: Readonly<Record<string, string>> = `
        + JSON.stringify(Object.fromEntries([...values].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)), null, 2)
        + ';\n';
    return '// Generated from the built-in Settings declarations and the English UI locale.\n'
        + render('SETTINGS_DISCOVERY_ENGLISH', labels)
        + render('SETTINGS_DISCOVERY_ENGLISH_TITLE_ALIASES', titleAliases);
}

export function checkSettingsDiscoveryEnglish() {
    if (readFileSync(output, 'utf8') !== renderSettingsDiscoveryEnglish()) {
        throw new Error('Settings discovery English is stale. Run apps/ui/scripts/generateSettingsDiscoveryEnglish.ts with --write.');
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    if (process.argv.includes('--write')) {
        const temporary = `${output}.${process.pid}.tmp`;
        writeFileSync(temporary, renderSettingsDiscoveryEnglish());
        renameSync(temporary, output);
    } else {
        checkSettingsDiscoveryEnglish();
    }
}
