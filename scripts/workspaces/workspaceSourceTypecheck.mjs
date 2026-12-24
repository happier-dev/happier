import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import ts from 'typescript';
import { coerceHappyMonorepoRootFromPath } from '../../apps/stack/scripts/utils/paths/paths.mjs';
import { writeJsonAtomic } from '../../apps/stack/scripts/utils/fs/json.mjs';
import { packageNameOfSpecifier, readWorkspacePackages, SOURCE_CONDITION, workspaceSourceCompilerPaths } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { typecheckCompilerOptions } from './resolveTypeScriptCliInvocation.mjs';
import { isPackageBuildDistOutputTarget, resolvePackageDeclarationTarget } from './packageBuildOutputTargets.mjs';
import { WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE, withWorkspaceBundleLock } from './workspaceBundleLock.mjs';

export function resolveTypecheckCacheDirectory(packageDir, cacheSuffix = '', purpose = 'tsc') {
  const repoRoot = coerceHappyMonorepoRootFromPath(packageDir);
  // Dependency generations replace package node_modules independently of an
  // admitted compilation. Its selected inputs and private outputs belong to
  // the existing workspace declaration cache, outside those installations.
  return repoRoot
    ? resolve(repoRoot, '.project/tmp/typecheck-declarations/projects', relative(repoRoot, packageDir), `${purpose}${cacheSuffix}`)
    : resolve(packageDir, `node_modules/.cache/tsc${cacheSuffix}`);
}

export async function withFiniteTypecheckProjectInputs(directory, check, { signal } = {}) {
  const root = coerceHappyMonorepoRootFromPath(directory);
  if (!root) return check();
  const lockPath = resolve(resolveTypecheckCacheDirectory(root, '', 'finite'), 'projects.lock');
  let acquired = false;
  try {
    return await withWorkspaceBundleLock(async ({ assertOwned }) => {
      acquired = true;
      const result = await check();
      assertOwned();
      return result;
    }, { lockPath, signal, wait: false });
  } catch (error) {
    if (!acquired && error?.code === WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) {
      const { commitPackageTypecheckStateDir } = await import('./commitPackageTypecheck.mjs');
      let state;
      try {
        state = commitPackageTypecheckStateDir(root);
      } catch {
        // A projected source tree can lack a Git common directory.
        state = resolve(homedir(), '.happier-stack/cache/commit-typecheck/*');
      }
      error.message += `. Read rolling HEAD verdicts at ${resolve(state, 'verdicts.log')}`;
    }
    throw error;
  }
}

export async function readWorkspaceTypecheckSources(directory) {
  const repoRoot = coerceHappyMonorepoRootFromPath(directory);
  const packages = repoRoot ? await readWorkspacePackages(repoRoot) : new Map();
  const declarationPaths = {};
  for (const [name, { root, manifest }] of packages) {
    const exports = manifest.exports;
    const entries = Object.keys(exports ?? {}).some(key => key.startsWith('.'))
      ? Object.entries(exports) : [['.', exports ?? manifest.types]];
    for (const [key, value] of entries) {
      const target = resolvePackageDeclarationTarget(value);
      if (target) declarationPaths[key === '.' ? name : name + key.slice(1)] = [resolve(root, target)];
    }
  }
  return { repoRoot, packageNames: new Set(packages.keys()), paths: workspaceSourceCompilerPaths(packages),
    declarationPaths, packageRoots: new Map([...packages].map(([name, { root }]) => [name, root])) };
}

function workspaceDeclarationPaths(options, configPath, sources) {
  const base = options.baseUrl ?? options.pathsBasePath ?? dirname(configPath);
  const declarationTargets = new Set(Object.values(sources.declarationPaths ?? {}).flat());
  const declarationHost = {
    // The manifest owns declaration routes even before publication creates dist.
    fileExists: file => declarationTargets.has(resolve(file)),
    readFile: () => undefined,
    getCurrentDirectory: () => base,
  };
  return Object.fromEntries(Object.entries(options.paths ?? {})
    .filter(([name, targets]) => {
      if (!sources.packageNames.has(packageNameOfSpecifier(name)) || !targets.length) return false;
      if (targets.every(target => resolvePackageDeclarationTarget(target))) return true;
      const specifiers = Object.keys(sources.paths).filter(specifier => !specifier.includes('*') && matchesTypecheckPath(specifier, name));
      return specifiers.length > 0 && specifiers.every(specifier => {
        const resolved = ts.resolveModuleName(specifier, configPath,
          { ...options, paths: { [name]: targets } }, declarationHost).resolvedModule;
        return resolved && resolvePackageDeclarationTarget(resolved.resolvedFileName);
      });
    })
    .map(([name, targets]) => [name, targets.map(target => resolve(base, target))]));
}

export function matchesTypecheckPath(name, pattern) {
  const wildcard = pattern.indexOf('*');
  return wildcard < 0 ? name === pattern
    : name.startsWith(pattern.slice(0, wildcard)) && name.endsWith(pattern.slice(wildcard + 1));
}

