import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PLUGIN_UI_HOST_RUNTIME_EXTERNAL_SPECIFIERS } from '@happier-dev/protocol/plugins/ui';
import { isPluginUiHostRuntimeExternalSpecifierV1 } from '@happier-dev/protocol/plugins/ui/hostModuleAdmission';

/** The App and its `@/` aliases. Protocol is allowed: the package carries it as a bundled dependency. */
const forbiddenPrivateImportPattern = /^(?:apps\/ui|@)(?:\/|$)/u;

/**
 * Read the module specifiers a file actually imports.
 *
 * This deliberately parses `import`/`export … from` and `import(…)` rather than
 * scanning raw text: shared modules must be able to NAME the canonical Happier
 * owner they were extracted from (§3.10.3 requires it), and a text scan would
 * turn documenting `apps/ui/sources/components/ui/text/Text.tsx` into a boundary
 * violation. A prose mention is not a dependency; an import is.
 */
function importedSpecifiers(source: string): string[] {
  return [
    ...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/gu),
    ...source.matchAll(/(?:^|[\s;({])import\s*\(\s*['"]([^'"]+)['"]\s*\)/gu),
    ...source.matchAll(/(?:^|[\s;({])require\s*\(\s*['"]([^'"]+)['"]\s*\)/gu),
    ...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gmu),
  ].map((match) => match[1]);
}

/** Whether `source` takes exactly these bindings from `specifier`, by one plain import; `true` marks a type-only binding. */
function importsExactlyBindings(source: string, specifier: string, allowedBindings: Readonly<Record<string, boolean>>): boolean {
  const syntax = ts.createSourceFile('presentation.ts', source, ts.ScriptTarget.Latest, true);
  const imports = syntax.statements.filter((statement): statement is ts.ImportDeclaration =>
    ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
      && statement.moduleSpecifier.text === specifier,
  );
  if (imports.length === 0 || imports.length !== importedSpecifiers(source).filter(value => value === specifier).length) return false;
  if (imports.some(statement => !statement.importClause || statement.importClause.name
    || !statement.importClause.namedBindings || !ts.isNamedImports(statement.importClause.namedBindings))) return false;
  const bindings = imports.flatMap(statement => {
    const clause = statement.importClause;
    if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return [];
    return clause.namedBindings.elements.map(element => ({
      name: element.propertyName?.text ?? element.name.text,
      typeOnly: clause.isTypeOnly || element.isTypeOnly,
    }));
  });
  return bindings.length === Object.keys(allowedBindings).length
    && new Set(bindings.map(binding => binding.name)).size === bindings.length
    && bindings.every(binding => Object.hasOwn(allowedBindings, binding.name)
      && allowedBindings[binding.name] === binding.typeOnly);
}

/** Protocol and SDK leaves that hold only data, types and pure functions, each admitted at one file. */
const NEUTRAL_PRESENTATION_LEAVES: Readonly<Record<string, Readonly<{ specifier: string; bindings: Readonly<Record<string, boolean>> }>>> = {
  'account/AccountByline.tsx': { specifier: '@happier-dev/protocol/account/accountDisplayProfileV1',
    bindings: { AccountActorLabelClassificationV1: true } },
  'data/dataModel.ts': { specifier: '@happier-dev/protocol/usage/usageFormatting',
    bindings: { formatUsageSharePercent: false } },
  'form/ThemePalettePreview.tsx': { specifier: '@happier-dev/protocol/account/settings/themeColor',
    bindings: { parseThemeColorValue: false } },
  'usage/charts/UsagePlanetFamily.tsx': { specifier: '@happier-dev/protocol/usage/usageCalendar',
    bindings: { resolveUsageBucketBounds: false } },
  'form/inputPicker.tsx': { specifier: '@happier-dev/protocol/json/strictJsonValue', bindings: { sameStrictJsonValue: false } },
  'form/StructuredInputField.tsx': { specifier: '@happier-dev/plugin-sdk/database/value-draft',
    bindings: { DatabaseValueV1Schema: false, readDatabaseValueDraft: false, toDatabaseValueDraft: false, DatabaseValueDraft: true } },
};

/** Only these exact neutral bindings may cross an admitted presentation leaf. */
function importsOnlyNeutralPresentationContract(source: string, contract: 'field' | 'picker' | 'boardPreview' | 'dropPreview' | 'markdownReview' | 'conditionModel' | 'conditionEditor' | 'conditionJson' | 'themeSurface' | 'themeBinding' | 'pageHeader' | 'icon' = 'field'): boolean {
  if ((contract === 'conditionModel' || contract === 'conditionEditor')
    && !importsOnlyNeutralPresentationContract(source, 'conditionJson')) return false;
  const specifier = contract === 'dropPreview' || contract === 'conditionJson' ? '@happier-dev/plugin-sdk'
    : contract === 'markdownReview' ? '@happier-dev/plugin-sdk/reviews'
      : contract === 'boardPreview' || contract === 'conditionModel' || contract === 'conditionEditor'
        || contract === 'themeSurface'
        ? '@happier-dev/plugin-sdk/ui'
        : contract === 'themeBinding' || contract === 'pageHeader' ? '@happier-dev/plugin-sdk/ui/theme-surfaces'
          : contract === 'icon' ? '@happier-dev/plugin-sdk/ui/icon-tokens' : '@happier-dev/plugin-sdk/actions/input-hints';
  const allowedBindings: Readonly<Record<string, boolean>> = contract === 'field'
    ? { InputFieldHint: true, readInputPath: false, writeInputPath: false }
    : contract === 'picker'
      ? { actionInputOptionValueKey: false, readActionInputOptionValue: false }
      : contract === 'conditionJson' ? { JsonValue: true }
      : contract === 'conditionModel' ? { EntityFilterEvaluatorV1: true,
        EntityFilterFieldKindV1: true, EntityFilterRegistryV1: true, EntityFilterConditionOperatorV1: true }
        : contract === 'conditionEditor' ? { EntityFilterConditionOperatorV1: true }
      : contract === 'themeSurface' ? { PluginUiThemeV1: true, SurfaceAddress: true }
      : contract === 'themeBinding'
        ? { THEME_SURFACE_REGISTRY: false, SurfaceAddress: true, SurfaceId: true, ThemeSurfaceState: true }
      : contract === 'pageHeader' ? { themeSurfaceDataSet: false }
      : contract === 'icon' ? { PLUGIN_UI_ICON_TOKENS_V1: false, PluginUiIconTokenV1: true }
      : contract === 'boardPreview' ? { WorkBoardPreviewLayoutV1: true }
      : contract === 'markdownReview' ? { ReviewFinding: true } : { EntityDropPreviewV1: true };
  return importsExactlyBindings(source, specifier, allowedBindings);
}

function collectSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(entryPath);
    if (/\.(?:ts|tsx)$/u.test(entry.name) && !/\.(?:test|spec)\.tsx?$/u.test(entry.name)) {
      return [entryPath];
    }
    return [];
  });
}

