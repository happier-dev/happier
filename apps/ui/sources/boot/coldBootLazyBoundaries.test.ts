import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCES_ROOT = resolve(__dirname, '..');

/**
 * Extracts static value import specifiers (excluding `import type ...` and dynamic `import(...)`)
 * from a TypeScript/TSX source file.
 */
function readStaticValueImportSpecifiers(relativePath: string): string[] {
  const source = readFileSync(resolve(SOURCES_ROOT, relativePath), 'utf8');
  const specifiers: string[] = [];
  const staticImportRe = /^\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm;
  for (const match of source.matchAll(staticImportRe)) {
    const clause = match[1] ?? '';
    const specifier = match[2] ?? '';
    // Skip imports where every named binding is `type ...` (e.g. `import { type Foo } from '...'`).
    const namedMatch = clause.match(/^\{\s*([\s\S]*?)\s*\}$/);
    if (namedMatch) {
      const bindings = namedMatch[1]!
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      if (bindings.length > 0 && bindings.every((binding) => /^type\s+/.test(binding))) {
        continue;
      }
    }
    specifiers.push(specifier);
  }
  return specifiers;
}

function readStaticNamedValueImports(relativePath: string, targetSpecifier: string): string[] {
  const source = readFileSync(resolve(SOURCES_ROOT, relativePath), 'utf8');
  const names: string[] = [];
  const staticImportRe = /^\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/gm;
  for (const match of source.matchAll(staticImportRe)) {
    const clause = match[1] ?? '';
    const specifier = match[2] ?? '';
    if (specifier !== targetSpecifier) continue;
    const namedMatch = clause.match(/\{([\s\S]*?)\}/);
    if (!namedMatch) continue;
    for (const part of namedMatch[1]!.split(',')) {
      const trimmed = part.trim();
      if (!trimmed || /^type\s+/.test(trimmed)) continue;
      names.push(trimmed.split(/\s+as\s+/)[0]!.trim());
    }
  }
  return names;
}

describe('cold-boot lazy boundaries (Wave 3)', () => {
  it('StoreScreen keeps the 6 non-Discover page modules off static imports', () => {
    const imports = readStaticValueImportSpecifiers('components/store/StoreScreen.tsx');
    expect(imports).not.toContain('./StoreKindPage');
    expect(imports).not.toContain('@/components/settings/plugins/PluginSettingsHomeScreen');
    expect(imports).not.toContain('./StoreSoftwarePage');
    expect(imports).not.toContain('./StoreSearchPage');
    expect(imports).not.toContain('./inventory/InstalledPage');
    expect(imports).not.toContain('./updates/StoreUpdatesScreen');
  });

  it('StoreAddToPreset keeps ManagedMachineConfigurationView and MachineProvisionerPicker behind a lazy boundary', () => {
    const imports = readStaticValueImportSpecifiers('components/store/presets/StoreAddToPreset.tsx');
    expect(imports).not.toContain('@/components/settings/machines/managed/ManagedMachineConfigurationView');
    expect(imports).not.toContain('@/components/settings/machines/managed/MachineProvisionerPicker');
  });

  it('WorkflowsColumn, WorkflowsPhonePage, and WorkflowsLibraryHome keep Runs, Events, AccountTriggersSection, and showDocumentShareSheet off static imports', () => {
    const columnImports = readStaticValueImportSpecifiers('components/workflows/column/WorkflowsColumn.tsx');
    expect(columnImports).not.toContain('../library/WorkflowRunsHome');
    expect(columnImports).not.toContain('../events/WorkflowsColumnEvents');
    expect(columnImports).not.toContain('@/components/workflows/triggers/AccountTriggersSection');

    const phoneImports = readStaticValueImportSpecifiers('components/workflows/column/WorkflowsPhonePage.tsx');
    expect(phoneImports).not.toContain('../library/WorkflowRunsHome');
    expect(phoneImports).not.toContain('../events/WorkflowsColumnEvents');

    const libraryImports = readStaticValueImportSpecifiers('components/workflows/library/WorkflowsLibraryHome.tsx');
    expect(libraryImports).not.toContain('@/components/sharing/documents/showDocumentShareSheet');
    expect(libraryImports).not.toContain('../triggers/AccountTriggersSection');
  });

  it('AccountStorageView keeps Treemap and executeCatalogActionTargets off static imports', () => {
    const presentationImports = readStaticNamedValueImports(
      'components/storage/account/AccountStorageView.tsx',
      '@happier-dev/plugin-ui/presentation',
    );
    expect(presentationImports).not.toContain('Treemap');

    const storageImports = readStaticValueImportSpecifiers('components/storage/account/AccountStorageView.tsx');
    expect(storageImports).not.toContain('@/components/sessions/actions/openCatalogAction');
  });
});
