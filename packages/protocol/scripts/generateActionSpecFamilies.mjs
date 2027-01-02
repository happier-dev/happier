// Generates src/actions/actionSpecFamilies.generated.ts from the Action catalog in src/actions/actionSpecs.ts.
//
// The catalog aggregates ~170 family arrays behind lazy spreads. A lookup by id must not evaluate every
// family: under Metro's inline requires each family module is evaluated only when it is first read, and
// building the whole declaration index before Home evaluated ~270 modules (P03-BOOT-CUT). This file is the
// catalog's own routing table: the families in catalog order, as unevaluated readers, and the ids each
// family declares. It is derived from the catalog and checked by actionSpecFamilies.test.ts.
//
// usage: node scripts/generateActionSpecFamilies.mjs [--check]
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import ts from 'typescript';
import { writeFileIfChanged } from './writeFileIfChanged.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_PATH = resolve(PACKAGE_ROOT, 'src/actions/actionSpecs.ts');
const OUTPUT_PATH = resolve(PACKAGE_ROOT, 'src/actions/actionSpecFamilies.generated.ts');
const ASYNC_OUTPUT_PATH = resolve(PACKAGE_ROOT, 'src/actions/actionSpecFamiliesAsync.generated.ts');
const RPC_OUTPUT_PATH = resolve(PACKAGE_ROOT, 'src/actions/actionRpcRegistrations.generated.ts');
const READ_ONLY_OUTPUT_PATH = resolve(PACKAGE_ROOT, 'src/actions/actionReadOnlyProfileIds.generated.ts');
const ROOT_GROUP = 'ACTION_SPECS_WITHOUT_APPROVAL';

/** Families in catalog order (depth-first through the catalog's lazy groups) and the imports they read. */
export function readActionSpecCatalogFamilies(source = readFileSync(CATALOG_PATH, 'utf8')) {
  const file = ts.createSourceFile(CATALOG_PATH, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const initializers = new Map();
  const imports = new Map();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly
      && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)) {
      for (const element of statement.importClause.namedBindings.elements) {
        if (element.isTypeOnly) continue;
        imports.set(element.name.text, { specifier: statement.moduleSpecifier.text, imported: element.propertyName?.text ?? element.name.text });
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) initializers.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  const strip = (expression) => {
    let current = expression;
    while (ts.isParenthesizedExpression(current) || ts.isSatisfiesExpression(current) || ts.isAsExpression(current)) current = current.expression;
    return current;
  };
  const groupElements = (name) => {
    const initializer = initializers.get(name);
    if (!initializer || !ts.isCallExpression(initializer) || initializer.expression.getText(file) !== 'lazyActionSpecArray') return null;
    const create = initializer.arguments[0];
    if (!create || !ts.isArrowFunction(create)) return null;
    let body = strip(create.body);
    if (ts.isCallExpression(body) && body.expression.getText(file) === 'Object.freeze') body = strip(body.arguments[0]);
    if (ts.isCallExpression(body) && body.expression.getText(file) === 'defineActionSpecs') body = strip(body.arguments[0]);
    return ts.isArrayLiteralExpression(body) ? body.elements : null;
  };
  const families = [];
  const visit = (name) => {
    const elements = groupElements(name);
    if (!elements) throw new Error(`actionSpecs.ts: ${name} is not a lazyActionSpecArray group of spreads`);
    for (const element of elements) {
      if (!ts.isSpreadElement(element)) throw new Error(`actionSpecs.ts: ${name} holds a non-spread row: ${element.getText(file)}`);
      const family = strip(element.expression);
      if (ts.isIdentifier(family) && groupElements(family.text)) {
        visit(family.text);
        continue;
      }
      families.push(family);
    }
  };
  visit(ROOT_GROUP);
  const used = new Map();
  const reader = (family) => {
    // An identity projection only widens the row type; read the family itself.
    if (ts.isCallExpression(family) && ts.isPropertyAccessExpression(family.expression) && family.expression.name.text === 'map'
      && family.arguments.length === 1 && ts.isArrowFunction(family.arguments[0])) {
      const [parameter] = family.arguments[0].parameters;
      const body = family.arguments[0].body;
      if (parameter && ts.isIdentifier(parameter.name) && ts.isIdentifier(body) && body.text === parameter.name.text) {
        return reader(strip(family.expression.expression));
      }
    }
    const familyUsed = new Map();
    const collect = (node) => {
      if (ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const binding = imports.get(node.text);
        if (!binding) throw new Error(`actionSpecs.ts: family reads ${node.text}, which is not a value import`);
        used.set(node.text, binding);
        familyUsed.set(node.text, binding);
      }
      ts.forEachChild(node, collect);
    };
    collect(family);
    return { expr: family.getText(file), bindings: familyUsed };
  };
  const familyEntries = families.map(reader);
  return { readers: familyEntries.map((entry) => entry.expr), familyEntries, imports: used };
}

