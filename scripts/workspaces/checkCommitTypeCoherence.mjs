#!/usr/bin/env node
// Commit-slice type coherence for a shared dirty checkout. Type-checks the TypeScript files a commit
// (or a private-index tree) changes, plus their direct importers, within each owner's configured
// file membership, as they exist in that tree rather than in the worktree. Reports only diagnostics
// that the base tree does not already have.
//
//   node scripts/workspaces/checkCommitTypeCoherence.mjs --base=<rev> --tree=<tree-ish>
//   ... --base=<head> --tree=<private-tree> --message-file=<file>  (exact tree safety gate and CAS commit)
//   node scripts/workspaces/checkCommitTypeCoherence.mjs <commit>...     (each against its first parent)
//
// Exit status: 0 coherent, 1 new diagnostics or unowned sources, 2 usage/runtime failure, 75 workers unavailable. It reads Git objects, so it
// resolves the exact source objects on the machine that owns the repository. A full comparison
// transfers those objects to a worker. The changed-source owner returns before compiler loading or
// admission for zero-TS packets. For measured local TS packets the
// Unix CLI replaces itself with canonical shell admission before loading compiler modules or blobs, once it
// knows the owner programs it may compile (changed files plus Git-grep importer candidates): they are
// the admission identity's project set, so the broker reserves that set's measured kernel peak. The
// admitted checker and its API launcher reuse that reservation. Native Windows keeps its API path.
// Every compiler API, including imported and plain Node calls, uses the executor's
// canonical admission. Admitted parents retain their reservation for this phase.
//
// The checkout is read through a request-filesystem layer of the Microsoft compiler's API: compiler
// inputs whose bytes differ from the tree carry the tree's blob, paths the tree lacks (including
// untracked files) are removed, and everything else — node_modules, ignored generated inputs — is
// read from disk, except generated Prisma clients: each tree reads the clients generated from its own
// schema (the build's digest rule and derivation, deriveRevisionGeneratedInputs). Workspace packages resolve to their sources (the `happier-source` condition, and
// tsconfig `paths` into packages/*/dist redirected to src), which is what CI type-checks after it
// builds those packages at the commit. This is a fast slice check, not a package typecheck verdict:
// importers reached only through barrels are not roots, and the rolling package typecheck checks the full program after landing.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { resolveTypeScriptApiExecutable } from './resolveTypeScriptApiExecutable.mjs';
import { diagnosticHunks, diagnosticMessageText, newDiagnostics } from './commitTypeCoherenceDiagnostics.mjs';
import { withDependencyConsumption } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE } from '../../apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
import { uiTypedRoutesDeclaration } from '../../apps/ui/scripts/uiTypedRoutesDeclaration.mjs';
import { commitChangedPaths, commitProducerClosure, createRevisionViewReader, gitIn, rootsDependingOnSources } from './commitProducerClosure.mjs';
import { COMMIT_COHERENCE_RESULT, GATE_DECLARATION_COMPARISON_CLASS, commitPackageTypecheckStateDir, kickRollingHeadTypecheck, workerCommitTypeCoherence } from './commitPackageTypecheck.mjs';
import { commitExtensionBoundaries, parseJsonc } from './commitExtensionBoundaries.mjs';
import { bundledPluginCompilerRoots, touchesBundledPluginCompilerInputs } from './commitTreeEntryLoads.mjs';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';
import { readStaleServerGeneratedClients, resolveServerGeneratedClients } from '../../apps/stack/scripts/build/server_generated_clients.mjs';
import { COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, COMMIT_TYPE_COHERENCE_SCOPED_PROJECT, HEAVYWEIGHT_COMMAND_RESOURCES } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { getForegroundCommandResult, spawnForegroundCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { createDistTypeScriptProjectConfig } from './distTypeScriptProjectConfig.mjs';
import { TEST_FILE_RE } from '../testing/lib/testFileNames.mjs';

// The textual producer-closure scan (missing modules/exports, untracked lockfile importers) runs
// before any compiler or admission on every commit path, including the fast private-index path.
export { commitProducerClosure };
// Blocking plugin import-boundary check of the packet tree (PLUGIN-BOUNDARY-ZERO-1115-ENFORCEMENT ask):
// the canonical validator over the packet's changed plugin files, manifests materialized from Git objects.
export { commitExtensionBoundaries };

const require = createRequire(import.meta.url);
let ts;

const TYPESCRIPT_SOURCE = /\.(?:[cm]?ts|tsx)$/u;
const COMPILER_INPUT = /\.(?:[cm]?[jt]sx?|json)$/u;
const VIRTUAL_CONFIG = 'tsconfig.__commit_coherence__.json';
const ERROR_CATEGORY = 1;

const nulList = (text) => text.split('\0').filter(Boolean);
const redirectDist = (target) =>
  target.replace(
    /(^|\/)(packages\/[^/]+)\/dist\/(.*?)(?:\.d\.ts)?$/u,
    '$1$2/src/$3',
  );

// Parse only grep candidates: imports in comments or fixture strings are not consumers.
function gitBlobId(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function compilerInputsUnder(dir, prefix = '') {
  let entries;
  try { entries = readdirSync(join(dir, prefix), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []; throw error; }
  return entries.flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return compilerInputsUnder(dir, path);
    return entry.isFile() && COMPILER_INPUT.test(entry.name) ? [path] : [];
  });
}

function importSpecifiers(file, text, source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)) {
  const values = new Map();
  const add = (value, node) => {
    if (!values.has(value)) values.set(value, []);
    values.get(value).push(node.getText(source));
  };
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.moduleSpecifier.text, node);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)) {
      add(node.argument.literal.text, node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)
      && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression)) {
      add(node.moduleReference.expression.text, node);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword
        || ts.isIdentifier(callee) && callee.text === 'require'
        || ts.isPropertyAccessExpression(callee) && callee.name.text === 'mock') {
        const value = node.arguments[0];
      if (value && ts.isStringLiteral(value)) add(value.text, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return values;
}

function sourceContext(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  let global = source.isDeclarationFile || !ts.isExternalModule(source);
  const visit = node => {
    if (ts.isModuleDeclaration(node)) global = true;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { global, dependencies: JSON.stringify([
    ...[...importSpecifiers(file, text, source).values()].flat(),
    ...source.referencedFiles.map(ref => `path:${ref.fileName}`),
    ...source.typeReferenceDirectives.map(ref => `types:${ref.fileName}`),
    ...source.libReferenceDirectives.map(ref => `lib:${ref.fileName}`),
    ...[...source.pragmas].map(([name, entries]) => JSON.stringify([name,
      [entries].flat().map(entry => entry.arguments)])),
    `noDefaultLib:${source.hasNoDefaultLib}`,
  ].sort()) };
}

function repository(repo) {
  const git = (args, options = {}) =>
    execFileSync('git', args, {
      cwd: repo,
      maxBuffer: 2 ** 31 - 1,
      ...options,
    });
  const gitText = (args) => git(args, { encoding: 'utf8' });
  const abs = (path) => `${repo}/${path}`;

  function treeEntries(tree) {
    const entries = new Map();
    for (const record of nulList(
      gitText(['ls-tree', '-r', '-z', '--full-tree', tree]),
    )) {
      const tab = record.indexOf('\t');
      const [mode, , oid] = record.slice(0, tab).split(' ');
      entries.set(record.slice(tab + 1), { mode, oid });
    }
    return entries;
  }

  function readBlobs(oids) {
    const contents = new Map();
    if (oids.length === 0) return contents;
    const output = git(['cat-file', '--batch'], {
      input: `${oids.join('\n')}\n`,
    });
    for (let offset = 0; offset < output.length;) {
      const headerEnd = output.indexOf(10, offset);
      const [oid, , size] = output
        .subarray(offset, headerEnd)
        .toString('utf8')
        .split(' ');
      const start = headerEnd + 1;
      contents.set(
        oid,
        output.subarray(start, start + Number(size)).toString('utf8'),
      );
      offset = start + Number(size) + 1;
    }
    return contents;
  }

  // Makes the checkout read as `tree` for every compiler input that differs from it on disk.
  function layerFor(tree, entries) {
    const differing = nulList(
      gitText([
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--ignore-submodules',
        tree,
      ]),
    );
    const untracked = nulList(
      gitText(['ls-files', '--others', '--exclude-standard', '-z']),
    );
    const present = new Map();
    const removedPaths = [];
    for (const path of [...differing, ...untracked]) {
      if (!COMPILER_INPUT.test(path)) continue;
      const entry = entries.get(path);
      if (entry?.mode === '120000' || entry?.mode === '160000') continue;
      if (entry) present.set(abs(path), entry.oid);
      else if (existsSync(abs(path))) removedPaths.push(abs(path));
    }
    const blobs = readBlobs([...new Set(present.values())]);
    return {
      kind: 'layer',
      files: Object.fromEntries(
        [...present].map(([file, oid]) => [file, blobs.get(oid)]),
      ),
      removedPaths,
    };
  }

  // Generated Prisma clients are git-ignored, so the checkout's copy can come from another schema.
  // A tree reads the disk clients only while their stamps name its schema (the build's reuse rule);
  // otherwise the build's own derivation generates them from that tree, once per schema set.
  const derivedClients = new Map();
  function generatedClientsFor(tree, entries) {
    const disk = path => {
      try { return readFileSync(abs(path)); }
      catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
    };
    const schemas = [];
    const readSchema = path => {
      const entry = entries.get(path);
      if (!entry) return null;
      const bytes = disk(path);
      // The checkout's bytes stand in for the blob when Git names them identical (no object read).
      const source = bytes && gitBlobId(bytes) === entry.oid ? bytes : git(['cat-file', 'blob', entry.oid]);
      schemas.push([path, source]);
      return source;
    };
    const none = { files: {}, removedPaths: [] };
    if (!readStaleServerGeneratedClients({ repoDir: repo, readSchema, readStamp: disk }).length) return none;
    const key = createHash('sha256').update(JSON.stringify(schemas.map(([path, bytes]) => [path, gitBlobId(bytes)]))).digest('hex');
    if (!derivedClients.has(key)) derivedClients.set(key, deriveGeneratedClients(tree, entries));
    return derivedClients.get(key);
  }

  function deriveGeneratedClients(tree, entries) {
    const scratch = mkdtempSync(join(tmpdir(), 'happier-coherence-generated-'));
    try {
      // The tree's generator closure, from Git objects only.
      const roots = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'apps/server', 'scripts/workspaces', 'packages/cli-common']
        .filter(root => entries.has(root) || [...entries.keys()].some(path => path.startsWith(`${root}/`)));
      execFileSync('tar', ['-x', '-C', scratch], { input: git(['archive', '--format=tar', tree, '--', ...roots]) });
      execFileSync(process.execPath, ['--input-type=module', '--eval', `const { deriveRevisionGeneratedInputs } = await import(${JSON.stringify(
        pathToFileURL(fileURLToPath(new URL('../../apps/stack/scripts/build/source_revision.mjs', import.meta.url))).href)});
await deriveRevisionGeneratedInputs({ captureDir: ${JSON.stringify(scratch)}, sourceDir: ${JSON.stringify(repo)} });`],
      { stdio: ['ignore', 'ignore', 'inherit'] });
      const files = {};
      const removedPaths = [];
      const sourceClients = resolveServerGeneratedClients({ repoDir: repo });
      for (const { schema, client } of resolveServerGeneratedClients({ repoDir: scratch, sourceDir: repo })) {
        const sourceClient = sourceClients.find(entry => entry.schema === schema).client;
        const derived = compilerInputsUnder(join(scratch, client));
        for (const path of derived) files[abs(`${sourceClient}/${path}`)] = readFileSync(join(scratch, client, path), 'utf8');
        for (const path of compilerInputsUnder(abs(sourceClient))) if (!derived.includes(path)) removedPaths.push(abs(`${sourceClient}/${path}`));
      }
      return { files, removedPaths };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  function sliceOf(base, tree) {
    const records = nulList(
      gitText([
        'diff-tree',
        '-r',
        '-z',
        '--no-renames',
        '--name-status',
        base,
        tree,
      ]),
    );
    const slice = [];
    for (let index = 0; index < records.length; index += 2)
      slice.push({ status: records[index], path: records[index + 1] });
    return slice;
  }

  // Files at `tree` with an import specifier that resolves (relative) or tail-matches (aliases and
  // workspace package subpaths) a changed module. Over-inclusion only costs check time.
  // Git-only stage (no blob reads, no parser): files whose import strings end in a changed stem.
  function importerCandidates(tree, changed) {
    const targets = [
      ...new Set(
        changed.map(({ path }) => {
          const bare = path.replace(/(?:\.d)?\.(?:[cm]?ts|tsx)$/u, '');
          return posix.basename(bare) === 'index' ? posix.dirname(bare) : bare;
        }),
      ),
    ];
    if (targets.length === 0) return { targets, candidates: [] };
    const stems = new Set(targets.map(target => posix.basename(target)));
    // Compile one pattern: a regex per changed stem exhausts Git's regex engine memory
    // on aggregate push ranges. Filter stems before loading candidate blobs instead.
    const pattern = `(from|import|require|mock)[[:space:](]*['"][^'"[:space:]]+['"]`;
    let output = '';
    try {
      output = git([
        'grep',
        '-o',
        '-I',
        '--null',
        '-E',
        '-f',
        '-',
        tree,
        '--',
        '*.ts',
        '*.tsx',
        '*.mts',
        '*.cts',
      ], { encoding: 'utf8', input: `${pattern}\n` });
    } catch (error) {
      if (error.status !== 1) throw error; // 1: no match
    }
    const candidates = output.split('\n').flatMap(line => {
      const [location, match] = line.split('\0');
      if (!match) return [];
      const value = match.slice(match.search(/['"]/u) + 1, -1)
        .replace(/\.[cm]?[jt]sx?$/u, '')
        .replace(/\/index$/u, '');
      return stems.has(posix.basename(value))
        ? [{ importer: location.slice(location.indexOf(':') + 1), match }]
        : [];
    });
    return { targets, candidates };
  }

  function importersOf(tree, changed, { targets, candidates } = importerCandidates(tree, changed)) {
    if (targets.length === 0) return [];
    const entries = treeEntries(tree);
    const blobs = readBlobs([...new Set(candidates.map(({ importer }) => entries.get(importer).oid))]);
    const specifiers = new Map();
    const exact = new Set(targets);
    const importers = new Set();
    for (const { importer, match } of candidates) {
      if (!specifiers.has(importer)) specifiers.set(importer,
        importSpecifiers(importer, blobs.get(entries.get(importer).oid)));
      const raw = match.slice(match.search(/['"]/u) + 1, -1);
      if (!specifiers.get(importer).has(raw)) continue;
      const value = raw
        .replace(/\.[cm]?[jt]sx?$/u, '')
        .replace(/\/index$/u, '');
      if (value.startsWith('.')) {
        if (
          exact.has(posix.normalize(posix.join(posix.dirname(importer), value)))
        )
          importers.add(importer);
        continue;
      }
      const segments = value.split('/');
      const rest = (
        value.startsWith('@/')
          ? segments.slice(1)
          : value.startsWith('@')
            ? segments.slice(2)
            : segments.slice(1)
      ).join('/');
      if (rest && targets.some((target) => target.endsWith(`/${rest}`)))
        importers.add(importer);
    }
    return [...importers];
  }

  function groupRoots(roots, entries) {
    const groups = new Map();
    const unowned = [];
    for (const root of roots) {
      if (!entries.has(root)) continue;
      let dir = posix.dirname(root);
      while (dir !== '.' && !entries.has(`${dir}/tsconfig.json`))
        dir = posix.dirname(dir);
      const config =
        dir === '.' ? (entries.has('tsconfig.json') ? '.' : undefined) : dir;
      if (config === undefined) {
        unowned.push(root);
        continue;
      }
      if (!groups.has(config)) groups.set(config, []);
      groups.get(config).push(root);
    }
    return { groups, unowned };
  }

  function typedRouteInputs(groups, entries) {
    if (!groups.has('apps/ui')) return {};
    const routes = uiTypedRoutesDeclaration(abs('apps/ui'), [...entries.keys()]
      .filter(path => path.startsWith('apps/ui/')).map(abs));
    return routes ? { [routes.path]: routes.declaration } : {};
  }

  // Slice diagnostics, but preserve the owning project's complete configured membership.
  // Adding excluded files as roots would also add all of their ambient declarations.
  function virtualConfigs(membership, groups) {
    const files = {};
    const configs = new Map();
    for (const [dir, roots] of groups) {
      const prefix = dir === '.' ? '' : `${dir}/`;
      const config = abs(`${prefix}${VIRTUAL_CONFIG}`);
      const own = membership.getProjects().find(project => project.configFileName === abs(`${prefix}tsconfig.json`)).parsedCommandLine;
      const compilerOptions = {
        noEmit: true,
        incremental: false,
        composite: false,
        declaration: false,
        declarationMap: false,
        emitDeclarationOnly: false,
        rootDir: repo,
        customConditions: ['happier-source'],
      };
      const paths = own.options.paths;
      if (paths)
        compilerOptions.paths = Object.fromEntries(
          Object.entries(paths).map(([key, targets]) => [
            key,
            targets.map(target => redirectDist(resolve(own.options.pathsBasePath ?? abs(prefix), target).replaceAll('\\', '/'))),
          ]),
        );
      files[config] = JSON.stringify({
        extends: './tsconfig.json',
        compilerOptions,
        files: own.fileNames,
        include: [],
      });
      configs.set(config, roots.map(abs));
    }
    return { files, configs };
  }

  function diagnosticRows(diagnostics, cwd = repo) {
    return diagnostics.filter(diagnostic => diagnostic.category === ERROR_CATEGORY).map(diagnostic => ({
      file: diagnostic.fileName ? posix.relative(cwd, diagnostic.fileName) : '<global>',
      line: (diagnostic.startPosition?.line ?? -1) + 1,
      column: (diagnostic.startPosition?.character ?? -1) + 1,
      code: diagnostic.code,
      text: diagnosticMessageText(diagnostic),
    }));
  }

  function collect(snapshot, configs) {
    return snapshot.getProjects().flatMap(({ configFileName, program }) => {
      const roots = configs.get(configFileName);
      return roots ? diagnosticRows([
        ...program.getSyntacticDiagnostics(roots),
        ...program.getSemanticDiagnostics(roots),
      ]) : [];
    });
  }

  function collectDeclarationBuilds(api, membership, layer, projects, revision, entries, dir) {
    const declaredProjects = membership.getProjects().filter(({ configFileName, parsedCommandLine: { options } }) =>
      projects.has(configFileName) && (options.declaration || options.composite || options.emitDeclarationOnly));
    const builds = new Map();
    if (!declaredProjects.length) return builds;
    const projectDirs = declaredProjects.map(({ configFileName }) => posix.dirname(posix.relative(repo, configFileName)));
    // A package dist build can resolve types differently in an isolated tree:
    // ancestor node_modules in the checkout can make an otherwise unnameable
    // external type portable. Use one exact captured source tree per side.
    const outsideProjects = declaredProjects.flatMap(({ program }) =>
      [...program.getConfigFileNames(), ...program.getSourceFileNames()].map(path => posix.relative(repo, path))
        .filter(path => entries.has(path) && !projectDirs.some(project => project === '.' || path.startsWith(project + '/'))));
    mkdirSync(dir, { recursive: true });
    const capture = projectDirs.includes('.') ? [] : [...new Set([...projectDirs, ...outsideProjects])];
    const archive = git(['--literal-pathspecs', 'archive', '--format=tar', revision, '--', ...capture]);
    execFileSync('tar', ['-x', '-C', dir], { input: archive });
    const dependencyDirs = new Set(['.']);
    for (const project of projectDirs)
      for (let parent = project; parent !== '.'; parent = posix.dirname(parent)) dependencyDirs.add(parent);
    for (const owner of dependencyDirs) {
      const modules = abs(`${owner}/node_modules`);
      const captured = join(dir, owner, 'node_modules');
      if (existsSync(modules) && !lstatSync(captured, { throwIfNoEntry: false }))
        symlinkSync(modules, captured, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const configs = new Map();
    const files = { ...layer.files };
    for (const { configFileName } of declaredProjects) {
      const projectPath = posix.join(dir, posix.relative(repo, configFileName));
      const config = posix.join(dir, '.declaration-configs', `${configs.size}.json`);
      configs.set(config, configFileName);
      files[config] = JSON.stringify(createDistTypeScriptProjectConfig({
        projectPath, compilerOptions: { noCheck: false },
      }));
    }
    const snapshot = api.createSnapshot({
      openProjects: [...configs.keys()],
      fileSystem: { ...layer, files },
    });
    try {
      for (const { configFileName, program } of snapshot.getProjects()) {
        const declaration = diagnosticRows(program.getDeclarationDiagnostics(), dir);
        const other = diagnosticRows([
          ...program.getConfigFileParsingDiagnostics(),
          ...program.getProgramDiagnostics(),
          ...program.getGlobalDiagnostics(),
          ...program.getSyntacticDiagnostics(),
          ...program.getSemanticDiagnostics(),
        ], dir);
        builds.set(configs.get(configFileName), { declaration, other });
      }
      return builds;
    } finally {
      snapshot.dispose();
    }
  }

  return {
    git,
    gitText,
    treeEntries,
    readBlobs,
    layerFor,
    generatedClientsFor,
    sliceOf,
    importerCandidates,
    importersOf,
    groupRoots,
    typedRouteInputs,
    virtualConfigs,
    collect,
    collectDeclarationBuilds,
    abs,
  };
}

// Qualify an application packet from the exact tree. Shared source, declaration
// files, project metadata and configurations whose emit settings cannot be
// determined from this tree alone retain the full coherence reservation.
function coherenceScope(git, slice, treeIndex) {
  if (!slice.length || slice.some(({ path, status }) => status !== 'M' || !TYPESCRIPT_SOURCE.test(path)
    || /\.d\.[cm]?ts$/u.test(path) || !path.startsWith('apps/'))) return 'full';
  const owners = git.groupRoots(slice.map(({ path }) => path), treeIndex);
  if (!owners.groups.size || owners.unowned.length) return 'full';
  for (const dir of owners.groups.keys()) {
    if (!dir.startsWith('apps/')) return 'full';
    try {
      const config = parseJsonc(git.gitText(['cat-file', 'blob', treeIndex.get(`${dir}/tsconfig.json`).oid]));
      const options = config.compilerOptions;
      if (config.extends || config.references?.length || options?.declaration || options?.composite
        || options?.emitDeclarationOnly) return 'full';
    } catch { return 'full'; }
  }
  return 'scoped';
}

function scopedBundledPluginRoots({ repo, git, base, tree, slice, treeIndex, roots }) {
  if (!roots.length) return roots;
  const changed = slice.filter(item => touchesBundledPluginCompilerInputs([item]));
  if (!changed.length) return roots;
  const reader = createRevisionViewReader(repo, { trackedOnly: true });
  const before = reader(base);
  const after = reader(tree);
  const changedFiles = changed.map(({ path }) => path);
  // Config, global declarations and ambient augmentations can reach a
  // project without a module edge. Keep the full set for those inputs.
  ts ??= require('typescript');
  if (changedFiles.some(path => !TYPESCRIPT_SOURCE.test(path)
    || [before, after].some(view => {
      const text = view.read(path);
      return text !== undefined && sourceContext(path, text).global;
    }))) return roots;
  const affected = new Set([
    ...rootsDependingOnSources({ roots, changed: changedFiles, view: after }),
    ...rootsDependingOnSources({ roots: roots.filter(path => before.blobs.has(path)), changed: changedFiles, view: before }),
  ]);
  const owners = git.groupRoots([...affected], treeIndex);
  const directories = [...owners.groups.keys()];
  return roots.filter(path => directories.some(root => path.startsWith(root + '/')) || affected.has(path));
}

function prepareCoherence({ repo, base, tree, rootPaths, bundledPluginSources }) {
  const started = Date.now();
  const git = repository(repo);
  base = git.gitText(['rev-parse', '--verify', base]).trim();
  tree = git.gitText(['rev-parse', '--verify', `${tree}^{tree}`]).trim();
  const slice = git.sliceOf(base, tree);
  const changed = slice.filter(({ path }) => TYPESCRIPT_SOURCE.test(path));
  const result = { base, tree, changed: changed.length, roots: 0, unowned: [], fresh: [], groups: [], candidates: [] };
  if (changed.length === 0 && !rootPaths?.length && !bundledPluginSources) return { result, started, projects: [] };
  const treeIndex = git.treeEntries(tree);
  const directories = bundledPluginSources ? new Set(bundledPluginCompilerRoots(repo, tree)) : new Set();
  const bundledRoots = directories.size ? [...treeIndex.keys()].filter(file => {
    const owner = /^packages\/plugins\/[^/]+/u.exec(file)?.[0];
    return directories.has(owner) && TYPESCRIPT_SOURCE.test(file) && !TEST_FILE_RE.test(file);
  }) : [];
  const explicitRoots = rootPaths || bundledPluginSources;
  const present = explicitRoots ? [...new Set([...(rootPaths ?? []), ...bundledRoots])]
    .filter(path => TYPESCRIPT_SOURCE.test(path) && treeIndex.has(path))
    : changed.filter(({ status }) => status !== 'D').map(({ path }) => path);
  const discovery = explicitRoots ? { candidates: [] } : git.importerCandidates(tree, changed);
  // The admission identity's project set: the owner programs of the changed files and of every
  // candidate importer, from Git's grep alone (no blob reads or parser before admission). A
  // candidate that verification later drops can only add a program, so the reservation is never
  // sized for fewer programs than the check compiles.
  const projects = [...git.groupRoots([...new Set([...present,
    ...discovery.candidates.map(({ importer }) => importer)])], treeIndex).groups.keys()].sort();
  const toolingOnly = slice.length && slice.every(({ path }) => path.startsWith('scripts/'))
    && projects.every(project => project.startsWith('scripts/'));
  const scope = toolingOnly ? 'tooling' : coherenceScope(git, slice, treeIndex);
  return { git, result, started, slice, changed, treeIndex, present, discovery, projects, scope, bundledPluginSources, bundledRoots };
}

export function checkCommitTypeCoherence({ repo, base, tree, onlyGroups, rootPaths, beforeCompiler }) {
  const request = prepareCoherence({ repo, base, tree, rootPaths });
  if (request.scope) beforeCompiler?.(request.projects, request.scope);
  return compileCoherence(request, { repo, onlyGroups, rootPaths });
}

function openCompiler(API, repo, scope) {
  const marker = 'HAPPIER_COMMIT_TYPE_COHERENCE_TOOLING';
  const previous = process.env[marker];
  if (scope === 'declaration') process.env[marker] = scope;
  else if (scope === 'tooling') process.env[marker] = '1';
  else delete process.env[marker];
  try {
    return new API({ cwd: repo, tsserverPath: process.platform === 'win32'
      ? resolveTypeScriptApiExecutable()
      : fileURLToPath(new URL('./runCommitTypeCoherenceApi.mjs', import.meta.url)) });
  } finally {
    if (previous === undefined) delete process.env[marker];
    else process.env[marker] = previous;
  }
}

function compileCoherence({ git, result, started, slice, changed, treeIndex, present, discovery, scope, bundledPluginSources, bundledRoots }, { repo, onlyGroups, rootPaths }) {
  if (!git) return { ...result, ms: Date.now() - started };
  const { base, tree } = result;
  ts ??= require('typescript');
  const { API } = require('@typescript/native/sync');
  const bundledSources = bundledPluginSources
    ? scopedBundledPluginRoots({ repo, git, base, tree, slice, treeIndex, roots: bundledRoots }) : [];
  let roots = bundledPluginSources ? [...new Set([...(rootPaths ?? []), ...bundledSources])]
    : rootPaths ? present : [...new Set([...present, ...git.importersOf(tree, changed, discovery)])];
  const { groups, unowned } = git.groupRoots(roots, treeIndex);
  result.candidates = [...groups].map(([id, files]) => ({ id, roots: files }));
  if (onlyGroups) for (const dir of groups.keys()) if (!onlyGroups.has(dir)) groups.delete(dir);
  Object.assign(result, { roots: roots.length, unowned });
  if (!groups.size && (scope === 'tooling' || bundledPluginSources)) return { ...result, ms: Date.now() - started };
  const api = openCompiler(API, repo, scope);
  try {
    const layer = git.layerFor(tree, treeIndex);
    const treeClients = git.generatedClientsFor(tree, treeIndex);
    Object.assign(layer.files, treeClients.files);
    layer.removedPaths.push(...treeClients.removedPaths);
    Object.assign(layer.files, git.typedRouteInputs(groups, treeIndex));
    // Changed files and discovered importers both belong to their configured program.
    // In an aggregate, a renamed composed test is changed but is still excluded.
    const membership = api.createSnapshot({
      openProjects: [...groups.keys()].map(dir => git.abs(dir === '.' ? 'tsconfig.json' : `${dir}/tsconfig.json`)),
      fileSystem: layer,
    });
    for (const [dir, files] of groups) {
      const included = new Set(membership.getProjects().find(project => project.configFileName === git.abs(dir === '.' ? 'tsconfig.json' : `${dir}/tsconfig.json`)).parsedCommandLine.fileNames);
      const selected = files.filter(file => included.has(git.abs(file)));
      if (selected.length) groups.set(dir, selected);
      else groups.delete(dir);
    }
    roots = [...groups.values()].flat();
    result.roots = roots.length;
    const head = git.virtualConfigs(membership, groups);
    membership.dispose();
    Object.assign(layer.files, head.files);
    const headSnapshot = api.createSnapshot({
      openProjects: [...head.configs.keys()],
      fileSystem: layer,
    });
    // Configured module roots are not all dependencies of the checked roots. Resolve a
    // second, diagnostic-free view through the same compiler, retaining every declaration,
    // script and augmentation from the complete program as global context. This also keeps
    // ambient declarations reached only through an unrelated root's imports.
    const captureDependencies = !rootPaths && !bundledPluginSources;
    const dependencyConfigs = {};
    for (const project of captureDependencies ? headSnapshot.getProjects() : []) {
      const selected = head.configs.get(project.configFileName);
      if (!selected) continue;
      const context = project.program.getSourceFileNames().filter(path => {
        if (/\.d\.[cm]?ts$/u.test(path)) return true;
        const text = layer.files[path] ?? readFileSync(path, 'utf8');
        return sourceContext(path, text).global;
      });
      dependencyConfigs[project.configFileName] = JSON.stringify({
        ...JSON.parse(head.files[project.configFileName]), files: [...new Set([...selected, ...context])],
      });
    }
    const dependencies = captureDependencies ? api.createSnapshot({
      openProjects: [...head.configs.keys()],
      fileSystem: { ...layer, files: { ...layer.files, ...dependencyConfigs } },
    }) : undefined;
    // Retain resolved dependencies and extended configs, rather than all configured module
    // roots, so unrelated same-project commits do not send a finalizer back to admission.
    result.groups = dependencies ? [...groups].map(([id, selected]) => {
      const config = git.abs(id === '.' ? VIRTUAL_CONFIG : `${id}/${VIRTUAL_CONFIG}`);
      const program = dependencies.getProjects().find(project => project.configFileName === config).program;
      const members = headSnapshot.getProjects().find(project => project.configFileName === config).program
        .getSourceFileNames().map(path => posix.relative(repo, path))
        .filter(path => !path.startsWith('../') && !path.includes('node_modules/'));
      const paths = new Set();
      for (const absolute of [...program.getSourceFileNames(), ...program.getConfigFileNames()]) {
        const path = posix.relative(repo, absolute);
        if (path.startsWith('../') || path.includes('node_modules/')) continue;
        if (!path.endsWith(`/${VIRTUAL_CONFIG}`) && path !== VIRTUAL_CONFIG) paths.add(path);
        for (let dir = posix.dirname(path);; dir = posix.dirname(dir)) {
          paths.add(dir === '.' ? 'package.json' : `${dir}/package.json`);
          if (dir === '.') break;
        }
      }
      paths.add(id === '.' ? 'tsconfig.json' : `${id}/tsconfig.json`);
      return { id, roots: selected, paths: [...paths], members, fresh: [] };
    }) : [];
    dependencies?.dispose();
    const headRows = git.collect(headSnapshot, head.configs);
    if (headRows.length === 0 && !rootPaths) return { ...result, ms: Date.now() - started };

    // The base is the same snapshot with only the slice reverted, so unchanged files are reused.
    const baseIndex = git.treeEntries(base);
    // A byte-identical filename change keeps the same source and resolution context.
    // Compare it at its old location instead of treating existing errors as new.
    const removedByIdentity = new Map(slice
      .filter(({ status, path }) => status === 'D' && TYPESCRIPT_SOURCE.test(path))
      .map(({ path }) => [`${posix.dirname(path)}\0${baseIndex.get(path).oid}`, path]));
    const renamedFrom = new Map(slice
      .filter(({ status, path }) => status === 'A' && TYPESCRIPT_SOURCE.test(path))
      .flatMap(({ path }) => {
        const previous = removedByIdentity.get(`${posix.dirname(path)}\0${treeIndex.get(path).oid}`);
        return previous ? [[path, previous]] : [];
      }));
    // Query the same roots in the same order: type display depends on the diagnostic query.
    // Newly added source content has no baseline diagnostics.
    const baseRoots = [...new Set(roots.map(file => renamedFrom.get(file) ?? file))]
      .filter((file) => baseIndex.has(file));
    const baseRows = [];
    if (baseRoots.length) {
      const revert = {
        kind: 'layer',
        files: {},
        removedPaths: [],
      };
      const inputs = slice
        .map(({ path }) => path)
        .filter((path) => COMPILER_INPUT.test(path));
      const priorBlobs = git.readBlobs(
        inputs
          .filter((path) => baseIndex.has(path))
          .map((path) => baseIndex.get(path).oid),
      );
      for (const path of inputs) {
        const entry = baseIndex.get(path);
        if (entry) revert.files[git.abs(path)] = priorBlobs.get(entry.oid);
        else revert.removedPaths.push(git.abs(path));
      }
      // The base reads its own generated clients: the checkout's where they match its schema.
      const baseClients = git.generatedClientsFor(base, baseIndex);
      if (baseClients !== treeClients) {
        for (const path of [...Object.keys(treeClients.files), ...treeClients.removedPaths]) {
          if (Object.hasOwn(baseClients.files, path)) continue;
          if (existsSync(path)) revert.files[path] = readFileSync(path, 'utf8');
          else revert.removedPaths.push(path);
        }
        Object.assign(revert.files, baseClients.files);
        revert.removedPaths.push(...baseClients.removedPaths);
      }
      const baseGroups = git.groupRoots(baseRoots, baseIndex).groups;
      Object.assign(revert.files, git.typedRouteInputs(baseGroups, baseIndex));
      const baseMembership = api.createSnapshot({
        openProjects: [...baseGroups.keys()].map(dir => git.abs(dir === '.' ? 'tsconfig.json' : `${dir}/tsconfig.json`)),
        fileSystem: { ...layer, files: { ...layer.files, ...revert.files }, removedPaths: [...layer.removedPaths, ...revert.removedPaths] },
      });
      const prior = git.virtualConfigs(baseMembership, baseGroups);
      baseMembership.dispose();
      Object.assign(revert.files, prior.files);
      const baseSnapshot = headSnapshot.update({
        openProjects: [...prior.configs.keys()],
        fileSystem: revert,
        fileNotifications: {
          changed: Object.keys(revert.files),
          deleted: revert.removedPaths,
        },
      });
      for (const row of git.collect(baseSnapshot, prior.configs)) {
        const renamed = [...renamedFrom].find(([, previous]) => row.file === previous)?.[0];
        baseRows.push(renamed ? { ...row, file: renamed } : row);
      }
    }
    const diagnosticFiles = new Set(baseRows.map(row => row.file));
    const hunksByFile = new Map(slice
      .filter(({ status, path }) => status === 'M' && diagnosticFiles.has(path))
      .map(({ path }) => [path, typeDiagnosticHunks(git.gitText, base, tree, path)]));
    result.fresh = newDiagnostics(baseRows, headRows, hunksByFile);
    if (rootPaths) {
      const reverse = new Map([...hunksByFile].map(([path, hunks]) => [path, hunks.map(hunk => ({
        oldStart: hunk.newStart, oldCount: hunk.newCount, newStart: hunk.oldStart, newCount: hunk.oldCount,
      }))]));
      result.resolved = newDiagnostics(headRows, baseRows, reverse);
    }
    for (const group of result.groups)
      group.fresh = result.fresh.filter(row => group.roots.includes(row.file) || row.file === '<global>');
    return { ...result, ms: Date.now() - started };
  } finally {
    api.close();
  }
}

function typeDiagnosticHunks(git, base, tree, path) {
  return diagnosticHunks(git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--unified=0', base, tree, '--', path]));
}

async function compileDeclarationRestoration({ repo, base, tree, paths }) {
  const git = repository(repo);
  const api = openCompiler(require('@typescript/native/sync').API, repo, 'declaration');
  const scratch = mkdtempSync(join(tmpdir(), 'happier-coherence-declarations-')).replaceAll('\\', '/');
  try {
    return await withDependencyConsumption({ installDir: repo, wait: false }, () => {
      ts ??= require('typescript');
      const readBuilds = (revision, side) => {
        const entries = git.treeEntries(revision);
        const { groups } = git.groupRoots(paths, entries);
        const projects = new Set([...groups.keys()].map(dir => git.abs(posix.join(dir, 'tsconfig.json'))));
        if (!projects.size) return new Map();
        const layer = git.layerFor(revision, entries);
        const membership = api.createSnapshot({ openProjects: [...projects], fileSystem: layer });
        try {
          return git.collectDeclarationBuilds(api, membership, layer, projects, revision, entries, posix.join(scratch, side));
        } finally {
          membership.dispose();
        }
      };
      const before = readBuilds(base, 'base');
      const after = readBuilds(tree, 'head');
      const resolved = [];
      const fresh = [];
      const diagnosticFiles = new Set([...before.values()].flatMap(({ declaration, other }) =>
        [...declaration, ...other]).map(row => row.file));
      const hunksByFile = new Map(git.sliceOf(base, tree).filter(({ path }) => diagnosticFiles.has(path))
        .map(({ path }) => [path, typeDiagnosticHunks(git.gitText, base, tree, path)]));
      for (const [project, { declaration, other }] of after) {
        const previous = before.get(project);
        fresh.push(...newDiagnostics(previous?.declaration ?? [], declaration, hunksByFile),
          ...newDiagnostics(previous?.other ?? [], other, hunksByFile));
        if (previous && !declaration.length && !other.length) resolved.push(...previous.declaration);
      }
      return { fresh, resolved, unowned: [] };
    });
  } catch (error) {
    if (error.code === JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE) error.exitCode = COMMIT_GATE_EXIT.unavailable;
    throw error;
  } finally {
    api.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function compileDiagnostics({ repo, base, tree, paths, bundledPluginSources = false, declarationRestoration = false }) {
  const checker = fileURLToPath(import.meta.url);
  return await new Promise((resolve, reject) => {
    const child = spawnForegroundCommand(process.execPath, [checker, `--base=${base}`, `--tree=${tree}`,
      ...(paths ? [`--diagnostic-roots=${JSON.stringify(paths)}`] : []),
      ...(bundledPluginSources ? ['--bundled-plugin-sources'] : []),
      ...(declarationRestoration ? ['--declaration-restoration'] : [])], { cwd: repo, env: process.env,
      stdio: ['ignore', 'pipe', 'inherit'], ownedProcessGroup: true });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('close', (nativeCode, nativeSignal) => {
      try {
        const { status, signal } = getForegroundCommandResult(child, nativeCode, nativeSignal);
        if (status !== 0) throw Object.assign(new Error(`compiler comparison exited (${signal ?? status})`),
          { exitCode: status });
        resolve(JSON.parse(output));
      } catch (error) { reject(error); }
    });
  });
}

/** Compare the installed bundle's TypeScript sources against the exact SDK and Protocol. */
export async function bundledPluginCompileFindings({ repo, base, tree }) {
  const { fresh, unowned } = await compileDiagnostics({ repo, base, tree, bundledPluginSources: true });
  return [
    ...fresh.map(row => `${row.file}:${row.line}:${row.column} TS${row.code} ${row.text}`),
    ...unowned.map(path => `${path}: bundled plugin source has no compiler project`),
  ];
}

/** Compare only candidate TypeScript sources touched by a generator repair. */
export async function generatorRepairCompileFindings({ repo, head, tree }) {
  const paths = commitChangedPaths({ repo, base: head, tree })
    .filter(({ path, status }) => status !== 'D' && TYPESCRIPT_SOURCE.test(path)).map(({ path }) => path);
  if (!paths.length) return [];
  const { fresh, unowned } = await compileDiagnostics({ repo, base: head, tree, paths });
  const touched = new Set(paths);
  return [
    ...fresh.filter(row => touched.has(row.file)).map(row => `${row.file}:${row.line}:${row.column} TS${row.code} ${row.text}`),
    ...unowned.map(path => `${path}: changed TypeScript source has no compiler project`),
  ];
}

/** Prove the exact packet removes diagnostics from current HEAD without adding any. */
export async function verifyCommitTypeRestoration({ repo, head, tree }) {
  const changed = commitChangedPaths({ repo, base: head, tree });
  const modified = changed.filter(({ status }) => status === 'M');
  if (!modified.length || changed.some(({ path, status }) => !TYPESCRIPT_SOURCE.test(path)
    || (status !== 'M' && (status !== 'A' || !TEST_FILE_RE.test(path))))) return;
  const git = repository(repo);
  ts ??= require('typescript');
  const paths = [...new Set([...changed.map(({ path }) => path),
    ...git.importersOf(head, modified), ...git.importersOf(tree, changed)])];
  const bundledPluginSources = touchesBundledPluginCompilerInputs(changed);
  const repaired = await compileDiagnostics({ repo, base: head, tree, paths, bundledPluginSources });
  if (repaired.unowned.length || repaired.fresh.length) return;
  const headView = createRevisionViewReader(repo, { trackedOnly: true })(head);
  const modifiedPaths = new Set(modified.map(({ path }) => path));
  const attributed = new Set();
  const relatedToPacket = ({ file }) => {
    if (headView.read(file) === undefined) return false;
    const related = new Set([file]);
    // Bundled plugin sources can reach Protocol through the SDK. Walk only
    // resolved tracked imports so coincidental names cannot earn priority.
    const frontier = [file];
    while (frontier.length) {
      const current = frontier.pop();
      const text = headView.read(current);
      if (text === undefined) continue;
      for (const specifier of importSpecifiers(current, text).keys()) {
        const target = headView.resolveImport(current, specifier);
        if (target.kind !== 'file' || related.has(target.path)) continue;
        related.add(target.path);
        if (bundledPluginSources && file.startsWith('packages/plugins/')
          && TYPESCRIPT_SOURCE.test(target.path)) frontier.push(target.path);
      }
    }
    const owners = [...related].filter(path => modifiedPaths.has(path));
    for (const path of owners) attributed.add(path);
    return owners.length > 0;
  };
  const verified = repaired.resolved.filter(relatedToPacket);
  if (attributed.size === modifiedPaths.size) return verified;
  // Source coherence is available on either worker. The published package
  // declarations used by the installer are held by the controller's install.
  const entries = git.treeEntries(tree);
  const projects = git.groupRoots([...modifiedPaths], entries).groups;
  const mayEmit = [...projects.keys()].some(dir => {
    const { extends: inherited, compilerOptions } = parseJsonc(git.gitText(['cat-file', 'blob', entries.get(posix.join(dir, 'tsconfig.json')).oid]));
    return inherited || compilerOptions?.declaration || compilerOptions?.composite || compilerOptions?.emitDeclarationOnly;
  });
  if (!mayEmit) return;
  const declared = await compileDiagnostics({ repo, base: head, tree, paths: [...modifiedPaths], declarationRestoration: true });
  if (declared.fresh.length) return;
  verified.push(...declared.resolved.filter(relatedToPacket));
  if (attributed.size === modifiedPaths.size) return verified;
}

/** Publish the frozen packet through the same exact-tree gate as every other writer. */
export async function finalizeCommitTypeCoherence({ repo, checked, message, ref = 'HEAD' }) {
  const git = repository(repo);
  const original = { ...checked, base: git.gitText(['rev-parse', checked.base]).trim() };
  if (!git.sliceOf(original.base, original.tree).length) throw new Error('Cannot finalize an empty packet');
  const { finalizeFrozenCommit } = await import('./commitGate.mjs');
  const sign = git.gitText(['config', '--bool', '--default=false', '--get', 'commit.gpgsign']).trim() === 'true';
  const candidate = git.git(['commit-tree', ...(sign ? ['-S'] : []), original.tree, '-p', original.base],
    { input: message, encoding: 'utf8' }).trim();
  const result = await finalizeFrozenCommit({
    repo, ref, label: 'checkCommitTypeCoherence', candidate, message, sign, assessRestoration: false,
  });
  return { commit: result.commit, checked: { ...checked, base: result.head ?? original.base, tree: result.tree ?? original.tree, gate: result.gate } };
}

function hasScopedCoherenceFloor(launcher, admission, checker) {
  const sample = spawnSync(launcher, ['--heavyweight-memory-sample', ...admission,
    `--identity-arg=${process.execPath}`, `--identity-arg=${checker}`], { encoding: 'utf8' });
  if (sample.status !== 0) return false;
  try {
    const { identityFloorKiB } = JSON.parse(sample.stdout);
    return Number.isSafeInteger(identityFloorKiB) && identityFloorKiB > 0
      && identityFloorKiB < HEAVYWEIGHT_COMMAND_RESOURCES[COMMIT_TYPE_COHERENCE_ADMISSION_CLASS].memoryKiB;
  } catch {
    return false;
  }
}

async function main(argv) {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();
  const option = (name) =>
    argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const targets = [];
  const messageFile = option('message-file');
  const diagnosticRoots = option('diagnostic-roots');
  const bundledPluginSources = argv.includes('--bundled-plugin-sources');
  const declarationRestoration = argv.includes('--declaration-restoration');
  if (declarationRestoration && (!diagnosticRoots || bundledPluginSources))
    throw new Error('Declaration restoration requires explicit diagnostic roots');
  if ((diagnosticRoots || bundledPluginSources) && (!option('base') || !option('tree') || messageFile || argv.some(arg => !arg.startsWith('--'))))
    throw new Error('Diagnostic comparisons require one explicit --base and --tree pair');
  if (messageFile && (!option('tree') || !option('base') || argv.some(arg => !arg.startsWith('--'))))
    throw new Error('--message-file requires one explicit --base and --tree packet');
  if (option('tree'))
    targets.push({
      label: option('tree'),
      base: option('base') ?? 'HEAD',
      tree: option('tree'),
    });
  for (const spec of argv.filter((arg) => !arg.startsWith('--'))) {
    const commit = execFileSync(
      'git',
      ['rev-parse', '--verify', `${spec}^{commit}`],
      { cwd: repo, encoding: 'utf8' },
    ).trim();
    targets.push({
      label: commit.slice(0, 10),
      base: `${commit}^`,
      tree: commit,
    });
  }
  if (targets.length === 0) {
    console.error(
      'usage: checkCommitTypeCoherence.mjs --base=<rev> --tree=<tree-ish> | <commit>...',
    );
    return 2;
  }
  if (messageFile) {
    const finalized = await finalizeCommitTypeCoherence({
      repo, checked: targets[0], message: readFileSync(messageFile, 'utf8'), ref: option('ref'),
    });
    if (!finalized.commit) {
      const { formatCommitGateIncomplete, formatCommitGateRefusal } = await import('./commitGate.mjs');
      const gate = finalized.checked.gate;
      if (gate?.verdict === 'incomplete') {
        console.error(formatCommitGateIncomplete(gate));
        return COMMIT_GATE_EXIT.incomplete;
      }
      if (gate) console.error(formatCommitGateRefusal(gate));
      return 1;
    }
    console.log(`committed ${finalized.commit}: parent=${finalized.checked.base}`);
    console.log(kickRollingHeadTypecheck({ repo }));
    return 0;
  }
  const checker = fileURLToPath(import.meta.url);
  // A local admission is scoped to one comparison. Historical multi-commit
  // invocations retain their output and run each target under its own lease.
  if (targets.length > 1) {
    const shared = argv.filter(arg => arg.startsWith('--') && !arg.startsWith('--base=') && !arg.startsWith('--tree='));
    const selectors = [
      ...(option('tree') ? [argv.filter(arg => arg.startsWith('--base=') || arg.startsWith('--tree='))] : []),
      ...argv.filter(arg => !arg.startsWith('--')).map(spec => [spec]),
    ];
    let status = 0;
    for (const selector of selectors) {
      const child = spawnSync(process.execPath, [...process.execArgv, checker, ...shared, ...selector], { stdio: 'inherit' });
      if (child.error) throw child.error;
      status = Math.max(status, child.status ?? 2);
    }
    return status;
  }

  let incoherent = 0;
  const launcher = fileURLToPath(new URL('../../apps/stack/bin/hstack-exec', import.meta.url));
  const rootPaths = diagnosticRoots ? JSON.parse(diagnosticRoots) : undefined;
  const onWorker = process.env.HAPPIER_DEV_TARGET_EXECUTION === '1';
  const compilerAdmitted = argv.includes('--compiler-admitted');
  const remoteResult = argv.includes('--worker-coherence-result');
  for (const target of targets) {
    const request = prepareCoherence({ repo, ...target, rootPaths, bundledPluginSources });
    let result;
    const needsAdmission = request.scope && (request.scope !== 'tooling' || request.projects.length);
    if (needsAdmission && process.platform !== 'win32' && !compilerAdmitted) {
      const admissionProjects = request.scope === 'scoped'
        ? [COMMIT_TYPE_COHERENCE_SCOPED_PROJECT, ...request.projects] : request.projects;
      const admissionClass = declarationRestoration ? GATE_DECLARATION_COMPARISON_CLASS
        : request.scope === 'tooling' ? 'compilation' : COMMIT_TYPE_COHERENCE_ADMISSION_CLASS;
      const admission = [`--class=${admissionClass}`, `--projects=${admissionProjects.join('\n')}`];
      const controller = process.platform === 'linux' && !onWorker && existsSync(join(repo, 'apps/stack/bin/hstack-exec'));
      const measuredScope = controller && request.scope === 'scoped' && hasScopedCoherenceFloor(launcher, admission, checker);
      if (!declarationRestoration && controller && request.scope !== 'tooling' && !measuredScope) {
        const compare = workerCommitTypeCoherence({ repo, state: commitPackageTypecheckStateDir(repo) });
        result = await compare({ base: request.result.base, tree: request.result.tree, rootPaths, bundledPluginSources, projects: request.projects });
      } else {
        // Release discovery's heap while the local broker queues, then keep
        // the compiler child in the same reservation.
        process.execve(launcher, [launcher, '--heavyweight-admission', ...admission,
          `--machine=${onWorker ? 'worker' : 'local'}`, '--exec-admitted', '--', process.execPath,
          ...process.execArgv, checker, '--compiler-admitted', ...argv], process.env);
      }
    }
    if (declarationRestoration) {
      console.log(JSON.stringify(await compileDeclarationRestoration({ repo, ...target, paths: rootPaths })));
      return 0;
    }
    result ??= compileCoherence(request, { repo, rootPaths });
    if (remoteResult) {
      if (!onWorker || !compilerAdmitted) throw new Error('Remote coherence verdict requires worker admission');
      const { fresh, resolved = [], unowned, roots, base, tree, changed, ms } = result;
      console.log(COMMIT_COHERENCE_RESULT + JSON.stringify({ fresh, resolved, unowned, roots, base, tree, changed, ms }));
      return 0;
    }
    if (diagnosticRoots || bundledPluginSources) {
      const { fresh, resolved = [], unowned, roots } = result;
      console.log(JSON.stringify({ fresh, resolved, unowned, roots }));
      return 0;
    }
    // Blocking producer closure (owner 2026-11-15). TS packets reach it after admission, because
    // the CLI does no work before its queued process image is replaced; zero-TS packets need none.
    const closure = commitProducerClosure({ repo, base: result.base, tree: result.tree }).findings;
    const boundary = commitExtensionBoundaries({ repo, base: result.base, tree: result.tree }).findings;
    const verdict = result.fresh.length || result.unowned.length || closure.length || boundary.length ? 'INCOHERENT' : 'coherent';
    console.log(
      `${verdict} ${target.label}: changed=${result.changed} roots=${result.roots} new=${result.fresh.length} unowned=${result.unowned.length} closure=${closure.length} boundary=${boundary.length} ${(result.ms / 1000).toFixed(1)}s`,
    );
    if (closure.length) console.log('  producer closure:');
    for (const finding of closure) console.log(`  ${finding}`);
    if (boundary.length) console.log('  extension import boundary (new):');
    for (const finding of boundary) console.log(`  ${finding}`);
    for (const row of result.fresh)
      console.log(
        `  ${row.file}(${row.line},${row.column}): TS${row.code} ${row.text}`,
      );
    for (const file of result.unowned) console.log(`  unowned source: ${file} (no ancestor tsconfig.json)`);
    if (result.fresh.length || result.unowned.length || closure.length || boundary.length) incoherent += 1;

  }
  return incoherent ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error?.stderr?.toString?.() || error?.message || error);
    process.exitCode = error?.exitCode === COMMIT_GATE_EXIT.unavailable ? COMMIT_GATE_EXIT.unavailable : 2;
  }
}