export function sourceTypecheckCompilerOptions(options, configPath, sources, { declarations: useDeclarations = false } = {}) {
  if (!sources.repoRoot) return {};
  const originalCache = resolve(dirname(configPath), 'node_modules/.cache');
  const cache = dirname(resolveTypecheckCacheDirectory(dirname(configPath)));
  const outputs = Object.fromEntries(['outDir', 'tsBuildInfoFile'].flatMap(key => {
    if (!options[key]) return [];
    const path = relative(originalCache, options[key]);
    return [[key, !isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\')
      ? resolve(cache, path) : options[key]]];
  }));
  const base = options.baseUrl ?? options.pathsBasePath ?? dirname(configPath);
  const declarations = workspaceDeclarationPaths(options, configPath, sources);
  const configRelative = relative(sources.repoRoot, configPath);
  const repositoryProject = !isAbsolute(configRelative) && configRelative !== '..'
    && !configRelative.startsWith('../') && !configRelative.startsWith('..\\');
  const paths = { ...sources.paths };
  if (useDeclarations) {
    for (const [name, targets] of Object.entries(sources.declarationPaths ?? {})) {
      const root = sources.packageRoots.get(packageNameOfSpecifier(name));
      const ownerRelative = relative(root, configPath);
      // Self imports belong to this check, even if its previous dist is stale.
      if (isAbsolute(ownerRelative) || ownerRelative === '..' || ownerRelative.startsWith('../') || ownerRelative.startsWith('..\\')) {
        paths[name] = targets;
      }
    }
  }
  return {
    ...outputs,
    // Generated config placement must not choose a different ambient environment.
    typeRoots: ts.getEffectiveTypeRoots({ ...options, configFilePath: configPath }, ts.sys),
    customConditions: useDeclarations ? (options.customConditions ?? []).filter(condition => condition !== SOURCE_CONDITION)
      : [...new Set([...(options.customConditions ?? []), SOURCE_CONDITION])],
    paths: {
      ...Object.fromEntries(Object.entries(options.paths ?? {})
        .filter(([name]) => !sources.packageNames.has(packageNameOfSpecifier(name)))
        .map(([name, targets]) => [name, targets.map(target => resolve(base, target))])),
      ...Object.fromEntries(Object.entries(paths)
        .filter(([name]) => (options.paths?.[name] && !declarations[name])
          || !Object.keys(declarations).some(pattern => matchesTypecheckPath(name, pattern)))),
      ...declarations,
    },
    // A generated incremental config otherwise infers its cache directory as
    // the root. Repository source checks include implementations across packages;
    // external scratch consumers without a root retain compiler inference.
    // Package builds keep their authored output boundary.
    ...(options.noEmit && (options.rootDir || repositoryProject) ? { rootDir: sources.repoRoot } : {}),
  };
}

// A source-reference partition may retain a few published declaration
// routes. Preparing one such route must not publish every source import.
function publishedDeclarationPackages(sources, paths) {
  const distRoutes = Object.entries(paths).flatMap(([specifier, targets]) => {
    const name = packageNameOfSpecifier(specifier);
    const root = sources.packageRoots.get(name);
    return root && targets.some(target => isPackageBuildDistOutputTarget(relative(root, target).replaceAll('\\', '/')))
      ? [name] : [];
  });
  return new Set(distRoutes);
}

/** An authored route to a package's published declarations resolves only once they exist. Before that the same
 * import falls through to the sources and planning selects other files. They are published first, so that a
 * fresh clone and a built one plan the same inputs. */
export async function publishRoutedDeclarations(cwd, configPaths, { signal } = {}) {
  const sources = await readWorkspaceTypecheckSources(cwd);
  if (!sources.repoRoot) return;
  configPaths ??= [...sources.packageRoots.values()].map(root => resolve(root, 'tsconfig.json')).filter(path => existsSync(path));
  const host = { ...ts.sys, readDirectory: () => [] };
  const routed = new Set(configPaths.flatMap(path => {
    const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(path, ts.sys.readFile).config ?? {}, host, dirname(path), undefined, path);
    return [...publishedDeclarationPackages(sources, workspaceDeclarationPaths(options, path, sources))];
  }));
  if (!routed.size) return;
  const { prepareWorkspaceTypecheckDeclarations } = await import('./prepareReferencedTypecheckDeclarations.mjs');
  const result = await prepareWorkspaceTypecheckDeclarations(cwd, { workspaceImports: routed, importsFromProjectRoots: routed, signal });
  return result.ok ? undefined : { component: cwd, ...result.failure };
}

/** Referenced source projects retain their compiler-owned declaration graph.
 * Other consumers use public package declarations prepared by the existing
 * publication owner. Authored identity remains available for diagnostics. */