function renderAsyncLoader({ expr, bindings }, resolveSpecifier = (specifier) => specifier) {
  const bySpecifier = new Map();
  for (const [local, { specifier, imported }] of bindings) {
    if (!bySpecifier.has(specifier)) bySpecifier.set(specifier, []);
    bySpecifier.get(specifier).push({ local, imported });
  }
  const specifiers = [...bySpecifier.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (specifiers.length === 1 && specifiers[0][1].length === 1) {
    const [specifier, [{ local, imported }]] = specifiers[0];
    if (expr === local) {
      return `  () => import('${resolveSpecifier(specifier)}').then((m) => m.${imported}),`;
    }
  }
  const destructures = specifiers.map(([, items]) => (
    `{ ${items.sort((a, b) => a.local.localeCompare(b.local)).map(({ local, imported }) => (imported === local ? local : `${imported}: ${local}`)).join(', ')} }`
  ));
  if (specifiers.length === 1) {
    const [specifier] = specifiers[0];
    return `  async () => { const ${destructures[0]} = await import('${resolveSpecifier(specifier)}'); return ${expr}; },`;
  }
  const importsExpr = specifiers.map(([specifier]) => `import('${resolveSpecifier(specifier)}')`).join(', ');
  return `  async () => { const [${destructures.join(', ')}] = await Promise.all([${importsExpr}]); return ${expr}; },`;
}

function renderAsyncModule({ familyEntries }, idsByFamily, resolveSpecifier = (specifier) => specifier) {
  return [
    '// Generated by packages/protocol/scripts/generateActionSpecFamilies.mjs from actionSpecs.ts. Do not edit by hand.',
    '// Zero-static-import async family loaders so CLI bundlers code-split each Action family on demand.',
    '',
    'type ActionSpecFamilyRows = readonly Readonly<{ id: string }>[];',
    '',
    'export const ACTION_SPEC_FAMILY_LOADERS: readonly (() => Promise<ActionSpecFamilyRows>)[] = [',
    ...familyEntries.map((entry) => renderAsyncLoader(entry, resolveSpecifier)),
    '];',
    '',
    '/** The ids each family declares, parallel to ACTION_SPEC_FAMILY_LOADERS. */',
    'export const ACTION_SPEC_FAMILY_ASYNC_IDS: readonly (readonly string[])[] = [',
    ...idsByFamily.map((ids) => `  [${ids.map((id) => JSON.stringify(id)).join(', ')}],`),
    '];',
    '',
    'let actionSpecFamilyById: ReadonlyMap<string, number> | undefined;',
    '',
    '/** Resolves the family index declaring `actionId`, or `undefined` if unknown. */',
    'export function getActionSpecFamilyById(actionId: string): number | undefined {',
    '  if (!actionSpecFamilyById) {',
    '    const map = new Map<string, number>();',
    '    for (let family = 0; family < ACTION_SPEC_FAMILY_ASYNC_IDS.length; family += 1) {',
    '      for (const id of ACTION_SPEC_FAMILY_ASYNC_IDS[family]!) {',
    '        if (!map.has(id)) map.set(id, family);',
    '      }',
    '    }',
    '    actionSpecFamilyById = map;',
    '  }',
    '  return actionSpecFamilyById.get(actionId);',
    '}',
    '',
  ].join('\n');
}

function renderModule({ readers, imports }, idsByFamily, uiPlacementIds = {}, mcpToolBindings = [], directToolIds = {}, optionsSourceIds = []) {
  const bySpecifier = new Map();
  for (const [local, { specifier, imported }] of imports) {
    if (!bySpecifier.has(specifier)) bySpecifier.set(specifier, []);
    bySpecifier.get(specifier).push(imported === local ? local : `${imported} as ${local}`);
  }
  const importLines = [...bySpecifier.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([specifier, names]) => `import { ${names.sort().join(', ')} } from '${specifier}';`);
  return [
    '// Generated by packages/protocol/scripts/generateActionSpecFamilies.mjs from actionSpecs.ts. Do not edit by hand.',
    '// The catalog families in catalog order, unevaluated until one of their ids is looked up.',
    ...importLines,
    '',
    'type ActionSpecFamilyRows = readonly Readonly<{ id: string }>[];',
    '',
    'export const ACTION_SPEC_FAMILY_READERS: readonly (() => ActionSpecFamilyRows)[] = [',
    ...readers.map((reader) => `  () => ${reader},`),
    '];',
    '',
    '/** The ids each family declares, parallel to ACTION_SPEC_FAMILY_READERS. */',
    'export const ACTION_SPEC_FAMILY_IDS: readonly (readonly string[])[] = [',
    ...idsByFamily.map((ids) => `  [${ids.map((id) => JSON.stringify(id)).join(', ')}],`),
    '];',
    '',
    '/** UI-surfaced Actions by declared placement, in catalog order (normalized catalog facts). */',
    'export const ACTION_SPEC_UI_PLACEMENT_IDS: Readonly<Record<string, readonly string[]>> = {',
    ...Object.entries(uiPlacementIds).sort(([a], [b]) => a.localeCompare(b))
      .map(([placement, ids]) => `  ${JSON.stringify(placement)}: [${ids.map((id) => JSON.stringify(id)).join(', ')}],`),
    '};',
    '',
    '/** Named MCP bindings in catalog order, available without evaluating the Action families. */',
    'export const ACTION_SPEC_MCP_TOOL_BINDINGS: readonly (readonly [name: string, id: string])[] = [',
    ...mcpToolBindings.map(([name, id]) => `  [${JSON.stringify(name)}, ${JSON.stringify(id)}],`),
    '];',
    '',
    '/** Default direct candidates only. Runtime settings and admission still apply. */',
    'export const ACTION_SPEC_DEFAULT_DIRECT_TOOL_IDS = {',
    ...['agent', 'mcp'].map(surface => `  ${surface}: ${JSON.stringify(directToolIds[surface] ?? [])},`),
    '} as const;',
    '',
    '/** Registered Action input optionsSourceId values, available without evaluating Action families. */',
    'export const ACTION_SPEC_OPTIONS_SOURCE_IDS: readonly string[] = [',
    ...optionsSourceIds.map((id) => `  ${JSON.stringify(id)},`),
    '];',
    '',
  ].join('\n');
}

function renderRpcRegistrations(rows) {
  return [
    '// Generated by packages/protocol/scripts/generateActionSpecFamilies.mjs from actionSpecs.ts. Do not edit by hand.',
    "import type { ActionId } from './actionIds.js';",
    "import type { ActionSpec } from './specs/definition.js';",
    '',
    'export type ActionSpecRpcRegistration = Readonly<{',
    '  id: ActionId;',
    '  surfaces: Readonly<{ rpc: true }>;',
    "  bindings: NonNullable<ActionSpec['bindings']> & Readonly<{ rpcMethod: string }>;",
    '}>;',
    '',
    'let registrations: readonly ActionSpecRpcRegistration[] | undefined;',
    '',
    '/** Startup routing facts. The selected handler loads its Action spec when invoked. */',
    'export function listActionSpecRpcRegistrations(): readonly ActionSpecRpcRegistration[] {',
    '  if (registrations) return registrations;',
    '  const rpcSurface = Object.freeze({ rpc: true } as const);',
    "  const rows: readonly (readonly [string, ActionSpecRpcRegistration['bindings']])[] = [",
    ...rows.map((row) => `    ${JSON.stringify(row)},`),
    '  ];',
    '  registrations = Object.freeze(rows.map(([id, bindings]) =>',
    '    Object.freeze({ id: id as ActionId, surfaces: rpcSurface, bindings })));',
    '  return registrations;',
    '}',
    '',
  ].join('\n');
}

function renderReadOnlyProfileIds(ids) {
  return [
    '// Generated by packages/protocol/scripts/generateActionSpecFamilies.mjs from actionSpecs.ts. Do not edit by hand.',
    '// Read only eligibility from normalized built-in Action specs, with no runtime catalog dependency.',
    '',
    'let eligibleIds: ReadonlySet<string> | undefined;',
    '',
    'export function isBuiltInReadOnlyProfileActionId(id: string): boolean {',
    '  eligibleIds ??= new Set<string>([',
    ...ids.map((id) => `    ${JSON.stringify(id)},`),
    '  ]);',
    '  return eligibleIds.has(id);',
    '}',
    '',
  ].join('\n');
}

/** Reads each family's ids by evaluating a readers-only module against the current catalog sources. */
function readFamilyIds(families) {
  // The catalog imports this module, so a first generation starts from empty routing
  // (lookups then resolve through the whole catalog until the real file is written).
  const stub = renderModule({ readers: [], imports: new Map() }, []);
  const exported = (text) => [...text.matchAll(/^export const (\w+)/gmu)].map((match) => match[1]).join();
  if (!existsSync(OUTPUT_PATH) || exported(readFileSync(OUTPUT_PATH, 'utf8')) !== exported(stub)) writeFileIfChanged(OUTPUT_PATH, stub);
  // The catalog re-exports the RPC projection, so bootstrap it before importing the catalog.
  if (!existsSync(RPC_OUTPUT_PATH)) writeFileIfChanged(RPC_OUTPUT_PATH, renderRpcRegistrations([]));
  if (!existsSync(READ_ONLY_OUTPUT_PATH)) writeFileIfChanged(READ_ONLY_OUTPUT_PATH, renderReadOnlyProfileIds([]));
  const probe = `${renderModule(families, families.readers.map(() => []))}
    import { listActionSpecs, listActionSpecBindingDeclarations } from './actionSpecs.ts';
    import { getDefaultActionToolExposureMode } from './actionSurfaceAvailability.ts';
    import { isBuiltInReadOnlyProfileActionDefinitionV1 } from './actionReadOnlyProfile.ts';

    const specs = listActionSpecs();
    const declarations = listActionSpecBindingDeclarations();
    const placements = {};
    for (const spec of specs) {
      if (spec.surfaces.ui !== true) continue;
      for (const placement of spec.placements ?? []) (placements[placement] ??= []).push(spec.id);
    }
    const mcpToolBindings = declarations.flatMap(({ id, bindings }) => {
      const name = bindings?.mcpToolName?.trim();
      return name ? [[name, id]] : [];
    });
    const directToolIds = {};
    for (const surface of ['agent', 'mcp']) {
      directToolIds[surface] = specs.filter(spec => spec.bindings?.mcpToolName?.trim()
        && getDefaultActionToolExposureMode(spec, surface) === 'direct').map(spec => spec.id);
    }
    const optionsSourceIdSet = new Set();
    for (const spec of specs) {
      for (const field of spec.inputHints?.fields ?? []) {
        if (field.optionsSourceId) optionsSourceIdSet.add(field.optionsSourceId);
      }
    }
    const optionsSourceIds = [...optionsSourceIdSet].sort((a, b) => a.localeCompare(b));
    const rpcRegistrations = declarations.flatMap(({ id, surfaces, bindings }) =>
      surfaces.rpc && typeof bindings?.rpcMethod === 'string' && bindings.rpcMethod.length ? [[id, bindings]] : []);
    const readOnlyProfileIds = specs.filter(isBuiltInReadOnlyProfileActionDefinitionV1).map(spec => spec.id).sort();
    console.log(JSON.stringify({
      families: ACTION_SPEC_FAMILY_READERS.map(read => read().map(row => row.id)),
      placements, mcpToolBindings, directToolIds, optionsSourceIds, rpcRegistrations, readOnlyProfileIds,
    }));
  `;
  // Bundle the exact sources before starting the isolated catalog evaluation.
  // This avoids compiling each module individually in a cold tsx process.
  const bundled = buildSync({
    stdin: { contents: probe, loader: 'ts', resolveDir: dirname(CATALOG_PATH) },
    bundle: true, write: false, platform: 'node', format: 'cjs', conditions: ['happier-source'],
    tsconfigRaw: {}, logLevel: 'silent',
  });
  const result = spawnSync(process.execPath, ['--input-type=commonjs'], {
    cwd: PACKAGE_ROOT, input: bundled.outputFiles[0].text, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`reading Action routing facts failed:\n${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

export function renderCatalogOutputs() {
  const families = readActionSpecCatalogFamilies();
  const facts = readFamilyIds(families);
  return new Map([
    [OUTPUT_PATH, renderModule(families, facts.families, facts.placements, facts.mcpToolBindings, facts.directToolIds, facts.optionsSourceIds)],
    [ASYNC_OUTPUT_PATH, renderAsyncModule(families, facts.families)],
    [RPC_OUTPUT_PATH, renderRpcRegistrations(facts.rpcRegistrations)],
    [READ_ONLY_OUTPUT_PATH, renderReadOnlyProfileIds(facts.readOnlyProfileIds)],
  ]);
}

export function renderActionSpecFamilies() {
  return renderCatalogOutputs().get(OUTPUT_PATH);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  for (const [path, next] of renderCatalogOutputs()) {
    if (!check) {
      writeFileIfChanged(path, next);
    } else if (!existsSync(path) || readFileSync(path, 'utf8') !== next) {
      console.error(`${path} is stale: run node packages/protocol/scripts/generateActionSpecFamilies.mjs`);
      process.exitCode = 1;
    }
  }
}
