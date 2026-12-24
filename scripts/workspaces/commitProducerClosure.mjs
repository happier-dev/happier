// Commit producer closure: every module and named export a packet's sources import must exist in the
// packet's own tree. Use AST and Git-object resolution, with a small type probe for dirty producers.
// Post-commit reports attribute only findings added relative to the exact parent.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SOURCE_CONDITION } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { isPublicRuntimeImportDiagnostic } from '../../apps/stack/scripts/utils/proc/runtimeImportProbe.mjs';

const require = createRequire(import.meta.url);
const { matchPackageExport } = require('../../packages/cli-common/packageExportMatch.cjs');
const packageName = specifier => specifier.match(/^(@[^/]+\/[^/]+|[^/]+)/u)?.[1];
let ts;

export const COMMIT_SOURCE_PATH = /\.(?:[cm]?[jt]sx?)$/u;
export const COMMIT_RESOLUTION_CONFIG = /(?:^|\/)(?:package|tsconfig[^/]*)\.json$/u;
const EXPORT_PARSED = /\.(?:[cm]?ts|tsx|mjs)$/u;
const SOURCE_GLOBS = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs'];

const nul = text => text.split('\0').filter(Boolean);

// Keep the occurrence, not just the module: an eager and a deferred import
// of the same target can coexist. Only the walker knows which callbacks run.
function callbackOwner(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isFunctionDeclaration(parent)) return parent.name?.text;
    if (!ts.isArrowFunction(parent)) continue;
    const owner = parent.parent;
    if (ts.isCallExpression(owner) && ts.isIdentifier(owner.expression) && owner.arguments[0] === parent)
      return owner.expression.text;
    if (ts.isReturnStatement(owner) && ts.isBlock(owner.parent) && ts.isFunctionDeclaration(owner.parent.parent))
      return owner.parent.parent.name?.text;
  }
}

export function isNativeMjsImport(file, specifier) {
  return file.endsWith('.mjs') && specifier.endsWith('.mjs')
    && (specifier.startsWith('./') || specifier.startsWith('../'));
}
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
    if (end < 0) break;
    const [oid, type, size] = bytes.subarray(offset, end).toString('utf8').split(' ');
    offset = end + 1;
    // Missing objects have a header only. Leave them to the direct read.
    if (type === 'missing') continue;
    if (type !== 'blob' || !/^\d+$/u.test(size)) break;
    const next = offset + Number(size);
    if (bytes[next] !== 10) break;
    contents.set(oid, bytes.subarray(offset, next).toString('utf8'));
    offset = next + 1;
  }
  return contents;
}

const workingTreeChanges = git => new Set(nul(git(['diff', '--name-only', '-z', 'HEAD', '--'])));

function readWorkingSource(repo, checkoutRoot, file) {
  try {
    const path = resolve(repo, file);
    if (lstatSync(path).isFile() && realpathSync(path) === resolve(checkoutRoot, file)) return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
}

const sourceDigest = text => text === undefined ? null : createHash('sha256').update(text).digest('hex');
function observeWorkingSource(observe, file, digest) {
  if (!observe) return;
  const previous = observe.workingSources.get(file);
  // An edit during the check leaves no digest to trust, so it never matches a later reading.
  observe.workingSources.set(file, previous === undefined || previous === digest ? digest : 'edited during the check');
}

const kindOf = file => /\.tsx$/u.test(file) ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/u.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
// The same parser handles both committed export tables and the dirty producer probe.
const sourceFile = (file, text, parents = false) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, parents, kindOf(file));

