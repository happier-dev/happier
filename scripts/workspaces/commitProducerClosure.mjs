// Commit producer closure: every module and named export a packet's sources import must exist in the
// packet's own tree. Textual (AST + module resolution over Git objects), no compiler program.
// Post-commit reports attribute only findings added relative to the exact parent.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { SOURCE_CONDITION } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { isPublicRuntimeImportDiagnostic } from '../../apps/stack/scripts/utils/proc/runtimeImportProbe.mjs';

const require = createRequire(import.meta.url);
const { matchPackageExport } = require('../../packages/cli-common/packageExportMatch.cjs');
const packageName = specifier => specifier.match(/^(@[^/]+\/[^/]+|[^/]+)/u)?.[1];
let ts;

export const COMMIT_SOURCE_PATH = /\.(?:[cm]?[jt]sx?)$/u;
const EXPORT_PARSED = /\.(?:[cm]?ts|tsx|mjs)$/u;
const SOURCE_GLOBS = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs'];

const nul = text => text.split('\0').filter(Boolean);
const stemOf = file => {
  const bare = file.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, '');
  return posix.basename(bare) === 'index' ? posix.basename(posix.dirname(bare)) : posix.basename(bare);
};
// Source paths and import strings are arbitrary content. Never emit private diagnostics.
const label = value => isPublicRuntimeImportDiagnostic(value) && /^[\w@./*+ {},$>-]+$/u.test(value)
  ? value : '[redacted import]';

export function gitIn(repo) {
  return (args, options = {}) => execFileSync('git', args, {
    cwd: repo, encoding: 'utf8', maxBuffer: 2 ** 31 - 1, stdio: ['pipe', 'pipe', 'pipe'], ...options,
  });
}

function readBlobs(git, oids) {
  const contents = new Map();
  if (!oids.length) return contents;
  const bytes = git(['cat-file', '--batch'], { input: Buffer.from(`${oids.join('\n')}\n`), encoding: 'buffer' });
  for (let offset = 0; offset < bytes.length;) {
    const end = bytes.indexOf(10, offset);
    const [oid, , size] = bytes.subarray(offset, end).toString('utf8').split(' ');
    contents.set(oid, bytes.subarray(end + 1, end + 1 + Number(size)).toString('utf8'));
    offset = end + 2 + Number(size);
  }
  return contents;
}

/** Share Git-tree files, resolutions and export tables for one gate attempt. */
export function createRevisionViewReader(repo, { trackedOnly = false } = {}) {
  const git = gitIn(repo);
  const views = new Map();
  return rev => {
    const tree = git(['rev-parse', '--verify', `${rev}^{tree}`]).trim();
    if (!views.has(tree)) views.set(tree, buildRevisionView(repo, git, tree, trackedOnly));
    return views.get(tree);
  };
}

function buildRevisionView(repo, git, rev, trackedOnly) {
  ts ??= require('typescript');
  const blobs = new Map();
  for (const record of nul(git(['ls-tree', '-r', '-z', '--full-tree', rev]))) {
    const tab = record.indexOf('\t');
    const [mode, , oid] = record.slice(0, tab).split(' ');
    if (mode !== '160000') blobs.set(record.slice(tab + 1), oid);
  }
  const contents = new Map();
  const read = file => {
    const oid = blobs.get(file);
    if (!oid) return undefined;
    if (!contents.has(oid)) contents.set(oid, git(['cat-file', 'blob', oid]));
    return contents.get(oid);
  };
  const prefetch = files => {
    for (const [oid, text] of readBlobs(git, [...new Set(files.map(file => blobs.get(file)).filter(oid => oid && !contents.has(oid)))]))
      contents.set(oid, text);
  };
  prefetch([...blobs.keys()].filter(name => /(?:^|\/)package\.json$/u.test(name) || /(?:^|\/)tsconfig[^/]*\.json$/u.test(name)));
  const workspaces = new Map();
  const sourceExports = new Map();
  const hasSource = declaration => declaration && typeof declaration === 'object'
    && typeof declaration[SOURCE_CONDITION] === 'string';
  for (const name of [...blobs.keys()].filter(name => /(?:^|\/)package\.json$/u.test(name))) {
    const manifest = ts.parseConfigFileTextToJson(name, read(name)).config;
    if (manifest?.name) {
      workspaces.set(manifest.name, posix.dirname(name));
      if (hasSource(manifest.exports) || Object.values(manifest.exports ?? {}).some(hasSource)) {
        sourceExports.set(manifest.name, manifest.exports);
      } else {
        sourceExports.delete(manifest.name);
      }
    }
  }
  const directories = new Set(['.']);
  for (const name of blobs.keys())
    for (let dir = posix.dirname(name); !directories.has(dir); dir = posix.dirname(dir)) directories.add(dir);
  // Resolver probes are normalized absolute paths: strip the repository prefix without path.resolve.
  const prefix = `${resolve(repo)}/`;
  const repoPath = value => {
    let name = value.startsWith(prefix) && !/\/\.\.?(?:\/|$)/u.test(value) ? value.slice(prefix.length)
      : relative(repo, resolve(value)).split(sep).join('/') || '.';
    // TypeScript's package resolver sees workspace packages as installed links.
    const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/u.exec(name);
    if (match && workspaces.has(match[1])) name = posix.join(workspaces.get(match[1]), match[2] ?? '');
    return name;
  };
  const host = {
    fileExists: value => blobs.has(repoPath(value)),
    readFile: value => read(repoPath(value)),
    directoryExists: value => {
      const name = repoPath(value);
      return directories.has(name) || name.endsWith('node_modules') || /node_modules\/@[^/]+$/u.test(name);
    },
    getCurrentDirectory: () => repo,
    realpath: value => resolve(repo, repoPath(value)),
  };
  const configs = new Map();
  const configOfDir = new Map();
  // One module-resolution cache per tsconfig: package.json lookups and node_modules walks are shared.
  const resolutionCaches = new Map();
  const optionsFor = file => {
    const dir = posix.dirname(file);
    if (!configOfDir.has(dir)) configOfDir.set(dir, ts.findConfigFile(resolve(repo, dir), host.fileExists));
    const config = configOfDir.get(dir);
    if (!configs.has(config)) {
      const options = config ? ts.parseJsonConfigFileContent(ts.readConfigFile(config, host.readFile).config,
        { ...host, readDirectory: () => [], useCaseSensitiveFileNames: true }, dirname(config)).options : {};
      // Resolution only, never emit: scripts (.mjs/.js) and JSON are producers whatever the project compiles.
      configs.set(config, { ...options, allowJs: true, resolveJsonModule: true,
        moduleResolution: options.moduleResolution ?? ts.ModuleResolutionKind.Bundler,
        customConditions: [...new Set([...(options.customConditions ?? []), SOURCE_CONDITION])] });
      resolutionCaches.set(configs.get(config), ts.createModuleResolutionCache(repo, name => name, configs.get(config)));
    }
    return configs.get(config);
  };
  const resolutions = new Map();
  // external: not a repository module; missing: a local specifier with no tracked target.
  const resolveImport = (file, specifier) => {
    const key = `${posix.dirname(file)}\0${specifier}`;
    if (resolutions.has(key)) return resolutions.get(key);
    const options = optionsFor(file);
    const workspace = packageName(specifier);
    const alias = Object.keys(options.paths ?? {}).some(pattern => pattern.includes('*')
      ? specifier.startsWith(pattern.split('*')[0]) && specifier.endsWith(pattern.split('*')[1]) : pattern === specifier);
    let result = { kind: 'external' };
    // A path alias is ours only when the file's own tsconfig maps it; an alias that only a bundler
    // or test-runner config defines (e.g. a host-source `@/` alias in plugin tests) is outside the scan.
    if (specifier.startsWith('.') || alias || workspaces.has(workspace)) {
      const resolved = ts.resolveModuleName(specifier, resolve(repo, file), options, host,
        resolutionCaches.get(options)).resolvedModule;
      const target = resolved && repoPath(resolved.resolvedFileName);
      if (!resolved) result = trackedAsset(file, specifier, options) || (!trackedOnly && ignoredOnDisk(file, specifier, options))
        ? { kind: 'external' } : { kind: 'missing' };
      else if (blobs.has(target)) result = { kind: 'file', path: target };
      else if (trackedOnly) result = { kind: 'missing' };
    }
    resolutions.set(key, result);
    return result;
  };
  // Bundlers load a non-module asset (fonts, images) by its path, relative or through a
  // tsconfig path alias; TypeScript resolves modules only. A tracked asset is present.
  const trackedAsset = (file, specifier, options) => {
    if (!/\.[A-Za-z0-9]+$/u.test(specifier) || /\.(?:[cm]?[jt]sx?|json)$/u.test(specifier)) return false;
    const candidates = specifier.startsWith('.') ? [posix.join(posix.dirname(file), specifier)] : [];
    const base = options.pathsBasePath ?? options.baseUrl ?? repo;
    for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
      const star = pattern.indexOf('*');
      const head = star < 0 ? pattern : pattern.slice(0, star);
      const tail = star < 0 ? '' : pattern.slice(star + 1);
      if (star < 0 ? specifier !== pattern : !(specifier.startsWith(head) && specifier.endsWith(tail))) continue;
      const middle = star < 0 ? '' : specifier.slice(head.length, specifier.length - tail.length);
      for (const target of targets) candidates.push(repoPath(resolve(base, target.replace('*', middle))));
    }
    return candidates.some(path => blobs.has(path));
  };
  // Build output (generated routes, dist) is ignored by Git and never a committed producer.
  const ignoredOnDisk = (file, specifier, options) => {
    const resolved = ts.resolveModuleName(specifier, resolve(repo, file), options, ts.sys).resolvedModule;
    if (!resolved) return false;
    const path = relative(repo, resolved.resolvedFileName).split(sep).join('/');
    if (path.startsWith('../') || path.includes('node_modules/')) return true;
    try {
      git(['check-ignore', '-q', '--', path]);
      return true;
    } catch {
      return false;
    }
  };
  const kindOf = file => /\.tsx$/u.test(file) ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/u.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  // Export tables read top-level statements only; parent links are needed only for import roots.
  const ownTables = new Map();
  const ownExports = file => {
    if (ownTables.has(file)) return ownTables.get(file);
    const own = { names: new Set(), stars: [], unknown: !EXPORT_PARSED.test(file) };
    ownTables.set(file, own);
    if (own.unknown) return own;
    for (const statement of ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, false, kindOf(file)).statements) {
      const modifiers = statement.modifiers ?? [];
      const exported = modifiers.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
      if (ts.isExportDeclaration(statement)) {
        if (!statement.exportClause) {
          const target = statement.moduleSpecifier && resolveImport(file, statement.moduleSpecifier.text);
          if (target?.kind === 'file') own.stars.push(target.path);
          else own.unknown = true;
        } else if (ts.isNamespaceExport(statement.exportClause)) own.names.add(statement.exportClause.name.text);
        else for (const element of statement.exportClause.elements) own.names.add(element.name.text);
      } else if (ts.isExportAssignment(statement)) {
        if (statement.isExportEquals) own.unknown = true;
        else own.names.add('default');
      } else if (exported) {
        if (modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) own.names.add('default');
        else if (ts.isVariableStatement(statement)) {
          const bind = name => {
            if (ts.isIdentifier(name)) own.names.add(name.text);
            else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name);
          };
          for (const declaration of statement.declarationList.declarations) bind(declaration.name);
        } else if (statement.name && ts.isIdentifier(statement.name)) own.names.add(statement.name.text);
      }
    }
    return own;
  };
  const STAR = /^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/gmu;
  // Barrels re-export many modules: read each re-export level in one Git batch, not one process per file.
  // The textual star scan only batches I/O; the parsed tables still decide every verdict.
  const prefetchExportClosure = files => {
    const visited = new Set();
    for (let level = files; level.length;) {
      prefetch(level);
      for (const file of level) visited.add(file);
      level = [...new Set(level.filter(file => blobs.has(file) && EXPORT_PARSED.test(file)).flatMap(file =>
        [...read(file).matchAll(STAR)].map(match => resolveImport(file, match[1]))
          .filter(target => target.kind === 'file').map(target => target.path)))].filter(file => !visited.has(file));
    }
  };
  // Every name a module exports, through its star re-exports (default is never re-exported by `*`).
  const exportTables = new Map();
  const exportsOf = (file, seen = new Set()) => {
    if (exportTables.has(file)) return exportTables.get(file);
    const own = ownExports(file);
    const table = { names: new Set(own.names), unknown: own.unknown };
    if (seen.has(file)) return table;
    seen.add(file);
    prefetchExportClosure(own.stars);
    for (const star of own.stars) {
      const inner = exportsOf(star, seen);
      for (const name of inner.names) if (name !== 'default') table.names.add(name);
      if (inner.unknown) table.unknown = true;
    }
    exportTables.set(file, table);
    return table;
  };
  // true, false, or undefined when an unparsed module could supply it. A file whose text never
  // spells the name and has no star re-export cannot export it, so most barrel members are never parsed.
  const exportsName = (file, name, seen = new Set()) => {
    if (seen.has(file)) return false;
    seen.add(file);
    if (!EXPORT_PARSED.test(file)) return undefined;
    const text = read(file);
    if (!text.includes(name) && !/export\s*\*/u.test(text)) return false;
    const own = ownExports(file);
    if (own.names.has(name)) return true;
    let result = own.unknown ? undefined : false;
    if (name === 'default') return result;
    for (const star of own.stars) {
      const inner = exportsName(star, name, seen);
      if (inner === true) return true;
      if (inner === undefined) result = undefined;
    }
    return result;
  };
  const hasWorkspaceTypeSource = specifier => {
    const name = packageName(specifier);
    const exports = sourceExports.get(name);
    if (!exports) return false;
    const subpath = specifier.length === name.length ? '.' : `.${specifier.slice(name.length)}`;
    const match = matchPackageExport(exports, subpath);
    // Catch missing public subpaths in source-owned packages. Existing
    // declaration-only exports are judged by the compiler after generation.
    return !match || match.declaration == null || hasSource(match.declaration);
  };
  // Imports that must resolve, with the named bindings they read from their module.
  const importsOf = file => {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, kindOf(file));
    const imports = [];
    // A locally bound require (notably createRequire(new URL(...))) has its own base.
    // Only Node's implicit module require resolves from this file.
    const requireScopes = new Set();
    const isRequire = name => name && ts.isIdentifier(name) && name.text === 'require';
    const collectRequireBindings = node => {
      if (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) && isRequire(node.name)) {
        const blockScoped = Boolean(node.parent.flags & ts.NodeFlags.BlockScoped);
        let scope = node.parent;
        while (scope.parent && !ts.isSourceFile(scope) && !ts.isFunctionLike(scope)
          && !(blockScoped && ts.isBlock(scope))) scope = scope.parent;
        requireScopes.add(scope);
      }
      if (ts.isFunctionLike(node) && node.parameters.some(parameter => isRequire(parameter.name))) requireScopes.add(node);
      if (ts.isCatchClause(node) && isRequire(node.variableDeclaration?.name)) requireScopes.add(node);
      if (ts.isImportClause(node) && isRequire(node.name)
        || ts.isImportSpecifier(node) && isRequire(node.name)
        || ts.isNamespaceImport(node) && isRequire(node.name)) requireScopes.add(source);
      ts.forEachChild(node, collectRequireBindings);
    };
    collectRequireBindings(source);
    const isModuleRequire = node => {
      for (let scope = node; scope; scope = scope.parent) if (requireScopes.has(scope)) return false;
      return true;
    };
    const visit = node => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause;
        const names = clause?.name ? ['default'] : [];
        const typeNames = clause?.isTypeOnly ? [...names] : [];
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            const name = (element.propertyName ?? element.name).text;
            names.push(name);
            if (clause.isTypeOnly || element.isTypeOnly) typeNames.push(name);
          }
        }
        imports.push({ specifier: node.moduleSpecifier.text, names,
          typeNames: clause?.isTypeOnly || typeNames.length ? typeNames : null });
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const elements = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : [];
        const name = element => (element.propertyName ?? element.name).text;
        const names = elements.map(name);
        const typeNames = node.isTypeOnly ? names : elements.filter(element => element.isTypeOnly).map(name);
        imports.push({ specifier: node.moduleSpecifier.text, names,
          typeNames: node.isTypeOnly || typeNames.length ? typeNames : null });
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || ts.isIdentifier(node.expression) && node.expression.text === 'require' && isModuleRequire(node))
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        imports.push({ specifier: node.arguments[0].text, names: [] });
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        let qualifier = node.qualifier;
        while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
        const names = qualifier ? [qualifier.text] : [];
        imports.push({ specifier: node.argument.literal.text, names, typeNames: names });
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
        && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) {
        imports.push({ specifier: node.moduleReference.expression.text, names: [] });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return { source, imports };
  };
  // Check bare calls only when the packet also changes an imported local producer.
  // A one-file binder distinguishes an omitted import from a local or parameter shadow.
  const findMissingBindings = (source, imports, changed, found) => {
    const producers = imports.filter(({ target }) => target.kind === 'file' && changed.has(target.path));
    if (!producers.length) return;
    const candidates = new Map();
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        const producer = producers.find(({ target }) => exportsName(target.path, name) === true);
        if (producer) candidates.set(node.expression, producer.specifier);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (!candidates.size) return;
    const options = { allowJs: true, noResolve: true, noLib: true, types: [] };
    const host = ts.createCompilerHost(options);
    host.getSourceFile = name => name === source.fileName ? source : undefined;
    const checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
    for (const [identifier, specifier] of candidates) {
      if (checker.getSymbolAtLocation(identifier)) continue;
      const name = identifier.text;
      found.set(`${source.fileName}\0binding\0${name}\0${specifier}`, `missing binding: ${label(`${source.fileName} calls ${name} from ${specifier}`)}`);
    }
  };
  // Findings keyed per missing name, so an inherited break never masks a new one in the same import.
  const findings = (roots, { localOnly = false, changed = new Set() } = {}) => {
    const found = new Map();
    prefetch(roots);
    const planned = roots.filter(file => blobs.has(file)).map(file => {
      const { source, imports } = importsOf(file);
      const resolved = [];
      for (const { specifier, names, typeNames } of imports) {
        const local = specifier.startsWith('.') || specifier.startsWith('@/');
        if (localOnly && !local && (!typeNames || !hasWorkspaceTypeSource(specifier))) continue;
        resolved.push({ specifier, names: localOnly && !local ? typeNames : names, target: resolveImport(file, specifier) });
      }
      if (localOnly) findMissingBindings(source, resolved, changed, found);
      // The broad scope may visit most of the tree. Retain the import edges,
      // but release each parent-linked AST as soon as its edges are extracted.
      return [file, resolved];
    });
    prefetchExportClosure([...new Set(planned.flatMap(([, imports]) => imports
      .filter(({ target, names }) => target.kind === 'file' && names.length).map(({ target }) => target.path)))]);
    for (const [file, imports] of planned) {
      for (const { specifier, names, target } of imports) {
        if (target.kind === 'missing') {
          found.set(`${file}\0${specifier}\0`, `missing module: ${label(`${file} -> ${specifier}`)}`);
          continue;
        }
        if (target.kind !== 'file' || !names.length) continue;
        for (const name of names) if (exportsName(target.path, name) === false)
          found.set(`${file}\0${specifier}\0${name}`, `missing export: ${label(`${file} imports { ${name} } from ${specifier}`)}`);
      }
    }
    return found;
  };

  return { blobs, read, prefetch, resolveImport, optionsFor, workspaces, exportsOf, findings };
}

