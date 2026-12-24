import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, existsSync, rmSync, watch, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FOCUSED_TEST_ADMISSION_CLASSES } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { FOCUSED_PREPARATION_NEEDS_BUILD } from '../../apps/stack/scripts/utils/dev_targets/exact_test_start.mjs';
import { removeOwnedDirectorySync } from '../../apps/stack/scripts/utils/fs/fs.mjs';
import { readJsonIfExists } from '../../apps/stack/scripts/utils/fs/json.mjs';
import {
  focusedScopeCompletion, focusedSourceDirectory, focusedSourceIndexFile, focusedSourceScopeFile, focusedSourceSeedSlot,
  focusedUiAssetPreparation, retainFocusedUiAssets,
} from '../../apps/stack/scripts/utils/dev_targets/focused_worktree_pool.mjs';
import { CLI_SOURCE_ONLY_PREPARATION } from '../../apps/cli/scripts/vitestPreparation.mjs';
import { readOwnJobScopeMemoryMax } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { withRemoteValidationDependencies } from '../../apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs';
import { exactPayloadWrites, isDirectVitestCommand, resolveCommandWorkspaceLocks, resolveDirectVitestConfig, resolveExactTreeRunnerPlacement } from '../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs';
import { handOffPreparedVitestWriter, setCommitAdmissionDiskIdle, uiVitestShardArgs } from '../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { isRoutedCommandScratch } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { redactFailureDiagnostic, runCommand } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { commitLockfile, DEPENDENCY_INPUT } from '../workspaces/commitLockfile.mjs';
import {
  CLI_SOURCE_INTEGRATION_VITEST_CONFIG, CLI_UNIT_VITEST_CONFIG,
  exactBaselineRequest, exactTestFilesAreRegular, exactTreeLayoutChanged, exactTreeLayoutDiff, exactTreePhases, prepareExactTreeRequest,
  readExactTreeCommand, takeStaleArrival,
} from './lib/exactTreeInput.mjs';
import { shouldSubmitExactTreeService, submitExactTreeService } from './lib/exactTreeService.mjs';
import { exactMonotonicMs, exactRouteFields, reportExactPreflight, reportFocusedWorktreeCapture } from './lib/exactTreeTelemetry.mjs';
import { exactTestFailureKey, executedCount, judgeExactRedBaseline, readExactPhaseResult, reportPairVerdict, writeExactPhaseResult } from './lib/exactTreeVerdict.mjs';
import { namedTestCommand } from './lib/namedTestCommand.mjs';
import { quickRunModuleCacheEnv } from './lib/quickRunModuleCache.mjs';
import { CLI_INTEGRATION_RE } from './lib/testFileNames.mjs';

const entry = fileURLToPath(import.meta.url);
const toolingRoot = resolve(dirname(entry), '../..');
const seconds = ms => (ms / 1000).toFixed(3);
const stdio = ['ignore', 'inherit', 'inherit'];
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const run = async (command, args, options) => {
  const result = await runCommand(command, args, { stdio, ...options });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`${command} interrupted (${result.signal ?? 'no status'})`);
  return result.status;
};

function testVerdictError(phase, verdict, detail) {
  return Object.assign(new Error(`${phase} verdict=${verdict}: ${detail}`), {
    code: `exact-tree-test-${verdict === 'setup-failure' ? 'setup-failed' : verdict}`,
  });
}

function vitestCommands(component, tests, command, explicitCliUnitConfig, literalTests) {
  if (literalTests) return [{ files: literalTests, args: command }];
  // Named CLI files share the admission and checkout. The unit config excludes
  // integration files, and either group may contain the intended RED assertion.
  const groups = component === 'apps/cli' && tests.length
    ? Map.groupBy(tests, file => CLI_INTEGRATION_RE.test(file))
    : new Map([[false, tests]]);
  return Array.from(groups, ([integration, files]) => {
    const config = integration ? CLI_SOURCE_INTEGRATION_VITEST_CONFIG
      : explicitCliUnitConfig ? CLI_UNIT_VITEST_CONFIG : undefined;
    return { integration, files, args: files === tests ? command : [...command.slice(0, -tests.length),
      ...(config ? ['--config', config] : []), ...files] };
  });
}

function observeVitestStart(directory, name, onInit) {
  if (!onInit) return;
  let observed = false;
  const record = result => {
    if (observed || !Number.isSafeInteger(result?.runnerStartedTick)) return;
    observed = true;
    onInit(result.runnerStartedTick);
  };
  let watcher;
  try {
    watcher = watch(directory, { persistent: false }, (_event, file) => {
      if (file === name && !observed) void readJsonIfExists(join(directory, name)).then(record);
    });
    watcher.on('error', () => watcher.close());
  } catch { /* The final reporter result still carries the initialized timestamp. */ }
  return { record, close: () => watcher?.close() };
}