describe('author package boundary', () => {
  it('uses only public SDK contracts and framework dependencies', () => {
    const sourceRoot = new URL('.', import.meta.url).pathname;
    const offenders = collectSourceFiles(sourceRoot).filter((filePath) =>
      importedSpecifiers(readFileSync(filePath, 'utf8'))
        .some((specifier) => forbiddenPrivateImportPattern.test(specifier)),
    );

    expect(offenders.map((filePath) => relative(sourceRoot, filePath))).toEqual([]);
  });

  /**
   * §3.10.1.1 — dependency direction inside this package.
   *
   *   presentation → React/RN + environment and exact neutral field contracts
   *   adapters     → presentation + plugin-sdk/ui
   *
   * Without this, shared primitives could quietly start requiring
   * `PluginUiProvider`, which would make them unusable from Happier core and
   * turn "shared presentation" back into "plugin-only components".
   */
  it('keeps shared presentation free of plugin-host transport', () => {
    const sourceRoot = new URL('.', import.meta.url).pathname;
    const presentationRoot = join(sourceRoot, 'presentation');
    const allowedPresentationSpecifier = (specifier: string): boolean => (
      specifier === 'react'
      || specifier.startsWith('react/')
      || specifier === 'react-native'
      || specifier.startsWith('react-native/')
      || specifier === 'react-native-svg'
      || specifier.startsWith('./')
      || specifier.startsWith('../')
    );

    const offenders = collectSourceFiles(presentationRoot).flatMap((filePath) => {
      const source = readFileSync(filePath, 'utf8');
      const isTypeOnlyEnvironmentContract = /environment/u.test(filePath);
      const isCanonicalIconContract = /presentation[\\/]content[\\/]Icon\.ts$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'icon');
      const isCanonicalRenderableImageContract = /presentation[\\/]content[\\/]renderableImage\.ts$/u.test(filePath);
      const isCanonicalLiveStreamReference = /presentation[\\/]media[\\/]liveStreamReference\.ts$/u.test(filePath);
      const isCanonicalInputFieldContract = /presentation[\\/]form[\\/]actionInputFields\.ts$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source);
      const isCanonicalInputPickerContract = /presentation[\\/]form[\\/]inputPicker\.tsx$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'picker');
      const isCanonicalBoardPreviewContract = /presentation[\\/]artifacts[\\/]ArtifactPreviewCard\.tsx$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'boardPreview');
      const isCanonicalDropPreviewContract = /presentation[\\/]interaction[\\/]ReleasePreview\.tsx$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'dropPreview');
      const isCanonicalMarkdownReviewContract = /presentation[\\/]content[\\/]Markdown\.tsx$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'markdownReview');
      const isCanonicalChangedFilesReviewContract = /presentation[\\/]content[\\/]ChangedFilesReview\.ts$/u.test(filePath)
        && /^import type \{ ScmFileViewedSource \} from '@happier-dev\/plugin-sdk\/scm';$/mu.test(source);
      const isCanonicalConditionContract = /presentation[\\/]collection[\\/]conditionModel\.ts$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'conditionModel')
        || /presentation[\\/]collection[\\/]CollectionConditionEditor\.tsx$/u.test(filePath)
        && importsOnlyNeutralPresentationContract(source, 'conditionEditor');
      // The theme binding and page header consume the pure surface registry leaf, never the SDK UI barrel.
      const isCanonicalThemeContract = filePath === join(presentationRoot, 'themeSurface.ts')
        && importsOnlyNeutralPresentationContract(source, 'themeSurface');
      const isCanonicalThemeSurfaceLeafContract = filePath === join(presentationRoot, 'themeSurfaceBinding.ts')
        && importsOnlyNeutralPresentationContract(source, 'themeBinding')
        || filePath === join(presentationRoot, 'layout', 'PageHeader.tsx')
        && importsOnlyNeutralPresentationContract(source, 'pageHeader');
      const neutralLeaf = NEUTRAL_PRESENTATION_LEAVES[relative(presentationRoot, filePath)];
      return importedSpecifiers(source)
        .filter((specifier) => !allowedPresentationSpecifier(specifier))
        .filter((specifier) => !(neutralLeaf?.specifier === specifier
          && importsExactlyBindings(source, specifier, neutralLeaf.bindings)))
        .filter((specifier) => !(isCanonicalThemeContract && specifier === '@happier-dev/plugin-sdk/ui'))
        .filter((specifier) => !(isCanonicalThemeSurfaceLeafContract && specifier === '@happier-dev/plugin-sdk/ui/theme-surfaces'))
        .filter((specifier) => !(isTypeOnlyEnvironmentContract && specifier === '@happier-dev/plugin-sdk/ui'))
        .filter((specifier) => !(isCanonicalIconContract && specifier === '@happier-dev/plugin-sdk/ui/icon-tokens'))
        .filter((specifier) => !(isCanonicalRenderableImageContract && specifier === '@happier-dev/plugin-sdk/ui'))
        .filter((specifier) => !(isCanonicalLiveStreamReference && specifier === '@happier-dev/plugin-sdk/ui'))
        .filter((specifier) => !(isCanonicalInputFieldContract && specifier === '@happier-dev/plugin-sdk/actions/input-hints'))
        .filter((specifier) => !(isCanonicalInputPickerContract && specifier === '@happier-dev/plugin-sdk/actions/input-hints'))
        .filter((specifier) => !(isCanonicalBoardPreviewContract && specifier === '@happier-dev/plugin-sdk/ui'))
        .filter((specifier) => !(isCanonicalDropPreviewContract && specifier === '@happier-dev/plugin-sdk'))
        .filter((specifier) => !(isCanonicalMarkdownReviewContract && specifier === '@happier-dev/plugin-sdk/reviews'))
        // The review's Viewed slot names the SDK's Viewed source type only; the host owns the source.
        .filter((specifier) => !(isCanonicalChangedFilesReviewContract && specifier === '@happier-dev/plugin-sdk/scm'))
        .filter((specifier) => !(isCanonicalConditionContract && (specifier === '@happier-dev/plugin-sdk/ui' || specifier === '@happier-dev/plugin-sdk')))
        .map((specifier) => `${relative(sourceRoot, filePath)} → ${specifier}`);
    });

    expect(offenders).toEqual([]);

    // A reference may name the SDK contract, but must never bring its client transport into
    // shared presentation. This leaf is a type-only re-export rather than another ref schema.
    const liveStreamReference = readFileSync(join(presentationRoot, 'media/liveStreamReference.ts'), 'utf8');
    const liveStreamSdkStatements = [...liveStreamReference.matchAll(/(?:import|export)(\s+type)?\s[^'"]*?from\s*['"](@happier-dev\/plugin-sdk\/ui)['"]/gu)];
    expect(liveStreamSdkStatements.length).toBeGreaterThan(0);
    expect(liveStreamSdkStatements.length).toBe(importedSpecifiers(liveStreamReference).length);
    for (const [, typeOnly] of liveStreamSdkStatements) {
      expect(typeOnly ? 'type-only' : 'runtime SDK dependency').toBe('type-only');
    }

    // The environment seam may name the SDK's theme contract, but only as a
    // type: importing a value would drag host transport into core's dependency
    // graph.
    const environmentSources = collectSourceFiles(join(sourceRoot, 'environment'));
    expect(environmentSources.length).toBeGreaterThan(0);
    for (const filePath of environmentSources) {
      const source = readFileSync(filePath, 'utf8');
      const sdkImports = [...source.matchAll(/(?:import|export)(\s+type)?\s[^'"]*?from\s*['"](@happier-dev\/[^'"]+)['"]/gu)];
      for (const [, typeOnly, specifier] of sdkImports) {
        expect(
          typeOnly ? 'type-only' : `value import of ${specifier}`,
        ).toBe('type-only');
      }
    }
  });

  it('admits only the neutral input path values and erased field type, not an SDK service or transport', () => {
    const source = "import { readInputPath, writeInputPath, type InputFieldHint } from '@happier-dev/plugin-sdk/actions/input-hints';";
    const picker = "import { actionInputOptionValueKey, readActionInputOptionValue } from '@happier-dev/plugin-sdk/actions/input-hints';";
    expect(importsOnlyNeutralPresentationContract(source)).toBe(true);
    expect(importsOnlyNeutralPresentationContract(picker, 'picker')).toBe(true);
    expect(importsOnlyNeutralPresentationContract(source.replace('type InputFieldHint', 'InputFieldHint'))).toBe(false);
    for (const [neutralSource, contract] of [[source, 'field'], [picker, 'picker']] as const) {
      expect(importsOnlyNeutralPresentationContract(neutralSource.replace(' }', ', createActionsService }'), contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(neutralSource.replace('import {', 'import actions, {'), contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(neutralSource + "\nimport * as actions from '@happier-dev/plugin-sdk/actions/input-hints';", contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(neutralSource + "\nexport { createActionsService } from '@happier-dev/plugin-sdk/actions/input-hints';", contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(neutralSource + "\nimport('@happier-dev/plugin-sdk/actions/input-hints');", contract)).toBe(false);
    }
  });

  it('admits only the erased canonical Board preview type, not UI transport or other SDK bindings', () => {
    const source = "import type { WorkBoardPreviewLayoutV1 } from '@happier-dev/plugin-sdk/ui';";
    expect(importsOnlyNeutralPresentationContract(source, 'boardPreview')).toBe(true);
    expect(importsOnlyNeutralPresentationContract(source.replace('import type', 'import'), 'boardPreview')).toBe(false);
    expect(importsOnlyNeutralPresentationContract(source.replace(' }', ', PluginUiHostApi }'), 'boardPreview')).toBe(false);
    expect(importsOnlyNeutralPresentationContract(source.replace('import type {', 'import type ui, {'), 'boardPreview')).toBe(false);
    for (const extra of [
      "import * as ui from '@happier-dev/plugin-sdk/ui';",
      "export type { WorkBoardPreviewLayoutV1 } from '@happier-dev/plugin-sdk/ui';",
      "import('@happier-dev/plugin-sdk/ui');",
      "require('@happier-dev/plugin-sdk/ui');",
    ]) {
      expect(importsOnlyNeutralPresentationContract(`${source}\n${extra}`, 'boardPreview')).toBe(false);
    }
  });

  it('admits only the erased condition registry/model types, never SDK runtime or transport', () => {
    const json = "\nimport type { JsonValue } from '@happier-dev/plugin-sdk';";
    const model = "import type { EntityFilterEvaluatorV1, EntityFilterFieldKindV1, EntityFilterRegistryV1, EntityFilterConditionOperatorV1 } from '@happier-dev/plugin-sdk/ui';" + json;
    const editor = "import type { EntityFilterConditionOperatorV1 } from '@happier-dev/plugin-sdk/ui';" + json;
    for (const [source, contract] of [[model, 'conditionModel'], [editor, 'conditionEditor']] as const) {
      expect(importsOnlyNeutralPresentationContract(source, contract)).toBe(true);
      expect(importsOnlyNeutralPresentationContract(source.replace('import type', 'import'), contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(source.replace(' }', ', PluginUiHostApi }'), contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(source + "\nimport('@happier-dev/plugin-sdk/ui');", contract)).toBe(false);
      expect(importsOnlyNeutralPresentationContract(source + "\nimport('@happier-dev/plugin-sdk');", contract)).toBe(false);
    }
  });

  it('admits only the erased canonical drop preview type, never a runtime or transport dependency', () => {
    const source = "import type { EntityDropPreviewV1 } from '@happier-dev/plugin-sdk';";
    expect(importsOnlyNeutralPresentationContract(source, 'dropPreview')).toBe(true);
    expect(importsOnlyNeutralPresentationContract(source.replace('import type', 'import'), 'dropPreview')).toBe(false);
    expect(importsOnlyNeutralPresentationContract(source.replace(' }', ', PluginDropTargetRuntime }'), 'dropPreview')).toBe(false);
    for (const extra of [
      "import * as sdk from '@happier-dev/plugin-sdk';",
      "export type { EntityDropPreviewV1 } from '@happier-dev/plugin-sdk';",
      "import('@happier-dev/plugin-sdk');",
      "require('@happier-dev/plugin-sdk');",
    ]) expect(importsOnlyNeutralPresentationContract(`${source}\n${extra}`, 'dropPreview')).toBe(false);
  });

  it('admits only the erased canonical Markdown review type, never runtime or other SDK bindings', () => {
    const source = "import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';";
    expect(importsOnlyNeutralPresentationContract(source, 'markdownReview')).toBe(true);
    expect(importsOnlyNeutralPresentationContract(source.replace('import type', 'import'), 'markdownReview')).toBe(false);
    expect(importsOnlyNeutralPresentationContract(source.replace(' }', ', ReviewComment }'), 'markdownReview')).toBe(false);
    expect(importsOnlyNeutralPresentationContract(source.replace('import type {', 'import type reviews, {'), 'markdownReview')).toBe(false);
    for (const extra of [
      "import * as reviews from '@happier-dev/plugin-sdk/reviews';",
      "export type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';",
      "import('@happier-dev/plugin-sdk/reviews');",
      "require('@happier-dev/plugin-sdk/reviews');",
    ]) expect(importsOnlyNeutralPresentationContract(`${source}\n${extra}`, 'markdownReview')).toBe(false);
  });

  it('describes the published contents selected by the declared files inventory', () => {
    // The README used to promise "only compiled `dist` output, `package.json`,
    // and this README" while `files` also shipped three API-governance
    // artifacts. Release publication reads `files`, so that inventory is the
    // only authority the prose can be checked against.
    const packageRoot = join(new URL('.', import.meta.url).pathname, '..');
    const files = (JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      files?: readonly string[];
    }).files ?? [];
    expect(files.length).toBeGreaterThan(0);
    const readme = readFileSync(join(packageRoot, 'README.md'), 'utf8');
    const sectionStart = readme.indexOf('## Published package contents');
    expect(sectionStart, 'README.md has no "## Published package contents" section').toBeGreaterThanOrEqual(0);
    const section = readme.slice(sectionStart);

    const documented = new Set(
      [...section.matchAll(/^\| `([^`]+)` \|/gmu)].map((match) => match[1]!.replace(/\/\*\*$/u, '')),
    );
    expect([...documented].sort()).toEqual([...files].sort());
  });

  it('carries the Protocol it imports, so a public author can resolve it', () => {
    const packageRoot = join(new URL('.', import.meta.url).pathname, '..');
    const packageJson = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      description?: string;
      bundledDependencies?: readonly string[];
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      exports?: Record<string, unknown>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, unknown>;
      private?: boolean;
      scripts?: Record<string, string>;
      happier?: {
        publicSdkRelease?: { posture?: string };
        internalRuntimePackage?: unknown;
      };
    };

    expect(packageJson.description).toMatch(/author|plugin UI/i);
    expect(packageJson.dependencies).toHaveProperty('@happier-dev/plugin-sdk');
    // Protocol isn't published: both entries together put it inside the package, code and declarations.
    expect(packageJson.dependencies).toHaveProperty('@happier-dev/protocol');
    expect(packageJson.bundledDependencies).toContain('@happier-dev/protocol');
    expect(packageJson.exports).toHaveProperty('./data');
    expect(packageJson.exports).toHaveProperty('./presentation');
    expect(packageJson.exports).toHaveProperty('./environment');
    expect(packageJson.exports).toHaveProperty('./advanced');
    expect(packageJson.exports).toHaveProperty('./presentation/controlMetrics');
    expect(packageJson.exports).not.toHaveProperty('./compatibility');
    expect(existsSync(join(packageRoot, 'src/compatibility.ts'))).toBe(false);
    expect(readFileSync(join(packageRoot, 'src/index.public.ts'), 'utf8'))
      .not.toContain("./compatibility.js");
    expect(packageJson.devDependencies?.['react-native']).toMatch(/^\d+\.\d+\.\d+$/u);
    // The framework-neutral semantic fixture remains SDK-owned. Plugin UI
    // contributes only the RNW semantic mount adapter through this narrow
    // public entry; it must not reopen a raw renderer-tree contract.
    expect(packageJson.exports).toHaveProperty('./testing', {
      'happier-source': './src/testing/index.ts',
      types: './dist/testing/index.d.ts',
      default: './dist/testing/index.js',
    });
    expect(packageJson.peerDependencies).not.toHaveProperty('react-test-renderer');
    expect(packageJson.peerDependenciesMeta).not.toHaveProperty('react-test-renderer');

    // Publication metadata changes atomically with EU-3/EU-4; source authoring is proven here.
    expect(packageJson.private).toBe(true);
    expect(packageJson.happier?.publicSdkRelease?.posture).toBe('developer_preview');
    expect(packageJson.happier?.internalRuntimePackage).toBeUndefined();
    expect(packageJson.scripts?.['test:external-authoring']).toBe(
      'node --test ./scripts/validateExternalAuthoringFixture.test.mjs',
    );
    const currentSourceAuthoringScript = packageJson.scripts?.['test:external-authoring:current-source'] ?? '';
    expect(currentSourceAuthoringScript).toContain(
      'node ./scripts/validateExternalAuthoringFixture.mjs',
    );
    expect(currentSourceAuthoringScript).toMatch(/--mode(?:=|\s+)current-source(?:\s|$)/u);
    expect(packageJson.scripts?.['test:external-authoring:tarballs']).toBe(
      'node ./scripts/validateExternalAuthoringFixture.mjs',
    );
    // A direct `yarn pack` builds current source and verifies its public
    // declaration report; actual publication approval stays at release dispatch.
    const prepack = packageJson.scripts?.prepack ?? '';
    const prepareCandidate = packageJson.scripts?.['prepare:api-governance'] ?? '';
    const declarationCheck = packageJson.scripts?.['check:api-declarations'] ?? '';
    expect(declarationCheck).toContain('check:api-governance');
    expect(prepack).toContain('check:api-governance:prepared');
    expect(prepareCandidate).toContain('build');
    expect(prepack.indexOf('prepare:api-governance')).toBeLessThan(prepack.indexOf('check:api-governance:prepared'));
    expect(packageJson.scripts?.pretypecheck).toBeUndefined();
    expect(packageJson.scripts?.prebuild).toBeUndefined();
    // Current-source preparation and emitted-declaration preparation are exercised
    // by scripts/workspaces/runTypeScriptCli.test.mjs at the compiler owner.
    expect(packageJson.scripts?.test).toBe('../../apps/stack/bin/hstack-exec --script=test:local');
    expect(packageJson.scripts?.['test:local']).toContain('test:external-authoring');
  });

  it('keeps declared barrels thin and framework-free scale and geometry exports at their canonical leaves', () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    const packageJson = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, Readonly<{ 'happier-source': string; types: string; default: string }>>;
    };

    // Consumers read these without loading React/Native or anything else.
    const importFreeLeaves: Readonly<Record<string, string>> = {
      // The website's intro draws the Loading mark's pass on the small loader's rhythm.
      './presentation/spinnerStyles': 'feedback/spinnerStyles',
      // The App and the design lab share these metrics.
      './presentation/typeScale': 'text/typeScale',
      './presentation/viewportClass': 'layout/viewportClass',
      './presentation/webFocusableElements': 'interaction/webFocusableElements',
    };
    for (const specifier of Object.keys(packageJson.exports)) {
      if (specifier === './ansi') {
        expect(packageJson.exports[specifier]).toEqual({
          'happier-source': './src/ansi.ts',
          types: './dist/ansi.d.ts',
          default: './dist/ansi.js',
        });
        continue;
      }
      if (specifier === './presentation/codeEditor') {
        expect(packageJson.exports[specifier]).toEqual({
          'happier-source': './src/presentation/content/CodeEditor.ts',
          types: './dist/presentation/content/CodeEditor.d.ts',
          default: './dist/presentation/content/CodeEditor.js',
        });
        const source = readFileSync(join(packageRoot, packageJson.exports[specifier]['happier-source']), 'utf8');
        const syntax = ts.createSourceFile('CodeEditor.ts', source, ts.ScriptTarget.Latest, true);
        const typeImports = syntax.statements.filter((statement): statement is ts.ImportDeclaration =>
          ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly === true);
        expect(typeImports.map(statement => statement.moduleSpecifier.getText(syntax).slice(1, -1)))
          .toEqual(importedSpecifiers(source));
        continue;
      }
      if (specifier === './presentation/formatBytes') {
        expect(packageJson.exports[specifier]).toEqual({
          'happier-source': './src/presentation/data/formatBytes.ts',
          types: './dist/presentation/data/formatBytes.d.ts',
          default: './dist/presentation/data/formatBytes.js',
        });
        const source = readFileSync(join(packageRoot, packageJson.exports[specifier]['happier-source']), 'utf8');
        // Its one import is the shared number formatter, which itself needs nothing.
        expect(importedSpecifiers(source)).toEqual(['./numberFormatter.js']);
        expect(importedSpecifiers(readFileSync(join(packageRoot, 'src/presentation/data/numberFormatter.ts'), 'utf8'))).toEqual([]);
        continue;
      }
      const importFreeLeaf = importFreeLeaves[specifier];
      if (importFreeLeaf) {
        expect(packageJson.exports[specifier]).toEqual({
          'happier-source': `./src/presentation/${importFreeLeaf}.ts`,
          types: `./dist/presentation/${importFreeLeaf}.d.ts`,
          default: `./dist/presentation/${importFreeLeaf}.js`,
        });
        const source = readFileSync(join(packageRoot, packageJson.exports[specifier]['happier-source']), 'utf8');
        expect(importedSpecifiers(source)).toEqual([]);
        continue;
      }
      if (specifier === './presentation/controlMetrics') {
        // Hosted frames (plugin pages, Design) draw Happier's controls from these geometries without React/Native.
        expect(packageJson.exports[specifier]).toEqual({
          'happier-source': './src/presentation/controlMetrics.ts',
          types: './dist/presentation/controlMetrics.d.ts',
          default: './dist/presentation/controlMetrics.js',
        });
        const leaves = ['form/switchMetrics.ts', 'form/segmentedMetrics.ts', 'interaction/buttonMetrics.ts', 'form/fieldBoxMetrics.ts', 'form/sliderMetrics.ts', 'interaction/focusRingMetrics.ts'];
        const runtimeImports = (path: string) => {
          const syntax = ts.createSourceFile(path, readFileSync(join(packageRoot, path), 'utf8'), ts.ScriptTarget.Latest, true);
          return syntax.statements
            .filter((statement): statement is ts.ImportDeclaration => ts.isImportDeclaration(statement)
              && !statement.importClause?.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier))
            .map(statement => (statement.moduleSpecifier as ts.StringLiteral).text);
        };
        const reexports = ts.createSourceFile('controlMetrics.ts', readFileSync(join(packageRoot, 'src/presentation/controlMetrics.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
          .statements.flatMap(statement => ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
            ? [statement.moduleSpecifier.text] : []);
        expect(reexports.sort()).toEqual(leaves.map(leaf => `./${leaf.replace(/\.ts$/u, '.js')}`).sort());
        expect(runtimeImports('src/presentation/controlMetrics.ts')).toEqual([]);
        // Each leaf reads only the radius scale and page metrics, which are themselves framework-free.
        for (const leaf of leaves) {
          expect(runtimeImports(`src/presentation/${leaf}`).every(specifier =>
            specifier === '../../environment/radius.js' || specifier === '../layout/pageMetrics.js')).toBe(true);
        }
        continue;
      }
      if (specifier === './presentation/pageMetrics') {
        expect(packageJson.exports[specifier]).toEqual({
          'happier-source': './src/presentation/layout/pageMetrics.ts',
          types: './dist/presentation/layout/pageMetrics.d.ts',
          default: './dist/presentation/layout/pageMetrics.js',
        });
        const source = readFileSync(join(packageRoot, packageJson.exports[specifier]['happier-source']), 'utf8');
        const syntax = ts.createSourceFile('pageMetrics.ts', source, ts.ScriptTarget.Latest, true);
        const runtimeImports = syntax.statements
          .filter((statement): statement is ts.ImportDeclaration => ts.isImportDeclaration(statement)
            && !statement.importClause?.isTypeOnly && ts.isStringLiteral(statement.moduleSpecifier))
          .map(statement => (statement.moduleSpecifier as ts.StringLiteral).text);
        expect(runtimeImports).toEqual(['../../environment/radius.js']);
        expect(importedSpecifiers(readFileSync(join(packageRoot, 'src/environment/radius.ts'), 'utf8'))).toEqual([]);
        continue;
      }
      const directory = specifier === '.' ? '' : specifier.slice(2);
      const entrypoint = join(packageRoot, 'src', directory, 'index.ts');
      const sourceSpec = join(packageRoot, 'src', directory, 'index.public.ts');
      expect(existsSync(sourceSpec), `${specifier} has no author-owned source spec`).toBe(true);
      const syntax = ts.createSourceFile(entrypoint, readFileSync(entrypoint, 'utf8'), ts.ScriptTarget.Latest, true);
      const exports = syntax.statements.map(statement => ts.isExportDeclaration(statement)
        && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        ? { from: statement.moduleSpecifier.text, names: statement.exportClause && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.map(element => element.name.text) : '*', typeOnly: statement.isTypeOnly }
        : null);
      expect(exports).toEqual([
        // The App's own tables and its Session tree share Collection's renderer outside the author barrel.
        ...(specifier === '.' ? [{ from: './components/Collection.js', names: ['CollectionCellText', 'HostCollection', 'HostCollectionProps'], typeOnly: false },
          { from: './presentation/collection/collectionModel.js', names: ['resolveHappierCollectionTreeShown'], typeOnly: false }] : []),
        // This host leaf must evaluate before the public presentation graph's import cycle.
        ...(specifier === './presentation' ? [
          { from: './layout/widgetGroupLayout.js', names: ['orderWidgetGroupCellsForStack'], typeOnly: false },
          { from: './work/workflowMapPresentation.js', names: ['resolveHappierWorkflowMapNodePresentation'], typeOnly: false },
          { from: './themeSurfaceBinding.js', names: ['HappierThemeSurfaceScope', 'useHappierThemeSurfaceOverridesEnabled', 'useThemeSurfaceBinder', 'useThemeSurfaceBinding', 'useThemeSurfaceInspectionBinding', 'resolveThemeSurfaceState', 'resolveThemeSurfaceAddress', 'ThemeSurfaceStateFacts'], typeOnly: false },
          { from: './themeSurface.js', names: ['resolveHappierThemeSurfaceStyle'], typeOnly: false },
          { from: './themeSurfaceInspection.js', names: ['beginThemeSurfaceInspection', 'createThemeSurfaceInspectionBinding'], typeOnly: false },
          { from: './interaction/webFocusableElements.js', names: ['findFirstWebFocusableElement'], typeOnly: false },
          { from: './interaction/textEntryTarget.js', names: ['deferEscapeToHappierTextField', 'isHappierTextEntryTarget', 'readHappierTextEntryKind'], typeOnly: false },
          { from: '../components/collectionShortcut.js', names: ['SEARCH_FOCUS_KEY', 'useCollectionShortcut'], typeOnly: false },
          { from: './form/fieldReadOnly.js', names: ['HAPPIER_READ_ONLY_WEB_CURSOR_STYLE', 'useHappierFieldReadOnly'], typeOnly: false },
          { from: './interaction/approvalFactsReveal.js', names: ['resolveHappierFactsRevealOffset', 'useHappierApprovalFactsReveal'], typeOnly: false },
          { from: './layout/nodeOutlet.js', names: ['createHappierNodeOutlet', 'HappierNodeOutletView', 'HappierNodeOutlet'], typeOnly: false },
          { from: './text/hostFontScale.js', names: ['resolveHappierIconBesideLabelPx', 'resolveHappierRowTextGrowth', 'useHappierHostFontScale'], typeOnly: false },
          { from: './collection/treeConnector.js', names: ['resolveHappierTreeConnector'], typeOnly: false },
        ] : []),
        { from: './index.public.js', names: '*', typeOnly: false },
        ...(specifier === './presentation' ? [
          { from: './usage/charts/UsageDayHorizon.js', names: ['UsageDayHorizon', 'UsageLaterHorizon', 'usageDayHorizonCapacity', 'usageLaterHorizonCapacity', 'UsageDayHorizonRow', 'UsageDayHours'], typeOnly: false },
          { from: './usage/charts/UsageWorkFlow.js', names: ['UsageWorkFlow', 'UsageWorkFlowLabels'], typeOnly: false },
          { from: './usage/charts/usageWorkFlowLayout.js', names: ['UsageWorkFlowCell', 'UsageWorkFlowEntry', 'UsageWorkFlowModel'], typeOnly: true },
          { from: './usage/charts/UsageSessionToMerge.js', names: ['UsageSessionToMerge', 'UsageSessionToMergeLabels', 'UsageSessionToMergeModel'], typeOnly: false },
          { from: './capabilities/StoreListingCard.js', names: ['HappierStoreListingCard', 'HappierStoreListingCardProps'], typeOnly: false },
          { from: '../components/WorkflowWaitCard.js', names: ['WorkflowWaitCard', 'WorkflowWaitSummary', 'projectWorkflowWaitV1', 'WorkflowWaitCardProps', 'WorkflowWaitSummaryProps', 'WorkflowWaitPresentation'], typeOnly: false },
          { from: './status/ComposerStatusBadge.js', names: ['HAPPIER_COMPOSER_STATUS_DISMISSIBLE_MIN_WIDTH'], typeOnly: false },
          { from: './data/StackedSeriesChart.js', names: ['HAPPIER_SERIES_ANNOTATION_GAP_PX', 'HappierSeriesTrailingReadingContext'], typeOnly: false },
          { from: './data/dataModel.js', names: ['resolveHappierSeriesGeometry', 'buildHappierSeriesPath', 'createHappierPeriodReading', 'createHappierSeriesCategoryPoint'], typeOnly: false },
          { from: './data/gridGeometry.js', names: ['resolveHappierDataGridContentHeightPx', 'resolveHappierDataGridGeometry', 'HappierDataGridGeometry'], typeOnly: false },
          { from: './data/ValuesToggle.js', names: ['HappierDataValuesMenuContext', 'HappierDataValuesToggle', 'HappierDataValuesMenuEntry'], typeOnly: false },
          { from: './layout/PageHeader.js', names: ['HappierPageHeaderInlineTitleContext'], typeOnly: false },
          { from: './layout/PageSection.js', names: ['HappierPageSectionDefaultSurfaceContext'], typeOnly: false },
          { from: './form/FieldBox.js', names: ['HappierFieldBoxHeightScope', 'useHappierFieldBoxScopeHeight'], typeOnly: false },
          { from: './form/RadioChoiceList.js', names: ['HappierChoiceRowBody'], typeOnly: false },
          { from: './form/SelectionTiles.js', names: ['HappierSelectionTileMarkSizeContext'], typeOnly: false },
          { from: './interaction/textActionEdge.js', names: ['HappierTextActionEdgeContext'], typeOnly: false },
          { from: './media/gestureMapping.js', names: ['fillViewTransform'], typeOnly: false },
          { from: './layout/PageCountLine.js', names: ['formatHappierPageCount', 'HappierPageCountLine', 'HappierPageCountLineTextRender', 'HappierPageCountPart', 'HappierPageCountTone'], typeOnly: false },
          { from: './collection/CollectionList.js', names: ['HappierListRowFollowedContext', 'HappierListRowPrecedesSelectedContext', 'HappierListRowRule', 'resolveHappierCollectionRowTextStartPx', 'resolveHappierListRowRuleShown'], typeOnly: false },
          { from: './collection/columnScrollHead.js', names: ['HAPPIER_COLUMN_HEAD_LIST_HEADER_STYLE', 'HappierColumnLeadContext', 'HappierColumnScrollHeadContext', 'renderHappierColumnHeadListHeader', 'useHappierColumnOfferClaims', 'useHappierColumnScrollHead', 'HappierColumnOffer', 'HappierColumnScrollHeadParts'], typeOnly: false },
          { from: './collection/searchDisclosure.js', names: ['CollectionFoldedSearchContext', 'useHappierSearchDisclosure', 'HappierSearchDisclosure'], typeOnly: false },
          { from: './state/InfoState.js', names: ['HappierSurfaceStateFit'], typeOnly: false },
          { from: './interaction/pressFeedback.js', names: ['happierDiscretePressStyle'], typeOnly: false },
          { from: './interaction/pressFeedback.js', names: ['HAPPIER_PAINT_FADE_DURATION_CSS', 'happierHoverPaintTransitionStyle'], typeOnly: false },
          { from: './interaction/iconButtonChrome.js', names: ['resolveHappierIconButtonFrame'], typeOnly: false },
          { from: './navigation/Tabs.js', names: ['resolveHappierTabPanelAccessibility'], typeOnly: false },
          { from: './navigation/tabSelection.js', names: ['useHappierTabSelection'], typeOnly: false },
          { from: './layout/Surface.js', names: ['HappierMaterialPlaneTransfer', 'useContainingHappierMaterialPlane'], typeOnly: false },
          { from: './collection/semantics.js', names: ['resolveHappierRovingTabStop'], typeOnly: false },
          { from: './navigation/barFit.js', names: ['resolveHappierBarEdgeMaskOptions'], typeOnly: false },
          { from: './layout/scrollEdgeMask.js', names: ['DEFAULT_SCROLL_EDGE_MASK_SIZE'], typeOnly: false },
          { from: './layout/pageBarFrame.js', names: ['HappierPageBarFrameProvider', 'useHappierPageBarFrame', 'HappierPageBarFrame'], typeOnly: false },
          { from: './content/CollapsibleBody.js', names: ['HappierCollapsibleBody', 'HappierCollapsibleBodyActionProps'], typeOnly: false },
          { from: './automations/AutomationsSection.js', names: ['HappierAutomationsSection', 'HappierAutomationsSectionBindings'], typeOnly: false },
          { from: './automations/AutomationSubjectPicker.js', names: ['HappierAutomationSubjectPicker', 'HappierAutomationSubjectPickerRow'], typeOnly: false },
          { from: './collection/MediaGrid.js', names: ['HAPPIER_MEDIA_GRID_METRICS', 'HappierMediaFolderTile', 'HappierMediaGridFootLine', 'HappierMediaGridHeading', 'HappierMediaGridRow', 'HappierMediaTile', 'HappierMediaTileSkeleton', 'buildHappierMediaGridLines', 'resolveHappierMediaGridGeometry', 'HappierMediaGridLine', 'HappierMediaGridSection'], typeOnly: false },
          { from: './data/CountedGroups.js', names: ['HappierCountedGroupRequestState'], typeOnly: true },
        ] : []),
      ]);
    }
  });

  it('publishes the canonical ANSI tokenizer without a framework dependency', async () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, { 'happier-source': string }>;
    };
    const entry = join(packageRoot, manifest.exports['./ansi']['happier-source']);
    const program = ts.createProgram([entry], {
      noLib: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    });
    // Follow the complete closure, allowing barrel extraction without admitting
    // React, Native, Node or another external dependency to this pure entry.
    expect(program.getSourceFiles().filter(file => relative(packageRoot, file.fileName).split(/[\\/]/u)[0] !== 'src')
      .map(file => file.fileName)).toEqual([]);
    const ansi = await import('@happier-dev/plugin-ui/ansi');
    const canonical = await import('./presentation/content/ansiTokens.js');
    expect(ansi.tokenizeAnsiText).toBe(canonical.tokenizeAnsiText);
    expect(ansi.tokenizeAnsiText('\u001b[31mred\u001b[0m').plainText).toBe('red');
  });

  it('derives renderable-image diagnostics from the browser-safe UI contract', () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    for (const relativePath of [
      'src/presentation/content/renderableImage.ts',
      'src/hostApi/resourceStore.ts',
    ]) {
      const source = readFileSync(join(packageRoot, relativePath), 'utf8');
      expect(source, relativePath).not.toMatch(
        /import type \{[^}]*PluginDiagnosticData[^}]*\} from '@happier-dev\/plugin-sdk';/u,
      );
      expect(source, relativePath).toMatch(
        /import type \{[^}]*PluginUiHostApi[^}]*\} from '@happier-dev\/plugin-sdk\/ui';/u,
      );
    }
  });

  it('exports environment facts only from their dedicated public entry', () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    const presentationEntry = readFileSync(join(packageRoot, 'src/presentation/index.public.ts'), 'utf8');

    expect(presentationEntry).not.toContain("from '../environment/index.js'");
  });

  it('does not declare a second PluginUiHostApi or export the host factory', () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    const sdkSourceRoot = resolve(packageRoot, '../plugin-sdk/src');
    const frameworkSources = collectSourceFiles(join(packageRoot, 'src'));
    const sdkSources = collectSourceFiles(sdkSourceRoot);
    // A staged package build can leave a declaration mirror beside the source
    // while this source-level boundary test runs. It is output from the one
    // authoring declaration, not a second owner of the public type.
    const declarations = [...sdkSources, ...frameworkSources].filter((filePath) =>
      !filePath.endsWith('.d.ts')
      && /\b(?:interface|type)\s+PluginUiHostApi\b/u.test(readFileSync(filePath, 'utf8')),
    );
    const authorBarrels = [
      join(packageRoot, 'src/index.public.ts'),
      join(packageRoot, 'src/hostApi/index.public.ts'),
    ].map((filePath) => readFileSync(filePath, 'utf8')).join('\n');

    expect(declarations.map((filePath) => relative(resolve(packageRoot, '..'), filePath))).toEqual([
      'plugin-sdk/src/ui/hostApi.ts',
    ]);
    expect(authorBarrels).not.toContain('createPluginSurfaceHostApi');
    expect(authorBarrels).not.toContain('createPluginUiHostApiFacade');
  });

  it('keeps Resource lifetime injection behind the bundled-entry boundary', () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    const hostApiBarrel = readFileSync(join(packageRoot, 'src/hostApi/index.public.ts'), 'utf8');
    const hostApiContext = readFileSync(join(packageRoot, 'src/hostApi/context.ts'), 'utf8');
    const componentsBarrel = readFileSync(join(packageRoot, 'src/components/index.public.ts'), 'utf8');
    const providerSource = readFileSync(join(packageRoot, 'src/components/PluginUiProvider.tsx'), 'utf8');
    const publicProviderProps = providerSource.match(/export type PluginUiProviderProps = Readonly<\{[\s\S]*?\}>;/u)?.[0] ?? '';
    const publicHostApiProviderProps = hostApiContext.match(/export type PluginHostApiProviderProps = Readonly<\{[\s\S]*?\}>;/u)?.[0] ?? '';

    expect(hostApiBarrel).not.toContain('PluginUiResourceStoreScope');
    expect(componentsBarrel).not.toContain('PluginUiProviderInternal');
    expect(componentsBarrel).not.toContain('PluginUiProviderInternalProps');
    expect(existsSync(join(packageRoot, 'src/privateResourceStoreScope.ts'))).toBe(false);
    expect(hostApiContext).not.toContain('resourceScope');
    expect(providerSource).not.toContain('resourceScope');
    expect(hostApiContext).not.toContain('happier.pluginUi.privateResourceStoreScope.v1');
    expect(publicProviderProps).not.toContain('resourceScope');
    expect(publicProviderProps).not.toContain('dataClient');
    expect(publicProviderProps).not.toContain('ephemeralSharedScope');
    expect(publicHostApiProviderProps).not.toContain('resourceScope');
    expect(publicHostApiProviderProps).not.toContain('ephemeralSharedScope');
  });

  it('host-provides the portable SDK and schema identities while excluding private runtime packages', () => {
    // The compiler/evaluator identity test lives at the app runtime boundary:
    // components/plugins/reactNative/commonJsEvaluator.test.ts. Hosted-web
    // artifacts retain their independent bundling contract.
    for (const specifier of [
      '@happier-dev/plugin-ui',
      '@happier-dev/plugin-ui/components',
      '@happier-dev/plugin-ui/hostApi',
      '@happier-dev/plugin-ui/data',
      '@happier-dev/plugin-ui/environment',
      '@happier-dev/plugin-ui/advanced',
      '@happier-dev/plugin-sdk/protocol',
      // The host shares the RN-loadable Protocol graph across artifact realms.
      '@happier-dev/protocol',
      'zod', 'zod/mini', 'zod/v4/core', 'zod/v4/locales/en.js',
    ]) {
      expect(isPluginUiHostRuntimeExternalSpecifierV1(specifier)).toBe(true);
    }
    expect(PLUGIN_UI_HOST_RUNTIME_EXTERNAL_SPECIFIERS).not.toContain('@happier-dev/protocol');
    for (const forbidden of ['@happier-dev/plugin-ui/presentation', '@happier-dev/plugin-ui/presentation/typeScale', 'ajv', 'semver']) {
      expect(isPluginUiHostRuntimeExternalSpecifierV1(forbidden)).toBe(false);
    }
  });

  it('keeps the external NodeNext, browser, and native fixtures on public package imports', async () => {
    const packageRoot = resolve(new URL('.', import.meta.url).pathname, '..');
    const fixtureRoot = join(packageRoot, 'fixtures/external-authoring');
    const fixtureSources = collectSourceFiles(join(fixtureRoot, 'src'));
    const imports = fixtureSources.flatMap((filePath) =>
      importedSpecifiers(readFileSync(filePath, 'utf8')),
    );
    // Read the JavaScript inventory owner through its real Node ESM boundary.
    const sdkInventoryOwner: {
      readCurrentApiSurfaceInventory(options: { packageRoot: string }): Promise<{
        entrypoints: readonly { specifier: string; visibility: 'author' | 'host' }[];
      }>;
    } = await import(new URL('../../plugin-sdk/scripts/apiSurfaceCli.mjs', import.meta.url).href);
    const sdkInventory = await sdkInventoryOwner.readCurrentApiSurfaceInventory({
      packageRoot: join(packageRoot, '../plugin-sdk'),
    });
    const uiManifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    const publicPackageImports = new Set([
      ...sdkInventory.entrypoints.filter(entry => entry.visibility === 'author')
        .map(entry => entry.specifier === '.' ? '@happier-dev/plugin-sdk' : `@happier-dev/plugin-sdk${entry.specifier.slice(1)}`),
      ...Object.keys(uiManifest.exports)
        .map(specifier => specifier === '.' ? '@happier-dev/plugin-ui' : `@happier-dev/plugin-ui${specifier.slice(1)}`),
    ]);

    expect(fixtureSources.length).toBeGreaterThan(0);
    expect(imports).toEqual(expect.arrayContaining([
      '@happier-dev/plugin-ui',
      '@happier-dev/plugin-sdk/browser',
      '@happier-dev/plugin-sdk/ui',
    ]));
    expect(imports.filter((specifier) => !(
      specifier.startsWith('./')
      || specifier === 'react'
      || specifier === 'react-dom/client'
      || specifier === 'node:assert/strict'
      || publicPackageImports.has(specifier)
    ))).toEqual([]);
    expect(imports).not.toContain('@happier-dev/plugin-ui/testing');
    expect(imports).not.toContain('@happier-dev/plugin-ui/compatibility');
    expect(imports).not.toContain('jsdom');
    for (const config of [
      'tsconfig.nodenext.json',
      'tsconfig.vite.json',
      'tsconfig.voice-native.json',
      'tsconfig.managed-services-native.json',
      'tsconfig.runtime.json',
      'vite.browser.config.ts',
    ]) {
      expect(readFileSync(join(fixtureRoot, config), 'utf8')).not.toContain('paths');
    }
    const voiceNativeConfig = JSON.parse(
      readFileSync(join(fixtureRoot, 'tsconfig.voice-native.json'), 'utf8'),
    ) as { compilerOptions?: { customConditions?: string[]; lib?: string[]; skipLibCheck?: boolean; types?: string[] } };
    expect(voiceNativeConfig.compilerOptions?.customConditions).toContain('react-native');
    expect(voiceNativeConfig.compilerOptions?.lib).toEqual(['ES2022']);
    expect(voiceNativeConfig.compilerOptions?.skipLibCheck).toBe(false);
    expect(voiceNativeConfig.compilerOptions?.types).toEqual(['react-native']);
    const baseConfig = JSON.parse(
      readFileSync(join(fixtureRoot, 'tsconfig.base.json'), 'utf8'),
    ) as { compilerOptions?: { skipLibCheck?: boolean; types?: string[] }; exclude?: string[] };
    expect(baseConfig.compilerOptions?.skipLibCheck).toBe(false);
    expect(baseConfig.compilerOptions?.types).toEqual([]);
    expect(baseConfig.exclude).toBeUndefined();
  });

});