export async function planWorkspaceSourceTypecheckProjects(projects, cwd) {
  const sources = await readWorkspaceTypecheckSources(cwd);
  if (!sources.repoRoot) return;
  const declarationImports = new Map();
  const distOnlyPackages = publishedDeclarationPackages(sources, Object.fromEntries(
    Object.entries(sources.declarationPaths).filter(([specifier]) => !Object.hasOwn(sources.paths, specifier))));
  const preparedProjects = new Map();
  const { readWorkspaceTypecheckProjectImports } = await import('./deriveTypecheckProjects.mjs');
  for (const project of projects) {
    const options = typecheckCompilerOptions(project.args, cwd);
    if (!options?.configFilePath) continue;
    const original = options.configFilePath;
    const useDeclarations = options.disableSourceOfProjectReferenceRedirect !== true;
    const compilerOptions = sourceTypecheckCompilerOptions(options, original, sources, { declarations: useDeclarations });
    const publishedPackages = publishedDeclarationPackages(sources, compilerOptions.paths ?? {});
    if (publishedPackages.size || distOnlyPackages.size || project.observedDistImports?.size) {
      const componentDir = dirname(resolve(cwd, project.authoredProject ?? original));
      const imports = declarationImports.get(componentDir)
        ?? { workspaceImports: new Set(), importsFromProjectRoots: new Set() };
      const observedDistImports = project.observedDistImports ?? new Set();
      const selection = project.workspaceImports ?? readWorkspaceTypecheckProjectImports(original, sources, options, observedDistImports);
      for (const name of selection) {
        if (!publishedPackages.has(name) && !distOnlyPackages.has(name) && !observedDistImports.has(name)) continue;
        imports.workspaceImports.add(name);
        if (!project.workspaceImports) imports.importsFromProjectRoots.add(name);
      }
      declarationImports.set(componentDir, imports);
    }
    const authored = ts.readConfigFile(original, ts.sys.readFile);
    if (authored.error) throw new Error(ts.flattenDiagnosticMessageText(authored.error.messageText, '\n'));
    const cache = /^tsc(?:\.tsrs)?$/u.test(basename(dirname(original)))
      || (project.authoredProject && original !== resolve(cwd, project.authoredProject))
      ? dirname(original) : resolveTypecheckCacheDirectory(dirname(original));
    const target = resolve(cache, `source-${basename(original)}`);
    // Both inherited and inferred snapshots can land in a package's dist,
    // changing the runtime identity seen by dependents after a source check.
    const snapshot = options.noEmit && ts.getTsBuildInfoEmitOutputFilePath({
      ...options, ...compilerOptions, configFilePath: target,
    });
    if (snapshot && [...sources.packageRoots.values()].some(root =>
      isPackageBuildDistOutputTarget(relative(root, snapshot).replaceAll('\\', '/')))) {
      compilerOptions.tsBuildInfoFile = `${target}.tsbuildinfo`;
    }
    preparedProjects.set(original, { project, target, config: {
      extends: original,
      compilerOptions,
      // Project references are not inherited through extends.
      references: (project.references ?? authored.config.references ?? []).map(reference => ({ ...reference,
        path: resolve(dirname(original), reference.path) })),
    } });
    let replaced = false;
    project.args = project.args.map((arg, index) => {
      if (['--project', '-p'].includes(project.args[index - 1])) { replaced = true; return target; }
      if (arg.startsWith('--project=')) { replaced = true; return `--project=${target}`; }
      return arg;
    });
    if (!replaced) project.args.push('--project', target);
    project.project = target;
  }
  return { declarationImports, preparedProjects };
}

export async function publishWorkspaceSourceTypecheckProjects(plan, { signal } = {}) {
  if (!plan) return [];
  const { declarationImports, preparedProjects } = plan;
  const failures = [];
  // A hundred projects import the same few packages. What one of them made current is current for the others.
  const prepared = new Set();
  const due = names => new Set([...names].filter(name => !prepared.has(name)));
  for (const [componentDir, imports] of declarationImports) {
    const workspaceImports = due(imports.workspaceImports);
    if (!workspaceImports.size) continue;
    const { prepareWorkspaceTypecheckDeclarations } = await import('./prepareReferencedTypecheckDeclarations.mjs');
    const result = await prepareWorkspaceTypecheckDeclarations(componentDir, { workspaceImports, importsFromProjectRoots: due(imports.importsFromProjectRoots), signal });
    for (const name of result.prepared ?? []) prepared.add(name);
    if (!result.ok) failures.push({ component: componentDir, ...result.failure });
  }
  await Promise.all([...preparedProjects.values()].map(async ({ project, target, config }) => {
    const references = config.references.map(reference => ({ ...reference,
      path: preparedProjects.get(reference.path)?.target ?? reference.path }));
    project.references = references;
    await writeJsonAtomic(target, { ...config, references });
  }));
  return failures;
}


export async function prepareWorkspaceSourceTypecheckProjects(projects, cwd) {
  return await publishWorkspaceSourceTypecheckProjects(await planWorkspaceSourceTypecheckProjects(projects, cwd));
}
