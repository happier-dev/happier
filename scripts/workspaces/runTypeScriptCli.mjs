import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { constants, tmpdir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { exitWithCommandResult, runCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';

import { prepareTypeScriptProjectBuildFromArgs, verifyTypeScriptProjectCoverage } from './prepareTypeScriptProjectBuild.mjs';
import { readReferencedUiTypecheckProjects } from './deriveTypecheckProjects.mjs';
import { writeJsonAtomic } from '../../apps/stack/scripts/utils/fs/json.mjs';
import { prepareReferencedTypecheckDeclarations, orderTypecheckProjects } from './prepareReferencedTypecheckDeclarations.mjs';
import { ensureWorkspacePackagesBuiltForComponents } from './ensureWorkspacePackagesBuilt.mjs';
import { planWorkspaceSourceTypecheckProjects, publishRoutedDeclarations, publishWorkspaceSourceTypecheckProjects, withFiniteTypecheckProjectInputs } from './workspaceSourceTypecheck.mjs';
import { createTypecheckDiagnosticRun, createTypecheckInputObservation, isCompleteTypecheckDiagnosticResult, typecheckDiagnosticFailureIdentifier, typecheckFailureDetail, typecheckPartitionFailure, typecheckUnavailableStatus } from './typecheckDiagnostics.mjs';
import {
  assertTypeScriptCompilationAllowed,
  resolveTypeScriptCliInvocation,
  shouldRouteTypeScriptCliThroughHstack,
  typecheckCompilerOptions,
} from './resolveTypeScriptCliInvocation.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..', '..');
const args = process.argv.slice(2);
const projectBatchWorkerArg = '--prepare-typecheck-project-batch';
const projectBatchPath = args.length === 2 && args[0] === projectBatchWorkerArg ? args[1] : undefined;
// Executor options belong to its existing placement/admission policy, never
// to TypeScript. Keep the controller's explicit local-compilation guard there.
const executorArgs = [];
if (args[0] === '--local') {
  executorArgs.push(args.shift());
  while (args[0] === '--allow-local-compilation' || args[0]?.startsWith('--local-reason=')) {
    executorArgs.push(args.shift());
  }
}
let coverageBaseline;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] !== '--verifyProjectCoverage') continue;
  coverageBaseline = args[index + 1];
  if (!coverageBaseline || coverageBaseline.startsWith('-')) {
    process.stderr.write('--verifyProjectCoverage requires a baseline tsconfig path\n');
    process.exit(1);
  }
  args.splice(index, 2);
  index -= 1;
}

assertTypeScriptCompilationAllowed(args, process.env);

function compilerProjects(args) {
  const projects = [];
  const sharedArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-p' || arg === '--project') {
      const project = args[++index];
      // Leave malformed native arguments intact for the compiler's diagnostic.
      if (!project || project.startsWith('-')) return [{ args, project: null }];
      projects.push(project);
    } else if (arg.startsWith('--project=')) {
      projects.push(arg.slice('--project='.length));
    } else {
      sharedArgs.push(arg);
    }
  }
  if (projects.length <= 1) return [{ args, project: projects[0] ?? null }];
  return projects.map((project) => ({ args: [...sharedArgs, '--project', project], project }));
}

function reportMeasuredPhase(phase, started, fields = {}) {
  if (process.env.HAPPIER_TYPECHECK_REPORT_DIR) {
    process.stderr.write(`[typecheck-timing] ${JSON.stringify({ phase, ...fields, ms: Math.round(performance.now() - started) })}\n`);
  }
}