export function commitChangedPaths({ repo, base, tree }) {
  const git = gitIn(repo);
  const records = nul(git(['diff-tree', '-r', '-z', '--no-renames', '--name-status', base, tree]));
  const paths = [];
  for (let index = 0; index < records.length; index += 2) paths.push({ status: records[index], path: records[index + 1] });
  return paths;
}

/** Check only packet sources here. Reverse-importer discovery stays in the post-commit report. */
export function commitLocalImportClosure({ repo, base, tree, readView }) {
  const faults = localImportFaults({ repo, base, tree, readView });
  return { findings: [...faults.keys.values()].sort() };
}

function localImportFaults({ repo, base, tree, readView }) {
  const roots = commitChangedPaths({ repo, base, tree })
    .filter(({ status, path }) => status !== 'D' && COMMIT_SOURCE_PATH.test(path)).map(({ path }) => path);
  const options = { localOnly: true, changed: new Set(roots) };
  const keys = roots.length ? readView(tree).findings(roots, options) : new Map();
  if (keys.size) for (const key of readView(base).findings(roots, options).keys()) keys.delete(key);
  return { roots, options, keys };
}

function importBindings(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const body = [];
  const bindings = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      body.push(statement.getText(source));
      continue;
    }
    const specifier = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    const attributes = statement.attributes?.getText(source);
    const record = (imported, local, typeOnly = false) => {
      const binding = { specifier, imported, local, typeOnly: typeOnly || Boolean(clause?.isTypeOnly), attributes };
      bindings.set(JSON.stringify(binding), binding);
    };
    if (!clause || (!clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)
      && !clause.namedBindings.elements.length)) record('', '');
    if (clause?.name) record('default', clause.name.text);
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) record('*', clause.namedBindings.name.text);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const item of clause.namedBindings.elements) record((item.propertyName ?? item.name).text, item.name.text, item.isTypeOnly);
    }
  }
  return { body: JSON.stringify(body), bindings };
}