async function runVitest({ phase, cwd, scratch, groups, env, signal, onCount, onInit, deferRedFailures, expectedRedErrors }) {
  const reporter = fileURLToPath(new URL('./lib/exactVitestReporter.mjs', import.meta.url));
  const directory = await mkdtemp(join(scratch ?? tmpdir(), 'exact-vitest-'));
  let status = 0;
  let count = 0;
  let baselineUnverified = false;
  let allFailuresNamed = true;
  const failures = [];
  const baselineProbe = phase === 'BASELINE';
  const compare = (deferRedFailures || baselineProbe) && !expectedRedErrors.length;
  const matchedDeclarations = [];
  const expectedErrors = expectedRedErrors.length ? JSON.stringify({ phase, cwd, errors: expectedRedErrors }) : undefined;
  const init = observeVitestStart(directory, groups[0]?.integration ? 'integration.json' : 'run.json', onInit);
  try {
    for (const group of groups) {
      const { integration, files, args } = group;
      const output = join(directory, integration ? 'integration.json' : 'run.json');
      const { argv, environment } = readExactTreeCommand(args);
      const reporters = argv.some(arg => arg === '--reporter' || arg.startsWith('--reporter=')) ? [] : ['--reporter=default'];
      const exit = await run(argv[0], [...argv.slice(1), ...reporters, '--reporter=' + reporter], {
        cwd,
        env: { ...env, ...environment, HAPPIER_EXACT_VITEST_REPORT: output,
          HAPPIER_EXACT_VITEST_OBSERVE_START: init && group === groups[0] ? '1' : undefined,
          HAPPIER_EXACT_VITEST_IDENTIFY_FAILURES: compare ? '1' : undefined,
          HAPPIER_EXACT_VITEST_EXPECTED_ERRORS: expectedErrors,
          // An integration group can still have its own heavy global setup.
          HAPPIER_ADMISSION_PROGRESS_ADDRESS: group === groups.at(-1) ? env.HAPPIER_ADMISSION_PROGRESS_ADDRESS : undefined }, signal,
      }).catch(cause => {
        throw Object.assign(testVerdictError(phase, 'not-run', cause.message), { cause });
      });
      const report = await readFile(output, 'utf8').then(JSON.parse).catch(error => {
        if (error.code === 'ENOENT') return undefined;
        throw Object.assign(testVerdictError(phase, 'unrelated-failure', 'could not read the Vitest result'), { cause: error });
      });
      if (group === groups[0]) init?.record(report);
      const result = report?.testResults ? report : undefined;
      for (const file of result?.testResults ?? []) count += file.executed;
      onCount(count);
      if (result?.setupFailure) throw testVerdictError(phase, 'setup-failure', 'Vitest failed during setup or collection');
      const executed = result?.testResults.filter(file => file.passed || file.failed) ?? [];
      const executedPaths = new Set(executed.map(file => resolve(cwd, file.name)));
      const untested = files.filter(file => !executedPaths.has(resolve(cwd, file)));
      if (result?.interrupted || !executed.length || untested.length) {
        throw testVerdictError(phase, 'not-run', `did not run the expected tests${untested.length ? ` (${untested.join(', ')})` : ''}`);
      }
      const failed = executed.some(file => file.failed > 0);
      const unrelated = executed.some(file => file.failed !== file.assertionFailures
        + (expectedErrors && phase === 'RED' ? file.matchedDeclarations?.length ?? 0 : 0));
      if (expectedErrors) for (const file of executed) matchedDeclarations.push(...(file.matchedDeclarations ?? []));
      if (compare) {
        for (const file of executed) {
          if (!file.failed) continue;
          const identified = file.namedFailures;
          if (identified?.length !== file.failed || identified.some(failure => typeof failure.name !== 'string'
            || !failure.name || typeof failure.assertion !== 'boolean')
            || identified.filter(failure => failure.assertion).length !== file.assertionFailures) {
            allFailuresNamed = false;
            continue;
          }
          const name = relative(cwd, resolve(cwd, file.name));
          for (const failure of identified) failures.push({
            key: exactTestFailureKey(name, file.project ?? '', failure.name), assertion: failure.assertion,
          });
        }
      }
      if (result.otherFailure || (unrelated && !compare) || exit !== Number(failed)) {
        const expectedFailures = expectedErrors ? 'declared errors or test-body assertions' : 'expected assertions';
        throw testVerdictError(phase, 'unrelated-failure', `Vitest exited ${exit} with a failure outside the ${expectedFailures}`);
      }
      baselineUnverified ||= unrelated;
      status = Math.max(status, exit);
    }
    // Both phases must match every declaration exactly once. Allow the ordinary
    // exit-code check to report a passing RED or an assertion-failing GREEN.
    if (expectedRedErrors.length && status === Number(phase === 'RED')
      && (matchedDeclarations.length !== expectedRedErrors.length
        || new Set(matchedDeclarations).size !== expectedRedErrors.length)) {
      throw testVerdictError(phase, 'declared-case-mismatch', `expected ${expectedRedErrors.length} declared test cases to ${phase === 'RED' ? 'throw' : 'pass'}, matched ${matchedDeclarations.length}`);
    }
    if (baselineUnverified || baselineProbe) {
      if (!allFailuresNamed || new Set(failures.map(failure => failure.key)).size !== failures.length) {
        throw testVerdictError(phase, 'unrelated-failure', `Vitest exited ${status} with a failure outside the expected assertions`);
      }
      return { status, failures };
    }
    return { status };
  } finally {
    init?.close();
    removeOwnedDirectorySync(directory);
  }
}

export async function runTest({ phase, expected, cwd, scratch, tests, command, component, env, signal, literalTests,
  groups = vitestCommands(component, tests, command, false, literalTests), onCount = () => {}, onInit,
  deferRedFailures = false, expectedRedErrors = [] }) {
  const started = performance.now();
  let status;
  let failures;
  let verdict = '';
  try {
    const vitest = tests.length || isDirectVitestCommand(readExactTreeCommand(command).argv, cwd);
    if (!vitest) onCount(null);
    if (vitest) {
      ({ status, failures } = await runVitest({ phase, cwd, scratch, groups, env, signal, onCount, onInit,
        deferRedFailures, expectedRedErrors }));
    } else {
      status = await run(command[0], command.slice(1), { cwd, env, signal });
    }
    if (phase === 'BASELINE') {
      if (!failures) throw testVerdictError(phase, 'not-run', 'no Vitest failure evidence was produced');
      verdict = ' verdict=baseline-observed';
      return failures;
    }
    if (status !== expected) {
      const detail = `expected exit ${expected}, received ${status}`;
      if (vitest) throw testVerdictError(phase, status === 0 ? 'unexpected-pass' : 'assertion-failure', detail);
      throw new Error(`${phase} ${detail}`);
    }
    if (vitest) verdict = ` verdict=${failures ? 'baseline-unverified' : status === 1 ? 'valid-red' : 'green'}`;
    return failures;
  } finally {
    const exit = status === undefined ? '' : ` exit=${status}`;
    console.log(`[exact-tree] ${phase}${exit} tests=${seconds(performance.now() - started)}s${verdict}`);
  }
}