async function runCompiler(invocation, project, isCancelled, captureDiagnostics = false) {
  const options = { ownedProcessGroup: true, cwd: process.cwd(), stdio: 'inherit',
    env: { ...process.env, ...invocation.compilerThreadEnv } };
  const diagnosticReportDir = process.env.HAPPIER_TYPECHECK_REPORT_DIR;
  const capture = Boolean(diagnosticReportDir) || captureDiagnostics;
  const compilerArgs = [...invocation.argsPrefix, ...project.args, ...(invocation.argsSuffix ?? []),
    ...(invocation.compilerThreadArgs ?? []), ...(capture ? ['--pretty', 'false'] : [])];
  const execute = async (command, args) => {
    if (!capture) return await runCommand(command, args, options);
    // A descendant can retain a diagnostic pipe after the compiler exits.
    // Regular files preserve all compiler output without waiting for that EOF;
    // foreground custody still owns the compiler's exit and cancellation.
    // Set up descriptors synchronously so signal forwarding is installed by
    // runCommand before the event loop can deliver cancellation.
    const directory = mkdtempSync(resolve(tmpdir(), 'happier-typecheck-output-'));
    const descriptors = [];
    try {
      descriptors.push(openSync(resolve(directory, 'stdout'), 'w'));
      descriptors.push(openSync(resolve(directory, 'stderr'), 'w'));
      const result = await runCommand(command, args, { ...options, stdio: ['inherit', ...descriptors] });
      const [stdout, stderr] = await Promise.all([
        readFile(resolve(directory, 'stdout')),
        readFile(resolve(directory, 'stderr')),
      ]);
      process.stdout.write(stdout);
      process.stderr.write(stderr);
      return { ...result, stdout: stdout.toString(), stderr: stderr.toString() };
    } finally {
      for (const descriptor of descriptors) closeSync(descriptor);
      rmSync(directory, { recursive: true, force: true });
    }
  };
  // A partition prints nothing until it finishes. Name each one when it starts and in its
  // verdict, so an earlier partition's failure never reads as the run's last word.
  const projectName = project.authoredProject ?? project.project;
  process.stderr.write(`[typescript] starting ${JSON.stringify({ project: projectName, at: new Date().toISOString() })}\n`);
  const started = performance.now();
  const publish = async result => {
    reportMeasuredPhase('compiler', started, { project: projectName && basename(projectName),
      compiler: basename(invocation.compilerPath), status: result.status });
    const checkFailure = typecheckPartitionFailure(result);
    if (result.error || result.signal || result.status !== 0) {
      const reason = result.error ? typecheckDiagnosticFailureIdentifier(result.error, 'spawn')
        : result.signal ? 'compiler-signal' : checkFailure?.kind ?? 'compiler-exit';
      process.stderr.write(`[typecheck-failure] compiler: exit=${result.status ?? 'unavailable'} signal=${result.signal ?? 'none'} reason=${reason} project=${projectName}\n`);
    }
    if (diagnosticReportDir) {
      const options = result.status !== 0 ? typecheckCompilerOptions(project.args, process.cwd()) : undefined;
      const declarationOutput = options?.emitDeclarationOnly && (options.declarationDir ?? options.outDir);
      await writeJsonAtomic(resolve(diagnosticReportDir, `${randomUUID()}.json`), {
        cwd: process.cwd(), project: projectName,
        compiler: invocation.compilerPath,
        status: result.status, signal: result.signal,
        ...(declarationOutput ? { declarationOutput } : {}),
        ...(checkFailure ? { checkFailure } : {}),
        ...(result.error ? { error: { message: result.error.message, code: result.error.code } } : {}),
        stdout: result.stdout ?? '', stderr: result.stderr ?? '',
      });
    }
    return checkFailure ? { ...result, checkFailure } : result;
  };
  if (process.platform !== 'linux' || process.env.CI !== 'true' || process.env.HAPPIER_TYPESCRIPT_CLI_MEASURE_RSS !== '1') {
    return await publish(await execute(invocation.command, compilerArgs));
  }

  // A private result file keeps binary terminal streams inherited and preserves
  // native spawn failures, numeric statuses and signals as distinct outcomes.
  const reportDir = await mkdtemp(resolve(tmpdir(), 'happier-typescript-rss-'));
  const reportPath = resolve(reportDir, 'result.json');
  try {
    if (isCancelled()) return { status: 0, signal: null };
    const adapterResult = await execute('python3', [resolve(scriptDir, 'measureTypeScriptCompiler.py'), reportPath, invocation.command, ...compilerArgs]);
    if (adapterResult.error || adapterResult.signal || adapterResult.status !== 0) return await publish(adapterResult);
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    if (report.error) return await publish({ ...adapterResult, status: null, signal: null, error: Object.assign(new Error(report.error.message), { code: report.error.code }) });
    const exited = Number.isInteger(report.status) && report.status >= 0 && report.status <= 255 && report.signal === null;
    const signalled = report.status === null && typeof report.signal === 'string' && constants.signals[report.signal] !== undefined;
    if ((!exited && !signalled) || !Number.isInteger(report.maxRssKiB) || report.maxRssKiB < 0) {
      throw new Error('Invalid TypeScript compiler measurement result');
    }
    process.stderr.write(`[typescript] ${JSON.stringify({ project: project.project, metric: 'wait4-child-max-rss', ...report })}\n`);
    return await publish({ ...adapterResult, status: report.status, signal: report.signal });
  } finally {
    await rm(reportDir, { recursive: true, force: true });
  }
}