function editsOnlyFaultyImports(file, before, after, faults) {
  const old = importBindings(file, before);
  const next = importBindings(file, after);
  if (old.body !== next.body) return false;
  const orderOfShared = (a, b) => JSON.stringify([...a.keys()].filter(key => b.has(key)));
  if (orderOfShared(old.bindings, next.bindings) !== orderOfShared(next.bindings, old.bindings)) return false;
  const removed = [...old.bindings].filter(([key]) => !next.bindings.has(key)).map(([, binding]) => binding);
  const added = [...next.bindings].filter(([key]) => !old.bindings.has(key)).map(([, binding]) => binding);
  const sameLocal = (a, b) => a.local === b.local && a.typeOnly === b.typeOnly && a.attributes === b.attributes;
  return added.length > 0
    && removed.every(binding => faults.some(([site, specifier, name]) => site === file && specifier === binding.specifier
        && (!name || name === binding.imported)) && added.some(other => sameLocal(binding, other)))
    && added.every(binding => removed.some(other => sameLocal(binding, other))
      || faults.some(([site, kind, name, producer]) => site === file && kind === 'binding'
        && binding.imported === name && binding.local === name && binding.specifier === producer));
}

/** A priority claim must repair an exact fault introduced by the named commit and still present at HEAD. */
export function restoresHeadImports({ repo, breaking, head, tree, readView = createRevisionViewReader(repo, { trackedOnly: true }) }) {
  const { roots, options, keys } = localImportFaults({ repo, base: breaking + '^', tree: breaking, readView });
  if (!keys.size) return false;
  const current = readView(head);
  const active = [...current.findings(roots, options).keys()].filter(key => keys.has(key));
  if (!active.length) return false;
  const repaired = readView(tree);
  const remaining = repaired.findings(roots, options);
  if (active.some(key => remaining.has(key))) return false;
  const faults = active.map(key => key.split('\0'));
  const producers = new Set();
  for (const [file, specifier] of faults) {
    if (specifier === 'binding') continue;
    const target = repaired.resolveImport(file, specifier);
    if (target.kind === 'file' && current.resolveImport(file, specifier).kind === 'missing') producers.add(target.path);
  }
  const paths = commitChangedPaths({ repo, base: head, tree });
  return paths.length > 0 && paths.every(({ path, status }) =>
    (status === 'A' && producers.has(path)) ||
    (status === 'M' && faults.some(([file]) => file === path)
      && editsOnlyFaultyImports(path, current.read(path), repaired.read(path), faults)));
}

