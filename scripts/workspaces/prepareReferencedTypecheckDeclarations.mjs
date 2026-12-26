import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readWorkspaceTypecheckProjectImports } from './deriveTypecheckProjects.mjs';
import { typecheckCompilerOptions } from './resolveTypeScriptCliInvocation.mjs';
import { resolveNativeTypeScriptThreadBudget } from './typeScriptThreads.mjs';
import { ensureWorkspacePackagesBuiltByName, readWorkspaceComponentDependencyGraph } from './ensureWorkspacePackagesBuilt.mjs';
import { WorkspacePackageBuildError } from './buildInputConvergence.mjs';
import { runCommand, exitWithCommandResult } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { coerceHappyMonorepoRootFromPath } from '../../apps/stack/scripts/utils/paths/paths.mjs';
import { readWorkspaceTypecheckSources } from './workspaceSourceTypecheck.mjs';
import { collectPackageBuildOutputTargets, isPackageBuildDistOutputTarget } from './packageBuildOutputTargets.mjs';
import { CompilerDiagnosticOutsideRepositoryError, compilerDiagnosticFromLine } from '../testing/lib/compilerBaseline.mjs';

function workspaceDeclarationPackageNames(repoDir, graph, workspaceImports, importsFromProjectRoots) {
  const names = [];
  // Keep the component's dependency order for builds that form a cycle.
  // A project's own source traversal can also follow imports through another
  // workspace's source. Derived partition inventories include ambient
  // discovery and do not widen the declaring component's dependency closure.
  const candidates = new Set([...graph.closure].filter(name => workspaceImports.has(name)));
  for (const name of importsFromProjectRoots) candidates.add(name);
  for (const name of candidates) {
    const dir = graph.packageDirsByName.get(name);
    if (!dir || !relative(repoDir, dir).replaceAll('\\', '/').startsWith('packages/')) continue;
    const manifest = graph.packageJsonByDir.get(dir);
    // The package build owns published declarations, including builds with a
    // separate compiler configuration or a bundler-provided declaration emit.
    const publishesDeclarations = collectPackageBuildOutputTargets(manifest)
      .some(target => isPackageBuildDistOutputTarget(target) && /\.d\.[cm]?ts$/u.test(target));
    if (publishesDeclarations) names.push(name);
  }
  return names;
}

function firstDeclarationDiagnostic(output, packageDir, repoDir) {
  if (!packageDir) return undefined;
  for (const line of output.split(/\r?\n/u)) {
    try {
      const diagnostic = compilerDiagnosticFromLine(line, packageDir, repoDir);
      // Nested publishers can write relative locations from a different cwd.
      // Only a location grounded in this worktree can accompany the failure.
      if (diagnostic && diagnostic.code !== 6305 && existsSync(resolve(repoDir, diagnostic.file))) {
        const { message, ...location } = diagnostic;
        return { ...location, text: message };
      }
    } catch (error) {
      if (!(error instanceof CompilerDiagnosticOutsideRepositoryError)) throw error;
    }
  }
}

/** Consumers of published declarations share the package owner's verified
 * receipts, emission and staging. The compiler's own project declarations
 * retain their private output paths. */