const exportTable = (file, text, resolveImport) => {
  const own = { names: new Set(), stars: [], reexports: new Map(), unknown: !EXPORT_PARSED.test(file) };
  if (own.unknown) return own;
  const source = sourceFile(file, text);
  if (source.parseDiagnostics.length) return { ...own, unknown: true, unparsed: file };
  for (const statement of source.statements) {
    const modifiers = statement.modifiers ?? [];
    const exported = modifiers.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) {
        const target = statement.moduleSpecifier && resolveImport(file, statement.moduleSpecifier.text);
        if (target?.kind === 'file') own.stars.push(target.path);
        else own.unknown = true;
      } else if (ts.isNamespaceExport(statement.exportClause)) own.names.add(statement.exportClause.name.text);
      else for (const element of statement.exportClause.elements) {
        own.names.add(element.name.text);
        if (!statement.moduleSpecifier) continue;
        const target = resolveImport(file, statement.moduleSpecifier.text);
        if (target.kind === 'file') own.reexports.set(element.name.text, [target.path, (element.propertyName ?? element.name).text]);
      }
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

/** Share Git-tree files, resolutions and export tables for one gate attempt. */
export function createRevisionViewReader(repo, { trackedOnly = false, observe, deferExports } = {}) {
  const git = gitIn(repo);
  const views = new Map();
  // Blob contents are immutable across revisions. Paths, resolution and
  // export tables depend on the enclosing tree and stay in each view.
  const contents = new Map();
  let checkoutChanges;
  const changedOnDisk = file => (checkoutChanges ??= workingTreeChanges(git)).has(file);
  return rev => {
    const tree = git(['rev-parse', '--verify', `${rev}^{tree}`]).trim();
    if (!views.has(tree)) views.set(tree, buildRevisionView(repo, git, tree, contents, trackedOnly, changedOnDisk, observe, deferExports));
    return views.get(tree);
  };
}

function buildRevisionView(repo, git, rev, contents, trackedOnly, changedOnDisk, observe, deferExports) {
  ts ??= require('typescript');
  const entries = new Map();
  const collectEntries = (args, consume) => {
    for (const record of nul(git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', ...args]))) {
      const tab = record.indexOf('\t');
      const [, type, oid] = record.slice(0, tab).split(' ');
      consume(record.slice(tab + 1), { type, oid });
    }
  };
  const directories = new Set(['.']);
  collectEntries(['-r', rev], (path, entry) => {
    if (entry.type === 'blob') entries.set(path, entry);
  });
  for (const name of entries.keys())
    for (let dir = posix.dirname(name); !directories.has(dir); dir = posix.dirname(dir)) directories.add(dir);
  const entryOf = file => entries.get(file);
  const blobOf = file => {
    const entry = entryOf(file);
    return entry?.type === 'blob' ? entry.oid : undefined;
  };
  const blobs = {
    get: blobOf,
    has: file => blobOf(file) !== undefined,
    keys: () => entries.keys(),
    *[Symbol.iterator]() {
      for (const [file, { oid }] of entries) yield [file, oid];
    },
  };
  let observing = observe;
  const hasFile = file => {
    observing?.files.add(file);
    return blobs.has(file);
  };
  const read = file => {
    observe?.files.add(file);
    const oid = blobs.get(file);
    if (!oid) return undefined;
    if (!contents.has(oid)) contents.set(oid, git(['cat-file', 'blob', oid]));
    return contents.get(oid);
  };
  const prefetch = files => {
    for (const [oid, text] of readBlobs(git, [...new Set(files.map(blobOf).filter(oid => oid && !contents.has(oid)))]))
      contents.set(oid, text);
  };
  const workspaces = new Map();
  const sourceExports = new Map();
  const configPaths = [...entries.keys()].filter(name => posix.basename(name) === 'tsconfig.json');
  const hasSource = declaration => declaration && typeof declaration === 'object'
    && typeof declaration[SOURCE_CONDITION] === 'string';
  const manifests = [...entries.keys()].filter(name => posix.basename(name) === 'package.json');
  prefetch(manifests);
  prefetch([...entries.keys()].filter(name => /(?:^|\/)tsconfig[^/]*\.json$/u.test(name)));
  for (const name of manifests) {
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
  // Resolver probes are normalized absolute paths: strip the repository prefix without path.resolve.
  const prefix = `${resolve(repo)}/`;
  const nodeModulesPackage = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/u;
  const repoPath = value => {
    let name = value.startsWith(prefix) && !/\/\.\.?(?:\/|$)/u.test(value) ? value.slice(prefix.length)
      : relative(repo, resolve(value)).split(sep).join('/') || '.';
    // TypeScript's package resolver sees workspace packages as installed links.
    const match = nodeModulesPackage.exec(name);
    if (match && workspaces.has(match[1])) name = posix.join(workspaces.get(match[1]), match[2] ?? '');
    return name;
  };
  const host = {
    fileExists: value => hasFile(repoPath(value)),
    readFile: value => read(repoPath(value)),
    directoryExists: value => {
      const name = repoPath(value);
      const exists = directories.has(name) || name.endsWith('node_modules') || /node_modules\/@[^/]+$/u.test(name);
      if (!exists) observing?.missingDirectories.add(name);
      return exists;
    },
    getCurrentDirectory: () => repo,
    realpath: value => resolve(repo, repoPath(value)),
  };
  const configs = new Map();
  const configOfDir = new Map();
  const configHost = {
    ...host, readDirectory: () => [], useCaseSensitiveFileNames: true,
    readFile(value) {
      observe?.compilerInputs.add(repoPath(value));
      return host.readFile(value);
    },
  };
  if (observe) observe.compilerInputs ??= new Set();
  // One module-resolution cache per tsconfig: package.json lookups and node_modules walks are shared.
  const resolutionCaches = new Map();
  const optionsFor = file => {
    const dir = posix.dirname(file);
    if (!configOfDir.has(dir)) configOfDir.set(dir, ts.findConfigFile(resolve(repo, dir), host.fileExists));
    const config = configOfDir.get(dir);
    if (!configs.has(config)) {
      const options = config ? ts.parseJsonConfigFileContent(ts.readConfigFile(config, configHost.readFile).config,
        configHost, dirname(config)).options : {};
      // Resolution only, never emit: scripts (.mjs/.js) and JSON are producers whatever the project compiles.
      configs.set(config, { ...options, allowJs: true, resolveJsonModule: true,
        moduleResolution: options.moduleResolution ?? ts.ModuleResolutionKind.Bundler,
        customConditions: [...new Set([...(options.customConditions ?? []), SOURCE_CONDITION])] });
      resolutionCaches.set(configs.get(config), ts.createModuleResolutionCache(repo, name => name, configs.get(config)));
    }
    return configs.get(config);
  };
  const mapsToExternalPackage = (specifier, alias, options) => {
    if (!alias) return false;
    const pattern = typeof alias === 'string' ? alias : ts.patternText(alias);
    const middle = typeof alias === 'string' ? '' : ts.matchedText(alias, specifier);
    const targets = options.paths[pattern];
    const base = ts.getPathsBasePath(options, host);
    return targets.length > 0 && targets.every(target =>
      nodeModulesPackage.test(repoPath(resolve(base, target.replace('*', middle)))));
  };
  const resolutions = new Map();
  // external: not a repository module; missing: a local specifier with no tracked target.
  const resolveImport = (file, specifier, known = resolutions, caches = resolutionCaches) => {
    // Native ESM loads the literal .mjs file. TypeScript can resolve the same
    // spelling to a declaration sidecar that describes only its typed consumers.
    if (isNativeMjsImport(file, specifier)) {
      const path = posix.join(posix.dirname(file), specifier);
      if (hasFile(path)) return { kind: 'file', path, extension: ts.Extension.Mjs };
    }
    const key = `${posix.dirname(file)}\0${specifier}`;
    if (known.has(key)) return known.get(key);
    const options = optionsFor(file);
    const workspace = workspaces.has(packageName(specifier));
    const alias = options.paths && ts.matchPatternOrExact(ts.tryParsePatterns(options.paths), specifier);
    const relativeImport = specifier.startsWith('.');
    let result = { kind: 'external' };
    // A path alias is ours only when the file's own tsconfig maps it; an alias that only a bundler
    // or test-runner config defines (e.g. a host-source `@/` alias in plugin tests) is outside the scan.
    if (relativeImport || alias || workspace) {
      const resolved = ts.resolveModuleName(specifier, resolve(repo, file), options, host,
        caches.get(options)).resolvedModule;
      if (resolved) {
        const target = repoPath(resolved.resolvedFileName);
        if (!nodeModulesPackage.test(target)) {
          if (hasFile(target)) result = { kind: 'file', path: target, extension: resolved.extension };
          else if (trackedOnly) result = { kind: 'missing' };
        }
      } else {
        const asset = trackedAsset(file, specifier, options);
        // The exact tree has no installed dependency blobs. Workspace links are
        // projected to their actual tracked directories by repoPath.
        const externalPackage = !asset && !relativeImport && !workspace && mapsToExternalPackage(specifier, alias, options);
        if (asset) result = { kind: 'asset', path: asset };
        else if (!externalPackage && (trackedOnly || !ignoredOnDisk(file, specifier, options))) result = { kind: 'missing' };
      }
    }
    known.set(key, result);
    return result;
  };
  // An uncommitted producer can import files that no revision has yet. Landing
  // one of them must not count as a change to what the packet itself resolves.
  const probeResolutions = new Map();
  const probeCaches = new Map();
  const resolveProbe = (file, specifier) => {
    const options = optionsFor(file);
    if (!probeCaches.has(options)) probeCaches.set(options, ts.createModuleResolutionCache(repo, name => name, options));
    observing = undefined;
    try {
      return resolveImport(file, specifier, probeResolutions, probeCaches);
    } finally {
      observing = observe;
    }
  };
  const quoted = specifier => ["'", '"', '\\'].map(end => specifier + end);
  const bareSource = file => file.replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, '');
  // The specifier a wildcard mapping gives this file, wherever its target has the star.
  const wildcardSpecifier = (pattern, target, file) => {
    const [head, tail] = target.split('*');
    const own = bareSource(file);
    const end = tail === undefined ? tail : bareSource(tail);
    if (end === undefined || !own.startsWith(head) || !own.endsWith(end) || own.length < head.length + end.length) return [];
    return quoted(pattern.replace('*', () => own.slice(head.length, own.length - end.length)));
  };
  // The package specifiers that load this file. The bare package name also
  // matches every importer of its other modules.
  const packageSpecifiers = (file, { name, dir }) => {
    const manifest = ts.parseConfigFileTextToJson(`${dir}/package.json`, read(`${dir}/package.json`)).config;
    const targets = value => typeof value === 'string' ? [value] : Object.values(value ?? {}).flatMap(targets);
    const { exports = [manifest.main ?? './index', manifest.module, manifest.types, manifest.browser] } = manifest;
    const subpaths = Object.keys(exports).some(key => key.startsWith('.')) ? exports : { '.': exports };
    const path = posix.relative(dir, file);
    const own = bareSource(path);
    return Object.entries(subpaths).flatMap(([subpath, declaration]) => {
      const specifier = name + subpath.slice(1);
      const loaded = targets(declaration).map(target => posix.normalize(target));
      if (subpath.includes('*')) return loaded.flatMap(target => wildcardSpecifier(specifier, target, path));
      return loaded.some(target => [own, own.replace(/\/index$/u, '')].includes(bareSource(target))) ? quoted(specifier) : [];
    });
  };
  // Default imports need not spell the export name or a filename. Include exact
  // tsconfig aliases and the owning workspace's public package spelling.
  let exactAliases;
  const wildcardAliases = new Map();
  // Match a module stem at a path boundary, not a keyword such as "new"
  // throughout every function body. Include extensions, index paths, escaped
  // characters and any suffix a TypeScript wildcard alias appends.
  const moduleEndings = new Set(["'", '"', '.', '/', '\\']);
  const moduleSearchTerms = file => {
    if (!exactAliases) {
      exactAliases = new Map();
      for (const config of configPaths) {
        const options = optionsFor(config);
        for (const [alias, targets] of Object.entries(options.paths ?? {})) {
          if (alias.includes('*')) {
            const base = ts.getPathsBasePath(options, host);
            for (const target of targets) {
              const path = repoPath(resolve(base, target));
              wildcardAliases.set(alias + '\0' + path, [alias, path]);
            }
            const suffix = alias.slice(alias.indexOf('*') + 1);
            if (suffix) moduleEndings.add(suffix);
            continue;
          }
          const target = resolveImport(config, alias);
          if (target.kind !== 'file') continue;
          if (!exactAliases.has(target.path)) exactAliases.set(target.path, new Set());
          exactAliases.get(target.path).add(alias);
        }
      }
    }
    const stem = stemOf(file);
    const terms = [...moduleEndings].map(ending => stem + ending);
    terms.push(...exactAliases.get(file) ?? []);
    for (const [alias, target] of wildcardAliases.values()) terms.push(...wildcardSpecifier(alias, target, file));
    let owner;
    for (const [name, dir] of workspaces) {
      if (file.startsWith(`${dir}/`) && (!owner || dir.length > owner.dir.length)) owner = { name, dir };
    }
    if (owner) terms.push(...packageSpecifiers(file, owner));
    return [...new Set(terms)];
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
    return candidates.find(hasFile);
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
  const ownTables = new Map();
  const ownExports = file => {
    if (ownTables.has(file)) return ownTables.get(file);
    const own = exportTable(file, read(file), resolveImport);
    ownTables.set(file, own);
    return own;
  };
  const STAR = /^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/gmu;
  // Barrels re-export many modules: read each re-export level in one Git batch, not one process per file.
  // The textual star scan only batches I/O; the parsed tables still decide every verdict.
  const prefetchedExports = new Set();
  const prefetchExportClosure = files => {
    for (let level = files.filter(file => !prefetchedExports.has(file)); level.length;) {
      prefetch(level);
      for (const file of level) prefetchedExports.add(file);
      level = [...new Set(level.filter(file => blobs.has(file) && EXPORT_PARSED.test(file)).flatMap(file =>
        [...read(file).matchAll(STAR)].map(match => resolveImport(file, match[1]))
          .filter(target => target.kind === 'file').map(target => target.path)))].filter(file => !prefetchedExports.has(file));
    }
  };
  // Every name a module exports, through its star re-exports (default is never re-exported by `*`).
  const exportTables = new Map();
  const exportsOf = (file, seen = new Set()) => {
    if (exportTables.has(file)) return exportTables.get(file);
    const own = ownExports(file);
    const table = { names: new Set(own.names), unknown: own.unknown, unparsed: own.unparsed };
    if (seen.has(file)) return table;
    seen.add(file);
    prefetchExportClosure(own.stars);
    for (const star of own.stars) {
      const inner = exportsOf(star, seen);
      for (const name of inner.names) if (name !== 'default') table.names.add(name);
      if (inner.unknown) table.unknown = true;
      table.unparsed ??= inner.unparsed;
    }
    exportTables.set(file, table);
    return table;
  };
  // true, false, or undefined when an unparsed module could supply it. A file whose text never
  // spells the name and has no star re-export cannot export it, so most barrel members are never parsed.
  // `inputs` collects the files that decide the answer: the path to an export, or every file that lacks it.
  const findExportName = (file, name, seen, visit, inputs = []) => {
    if (seen.has(file)) return false;
    seen.add(file);
    visit?.(file);
    inputs.push(file);
    if (deferExports?.(file) || !EXPORT_PARSED.test(file)) return undefined;
    const text = read(file);
    if (!text.includes(name) && !/export\s*\*/u.test(text)) return false;
    const own = ownExports(file);
    if (own.names.has(name)) return true;
    let result = own.unknown ? undefined : false;
    if (name === 'default') return result;
    const siblings = inputs.length;
    for (const star of own.stars) {
      const mark = inputs.length;
      const inner = findExportName(star, name, seen, visit, inputs);
      if (inner === true) {
        inputs.splice(siblings, mark - siblings);
        return true;
      }
      if (inner === undefined) result = undefined;
    }
    return result;
  };
  const generatedImportTargets = (file, specifier, name, { owns, packageOutput }) => {
    const target = resolveImport(file, specifier);
    if (target.kind === 'file') {
      const generated = [];
      if (name) findExportName(target.path, name, new Set(), path => {
        if (owns(path)) generated.push(path);
      });
      return generated;
    }
    if (target.kind !== 'missing') return [];
    const workspace = packageName(specifier);
    const root = workspaces.get(workspace);
    const projected = root && packageOutput?.({ root, subpath: '.' + specifier.slice(workspace.length), read });
    if (projected) return [projected];
    // A missing module has no target in this revision. Let the same resolver
    // consider registered output paths without treating them as real imports.
    const generated = ts.resolveModuleName(specifier, resolve(repo, file), optionsFor(file), {
      ...host,
      fileExists: value => host.fileExists(value) || owns(repoPath(value)),
      directoryExists: () => true,
    }).resolvedModule;
    const path = generated && repoPath(generated.resolvedFileName);
    return path && owns(path) ? [path] : [];
  };
  // The committed tree is immutable for this view. Only memoize complete
  // traversals, since a nested lookup may have skipped a barrel on a cycle.
  const lookedUpExports = new Map();
  const exportsName = (file, name, reads) => {
    let names = lookedUpExports.get(file);
    if (!names) {
      names = new Map();
      lookedUpExports.set(file, names);
    }
    if (!names.has(name)) {
      const inputs = [];
      names.set(name, { exported: findExportName(file, name, new Set(), undefined, inputs), inputs });
    }
    const { exported, inputs } = names.get(name);
    reads?.push(inputs);
    return exported;
  };
  // Every file whose text can change the names a module exports.
  const exportFiles = file => {
    const files = new Set([file]);
    for (const path of files) if (blobs.has(path)) for (const star of ownExports(path).stars) files.add(star);
    return files;
  };
  const workspaceExport = specifier => {
    const name = packageName(specifier);
    const exports = sourceExports.get(name);
    if (!exports) return undefined;
    const subpath = specifier.length === name.length ? '.' : `.${specifier.slice(name.length)}`;
    return matchPackageExport(exports, subpath);
  };
  // Imports that must resolve, with the named bindings they read from their module.
  const importsOf = (file, warnOnParseError, withParents = true) => {
    const source = sourceFile(file, read(file), withParents);
    if (warnOnParseError && source.parseDiagnostics.length) {
      warnOnParseError(file);
      return null;
    }
    const imports = [];
    // The dependency graph usually needs only forward edges. Attach the
    // parser's parent links when an import needs its enclosing callback or scope.
    const ensureParents = () => {
      if (withParents) return;
      ts.setParentRecursive(source, false);
      withParents = true;
    };
    // A locally bound require (notably createRequire(new URL(...))) has its own base.
    // Only Node's implicit module require resolves from this file.
    let requireScopes;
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
    const isModuleRequire = node => {
      if (!requireScopes) {
        ensureParents();
        requireScopes = new Set();
        collectRequireBindings(source);
      }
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
      } else if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const { text: specifier } = node.arguments[0];
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          ensureParents();
          imports.push({ specifier, names: [], callback: callbackOwner(node) });
        } else if (isRequire(node.expression) && isModuleRequire(node)) {
          imports.push({ specifier, names: [], callback: undefined });
        }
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
  // Bare calls and member probes both search the same dirty producer text.
  const memberDemand = new Map();
  const matchesForMember = name => {
    let matches = memberDemand.get(name);
    if (!matches) memberDemand.set(name, matches = new Map());
    return matches;
  };
  const dirtyTextContains = (file, text, name, matches) => {
    let contains = matches.get(file);
    if (contains === undefined) {
      contains = text.includes(name);
      matches.set(file, contains);
    }
    return contains;
  };
  const matchesDirtyMemberDemand = (name, producers) => {
    const matches = matchesForMember(name);
    for (const [file, text] of producers) {
      if (dirtyTextContains(file, text, name, matches)) return true;
    }
    return false;
  };

  const checkoutText = new Map();
  const checkoutRoot = realpathSync(repo);
  const dirtyText = file => {
    if (!changedOnDisk(file)) {
      observeWorkingSource(observe, file, null);
      return undefined;
    }
    if (!checkoutText.has(file)) {
      let text = readWorkingSource(repo, checkoutRoot, file);
      if (observe) observeWorkingSource(observe, file, sourceDigest(text));
      if (text === read(file)) text = undefined;
      const diagnostic = text === undefined || !EXPORT_PARSED.test(file) ? undefined : sourceFile(file, text).parseDiagnostics[0];
      checkoutText.set(file, { text, diagnostic });
    }
    const { text, diagnostic } = checkoutText.get(file);
    if (diagnostic) throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    return text;
  };

  const probeKey = node => `${node.pos}:${node.end}:${node.kind}`;

  // Plan a closed probe only when an imported producer differs on disk.
  // Include named re-exports, so a barrel never owns a member's verdict.
  const planStrandedMembers = (source, imports, found) => {
    if (!/\.[cm]?tsx?$/u.test(source.fileName)) return;
    const files = new Set([source.fileName]);
    const dirty = new Map();
    const seen = new Set();
    let pending = [];
    const enqueue = (file, name) => {
      const key = `${file}\0${name}`;
      if (seen.has(key) || !EXPORT_PARSED.test(file)) return;
      seen.add(key);
      files.add(file);
      pending.push([file, name]);
    };
    for (const { target, names } of imports) {
      if (target.kind !== 'file') continue;
      if (!names.length) enqueue(target.path, '');
      for (const name of names) enqueue(target.path, name);
    }
    // Batch only the named edges in use. A barrel can expose thousands more.
    while (pending.length) {
      const level = pending;
      pending = [];
      for (const [file, name] of level) {
        const text = dirtyText(file);
        if (text !== undefined) dirty.set(file, text);
        if (!name) continue;
        const table = ownExports(file);
        const forwarded = table.reexports.get(name);
        if (forwarded) enqueue(...forwarded);
        else if (!table.names.has(name) && name !== 'default') {
          for (const star of table.stars) if (exportsName(star, name) === true) enqueue(star, name);
        }
      }
      if (pending.length) prefetchExportClosure([...new Set(pending.map(([file]) => file))]);
    }
    if (!dirty.size) return;
    const propertyName = node => ts.isPropertyAccessExpression(node) ? node.name
      : ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression
      : ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) ? node.propertyName ?? node.name
      : ts.isIndexedAccessTypeNode(node) && ts.isLiteralTypeNode(node.indexType) ? node.indexType.literal
      : (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) ? node.name : undefined;
    // One text hit justifies the compiler probe. Once it is needed, let the
    // committed type eliminate healthy members before scanning producer text.
    const probes = new Map();
    const collect = node => {
      const name = propertyName(node);
      if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))
          && (probes.size || matchesDirtyMemberDemand(name.text, dirty))) probes.set(probeKey(node), name.text);
      ts.forEachChild(node, collect);
    };
    collect(source);
    if (!probes.size) return;
    // Read the probe's closed source set before the compiler requests individual files.
    prefetch([...files]);

    return { file: source.fileName, files, dirty, probes, found, options: optionsFor(source.fileName) };
  };

  // Retain syntax only from the preceding probe within one options group.
  // Each program still resolves its own closed imports and types.
  const memberSources = new Map();
  const compileMemberProbes = (plans, overlay, share) => {
    const options = { ...plans[0].options, noResolve: true, noLib: true, types: [], strict: true };
    const roots = new Map();
    for (const plan of plans) for (const file of plan.files) {
      roots.set(resolve(repo, file), { file, text: overlay?.get(file) ?? read(file) });
    }
    for (const name of memberSources.keys()) if (!roots.has(name)) memberSources.delete(name);
    const consumers = new Map(plans.map(plan => [plan.file, plan]));
    let sharedScopeChanged = false;
    const containsAmbientModule = node => (ts.isModuleDeclaration(node)
      && (ts.isStringLiteral(node.name) || Boolean(node.flags & ts.NodeFlags.GlobalAugmentation)))
      || ts.forEachChild(node, containsAmbientModule);
    const host = ts.createCompilerHost(options);
    host.getCurrentDirectory = () => repo;
    host.getSourceFile = (name, _languageVersion, _onError, fresh) => {
      const entry = roots.get(name);
      if (!entry) return undefined;
      // The compiler binder sets parent links before the checker visits members.
      let source = memberSources.get(name);
      if (fresh || !source || source.text !== entry.text) {
        source = sourceFile(name, entry.text);
        memberSources.set(name, source);
      }
      // Script globals, ambient modules, and explicit references require the
      // original per-consumer scope. Invalidate the combined program before use.
      if (share && (!ts.isExternalModule(source) || source.referencedFiles.length
        || source.typeReferenceDirectives.length || source.libReferenceDirectives.length || containsAmbientModule(source))) sharedScopeChanged = true;
      return source;
    };
    host.resolveModuleNames = (names, name) => names.map(specifier => {
      const entry = roots.get(name);
      if (!entry) return undefined;
      const target = resolveProbe(entry.file, specifier);
      plans[0].resolvedEdges?.push([entry.file, specifier, target]);
      if (target.kind !== 'file') return undefined;
      const resolvedFileName = resolve(repo, target.path);
      if (!roots.has(resolvedFileName)) return undefined;
      if (share && consumers.has(target.path)) {
        const consumer = consumers.get(entry.file);
        if (!consumer?.files.has(target.path)) sharedScopeChanged = true;
      }
      return { resolvedFileName, extension: target.extension };
    });
    const program = ts.createProgram([...roots.keys()], options, host);
    if (sharedScopeChanged) return;
    const checker = program.getTypeChecker();
    return {
      visit(plan, probes, visit) {
        const walk = node => {
          const key = probeKey(node);
          const name = probes.get(key);
          if (name !== undefined) {
            const type = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? checker.getTypeAtLocation(node.expression)
              : ts.isIndexedAccessTypeNode(node) ? checker.getTypeFromTypeNode(node.objectType)
              : ts.isBindingElement(node) ? checker.getTypeAtLocation(node.parent)
              : checker.getContextualType(node.parent);
            const member = type && checker.getPropertyOfType(checker.getNonNullableType(type), name);
            visit(key, type, member);
          }
          ts.forEachChild(node, walk);
        };
        walk(program.getSourceFile(resolve(repo, plan.file)));
      },
      originalFile: name => roots.get(name)?.file,
    };
  };

  const findMissingMembers = (plans, share) => {
    const committed = compileMemberProbes(plans, undefined, share);
    if (!committed) return;
    const missingPlans = new Map();
    for (const plan of plans) {
      const missing = new Map();
      committed.visit(plan, plan.probes, (key, type, member) => {
        if (type && !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) && !member
          && matchesDirtyMemberDemand(plan.probes.get(key), plan.dirty)) missing.set(key, plan.probes.get(key));
      });
      if (missing.size) missingPlans.set(plan, missing);
    }
    return missingPlans;
  };

  const findStrandedMembers = (plans, share) => {
    // Return only missing member keys so the committed compiler graph can be
    // collected before constructing the dirty graph for those consumers.
    const missingPlans = findMissingMembers(plans, share);
    if (!missingPlans) return false;
    if (!missingPlans.size) return true;
    const working = compileMemberProbes([...missingPlans.keys()], plans[0].dirty, share);
    if (!working) return false;
    const findings = [];
    for (const [plan, missing] of missingPlans) {
      working.visit(plan, missing, (key, _type, member) => {
        const producer = member?.declarations?.map(node => working.originalFile(node.getSourceFile().fileName))
          .find(file => plan.dirty.has(file));
        if (!producer) return;
        const name = plan.probes.get(key);
        const keyForMember = `${plan.file}\0member\0${name}\0${producer}`;
        const finding = `uncommitted producer member: ${label(`${plan.file} uses ${name} from ${producer}`)}`;
        findings.push({ found: plan.found, key: keyForMember, finding });
      });
    }
    for (const { found, key, finding } of findings) found.set(key, finding);
    return true;
  };

  // A moved parent can invalidate one consumer without changing another's
  // closed compiler program. Re-plan every probe, including checkout reads.
  // Replay only a clean individual result, never a checker or a bound AST.
  const checkIndividual = plan => {
    const cache = observe?.memberProbes;
    if (!cache) return findStrandedMembers([plan], false);
    const inputs = {
      options: plan.options,
      roots: [...plan.files].map(file => [file, blobOf(file), plan.dirty.has(file) ? observe.workingSources.get(file) : null]),
    };
    const previous = cache.get(plan.file);
    if (previous && isDeepStrictEqual(previous.inputs, inputs)
      && previous.edges.every(([file, specifier, target]) => isDeepStrictEqual(resolveProbe(file, specifier), target))) return;
    plan.resolvedEdges = [];
    if (findStrandedMembers([plan], false) && !plan.found.size)
      cache.set(plan.file, { inputs, edges: plan.resolvedEdges });
  };

  const runMemberProbes = (plans, onFailure) => {
    const byOptions = new Map();
    for (const plan of plans) {
      const groups = byOptions.get(plan.options) ?? new Map();
      byOptions.set(plan.options, groups);
      const key = [...plan.files].filter(file => file !== plan.file).sort().join('\0');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(plan);
    }
    for (const groups of byOptions.values()) {
      for (const batch of groups.values()) {
        if (batch.length > 1 && batch.every(({ file, dirty }) => !dirty.has(file))) {
          try {
            if (findStrandedMembers(batch, true)) continue;
          } catch (error) {
            console.warn(`[commit-producer-closure] retrying compiler member checks individually: ${error.message}`);
          }
        }
        for (const plan of batch) {
          try {
            checkIndividual(plan);
          } catch (error) {
            onFailure(plan, error);
          }
        }
      }
      memberSources.clear();
    }
  };

  // Check bare calls only when the packet also changes an imported local producer.
  // A one-file binder distinguishes an omitted import from a local or parameter shadow.
  const findMissingBindings = (source, imports, changed, found, checkUncommitted, reads) => {
    if (checkUncommitted) {
      prefetch(imports.filter(({ target }) => target.kind === 'file' && changedOnDisk(target.path))
        .map(({ target }) => target.path));
    }
    const producers = imports.filter(({ target }) => target.kind === 'file' && (changed.has(target.path) || checkUncommitted && dirtyText(target.path) !== undefined));
    const liveTables = new Map();
    if (!producers.length) return;
    const options = { allowJs: true, noResolve: true, noLib: true, types: [] };
    const host = ts.createCompilerHost(options);
    host.getSourceFile = name => name === source.fileName ? source : undefined;
    let checker;
    const unresolved = new Set();
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        checker ??= ts.createProgram([source.fileName], options, host).getTypeChecker();
        const name = node.expression.text;
        if (!unresolved.has(name) && !checker.getSymbolAtLocation(node.expression)) {
          unresolved.add(name);
          for (const { target, specifier } of producers) {
            if (changed.has(target.path) && exportsName(target.path, name, reads) === true) {
              found.set(`${source.fileName}\0binding\0${name}\0${specifier}`,
                `missing binding: ${label(`${source.fileName} calls ${name} from ${specifier}`)}`);
              break;
            }
            if (!checkUncommitted) continue;
            const text = dirtyText(target.path);
            if (!text || !dirtyTextContains(target.path, text, name, matchesForMember(name))) continue;
            if (!liveTables.has(target.path)) liveTables.set(target.path, exportTable(target.path, text, resolveProbe));
            if (liveTables.get(target.path).names.has(name) && exportsName(target.path, name) === false) {
              found.set(`${source.fileName}\0binding\0${name}\0${specifier}`,
                `uncommitted producer export: ${label(`${source.fileName} calls ${name} from ${target.path}`)}`);
              break;
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  };
  // Findings keyed per missing name, so an inherited break never masks a new one in the same import.
  // `rootReads` receives, per root, the groups of files whose text decided its findings.
  const findings = (roots, { localOnly = false, changed = new Set(), checkUncommitted = false, generatedModuleTables, reverse,
    rootReads = new Map() } = {}) => {
    const found = new Map();
    prefetch(roots);
    const memberPlans = [];
    const recoverUncommitted = (file, resolved, error, source) => {
      console.warn(`[commit-producer-closure] skipped uncommitted producer checks for ${file}: ${error.message}`);
      if (localOnly) findMissingBindings(source ?? importsOf(file)?.source, resolved, changed, found, false, rootReads.get(file));
    };
    const planned = roots.filter(file => blobs.has(file)).map(file => {
      const reads = [[file]];
      rootReads.set(file, reads);
      const parsed = importsOf(file, reverse?.warn);
      if (!parsed) return [file, []];
      const { source, imports } = parsed;
      const resolved = [];
      // A verified module table has no authored producer bindings or member
      // uses. Still resolve every edge and check exports on both revisions.
      const table = generatedModuleTables?.has(file);
      const additionalProbes = [];
      for (const { specifier, names } of imports) {
        if (reverse) {
          const candidates = names.filter(name => reverse.names.has(name));
          if (!candidates.length && !reverse.deleted.size) continue;
          const previous = reverse.before.resolveImport(file, specifier);
          if (previous.path) reads[0].push(previous.path);
          if (previous.kind !== 'file') continue;
          const known = candidates.filter(name => reverse.before.exportsName(previous.path, name, reads) === true);
          if (known.length || reverse.deleted.has(previous.path))
            resolved.push({ specifier, names: known, target: resolveImport(file, specifier) });
          continue;
        }
        const local = specifier.startsWith('.') || specifier.startsWith('@/');
        if (localOnly && !local) {
          const match = workspaceExport(specifier);
          if (match === null || (match && match.declaration == null)) {
            resolved.push({ specifier, names: [], target: { kind: 'missing' } });
            continue;
          }
          // Declaration-only exports still need the compiler and generated outputs.
          if (!match || !hasSource(match.declaration)) {
            if (checkUncommitted && !table) additionalProbes.push({ specifier, names });
            continue;
          }
        }
        resolved.push({ specifier, names, target: resolveImport(file, specifier) });
      }
      for (const { target } of resolved) if (target.path) reads[0].push(target.path);
      if (table || deferExports) return [file, resolved];
      if (checkUncommitted) {
        try {
          const diagnostic = source.parseDiagnostics[0];
          if (diagnostic) throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
          const probes = [...resolved, ...additionalProbes.map(edge => ({ ...edge, target: resolveImport(file, edge.specifier) }))];
          // The dirty probes also traverse named exports. Read their barrels before either
          // probe can fall back to one synchronous Git process per member.
          prefetchExportClosure([...new Set(probes
            .filter(({ target, names }) => target.kind === 'file' && names.length).map(({ target }) => target.path))]);
          const checked = new Map();
          findMissingBindings(source, probes, changed, checked, true, reads);
          const memberPlan = planStrandedMembers(source, probes, checked);
          if (memberPlan) memberPlans.push({ ...memberPlan, resolved });
          else for (const [key, finding] of checked) found.set(key, finding);
        } catch (error) {
          recoverUncommitted(file, resolved, error, source);
        }
      } else if (localOnly) findMissingBindings(source, resolved, changed, found, false, reads);
      // The broad scope may visit most of the tree. Retain the import edges,
      // but release each parent-linked AST as soon as its edges are extracted.
      return [file, resolved];
    });
    runMemberProbes(memberPlans, (plan, error) => {
      plan.found.clear();
      recoverUncommitted(plan.file, plan.resolved, error);
    });
    for (const plan of memberPlans) for (const [key, finding] of plan.found) found.set(key, finding);
    prefetchExportClosure([...new Set(planned.flatMap(([, imports]) => imports
      .filter(({ target, names }) => target.kind === 'file' && names.length).map(({ target }) => target.path)))]);
    for (const [file, imports] of planned) {
      for (const { specifier, names, target } of imports) {
        if (target.kind === 'missing') {
          if (deferExports) continue;
          found.set(`${file}\0${specifier}\0`, `missing module: ${label(`${file} -> ${specifier}`)}`);
          continue;
        }
        if (target.kind !== 'file' || !names.length) continue;
        for (const name of names) if (exportsName(target.path, name, rootReads.get(file)) === false)
          found.set(`${file}\0${specifier}\0${name}`, `missing export: ${label(`${file} imports { ${name} } from ${specifier}`)}`);
      }
    }
    return found;
  };

  // Generator and plugin walks overlap on the same revision. Share only the
  // resolved runtime edges, never an AST or a walk's decision to follow one.
  const runtimeTargets = new Map();
  const importTargets = (file, runtimeOnly) => {
    if (runtimeOnly && runtimeTargets.has(file)) return runtimeTargets.get(file);
    const targets = [];
    for (const { specifier, names, typeNames, callback } of importsOf(file, undefined, false).imports) {
      if (runtimeOnly && typeNames && typeNames.length === names.length) continue;
      const target = resolveImport(file, specifier);
      if (target.kind === 'file' || target.kind === 'asset') targets.push(callback ? { ...target, callback } : target);
    }
    if (runtimeOnly) runtimeTargets.set(file, targets);
    return targets;
  };
  return { tree: rev, blobs, read, prefetch, resolveImport, optionsFor, workspaces, exportsOf, exportsName, exportFiles, generatedImportTargets, moduleSearchTerms, findings, importsOf, importTargets, sourceExports, configPaths };
}

export function commitChangedPaths({ repo, base, tree, git = gitIn(repo) }) {
  const records = nul(git(['diff-tree', '-r', '-z', '--no-renames', '--name-status', base, tree]));
  const paths = [];
  for (let index = 0; index < records.length; index += 2) paths.push({ status: records[index], path: records[index + 1] });
  return paths;
}

export function rootsDependingOnSources({ roots, changed, view, follow = () => true, ignoreEdge, matched, runtimeOnly }) {
  if (!roots.length || !changed.length) return [];
  const parents = new Map();
  let frontier = roots.filter(path => COMMIT_SOURCE_PATH.test(path));
  const seen = new Set(frontier);
  while (frontier.length) {
    view.prefetch(frontier);
    const next = [];
    for (const file of frontier) {
      for (const target of view.importTargets(file, runtimeOnly)) {
        // A terminal dependency can still make its importer stale. An import
        // unreachable in this writer's mode is absent from both directions.
        if (ignoreEdge?.(target.path, file, target.callback)) continue;
        const readers = parents.get(target.path);
        if (readers) readers.add(file);
        else parents.set(target.path, new Set([file]));
        if (target.kind !== 'file' || seen.has(target.path) || !COMMIT_SOURCE_PATH.test(target.path)
          || !follow(target.path, file, target.callback)) continue;
        seen.add(target.path);
        next.push(target.path);
      }
    }
    frontier = next;
  }
  const affected = new Set(changed);
  if (matched) for (const file of changed) {
    if (parents.has(file)) matched.add(file);
  }
  for (const file of affected) {
    for (const importer of parents.get(file) ?? []) affected.add(importer);
  }
  return roots.filter(file => affected.has(file));
}

/** Check packet sources and importers of exports the packet removes from the resulting tree.
 * With `recheck`, repeat only what files moved since the recorded passing check can affect. */
export function commitLocalImportClosure({ repo, base, tree, observe, roots, generatedModuleTables, registeredOutput, checkUncommitted = true, recheck,
  readView = createRevisionViewReader(repo, { trackedOnly: true, observe }) }) {
  const paths = commitChangedPaths({ repo, base, tree });
  const faults = localImportFaults({ repo, base, tree, readView, paths, roots, generatedModuleTables, checkUncommitted, observe, recheck });
  const generatedImports = new Set();
  if (registeredOutput && faults.keys.size) {
    const before = readView(base);
    const after = readView(tree);
    const sourceImports = new Map();
    for (const key of faults.keys.keys()) {
      const [file, specifier, name, detail] = key.split('\0');
      if (name === undefined || detail !== undefined || !faults.options.changed.has(file)) continue;
      if (!sourceImports.has(file)) sourceImports.set(file, before.blobs.has(file) ? before.importsOf(file).imports : []);
      if (sourceImports.get(file).some(edge => edge.specifier === specifier && (!name || edge.names.includes(name)))) continue;
      for (const path of after.generatedImportTargets(file, specifier, name, registeredOutput)) generatedImports.add(path);
    }
  }
  const sources = paths.filter(({ status, path }) => status !== 'A' && COMMIT_SOURCE_PATH.test(path));
  if (sources.length) {
    const warned = new Set();
    const warn = (file, reason = 'could not parse source') => {
      if (warned.has(file)) return;
      warned.add(file);
      console.warn(`[commit-producer-closure] skipped reverse import checks for ${label(file)}: ${reason}`);
    };
    const before = readView(base);
    const after = readView(tree);
    const reverse = removedImportTargets({ sources, before, after, warn, observe, recheck });
    const importers = recheck ? recheckedImporters({ repo, after, reverse, observe, recheck })
      : reverseImportCandidates({ repo, after, terms: reverse.terms, observe });
    const broken = after.findings(importers, { reverse: { ...reverse, before, warn }, rootReads: observe?.importerReads });
    if (observe) observe.removedTerms = reverse.terms;
    for (const [key, finding] of broken) faults.keys.set(key, finding);
    // Rendering drops a removed module from generated importers. It cannot repair an authored one.
    const stranded = [...broken.keys()].map(key => key.split('\0', 1)[0]);
    if (registeredOutput && stranded.every(registeredOutput.owns)) for (const path of stranded) generatedImports.add(path);
  }
  const packageRoots = new Set(paths.filter(({ path, status }) => status !== 'A' && posix.basename(path) === 'package.json')
    .map(({ path }) => posix.dirname(path)));
  if (packageRoots.size) {
    const before = readView(base);
    const after = readView(tree);
    const terms = changedWorkspaceExportTerms(packageRoots, before, after);
    const roots = reverseImportCandidates({ repo, after, terms, observe });
    if (roots.length) {
      const options = { localOnly: true };
      const rootReads = new Map();
      const findings = after.findings(roots, { ...options, rootReads });
      removeInheritedFindings(findings, before, options, rootReads);
      addReads(observe?.importerReads, rootReads);
      for (const [key, finding] of findings) faults.keys.set(key, finding);
    }
  }
  return { findings: [...faults.keys.values()].sort(), generatedImports };
}

/** Imports of registered generated outputs that the outputs in this tree do not export. */
export function generatedOutputImportFindings({ repo, tree, generated, manifests = [] }) {
  // Outputs may import build files that Git ignores, so no committed tree contains them.
  const view = createRevisionViewReader(repo)(tree);
  const outputs = new Set(nul(gitIn(repo)(['ls-tree', '-r', '-z', '--name-only', '--full-tree', tree]))
    .filter(path => COMMIT_SOURCE_PATH.test(path) && generated(path)));
  // A specifier ends in the output's own name, or is a package export that points at it. Barrels that
  // forward an output are its importers. Their consumers are judged when an output drops a name.
  const terms = new Set();
  const addSpecifier = specifier => { for (const quote of ["'", '"']) terms.add(specifier + quote); };
  for (const path of outputs) for (const ending of ['', '.js', '.mjs', '.cjs', '.jsx', posix.extname(path)]) {
    addSpecifier(`/${stemOf(path)}${ending}`);
  }
  for (const [name, dir] of view.workspaces) {
    const owned = [...outputs].find(path => path.startsWith(`${dir}/`));
    if (!owned) continue;
    for (const key of Object.keys(view.sourceExports.get(name) ?? {})) {
      if (!key.startsWith('.') || key.includes('*')) continue;
      const specifier = name + key.slice(1);
      if (outputs.has(view.resolveImport(owned, specifier).path)) addSpecifier(specifier);
    }
  }
  const importers = reverseImportCandidates({ repo, after: view, terms });
  view.prefetch(importers);
  const findings = new Set();
  for (const file of importers) {
    for (const { specifier, names } of view.importsOf(file)?.imports ?? []) {
      const target = view.resolveImport(file, specifier);
      if (target.kind !== 'file' || !outputs.has(target.path)) continue;
      for (const name of names) if (view.exportsName(target.path, name) === false)
        findings.add(`missing export: ${label(`${file} imports { ${name} } from ${specifier}`)}`);
    }
  }
  // A generated package manifest owns its subpaths. Resolve each distinct one before parsing any importer.
  for (const [name, dir] of view.workspaces) {
    if (!manifests.includes(`${dir}/package.json`)) continue;
    let matches = '';
    try {
      matches = gitIn(repo)(['grep', '-z', '-h', '-o', '-I', '-E', `['"]${name}/[^'"[:space:]]+['"]`, view.tree, '--', ...SOURCE_GLOBS]);
    } catch (error) {
      if (error.status !== 1) throw error; // 1: no match
    }
    // A wildcard can still match a removed subpath, so its target has to exist as well.
    const missing = new Set([...new Set(matches.split(/[\0\n]/u).filter(Boolean))]
      .filter(match => view.resolveImport(`${dir}/package.json`, match.slice(1, -1)).kind === 'missing'));
    const importers = reverseImportCandidates({ repo, after: view, terms: missing });
    for (const [key, finding] of view.findings(importers, { localOnly: true })) {
      const [, specifier, missingName] = key.split('\0');
      if (missingName === '' && specifier.startsWith(`${name}/`)) findings.add(finding);
    }
  }
  return [...findings].sort();
}

export const observedRevisionInputChanged = (observe, { path, status }) => observe.files.has(path)
  || COMMIT_RESOLUTION_CONFIG.test(path)
  || (status === 'A' && [...observe.missingDirectories].some(dir => path.startsWith(dir + '/')));

function changedSourcesSpelling(git, tree, terms, changed) {
  if (!terms.size) return [];
  const paths = [...new Set(changed.filter(({ path, status }) => status !== 'D'
    && SOURCE_GLOBS.some(glob => path.endsWith(glob.slice(1)))).map(({ path }) => path))];
  if (!paths.length) return [];
  const patterns = [...terms].flatMap(term => ['-e', term]);
  try {
    return nul(git(['--literal-pathspecs', 'grep', '--threads=1', '-l', '-z', '-I', '-F', ...patterns, tree, '--', ...paths]))
      .map(match => match.slice(tree.length + 1));
  } catch (error) {
    if (error.status !== 1) throw error;
    return [];
  }
}

function workingSourcesChanged(repo, { workingSources }) {
  if (!workingSources.size) return false;
  const git = gitIn(repo);
  const dirty = new Set(nul(git(['--literal-pathspecs', 'diff', '--name-only', '-z', 'HEAD', '--', ...workingSources.keys()])));
  const checkoutRoot = realpathSync(repo);
  return [...workingSources].some(([file, digest]) =>
    (dirty.has(file) ? sourceDigest(readWorkingSource(repo, checkoutRoot, file)) : null) !== digest);
}

export function newCommitImportRecord({ files = [], memberProbes = new Map() } = {}) {
  return { files: new Set(files), missingDirectories: new Set(), reverseTerms: new Set(), workingSources: new Map(), memberProbes,
    rootReads: new Map(), importerReads: new Map(), removals: new Map(), removedTerms: new Set() };
}

const addReads = (record, reads) => {
  for (const [file, groups] of reads) record?.set(file, [...record.get(file) ?? [], ...groups]);
};

// The landed edits that leave every name their module exports in place. A
// producer that is still uncommitted is compared again, unless this text landed.
function editsKeepingExports(git, { workingSources }, paths, from, to) {
  const kept = new Set();
  if (!paths.length) return kept;
  const records = nul(git(['--literal-pathspecs', 'diff-tree', '-r', '-z', '--no-renames', from, to, '--', ...paths]));
  const edits = [];
  for (let index = 0; index < records.length; index += 2) {
    const [, , before, after, status] = records[index].split(' ');
    if (status === 'M') edits.push({ path: records[index + 1], before, after });
  }
  const contents = readBlobs(git, [...new Set(edits.flatMap(({ before, after }) => [before, after]))]);
  for (const { path, before, after } of edits) {
    const uncommitted = workingSources.get(path);
    if (uncommitted && uncommitted !== sourceDigest(contents.get(after))) continue;
    const table = oid => exportTable(path, contents.get(oid), (_, specifier) => ({ kind: 'file', path: specifier }));
    if (isDeepStrictEqual(table(before), table(after))) kept.add(path);
  }
  return kept;
}

// The recorded packet sources, importers and removed exports whose answer the
// moved paths can alter. Undefined means every import has to be read again,
// because module resolution itself may have changed.
function affectedImports({ git, observe, moved, from, to }) {
  if (observe.unstable || moved.some(row => COMMIT_RESOLUTION_CONFIG.test(row.path) || observe.compilerInputs?.has(row.path)
    || (!'MD'.includes(row.status) && observedRevisionInputChanged(observe, row)))) return undefined;
  const paths = new Set(moved.map(({ path }) => path));
  // Several imports share the file group of one export lookup.
  const groups = new Map();
  for (const group of [...observe.rootReads.values(), ...observe.importerReads.values()].flat()
    .concat([...observe.removals.values()].map(({ files }) => files))) {
    if (!groups.has(group)) groups.set(group, [...group].filter(path => paths.has(path)));
  }
  const read = [...new Set([...groups.values()].flat())].filter(path => !observe.rootReads.has(path) && !observe.removals.has(path));
  const kept = editsKeepingExports(git, observe, read, from, to);
  const reaches = group => groups.get(group).some(path => !kept.has(path));
  const touched = record => new Set([...record].filter(([file, reads]) => paths.has(file) || reads.some(reaches)).map(([file]) => file));
  return { roots: touched(observe.rootReads), importers: touched(observe.importerReads),
    removals: new Set([...observe.removals].filter(([, { files }]) => reaches(files)).map(([file]) => file)) };
}

/** After a passing check, name what later landings can affect, or return undefined to check everything. */
export function planCommitImportRecheck({ repo, prior, tree, moved }) {
  if (prior.importFindings.length) return undefined;
  const affected = affectedImports({ git: gitIn(repo), observe: prior.observe, moved, from: prior.tree, to: tree });
  if (!affected) return undefined;
  const observe = Object.fromEntries(Object.entries(prior.observe).map(([key, value]) => [key,
    key === 'memberProbes' ? value : value instanceof Map ? new Map(value) : value instanceof Set ? new Set(value) : value]));
  // The passing check already compared the other imports with uncommitted producers.
  observe.workingSources = new Map();
  return { observe, recheck: { ...affected, moved, removedTerms: prior.observe.removedTerms } };
}

const nothingAffected = affected => Boolean(affected) && Object.values(affected).every(({ size }) => !size);

export function recordedCommitImportInputsUnchanged({ repo, prior, tree, moved }) {
  const { observe } = prior;
  const git = gitIn(repo);
  return nothingAffected(affectedImports({ git, observe, moved, from: prior.tree, to: tree }))
    && !changedSourcesSpelling(git, tree, observe.reverseTerms, moved).length
    && !workingSourcesChanged(repo, observe);
}

export function canReuseCommitImportCheck({ git, base, prior, intervening }) {
  const { observe } = prior;
  // A possible new reverse importer invalidates the proof. Parse it during
  // ordinary preparation after releasing the publication lock.
  // The fast writer turn judges the new committed tree. Dirty producer reads
  // already guarded the initial preflight and cannot invalidate its Git inputs.
  return nothingAffected(affectedImports({ git, observe, moved: intervening, from: prior.base, to: base }))
    && !changedSourcesSpelling(git, base, observe.reverseTerms, intervening).length;
}

// Every finding key begins with the consumer path and a NUL. Only that
// consumer can produce the same finding on the parent revision.
function removeInheritedFindings(findings, before, options, record) {
  const consumers = new Set();
  for (const key of findings.keys()) consumers.add(key.slice(0, key.indexOf('\0')));
  const rootReads = new Map();
  for (const key of before.findings([...consumers], { ...options, rootReads }).keys()) findings.delete(key);
  addReads(record, rootReads);
}

// Only a resolved, authored export can be judged before rendering. Defer
// unresolved modules and generated exports, including those behind barrels.
export function authoredExportFindings({ repo, base, tree, generated }) {
  const paths = commitChangedPaths({ repo, base, tree }).filter(({ path }) => !generated(path));
  const readView = createRevisionViewReader(repo, { trackedOnly: true, deferExports: generated });
  const { keys } = localImportFaults({ repo, base, tree, paths, readView });
  return [...keys.values()].sort();
}

function localImportFaults({ repo, base, tree, readView, paths = commitChangedPaths({ repo, base, tree }), roots, generatedModuleTables, checkUncommitted = false,
  observe, recheck }) {
  const packetRoots = paths
    .filter(({ status, path }) => status !== 'D' && COMMIT_SOURCE_PATH.test(path)).map(({ path }) => path);
  roots ??= packetRoots;
  if (recheck) roots = roots.filter(file => recheck.roots.has(file));
  const options = { localOnly: true, changed: new Set(packetRoots), generatedModuleTables, checkUncommitted };
  const keys = roots.length ? readView(tree).findings(roots, { ...options, rootReads: observe?.rootReads }) : new Map();
  if (keys.size) removeInheritedFindings(keys, readView(base), options, observe?.rootReads);
  return { roots, options, keys };
}

// A repository scan is needed only for a removed module or a name absent from the new export
// table. Git grep supplies candidates; the shared parser and resolver establish the import edges.
function removedImportTargets({ sources, before, after, warn, observe, recheck }) {
  const result = { terms: new Set(), names: new Set(), deleted: new Set() };
  const stale = recheck ? sources.filter(({ path }) => recheck.removals.has(path)) : sources;
  before.prefetch(stale.map(({ path }) => path));
  after.prefetch(stale.map(({ path }) => path));
  const removals = observe?.removals ?? new Map();
  for (const source of stale) removals.set(source.path, removedExports({ source, before, after, warn, observe }));
  for (const { path } of sources) {
    for (const key of Object.keys(result)) for (const value of removals.get(path)[key]) result[key].add(value);
  }
  return result;
}

function removedExports({ source: { status, path }, before, after, warn, observe }) {
  const terms = new Set();
  const names = new Set();
  const deleted = new Set();
  const files = new Set([path]);
  const removal = { terms, names, deleted, files };
  const addModuleTerms = () => {
    for (const term of before.moduleSearchTerms(path)) terms.add(term);
  };
  if (before.blobs.get(path) === after.blobs.get(path)) return removal;
  if (status === 'D') {
    deleted.add(path);
    addModuleTerms();
  }
  if (!before.read(path)?.includes('export')) return removal;
  const previous = before.exportsOf(path);
  for (const file of before.exportFiles(path)) files.add(file);
  if (previous.unparsed) {
    if (observe) observe.unstable = true;
    warn?.(previous.unparsed);
  }
  if (!previous.names.size) return removal;
  const current = status === 'D' ? null : after.exportsOf(path);
  if (current) for (const file of after.exportFiles(path)) files.add(file);
  const removed = [...previous.names].filter(name => !current?.names.has(name));
  if (current?.unknown) {
    if (observe && (current.unparsed || removed.length)) observe.unstable = true;
    if (current.unparsed) warn?.(current.unparsed);
    else if (removed.length) warn?.(path, 'could not resolve all exports');
    return removal;
  }
  for (const name of removed) {
    names.add(name);
    if (name === 'default') addModuleTerms();
    else terms.add(name);
  }
  return removal;
}

// Recorded importers whose lookups moved, landed sources that spell a removed
// name, and every importer of a name that only this round removes.
function recheckedImporters({ repo, after, reverse, observe, recheck }) {
  const terms = new Set([...reverse.terms].filter(term => !recheck.removedTerms.has(term)));
  return [...new Set([
    ...recheck.importers,
    ...changedSourcesSpelling(gitIn(repo), after.tree, reverse.terms, recheck.moved),
    ...reverseImportCandidates({ repo, after, terms, observe }),
  ])];
}

// Resolution can change while the target module and every importer stay byte-identical.
function changedWorkspaceExportTerms(packageRoots, before, after) {
  const terms = new Set();
  for (const [name, root] of before.workspaces) {
    if (!packageRoots.has(root)) continue;
    const previous = before.sourceExports.get(name);
    const current = after.sourceExports.get(name);
    const keys = new Set(['.', ...Object.keys(previous ?? {}), ...Object.keys(current ?? {})]);
    for (const key of keys) {
      if (!key.startsWith('.')) continue;
      const star = key.indexOf('*');
      const oldTarget = star < 0 ? matchPackageExport(previous, key) : previous?.[key];
      const newTarget = star < 0 ? matchPackageExport(current, key) : current?.[key];
      if (JSON.stringify(oldTarget) === JSON.stringify(newTarget)) continue;
      const specifier = name + (star < 0 ? key.slice(1) : key.slice(1, star));
      if (star >= 0) terms.add(specifier);
      else for (const quote of ['"', "'"]) terms.add(specifier + quote);
    }
  }
  return terms;
}

function reverseImportCandidates({ repo, after, terms, observe }) {
  const roots = [];
  if (terms.size) {
    if (observe) for (const term of terms) observe.reverseTerms.add(term);
    try {
      const git = gitIn(repo);
      const args = [...terms].flatMap(term => ['-e', term]);
      const matches = git(['grep', '-l', '-z', '-I', '-F', ...args, after.tree, '--', ...SOURCE_GLOBS]);
      for (const match of nul(matches)) roots.push(match.slice(after.tree.length + 1));
    } catch (error) {
      if (error.status !== 1) throw error; // 1: no match
    }
  }
  return roots;
}

export function commitProducerClosure({ repo, base, tree, readView = createRevisionViewReader(repo), paths, observe }) {
  const started = Date.now();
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
    const producers = sources.filter(({ status }) => status !== 'A');
    if (producers.length) {
      const { terms } = removedImportTargets({ sources: producers, before: prior(), after, observe });
      for (const file of reverseImportCandidates({ repo, after, terms, observe })) roots.add(file);
    }
    result.roots = roots.size;
    const fresh = after.findings([...roots]);
    if (fresh.size) removeInheritedFindings(fresh, prior());
    for (const message of fresh.values()) findings.push(message);
  }
  return { ...result, findings: findings.sort(), ms: Date.now() - started };
}