export function commitProducerClosure({ repo, base, tree, readView = createRevisionViewReader(repo), paths }) {
  const started = Date.now();
  const git = gitIn(repo);
  const slice = paths ?? commitChangedPaths({ repo, base, tree });
  const sources = slice.filter(({ path }) => COMMIT_SOURCE_PATH.test(path));
  const result = { findings: [], roots: 0, ms: 0, changedSources: sources };
  if (!sources.length) return { ...result, ms: Date.now() - started };
  ts ??= require('typescript');
  const after = readView(tree);
  let before;
  const prior = () => (before ??= readView(base));
  const findings = [];
  if (sources.length) {
    const roots = new Set(sources.filter(({ status }) => status !== 'D').map(({ path }) => path));
    // A packet can only break an unchanged importer by removing a module or an export it reads.
    // Grep the tree for the removed names (or module stems); barrels are covered because the
    // importer still spells the name it reads.
    const terms = new Set();
    for (const { status, path } of sources) {
      if (status === 'A') continue;
      const removed = status === 'D' ? null : (() => {
        const old = prior().exportsOf(path);
        const now = after.exportsOf(path);
        if (now.unknown) return [];
        return [...old.names].filter(name => !now.names.has(name));
      })();
      if (removed === null || removed.includes('default')) terms.add(stemOf(path));
      for (const name of removed ?? []) if (name !== 'default') terms.add(name);
    }
    if (terms.size) {
      let output = '';
      try {
        output = git(['grep', '-l', '-I', '-w', '-F', ...[...terms].flatMap(term => ['-e', term]), tree, '--', ...SOURCE_GLOBS]);
      } catch (error) {
        if (error.status !== 1) throw error; // 1: no match
      }
      for (const line of output.split('\n').filter(Boolean)) roots.add(line.slice(line.indexOf(':') + 1));
    }
    result.roots = roots.size;
    const fresh = after.findings([...roots]);
    if (fresh.size) {
      const inherited = prior().findings([...roots].filter(file => prior().blobs.has(file)));
      for (const [key, message] of fresh) if (!inherited.has(key)) findings.push(message);
    }
  }
  return { ...result, findings: findings.sort(), ms: Date.now() - started };
}