function readWorkerRequest() {
  return readFile(process.env.HAPPIER_GIT_WORKER_REQUEST, 'utf8').then(JSON.parse);
}

async function assertWorkerDisk(scratch) {
  const floor = Number(process.env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES ?? 0);
  if (floor <= 0) return;
  const { observeWorkerFilesystem } = await import('../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs');
  const { availableBytes } = observeWorkerFilesystem(scratch);
  if (availableBytes < floor) throw new Error(`Worker scratch has ${availableBytes} bytes free; ${floor} required`);
}

// Match the existing process diagnostic budget. Read only the end of the
// phase-owned Vitest setup logs, and omit a leading partial line.
const PREPARATION_DIAGNOSTIC_BYTES = 16_000;

const CORE_PREPARATION_LOGS = [
  'cli.buildShared.stdout.log',
  'cli.buildShared.stderr.log',
  'cli.sourceDevSharedDepsCheck.stderr.log',
  'cli.bundledPluginProjectionsCheck.stderr.log',
  'cli.build.stderr.log',
  'server.sharedDeps.stderr.log',
];

async function reportCorePreparationFailure(source, cwd, phase, env, lane) {
  const logsRoot = env.HAPPIER_E2E_LOGS_DIR?.trim();
  const directory = await realpath(join(logsRoot ? resolve(cwd, logsRoot) : join(source, '.project/tmp'),
    'vitest-global-setup', lane));
  // An external logs root survives checkout cleanup and remains with its owner.
  if (!directory.startsWith(await realpath(source) + sep)) return;
  for (const name of CORE_PREPARATION_LOGS) {
    const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(error => {
        if (error.code !== 'ENOENT' && error.code !== 'ELOOP') throw error;
      });
    if (!file) continue;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) continue;
      const bytes = Buffer.alloc(Math.min(stat.size, PREPARATION_DIAGNOSTIC_BYTES));
      const offset = stat.size - bytes.length;
      const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
      const text = bytes.toString('utf8', 0, bytesRead);
      const newline = offset ? text.indexOf('\n') : -1;
      const completeLines = offset && newline < 0 ? '' : text.slice(newline + 1);
      const diagnostic = redactFailureDiagnostic(completeLines, env);
      if (diagnostic) console.error(`[exact-tree] ${phase} preparation (${lane}/${name}):\n${diagnostic}`);
    } finally { await file.close(); }
  }
}

const waitingPhase = process.env.HAPPIER_EXACT_WAIT === '1' ? process.env.HAPPIER_GIT_WORKER_REQUEST + '.waiting' : undefined;

function countFile(phase) {
  return `${process.env.HAPPIER_GIT_WORKER_REQUEST}.${phase}-count`;
}

async function runAdmittedPhase(args, signal, isolatedPhaseRequest, reportTestStart, directFocused) {
  if (waitingPhase) await unlink(waitingPhase);
  delete process.env.HAPPIER_EXACT_WAIT;
  const scoped = isolatedPhaseRequest !== undefined;
  const original = isolatedPhaseRequest ?? await readWorkerRequest();
  const name = original.baselineProbe ? 'BASELINE' : args[0];
  const request = !scoped && name === 'BASELINE' ? exactBaselineRequest(original) : original;
  let count;
  let validated = false;
  let failures;
  try {
    failures = await executeAdmittedPhase([name, ...args.slice(1)], signal, request, { scoped, reportTestStart, directFocused,
      onCount: executed => { count = executed; } });
    validated = true;
  } catch (error) {
    const code = String(error.code);
    if (count === undefined && !code.startsWith('exact-tree-test-')) {
      console.error(`[exact-tree] ${name} verdict=not-run: ${error.message}`);
    }
    if (scoped && !signal.aborted) {
      console.log(`[exact-tree] phase-error ${name}=${code.startsWith('exact-tree-test-') ? code : 'exact-tree-test-setup-failed'}`);
      count ??= null;
    }
    throw error;
  } finally {
    if (count !== undefined && (original.red || request.baselineProbe)) {
      const result = writeExactPhaseResult(count, failures);
      if (scoped) console.log(`[exact-tree] phase-result ${name}=${result}`);
      else await writeFile(countFile(name), `${result}\n`).catch(error => {
        if (validated) throw error;
        console.error(`[exact-tree] ${name} could not publish the executed test count: ${error.message}`);
      });
    }
  }
}