// Automatic command placement is POSIX-only; Windows compilation stays local.
if (!projectBatchPath && process.platform !== 'win32'
  && (executorArgs.length > 0 || shouldRouteTypeScriptCliThroughHstack({ args, env: process.env }))) {
  const launcher = resolve(repoRoot, 'apps', 'stack', 'bin', 'hstack-exec');
  const scriptFromWorkspace = relative(process.cwd(), fileURLToPath(import.meta.url));
  const routedArgs = coverageBaseline ? ['--verifyProjectCoverage', coverageBaseline, ...args] : args;
  const routedResult = await runCommand(launcher, [...executorArgs, '--', 'node', scriptFromWorkspace, ...routedArgs], {
    ownedProcessGroup: true,
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env,
  });
  exitWithCommandResult(routedResult);
} else {
  let result = { status: 0, signal: null };
  let cancelled = false;
  let cancelledSignal;
  const preparation = new AbortController();
  const cancellationSignals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const cancellationHandlers = cancellationSignals.map(signal => [signal, () => {
    cancelled = true;
    cancelledSignal ??= signal;
    preparation.abort();
  }]);
  // Forwarding and reaping stay with runCommand. A graceful native exit must
  // still stop the batch after the user cancels the containing operation.
  for (const [signal, handler] of cancellationHandlers) process.on(signal, handler);
  let failureStep = 'project-preparation';
  const workspaceBuildMode = 'source-dev';
  async function prepareProjectBatch(projects) {
    const { prepareUiTypecheckProjects } = await import('../../apps/ui/scripts/deriveTypecheckProjects.mjs');
    const uiInventory = cancelled ? undefined : await prepareUiTypecheckProjects(projects, process.cwd());
    const { prepareCliTypecheckProjects } = await import('../../apps/cli/scripts/deriveTypecheckProjects.mjs');
    const inventory = cancelled ? undefined : await prepareCliTypecheckProjects(projects, process.cwd());
    // Finite source checks emit only their internal compiler partitions. Their
    // public project set is source-owned even when not every partition is noEmit.
    const sourceTypecheck = Boolean(inventory ?? uiInventory)
      || projects.every(project => typecheckCompilerOptions(project.authoredArgs, process.cwd())?.noEmit === true);
    // Source checks read workspace exports directly. Emitting package builds
    // retain the existing publication/currentness owner and preparation.
    const components = new Set([
      ...projects.flatMap(project => {
        const options = typecheckCompilerOptions(project.authoredArgs, process.cwd());
        return options ? [options.configFilePath ? dirname(options.configFilePath) : process.cwd()] : [];
      }),
      ...readReferencedUiTypecheckProjects(projects, process.cwd()).map(project => dirname(project)),
    ]);
    const started = performance.now();
    const built = new Set();
    failureStep = 'workspace-preparation';
    try {
      const prepared = sourceTypecheck ? { built: [] } : await ensureWorkspacePackagesBuiltForComponents([...components], {
        quiet: true, buildMode: workspaceBuildMode, deferBundledWorkspaceSync: true, signal: preparation.signal,
      });
      for (const name of prepared.built) built.add(name);
    } catch (error) {
      if (!cancelledSignal) throw error;
    }
    if (cancelledSignal) result = { status: null, signal: cancelledSignal };
    if (components.size && !cancelled) process.stderr.write(`[typecheck-preparation] ${JSON.stringify({ built: [...built],
      elapsedMs: Math.round(performance.now() - started) })}\n`);
    failureStep = 'project-coverage';
    if (coverageBaseline && !cancelled) await verifyTypeScriptProjectCoverage({ baselinePath: coverageBaseline,
      baseline: (inventory ?? uiInventory)?.baseline,
      projectPaths: projects.map(({ project }) => project).filter(Boolean), cwd: process.cwd() });
    failureStep = 'declaration-preparation';
    const producers = cancelled ? [] : await prepareReferencedTypecheckDeclarations(projects, process.cwd(), inventory ?? uiInventory);
    const orderedProjects = cancelled ? [] : producers.length ? orderTypecheckProjects([...producers, ...projects]) : projects;
    const sourcePlan = !cancelled && sourceTypecheck
      ? await planWorkspaceSourceTypecheckProjects([...producers, ...projects], process.cwd()) : undefined;
    return { projects, producers, orderedProjects, sourceTypecheck, components, sourcePlan };
  }

  async function prepareFiniteProjectBatch(projects) {
    const started = performance.now();
    // TS5 graph traversal retains module-resolution and source ownership data.
    // Reap that process before starting the declaration publisher or compiler.
    // The parent keeps the project lock and uses the same resolved projections.
    const directory = await mkdtemp(resolve(tmpdir(), 'happier-typecheck-project-batch-'));
    const path = resolve(directory, 'batch');
    try {
      // V8 preserves the producers' shared identities and their workspace-import Sets.
      await writeFile(path, serialize({ projects, coverageBaseline }));
      if (cancelled) return;
      const prepared = await runCommand(process.execPath, [fileURLToPath(import.meta.url), projectBatchWorkerArg, path], {
        cwd: process.cwd(), stdio: 'inherit', ownedProcessGroup: true, signal: preparation.signal,
      });
      if (cancelled) return;
      if (prepared.error) throw prepared.error;
      if (prepared.status !== 0 || prepared.signal) {
        if (prepared.signal) result = prepared;
        else {
          process.stderr.write(`[typecheck-failure] not-started: project preparation exited with status ${prepared.status ?? 'unavailable'}\n`);
          result = { status: typecheckUnavailableStatus, signal: null };
        }
        return;
      }
      return deserialize(await readFile(path));
    } finally {
      await rm(directory, { recursive: true, force: true });
      reportMeasuredPhase('project-graph', started);
    }
  }

  async function checkProjects({ projects, producers, orderedProjects, sourceTypecheck, components, sourcePlan }) {
    failureStep = 'declaration-preparation';
    if (!cancelled && sourceTypecheck) {
      const started = performance.now();
      const failures = await publishWorkspaceSourceTypecheckProjects(sourcePlan, { signal: preparation.signal });
      reportMeasuredPhase('workspace-declarations', started, { workspaces: [...new Set(
        [...sourcePlan?.declarationImports.values() ?? []].flatMap(({ workspaceImports }) => [...workspaceImports]),
      )].sort() });
      for (const failure of failures) {
        process.stderr.write(`[typecheck-declaration-failure] ${JSON.stringify(failure)}\n`);
        result = { status: failure.status, signal: null };
      }
    }
    let inputObservation;
    if (!cancelled && sourceTypecheck) {
      try { inputObservation = await createTypecheckInputObservation([...producers, ...projects]); }
      catch (error) { process.stderr.write(`[typecheck-inputs] unavailable: ${typecheckDiagnosticFailureIdentifier(error, 'capture')}; compiler verdict unchanged\n`); }
    }
    // A consumer reads only the declarations of a producer; the producer's own package checks it. One unchecked build
    // makes them all, reads each file once and skips the projects whose inputs did not change.
    if (producers.length) {
      const args = ['--build', ...producers.map(({ project }) => project), '--noCheck', '--builders', '4'];
      const build = { project: 'declarations', args, authoredArgs: producers[0].authoredArgs, producers };
      orderedProjects = [build, ...orderedProjects.filter(project => !producers.includes(project))];
      producers = [build];
    }
    let diagnostics;
    if (!cancelled) {
      try { diagnostics = await createTypecheckDiagnosticRun({ projects, producers }); }
      catch (error) { process.stderr.write(`[typecheck-delta] unavailable: ${typecheckDiagnosticFailureIdentifier(error, 'initialization')}; compiler verdict unchanged\n`); }
    }
    let attempted = false;
    for (const project of orderedProjects) {
      if (cancelled) break;
      // Output paths belong to the authored config; finite projections inherit
      // them through extends and only replace membership and references.
      failureStep = 'project-build-preparation';
      for (const { authoredArgs } of project.producers ?? [project]) prepareTypeScriptProjectBuildFromArgs(authoredArgs, { cwd: process.cwd() });
      // Declaration preparation is a UI workload. Expose its actual project
      // to the existing classifier instead of charging it to the CLI consumer.
      failureStep = 'compiler-resolution';
      const invocation = resolveTypeScriptCliInvocation({ args: (project.producers?.[0] ?? project).args, admissionArgs: project.authoredArgs, repoRoot,
        workspaceDir: process.cwd(), processExecPath: process.execPath, prepareWorkspaceDeclarations: false });
      if (project.producers) { delete invocation.argsSuffix; delete invocation.compilerThreadArgs; } // both belong to one project
      const producer = producers.includes(project);
      failureStep = 'compiler';
      attempted = true;
      const projectResult = await runCompiler(invocation, project, () => cancelled, diagnostics?.enabled || producer);
      diagnostics?.record(project, projectResult);
      if (projectResult.signal) {
        result = projectResult;
        break;
      }
      if (projectResult.error || projectResult.status == null) {
        result = { status: typecheckUnavailableStatus, signal: null };
        break;
      }
      if (projectResult.checkFailure) result = { status: typecheckUnavailableStatus, signal: null };
      if (projectResult.status !== 0) {
        if (result.status !== typecheckUnavailableStatus) result = projectResult;
        // Semantic diagnostics do not stop the remaining strict checks. The
        // compiler owns reference resolution and reports missing declarations;
        // an incremental emit list is not a completeness/admission contract.
        if (producer && (cancelled || !isCompleteTypecheckDiagnosticResult(projectResult))) break;
      }
    }
    if (inputObservation && !cancelled) {
      try { process.stderr.write(`[typecheck-inputs] ${JSON.stringify(await inputObservation.publish())}\n`); }
      catch (error) { process.stderr.write(`[typecheck-inputs] unavailable: ${typecheckDiagnosticFailureIdentifier(error, 'observation')}; compiler verdict unchanged\n`); }
    }
    if (!cancelled && !attempted) {
      process.stderr.write('[typecheck-failure] not-started: no compiler projects ran\n');
      result = { status: typecheckUnavailableStatus, signal: null };
    }
    if (!cancelled && diagnostics?.enabled) {
      if (result.status === 0 && !diagnostics.hasCompleteResults()) {
        process.stderr.write('[typecheck-failure] incomplete: no complete diagnostic result for every requested project\n');
        result = { status: typecheckUnavailableStatus, signal: null };
      }
      try {
        const locationsOnly = process.env.HAPPIER_TYPECHECK_LOCATIONS_ONLY === '1';
        const reports = await diagnostics.publish({ locationsOnly });
        for (const report of reports) {
          if (locationsOnly) process.stderr.write(`[typecheck-locations] ${JSON.stringify(report)}\n`);
          else process.stderr.write(`[typecheck-delta] ${report.package}: ${report.baseline ? `${report.newInTouchedPaths} new in touched paths; baseline ${report.baselineSource}` : 'baseline unavailable (first run or changed project set)'}; ${report.total} diagnostics, ${report.globalDiagnostics} global; ${report.path}${report.completion === 'complete with producer diagnostics' ? `; ${report.completion}` : ''}\n`);
        }
        if (!reports.length) process.stderr.write('[typecheck-delta] unavailable: no complete diagnostic result; previous baseline retained\n');
      } catch (error) {
        process.stderr.write(`[typecheck-delta] unavailable: ${typecheckDiagnosticFailureIdentifier(error, 'snapshot')}; compiler verdict unchanged\n`);
      }
    }
    if (!sourceTypecheck && !cancelled && !result.error && !result.signal && Number.isInteger(result.status) && result.status > 0 && result.status !== typecheckUnavailableStatus) {
      // Diagnose on the worker only after failure, never prepare or retry. A
      // broken/moving record must not replace the compiler's terminal result.
      try {
        const { findFirstNoncurrentWorkspaceDependency } = await import('./ensureWorkspacePackagesBuilt.mjs');
        const producer = cancelled ? null : await findFirstNoncurrentWorkspaceDependency(process.cwd(), {
          buildMode: components.size ? workspaceBuildMode : 'strict',
        });
        if (producer && !cancelled) process.stderr.write(`${producer} declarations are older than its source; rebuild: ./apps/stack/bin/hstack-exec -- pnpm run build:packages ${producer}\n`);
      } catch {
        // This optional hint cannot turn an inspection failure into a verdict.
      }
    }
  }
  try {
    const cwd = process.cwd();
    const projects = compilerProjects(args).map(project => ({ ...project, authoredProject: project.project, authoredArgs: project.args }));
    // Finite batches and direct UI/CLI partitions share generated inputs.
    // A CLI check can also regenerate UI projects and foreign memberships.
    const sharesFiniteInputs = projects.some(({ project }) => project
      && ['cli', 'ui'].includes(basename(dirname(resolve(cwd, project)))));
    if (projectBatchPath) {
      const request = deserialize(await readFile(projectBatchPath));
      coverageBaseline = request.coverageBaseline;
      const batch = await prepareProjectBatch(request.projects);
      if (!cancelled) await writeFile(projectBatchPath, serialize(batch));
    } else if (sharesFiniteInputs) {
      failureStep = 'project-input-admission';
      await withFiniteTypecheckProjectInputs(cwd, async () => {
        failureStep = 'declaration-preparation';
        const failure = await publishRoutedDeclarations(cwd, undefined, { signal: preparation.signal });
        if (failure) {
          process.stderr.write(`[typecheck-declaration-failure] ${JSON.stringify(failure)}\n`);
          result = { status: failure.status, signal: null };
          return;
        }
        failureStep = 'project-preparation';
        const batch = await prepareFiniteProjectBatch(projects);
        if (batch) await checkProjects(batch);
      }, { signal: preparation.signal });
    } else {
      await checkProjects(await prepareProjectBatch(projects));
    }
    if (cancelledSignal) result = { status: null, signal: cancelledSignal };
  } catch (error) {
    if (cancelledSignal && (failureStep === 'project-input-admission' || failureStep === 'declaration-preparation')) {
      result = { status: null, signal: cancelledSignal };
    } else {
      process.stderr.write(`[typecheck-failure] ${typecheckDiagnosticFailureIdentifier(error, failureStep)}\n`);
      process.stderr.write(`[typecheck-failure-detail] ${JSON.stringify(typecheckFailureDetail(error))}\n`);
      if (Array.isArray(error?.cycle)) process.stderr.write(`[typecheck-reference-cycle] ${error.cycle.join(' -> ')}\n`);
      result = { status: typecheckUnavailableStatus, signal: null };
    }
  } finally {
    for (const [signal, handler] of cancellationHandlers) process.off(signal, handler);
  }
  exitWithCommandResult(result);
}