export async function prepareWorkspaceTypecheckDeclarations(componentDir, {
  env = process.env, signal, workspaceImports, importsFromProjectRoots = [],
} = {}) {
  const started = performance.now();
  const repoDir = coerceHappyMonorepoRootFromPath(componentDir);
  const graph = await readWorkspaceComponentDependencyGraph(componentDir, { monorepoRoot: repoDir });
  if (graph && !(workspaceImports instanceof Set)) {
    throw Object.assign(new Error(`Cannot determine workspace declaration imports for ${componentDir}`),
      { code: 'TYPECHECK_WORKSPACE_IMPORTS_UNAVAILABLE' });
  }
  const names = graph ? workspaceDeclarationPackageNames(repoDir, graph, workspaceImports, importsFromProjectRoots) : [];
  const failed = [];
  const failure = (status, projects, diagnostics) => ({ ok: false, failure: {
    step: 'declaration-emission', status, projects, ...(diagnostics.length ? { diagnostics } : {}),
  } });
  let built = [];
  // Finite projects already observed their workspace imports during derivation.
  // The publisher still prepares every dependency required by those packages.
  if (names.length) {
    try {
      const admittedBytes = process.constrainedMemory();
      const { compilerThreadEnv } = resolveNativeTypeScriptThreadBudget({ compiler: 'microsoft', args: [], env });
      // Allow the same 8 GiB as a small worker run: 7 GiB for Go plus room
      // for the package worker. With no known memory limit, keep one build.
      const memorySlots = Number.isSafeInteger(admittedBytes) ? Math.floor(admittedBytes / (8 * 1024 ** 3)) : 1;
      const cpuSlots = Math.floor(availableParallelism() / (Number(compilerThreadEnv.GOMAXPROCS) + 1));
      const result = await ensureWorkspacePackagesBuiltByName(repoDir, names, {
        env, signal, buildMode: 'source-dev', maxConcurrentBuilds: Math.max(1, Math.min(memorySlots, cpuSlots)),
        visitedNames: [graph.componentPackageJson.name],
        onPackageBuildResult: ({ packageName, reason }) => {
          if (reason === 'failed') failed.push(packageName);
        },
      });
      if (result.stalePackages?.length) {
        const projects = result.stalePackages.map(({ packageName }) => packageName);
        const diagnostics = result.stalePackages.map(({ packageName, diagnosticSummary }) =>
          firstDeclarationDiagnostic(diagnosticSummary ?? '', graph.packageDirsByName.get(packageName), repoDir)).filter(Boolean);
        return failure(1, projects, diagnostics);
      }
      built = result.built;
    } catch (error) {
      if (!(error instanceof WorkspacePackageBuildError) || error.code !== 'EEXIT' || error.cause?.signal) throw error;
      return failure(error.cause?.exitCode ?? 1, failed,
        [firstDeclarationDiagnostic(error.message, graph.packageDirsByName.get(failed.at(-1)), repoDir)].filter(Boolean));
    }
  }
  return { ok: true, built, prepared: names, declarations: built.filter(name => names.includes(name)), elapsedMs: Math.round(performance.now() - started) };
}

if (process.argv[2] === '--prepare-for-typecheck' && process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [componentDir, delimiter, command, ...args] = process.argv.slice(3);
  if (delimiter !== '--' || !command) throw new Error('Invalid admitted typecheck invocation');
  const cancellation = new AbortController();
  let cancelledSignal;
  const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => {
    cancelledSignal ??= signal;
    cancellation.abort();
  }]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  try {
    const started = performance.now();
    process.stderr.write(`[typecheck-preparation] starting ${JSON.stringify({ component: componentDir,
      at: new Date().toISOString() })}\n`);
    const options = typecheckCompilerOptions(args.slice(1), process.cwd());
    const sources = await readWorkspaceTypecheckSources(resolve(componentDir));
    const workspaceImports = readWorkspaceTypecheckProjectImports(options?.configFilePath, sources, options);
    const result = await prepareWorkspaceTypecheckDeclarations(resolve(componentDir), {
      signal: cancellation.signal,
      workspaceImports, importsFromProjectRoots: workspaceImports,
    });
    cancellation.signal.throwIfAborted();
    process.stderr.write(`[typecheck-preparation] ${JSON.stringify({ component: componentDir, packageBuilds: result.built?.length ?? 0,
      ...(result.ok ? { declarations: result.declarations.length } : { failure: result.failure }),
      elapsedMs: Math.round(performance.now() - started), at: new Date().toISOString() })}\n`);
    process.stderr.write(`[typescript] starting ${JSON.stringify({ at: new Date().toISOString() })}\n`);
    const checked = await runCommand(command, args, { cwd: process.cwd(), env: process.env,
      signal: cancellation.signal, stdio: 'inherit', ownedProcessGroup: true });
    exitWithCommandResult(!result.ok && checked.status === 0 ? { ...checked, status: result.failure.status } : checked);
  } catch (error) {
    if (!cancelledSignal) process.stderr.write(`[typecheck-preparation] failed ${error.stack ?? error}\n`);
    exitWithCommandResult({ error: !cancelledSignal && error.exitCode === undefined ? error : undefined,
      status: error.exitCode, signal: cancelledSignal ?? error.signal });
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}

export { prepareReferencedTypecheckDeclarations, orderTypecheckProjects } from './prepareTypecheckSourceReferences.mjs';
if (process.argv[2] === '--workspace-declarations' && process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.stderr.write('[typecheck-declarations] queued preparation expired after the workspace publisher changed; retry the typecheck\n');
  process.exitCode = 1;
}