export async function resolveExactCheckoutPolicy({ source, cwd, argv, env, environment, signal }) {
  const commandPolicy = join(source, 'apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
  if (!existsSync(commandPolicy)) return;
  const { resolvePackageCommandPolicy } = await import(pathToFileURL(commandPolicy).href);
  // The selected revision can have its own async writer context. Enter it
  // with the launcher's borrowed view before Vitest reads its installation.
  const { withDependencyRefreshLock } = await import(pathToFileURL(
    join(source, 'apps/stack/scripts/utils/proc/dependency_refresh.mjs'),
  ).href);
  return withDependencyRefreshLock({ installDir: source, env, signal, wait: false },
    () => resolvePackageCommandPolicy(argv, { repoRoot: source, cwd, env: { ...env, ...environment } }));
}

async function executeAdmittedPhase([name, tree, revision, expected, requestedAt, ...flags], signal, request,
  { scoped, onCount, reportTestStart, directFocused }) {
  const { component, preparationComponent, preparationScope: requestedPreparationScope, requiredTools, validationKind,
    prepareUiCompilerBundles, serverSource, command, tests, cliTestPreparations, workspaceCustody } = request;
  const admittedPreparationScope = cliTestPreparations?.[tree]?.scope;
  const repository = process.env.HAPPIER_GIT_WORKER_REPOSITORY;
  const scratch = process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
  const focusedScope = scoped && request.focusedWorktree && name === 'GREEN' && request.literalTests?.length
    && isQuickTestComponent(component) ? readOwnJobScopeMemoryMax()?.unit : undefined;
  const expectedInstallIdentity = process.env.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED;
  const focusedSourceClaimed = Boolean(expectedInstallIdentity);
  delete process.env.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED;
  const seedCount = request.seedFocusedCheckoutCount;
  const seedGrant = process.env.HAPPIER_EXACT_FOCUSED_SEED_COUNT;
  delete process.env.HAPPIER_EXACT_FOCUSED_SEED_COUNT;
  const sourceOnly = admittedPreparationScope === CLI_SOURCE_ONLY_PREPARATION;
  if (request.seedFocusedCheckout && (!focusedScope || focusedSourceClaimed)) {
    throw Object.assign(new Error('A checkout seed requires exclusive focused custody with its own writer'),
      { code: 'HSTACK_DISK_UNAVAILABLE' });
  }
  if (seedCount !== undefined && (!request.seedFocusedCheckout || !sourceOnly || seedGrant !== String(seedCount))) {
    throw Object.assign(new Error('A checkout seed batch requires a matching disk reservation for source-only preparation'),
      { code: 'HSTACK_DISK_UNAVAILABLE' });
  }
  if (focusedSourceClaimed && !focusedScope) throw Object.assign(new Error('Claimed checkout requires focused job custody'),
    { code: 'HSTACK_DISK_UNAVAILABLE' });
  const source = focusedScope ? focusedSourceDirectory(scratch) : join(scratch, name);
  const cwd = join(source, component);
  const { prepareExactGateWorktree } = await import('../workspaces/commitPackageTypecheck.mjs');
  if (requestedAt !== undefined) console.log(`[exact-tree] ${name} wait=${seconds(Date.now() - Number(requestedAt))}s`);
  await assertWorkerDisk(scratch);
  const started = performance.now();
  const workerStartedTick = reportTestStart && exactMonotonicMs();
  let completedTest = false;
  let canRetainSource = false;
  let needsBuild = false;
  let retainedUiAssets = false;
  try {
    const { clone, materialize, policies, reused } = await prepareExactGateWorktree({
      repo: repository, state: source, ref: revision, tree, signal,
      focusedScratch: focusedScope ? scratch : undefined, dedicated: directFocused, focusedSourceClaimed, seedFocusedCheckout: request.seedFocusedCheckout,
    });
    console.log(`[exact-tree] ${name} tree=${tree} checkout=${seconds(performance.now() - started)}s`
      + ` clone=${seconds(clone)}s materialize=${seconds(materialize)}s policies=${seconds(policies)}s reused=${reused}`);
    if (focusedScope) {
      try {
        // Keep Git's pre-payload stat cache outside the checkout. The command
        // can stage changes or update its index with locally converted bytes.
        await copyFile(join(source, '.git', 'index'), focusedSourceIndexFile(scratch), constants.COPYFILE_EXCL);
        canRetainSource = true;
      } catch (error) {
        if (seedCount !== undefined) throw error;
        console.error(`[exact-tree] could not save focused checkout index (${error.code ?? error.name})`);
      }
    }
    const groups = vitestCommands(component, tests, command, admittedPreparationScope === 'host-native', request.literalTests);
    const unitFiles = sourceOnly || directFocused ? request.literalTests
      : flags.includes('--regular-tests') && groups.length === 1 && !groups[0].integration ? tests : undefined;
    const failures = await withRemoteValidationDependencies({ repoDir: source, componentRelativeDir: component, checkPackages: true,
      prepared: focusedSourceClaimed || seedCount !== undefined, expectedInstallIdentity, ownsCapacity: directFocused,
      serverSource, unitFiles, retainGeneratedClients: name === 'RED' && !scoped, reuseWorkerClients: scoped, signal }, async ({ borrowed, env, installIdentity }) => {
      if (!borrowed) throw new Error('Could not mount exact-tree dependencies under worker scratch custody');
      const cli = preparationComponent === 'apps/cli';
      let uiAssetPreparation;
      let focusedUiAssets;
      if (preparationComponent === 'apps/ui' && component === preparationComponent
        && groups.length === 1) {
        const policy = await resolveExactCheckoutPolicy({ source, cwd, env, signal, ...readExactTreeCommand(groups[0].args) });
        uiAssetPreparation = policy?.uiAssetPreparation;
      }
      if (validationKind === 'typecheck') {
        // A raw UI compiler still needs the generated TypeScript browser modules.
        const browserBundles = join(source, 'apps/ui/scripts/prepareUiBrowserBundles.mjs');
        if (prepareUiCompilerBundles && uiAssetPreparation !== 'payload-bundles' && existsSync(browserBundles)) {
          const { prepareUiBrowserBundles } = await import(pathToFileURL(browserBundles).href);
          await prepareUiBrowserBundles({ uiPackageDir: join(source, 'apps/ui') });
        }
      } else if (tests.length || request.literalTests?.length || cli || requestedPreparationScope || preparationComponent === 'apps/ui') {
        const { prepareRemoteValidationWorkspace, sourceTestNativeScope } = await import(pathToFileURL(
          join(source, 'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs'),
        ).href);
        let preparationScope = admittedPreparationScope ?? requestedPreparationScope;
        if (cli && !tests.length && !sourceOnly) {
          const { argv, environment } = readExactTreeCommand(command);
          if (isDirectVitestCommand(argv, cwd)) {
            const policy = await resolveExactCheckoutPolicy({ source, cwd, argv, env, environment, signal });
            if (policy) preparationScope = policy.preparationScope || requestedPreparationScope;
          }
        } else if (cli && !admittedPreparationScope && flags.includes('--regular-tests')) {
          // Only the submitted tree knows its target consumers. Older trees prepare all targets.
          preparationScope = sourceTestNativeScope?.(preparationComponent,
            tests.map(file => join(cwd, file)), join(source, preparationComponent));
        }
        if (canRetainSource && preparationComponent === 'apps/ui'
          && uiAssetPreparation === 'source-modules-authored' && installIdentity) {
          focusedUiAssets = focusedUiAssetPreparation(scratch, installIdentity);
        }
        const pairedUiAssets = flags.includes('--paired-ui-assets') && installIdentity
          ? { directory: join(scratch, 'paired-ui-assets'), retain: name === 'RED', installIdentity }
          : focusedUiAssets;
        const vitestConfig = component === preparationComponent && groups.length === 1
          && (!tests.length || flags.includes('--regular-tests'))
          ? resolveDirectVitestConfig(readExactTreeCommand(groups[0].args).argv, component) : undefined;
        await prepareRemoteValidationWorkspace({ repoDir: source, componentRelativeDir: preparationComponent,
          validationKind: 'source-test', focusedTest: true, requiredTools, vitestConfig,
          preparationScope, pairedUiAssets: pairedUiAssets && { ...pairedUiAssets, tree, repository },
          uiAssetPreparation, env, signal });
      }
      if (canRetainSource) retainedUiAssets = retainFocusedUiAssets(scratch, focusedUiAssets);
      try {
        const pairedRed = flags.includes('--paired-red');
        // A paired grant still needs its install space and setup allowance for GREEN.
        if (pairedRed) {
          delete env.HAPPIER_ADMISSION_PROGRESS_ADDRESS;
        } else if (seedCount === undefined && env.HAPPIER_ADMISSION_DISK_SLOT) {
          const { argv } = readExactTreeCommand(command);
          // The UI script prepares browser bundles, then its shard runner gives back the install space.
          if (isDirectVitestCommand(argv, cwd) || uiVitestShardArgs(argv, component)) {
            await handOffPreparedVitestWriter(env, argv, { repoDir: source, componentRelativeDir: component });
          } else if (!exactPayloadWrites(argv, { repoRoot: source, cwd, resourceClass: request.resourceClass, validationKind })) {
            await setCommitAdmissionDiskIdle(env, true);
          }
        }
        // Only quick runs reuse transformed modules. Exact runs keep the cache off.
        const moduleCacheEnv = directFocused ? quickRunModuleCacheEnv({ scratch, source, installIdentity,
          environment: readExactTreeCommand(command).environment }) : {};
        const runPayload = payloadEnv => runTest({ phase: name, expected: Number(expected), cwd, scratch,
          tests, command, component, groups, env: { ...payloadEnv, ...moduleCacheEnv, HAPPIER_ROUTED_VALIDATION_BORROWED: '1' }, signal, onCount,
          onInit: reportTestStart && (runnerTick => {
            if (runnerTick >= workerStartedTick) reportTestStart(runnerTick - workerStartedTick);
          }),
          expectedRedErrors: request.expectedRedErrors,
          deferRedFailures: name === 'RED' && !pairedRed && request.base !== undefined && request.red !== request.base });
        if (workspaceCustody) {
          // The phase already holds capacity and the dependency view. Its
          // private checkout is the namespace the nested CLI will consume.
          const { withWorkspaceBuildResources } = await import('../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs');
          const locks = resolveCommandWorkspaceLocks(workspaceCustody, source, env);
          return await withWorkspaceBuildResources({ locks, env, signal }, runPayload);
        }
        return await runPayload(env);
      } catch (error) {
        if (preparationComponent === 'packages/tests') {
          const { environment } = readExactTreeCommand(command);
          const diagnosticEnv = { ...env, ...environment };
          for (const lane of ['core-fast', 'core-slow']) {
            try { await reportCorePreparationFailure(source, cwd, name, diagnosticEnv, lane); }
            catch (diagnosticError) {
              if (diagnosticError.code !== 'ENOENT') {
                console.error(`[exact-tree] ${name} could not read ${lane} preparation logs: ${redactFailureDiagnostic(diagnosticError.message, diagnosticEnv)}`);
              }
            }
          }
        }
        throw error;
      }
    });
    if (seedCount !== undefined) {
      for (let slot = 1; slot < seedCount; slot++) {
        signal.throwIfAborted();
        await assertWorkerDisk(scratch);
        const slotScratch = focusedSourceSeedSlot(scratch, slot);
        await mkdir(slotScratch, { mode: 0o700 });
        const state = focusedSourceDirectory(slotScratch);
        await prepareExactGateWorktree({ repo: repository, state, ref: revision, tree, signal });
        await copyFile(join(state, '.git', 'index'), focusedSourceIndexFile(slotScratch), constants.COPYFILE_EXCL);
      }
      signal.throwIfAborted();
      await writeFile(focusedSourceScopeFile(scratch), `${focusedScopeCompletion(focusedScope, { seedCount, retainedUiAssets })}\n`,
        { flag: 'wx', mode: 0o600 });
    }
    completedTest = true;
    return failures;
  } catch (error) {
    needsBuild = focusedSourceClaimed && error.code === FOCUSED_PREPARATION_NEEDS_BUILD;
    // The tests ran, so the next claim can reset this checkout like any other.
    completedTest = seedCount === undefined
      && ['exact-tree-test-assertion-failure', 'exact-tree-test-unrelated-failure'].includes(error.code);
    throw error;
  } finally {
    const cleanupStarted = performance.now();
    try {
      if (canRetainSource && completedTest && !signal.aborted) {
        if (seedCount === undefined) {
          await writeFile(focusedSourceScopeFile(scratch), `${focusedScopeCompletion(focusedScope, { retainedUiAssets, dedicated: directFocused })}\n`,
            { flag: 'wx', mode: 0o600 });
        }
      } else {
        removeOwnedDirectorySync(source);
      }
      if (needsBuild && !signal.aborted) reportTestStart?.('needs-build');
    } catch (error) { console.error(`[exact-tree] source cleanup failed (${error.code ?? error.name})`); }
    console.log(`[exact-tree] ${name} cleanup=${seconds(performance.now() - cleanupStarted)}s`);
  }
}

async function runWorker(request, options, signal) {
  if (request.focusedWorktree && options.phase === 'GREEN') {
    // Older scopes do not carry a test-start descriptor.
    const reportTestStart = options.directFocused ? elapsedMs => console.log(`[focused-slot] test-start=${elapsedMs}`)
      : process.env.HAPPIER_EXACT_TEST_START_FD === '1'
      ? (await import('../../apps/stack/scripts/utils/dev_targets/exact_test_start.mjs')).takeExactTestStart(process.env)
      : undefined;
    try { return await executeWorker(request, options, signal, {}, reportTestStart); }
    catch (error) {
      const { focusedWorkerFailureStatus } = await import('./lib/exactTreeTelemetry.mjs');
      console.error(`[exact-tree] ${error.message}`);
      process.exitCode = signal.aborted ? 130 : focusedWorkerFailureStatus(error);
      return;
    }
  }
  if (!request.red || options.phase !== undefined) return await executeWorker(request, options, signal, {});
  const counts = { RED: 0, GREEN: 0 };
  let valid = false;
  try {
    await executeWorker(request, options, signal, counts);
    valid = true;
  } catch (error) {
    console.error(`[exact-tree] ${error.message}`);
    process.exitCode = signal.aborted ? 130 : 1;
  } finally {
    // While an unconsumed wait survives, the existing SSH recovery owns the final verdict.
    if (!signal.aborted || !waitingPhase || !existsSync(waitingPhase)) reportPairVerdict(valid, counts);
  }
}

async function executeWorker(request, { ref, phase, repository, scratch, directFocused }, signal, counts, reportTestStart) {
  if (process.platform !== 'linux' || process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1' || !isRoutedCommandScratch(scratch)) {
    throw new Error('Exact tree testing requires Linux worker scratch custody');
  }
  const { component, resourceClass, requiredTools, red, green, tests, queueFirst, validationKind,
    measureCliCompilerMemory, cliTestPreparations, uiPairLayoutChanged } = request;
  const phases = exactTreePhases(request);
  if (phase === undefined && request.baseline) phases.push({ name: 'BASELINE', tree: request.baseline.tree, expected: 0 });
  const paired = phase === 'PAIR';
  const selectedPhases = phase === undefined || paired ? phases : phases.filter(({ name }) => name === phase);
  if (!selectedPhases.length) throw new Error(`Unknown exact phase ${phase}`);
  const recovery = waitingPhase ? await readFile(join(dirname(waitingPhase), 'recovery-phase'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }) : '';
  const [resumePhase, ...resumeEvidence] = recovery.trimEnd().split(':');
  let redFailures;
  if (resumePhase === 'BASELINE') counts.GREEN = executedCount(resumeEvidence.shift());
  if (resumePhase === 'GREEN' || resumePhase === 'BASELINE') {
    const result = readExactPhaseResult(resumeEvidence.join(':') || 'opaque');
    counts.RED = result.count;
    redFailures = result.failures;
  }
  if (phase === undefined) await assertWorkerDisk(scratch);
  const commits = new Map(git(repository, ['log', `-${selectedPhases.length + 1}`, '--format=%T %H', `refs/heads/${ref}`, '--'])
    .split('\n').map(line => line.split(' ')));
  // Verify every tree transferred for this grant before running the first test.
  let checkedDependencyTree;
  const regularTestTrees = new Set();
  const preflight = (tree, tests) => {
    signal.throwIfAborted();
    if (!commits.has(tree)) throw new Error(`Tree ${tree} is absent from the transferred Git ref`);
    if (tests.length && (cliTestPreparations?.[tree]?.regularFiles
      ?? exactTestFilesAreRegular(args => git(repository, args), { tree, component, tests }))) regularTestTrees.add(tree);
    if (!checkedDependencyTree || git(repository, ['diff', '--name-only', '--no-renames', '-z', checkedDependencyTree, tree])
      .split('\0').some(file => DEPENDENCY_INPUT.test(file))) {
      const { findings } = commitLockfile({ repo: repository, tree, scratchRoot: scratch });
      if (findings.length) throw new Error(`Exact tree ${tree} dependency inputs failed: ${findings.join('; ')}`);
      checkedDependencyTree = tree;
    }
  };
  try {
    for (const tree of new Set(selectedPhases.filter(({ name }) => name !== 'BASELINE').map(({ tree }) => tree))) {
      preflight(tree, tests);
    }
  } catch (error) {
    if (paired && !signal.aborted) console.log('[exact-tree] phase-error RED=exact-tree-test-setup-failed');
    throw error;
  }
  // Older requests leave the layout comparison to the paired worker.
  const reuseUiAssets = (phase === undefined || paired && request.preparationComponent === 'apps/ui') && red && validationKind !== 'typecheck'
    && !(uiPairLayoutChanged ?? exactTreeLayoutChanged(await run('git', exactTreeLayoutDiff(red, green), {
      cwd: repository, signal,
    })));
  const resumeIndex = selectedPhases.findIndex(({ name }) => name === resumePhase);
  let baselineFailures;
  for (const [index, { name, tree, expected }] of selectedPhases.entries()) {
    if (phase === undefined && index < resumeIndex) continue;
    if (name === 'BASELINE' && !redFailures) continue;
    const payload = name === 'BASELINE' ? exactBaselineRequest(request) : request;
    if (name === 'BASELINE') preflight(tree, payload.tests);
    signal.throwIfAborted();
    const flags = regularTestTrees.has(tree) ? ['--regular-tests'] : [];
    if (phase !== undefined) {
      if (paired && name === 'RED') flags.push('--paired-red');
      if (reuseUiAssets) flags.push('--paired-ui-assets');
      await runAdmittedPhase([name, tree, commits.get(tree), expected, undefined, ...flags], signal, request, reportTestStart, directFocused);
      continue;
    }
    if (waitingPhase) {
      let marker = name;
      if (name === 'GREEN' && red && counts.RED !== null) marker += `:${writeExactPhaseResult(counts.RED, redFailures)}`;
      if (name === 'BASELINE') marker += `:${counts.GREEN}:${writeExactPhaseResult(counts.RED, redFailures)}`;
      await writeFile(waitingPhase, marker + '\n');
    }
    const preparationScope = cliTestPreparations?.[tree]?.scope;
    const status = await run(join(toolingRoot, 'apps/stack/bin/hstack-exec'), [
      '--heavyweight-admission', `--class=${resourceClass}`, '--machine=worker', '--exec-admitted',
      ...(requiredTools ? [`--required-tools=${requiredTools}`] : []),
      ...(queueFirst ? ['--queue-first'] : []),
      ...(measureCliCompilerMemory ? ['--measure-cli-compiler-memory'] : []),
      ...(preparationScope ? [`--preparation-scope=${preparationScope}`] : []),
      `--identity-cwd=${component}`, '--projects=.', ...payload.command.map(arg => `--identity-arg=${arg}`),
      `--judged-trees=${tree}`, ...payload.tests.map(file => `--judged-file=${join(component, file)}`), '--',
      process.execPath, entry, '--admitted', name, tree, commits.get(tree), String(expected), String(Date.now()),
      ...flags,
      ...(reuseUiAssets && name !== 'BASELINE' ? ['--paired-ui-assets'] : []),
    ], { cwd: toolingRoot, signal });
    if (red) {
      try {
        const result = readExactPhaseResult((await readFile(countFile(name), 'utf8')).trim());
        counts[name] = result.count;
        if (name === 'RED') redFailures = result.failures;
        if (name === 'BASELINE') baselineFailures = result.failures;
      } catch (error) {
        counts[name] = null;
        if (status === 0) throw error;
      }
    }
    if (status !== 0) throw new Error(`${name} validation ended with status ${status}`);
  }
  if (redFailures) {
    const code = judgeExactRedBaseline(redFailures, request.green === request.base ? [] : baselineFailures);
    if (code) throw Object.assign(new Error(`RED verdict=${code}`), { code });
  }
}

async function runFocusedWorktree(argv, signal, named = false) {
  const separator = argv.indexOf('--');
  if (separator < 2) throw new Error('A focused worktree run requires a repository, component and test command');
  const [repo, component, ...options] = argv.slice(0, separator);
  // A type check submits the same command for the lane's tree and its base.
  const submitted = named ? options.shift() : undefined;
  const command = argv.slice(separator + 1);
  const { captureFocusedWorktree } = await import('./lib/focusedWorktreeInput.mjs');
  const { resourceClass } = resolveExactTreeRunnerPlacement(readExactTreeCommand(command).argv, {
    repoRoot: repo, cwd: component, readTestSources: () => [],
  });
  const { context, captured: { base, tree } } = await reportFocusedWorktreeCapture(resourceClass,
    () => named ? { base: submitted, tree: git(repo, ['rev-parse', '--verify', submitted]) } : captureFocusedWorktree(repo, { signal }), signal);
  if (named) context.focusedTree = true;
  console.error(`HSTACK_FOCUSED_WORKTREE base=${base} tree=${tree}`);
  return await main([`--repo=${repo}`, `--base=${tree}`, `--component=${component}`, ...options, '--', ...command], signal, context);
}

// Named test files of these packages take a direct slot. Schema, `--server-source` and priority requests keep the scheduled route.
const isQuickTestComponent = component => /^(?:apps\/(?:ui|cli|server)|packages\/(?:protocol|plugins\/[^/]+))$/u.test(component);

export function isOrdinaryFocusedRequest(request) {
  if (request.focusedTree) return !request.red && !request.queueFirst && request.component === 'packages/protocol';
  return request.focusedWorktree === true && !request.red && !request.queueFirst && !request.baselineProbe
    && !request.serverSource && !request.workspaceCustody && request.validationKind !== 'typecheck' && request.literalTests?.length > 0
    && isQuickTestComponent(request.component) && request.preparationComponent === request.component
    && isDirectVitestCommand(readExactTreeCommand(request.command).argv, request.component);
}

/** One exact tree with named test files is the same work as a lane's own tree, so it may take a warm slot. */
export function quickSlotRequest(request) {
  if (request.seedFocusedCheckout) return request;
  const tests = request.tests?.length && !request.tests.some(file => CLI_INTEGRATION_RE.test(file)) ? request.tests : undefined;
  const quick = { ...request, focusedWorktree: true, tests: [], literalTests: request.literalTests ?? tests };
  return isOrdinaryFocusedRequest(quick) ? quick : request;
}

async function main(argv, signal, focused) {
  if (argv[0] === '--focused-worktree') return await runFocusedWorktree(argv.slice(1), signal);
  if (argv[0] === '--focused-tree') return await runFocusedWorktree(argv.slice(1), signal, true);
  if (argv[0] === '--admitted') return await runAdmittedPhase(argv.slice(1), signal);
  if (argv[0] === '--worker') {
    const request = await readWorkerRequest();
    return await runWorker(request, { ref: argv.find(arg => arg.startsWith('--ref='))?.slice(6),
      phase: argv.find(arg => arg.startsWith('--phase='))?.slice('--phase='.length), directFocused: argv.includes('--direct-focused'),
      repository: process.env.HAPPIER_GIT_WORKER_REPOSITORY, scratch: process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP }, signal);
  }
  const submittedAt = focused?.submittedAt ?? Date.now();
  const replaceExactClient = process.platform === 'linux' && typeof process.execve === 'function';
  let arrivedAt = focused?.arrivedAt ?? submittedAt;
  if (replaceExactClient && !focused) {
    const { admissionArrival } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
    arrivedAt = admissionArrival(process.env);
  }
  const retry = argv[0]?.startsWith('--retry-stale=') ? argv.shift().slice('--retry-stale='.length) : undefined;
  let { repo, ...request } = focused
    ? await reportExactPreflight(focused, () => prepareExactTreeRequest(process.cwd(), argv), signal)
    : await prepareExactTreeRequest(process.cwd(), argv);
  if (focused) request.focusedWorktree = true;
  if (focused?.focusedTree) request.focusedTree = true;
  if (!focused && replaceExactClient) request = quickSlotRequest(request);
  if (retry !== undefined) {
    arrivedAt = takeStaleArrival(retry, repo, request);
  }
  const localExact = focused || request.seedFocusedCheckout || replaceExactClient && FOCUSED_TEST_ADMISSION_CLASSES.includes(request.resourceClass);
  const supersessionKeyFile = process.env.HAPPIER_EXACT_SUPERSESSION_KEY_FILE;
  if (supersessionKeyFile && (!replaceExactClient || !localExact || request.windowsTarget)) {
    throw new Error('Exact supersession requires the coalesced Linux controller route');
  }
  if (request.windowsTarget) {
    const { runExactWindowsTree } = await import('./lib/exactTreeWindows.mjs');
    const { exactOutputError } = await import('./lib/exactTreeOutput.mjs');
    const { detail, ...result } = await runExactWindowsTree({ repo, ...request }, { signal });
    if (detail) console.error(`[exact-tree] ${detail}`);
    console.log(`[exact-tree] windows-result ${JSON.stringify({ ...result, outputError: exactOutputError() })}`);
    process.exitCode = result.code;
    return;
  }
  const { prepareExactTreeSubmission, runDirectFocusedValidation, runExactTreeValidation } = await import('../workspaces/commitPackageTypecheck.mjs');
  if (localExact) {
    const { reportExactResult } = await import('./lib/exactTreeSubmit.mjs');
    const id = focused?.id ?? randomUUID();
    const input = { repo, request, signal, id, submittedAt, ...focused };
    console.log(`[exact-tree] base=${request.base}${request.red ? ` RED=${request.red}` : ''} GREEN=${request.green} request=${id} class=${request.resourceClass} submittedAt=${submittedAt}${exactRouteFields(input)}`);
    return await reportExactResult(input, async () => {
      const prepared = { ...input, arrivedAt };
      const runnerTree = () => git(toolingRoot, ['rev-parse', 'HEAD^{tree}']);
      const toolingTree = request.red ? runnerTree() : undefined;
      const directFocused = !request.seedFocusedCheckout && !supersessionKeyFile && isOrdinaryFocusedRequest(request);
      const submission = replaceExactClient && await prepareExactTreeSubmission({ ...prepared, toolingTree, directFocused });
      if (submission?.focusedWorkers?.length) {
        const result = await runDirectFocusedValidation({ ...prepared, toolingTree: runnerTree(), workers: submission.focusedWorkers });
        if (result) return result;
        signal.throwIfAborted();
        if (!submission.selection.workers.length) return { code: 'worker-unavailable', worker: submission.focusedWorkers.map(({ name }) => name).join(',') };
        delete submission.focusedWorkers;
      }
      if (!submission) {
        if (request.seedFocusedCheckout) return { code: 'worker-unavailable' };
        if (supersessionKeyFile) return { code: 'exact-tree-supersession-unsupported-route' };
        return await runExactTreeValidation({ ...prepared, toolingTree: toolingTree ?? runnerTree(), replaceExactClient,
          env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrivedAt) } });
      }
      if (submission.code) return submission;
      if (supersessionKeyFile) {
        const { readExactSupersessionKey } = await import('../../apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs');
        submission.supersessionKey = readExactSupersessionKey(supersessionKeyFile);
      }
      const frame = join(tmpdir(), `exact-tree-${id}.json`);
      const frameData = focused ? { ...submission, route: focused.route,
        auditStackDir: focused.auditStackDir, submittedTick: focused.submittedTick } : submission;
      writeFileSync(frame, JSON.stringify(frameData), { flag: 'wx', mode: 0o600 });
      try {
        signal.throwIfAborted();
        const submitter = fileURLToPath(new URL('./lib/exactTreeSubmit.mjs', import.meta.url));
        // A caller may use node -e to enter this launcher. Enter the submitter by file.
        process.execve(process.execPath, [process.execPath, submitter, '--submit', frame], process.env);
      } finally {
        try { rmSync(frame, { force: true }); }
        catch (error) { console.error(`[exact-tree] request=${id} could not remove the submission frame: ${error.message}`); }
      }
    }, signal);
  }
  const toolingTree = git(toolingRoot, ['rev-parse', 'HEAD^{tree}']);
  console.log(`[exact-tree] base=${request.base}${request.red ? ` RED=${request.red}` : ''} GREEN=${request.green}`);
  const result = await runExactTreeValidation({ repo, toolingTree, request, signal, replaceExactClient });
  if (result.status === 255 && !result.code) throw new Error(`Lost the SSH connection to ${result.worker}`);
  if (result.status !== 0) {
    throw new Error(`Exact tree validation failed on ${result.worker ?? 'the Linux worker pool'} (${result.code ?? result.status ?? 'worker lost'})`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === entry) {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const argv = process.argv.slice(2);
    const foreground = argv[0] === '--foreground';
    const agentService = argv[0] === '--agent-service';
    const separator = argv.indexOf('--');
    const launcherArgs = separator === -1 ? argv : argv.slice(0, separator);
    const replacement = namedTestCommand(argv, process.cwd());
    if (replacement) {
      throw new Error(`Named Vitest files run with hstack-exec now; nothing was started. Use ${replacement.length > 1 ? 'these lines, one after the other' : 'this line'}:\n  ${replacement.join('\n  ')}`);
    }
    if (!['--worker', '--admitted'].includes(argv[0]) && launcherArgs.includes('--help')) {
      console.log('Usage: node scripts/testing/runExactTree.mjs [--repo <checkout>] --base <revision> --component <path> '
        + '[--red | --red-patch <patch>] [--patch <patch>] [--class <class>] [--expect-red-error <json>] '
        + '[--seed-focused-checkout | --seed-focused-checkouts <count>] '
        + '(--test <file>... | -- <command> [args...])');
      console.log('       node scripts/testing/runExactTree.mjs [--repo <checkout>] --base <revision> --component apps/cli '
        + '--windows-target <name> [--patch <patch>] -- <command> [args...]');
    } else if (!foreground && !agentService && shouldSubmitExactTreeService(argv[0])) {
      await submitExactTreeService(entry, argv, stop.signal);
    } else {
      if (agentService) console.log(`[exact-tree] invocation=${process.env.INVOCATION_ID}`);
      await main(foreground || agentService ? argv.slice(1) : argv, stop.signal);
    }
  } catch (error) {
    console.error(`[exact-tree] ${error.message}`);
    process.exitCode = stop.signal.aborted ? 130 : 1;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}
