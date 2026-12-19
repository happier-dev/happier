import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareRunLocalServerClients } from '../../apps/stack/scripts/build/server_generated_clients.mjs';
import { nativeTestPreparationDeclaration } from '../../apps/stack/scripts/utils/fs/nativeTestInputs.mjs';
import { redactFailureDiagnostic } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { SOURCE_UI_ASSET_RECORD_FILENAME } from '../../apps/ui/scripts/sourceUiAssetPaths.mjs';
import { readWorkspacePackages } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { installTestHomeEnvironment, resolveTestRustEnvironment } from '../testing/testHomeEnvironment.mjs';
import { mountCapturedWorkspaceDependencies } from './buildInputConvergence.mjs';

const require = createRequire(import.meta.url);
const { extractModuleSpecifiers } = require('../../packages/cli-common/cliDistBuildManifest.cjs');

const NODE_TEST_IMPORT = /(?:\bimport\s*(?:[^;]*?\sfrom\s*)?|\brequire\(\s*)['"]node:test['"]/u;
const JOURNEY_LANES = new Set(['test:e2e:core:fast', 'test:e2e:core:slow', 'test:e2e:ui', 'test:agents']);
const UNIT_LANES = new Set(['test', 'workspace:test', 'test:plugin-workspaces', 'website:test']);
const INTEGRATION_SCRIPTS = new Map([['test:integration', 'test:integration'], ['cli:test:slow', 'test:slow']]);

async function nodeTest(worktree, cwd, path, source) {
  const runtime = nativeTestPreparationDeclaration(path, source) === 'source-condition'
    ? ['--conditions=happier-source', '--import', pathToFileURL(join(worktree, 'packages/cli-common/registerSourceRuntime.mjs')).href]
    : ['--conditions=source'];
  return await new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [...runtime, '--test', '--test-reporter=tap', `./${path}`], { cwd, env, stdio: ['ignore', 2, 2] });
    child.once('error', reject);
    child.once('close', (status, signal) => {
      if (signal || ![0, 1].includes(status)) reject(new Error(`Node test exited ${signal ?? status}`));
      else resolve(status === 0);
    });
  });
}

function integrationConfigs(workspace, script) {
  const configs = new Set();
  for (const [name, command] of Object.entries(workspace.scripts)) {
    if (name !== script && !name.startsWith(`${script}:`)) continue;
    for (const match of command.matchAll(/(?:^|\s)(?:--config(?:=|\s+)|-c\s+)(vitest\.[\w.-]+\.config\.[cm]?[jt]s)(?=\s|$)/gu)) configs.add(match[1]);
  }
  return [...configs];
}

const diagnostic = error => redactFailureDiagnostic(error?.message ?? String(error)).replace(/\s+/gu, ' ');

async function usesServerSources({ worktree, file, source, serverRoot, visited = new Set() }) {
  for (const specifier of extractModuleSpecifiers(source)) {
    if (specifier === '@happier-dev/server' || specifier.startsWith('@happier-dev/server/')) return true;
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
    const target = resolve(worktree, dirname(file), specifier);
    if (target.startsWith(join(serverRoot, 'sources') + sep)) return true;
    // Composed suites also import shared testkits that own their Server setup.
    if (!/\.testkit(?:\.[cm]?[jt]sx?)?$/u.test(specifier) || !target.startsWith(worktree + sep)) continue;
    for (const path of [target, `${target}.ts`]) {
      if (visited.has(path)) continue;
      visited.add(path);
      const contents = await readFile(path, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (contents !== null && await usesServerSources({ worktree, file: relative(worktree, path),
        source: contents, serverRoot, visited })) return true;
    }
  }
  return false;
}

function addVitestResult(results, file, row) {
  const previous = results.get(file);
  if (!previous || row.status === 'fail' || (row.status === 'unavailable' && previous.status === 'pass')) {
    results.set(file, row);
  }
}

async function runVitestConfig(createVitest, root, config, files, results, replay) {
  const requested = new Set(files);
  const independent = new Set();
  const ambiguous = [];
  const unavailable = (file, error) => addVitestResult(results, file, { status: 'unavailable', detail: diagnostic(error) });
  const vitest = await createVitest('test', { root, config, run: true, watch: false, allowOnly: false, fileParallelism: false });
  try {
    const specs = (await vitest.globTestSpecifications(files)).filter(spec => requested.has(resolve(spec.moduleId)));
    if (!specs.length) return;
    if (files.length > 1) {
      for (const spec of specs) {
        if (spec.project.config.isolate === false) independent.add(resolve(spec.moduleId));
      }
    }
    const projects = new Map();
    for (const spec of specs) {
      if (independent.has(resolve(spec.moduleId)) || (replay && replay.name !== spec.project.name)) continue;
      if (!projects.has(spec.project)) projects.set(spec.project, []);
      projects.get(spec.project).push(spec);
    }
    if (projects.size) await vitest.init();
    for (const [owner, project] of projects) {
      try {
        const { unhandledErrors } = await vitest.runTestSpecifications(project);
        const unattributed = unhandledErrors.filter(error => !error.VITEST_TEST_PATH);
        const candidates = new Set();
        // Only a matching rejection from this project explains a batch error.
        if (replay) {
          for (const error of unattributed) {
            const index = replay.errors.findIndex(original => original.type === error.type && original.message === error.message);
            if (index !== -1) replay.errors.splice(index, 1);
          }
        }
        for (const spec of project) {
          const file = resolve(spec.moduleId);
          const module = spec.testModule;
          const completed = module ? [...module.children.allTests()].filter(test => test.diagnostic()) : [];
          const failed = completed.find(test => test.result().state === 'failed');
          if (failed) {
            addVitestResult(results, file, { status: 'fail', detail: diagnostic(failed.result().errors[0] ?? 'Vitest test failed.') });
            continue;
          }
          const error = unhandledErrors.find(error => error.VITEST_TEST_PATH && resolve(error.VITEST_TEST_PATH) === file)
            ?? module?.errors()[0];
          if (error || module?.state() === 'failed') {
            unavailable(file, error ?? `Suite setup failed in ${config}.`);
            continue;
          }
          // A pathless worker error can invalidate an apparent pass. Isolate
          // only those ambiguous results, keeping assertions and setup failures.
          const passed = completed.some(test => test.result().state === 'passed');
          if (unattributed.length && files.length > 1 && project.length > 1 && passed) candidates.add(file);
          else if (unattributed.length) unavailable(file, unattributed[0]);
          else if (passed) addVitestResult(results, file, { status: 'pass' });
        }
        if (candidates.size) ambiguous.push({ name: owner.name, files: candidates, errors: unattributed });
      } catch (error) {
        for (const spec of project) unavailable(resolve(spec.moduleId), error);
      }
    }
  } finally {
    await vitest.close();
  }
  const runAlone = (file, group) => runVitestConfig(createVitest, root, config, [file], results, group)
    .catch(error => unavailable(file, error));
  for (const file of independent) await runAlone(file);
  for (const group of ambiguous) {
    for (const file of group.files) await runAlone(file, group);
    // Passing in isolation does not explain an error observed in the batch.
    if (group.errors.length) for (const file of group.files) unavailable(file, group.errors[0]);
  }
}

async function prepareCliTests(worktree, root, files, rustEnv) {
  const tooling = join(worktree, 'apps/stack/scripts/utils/dev_targets');
  const { resolveRemoteCommandPolicy } = await import(pathToFileURL(join(tooling, 'remote_commands.mjs')).href);
  const { requiredTools } = resolveRemoteCommandPolicy(['vitest', 'run', ...files], { repoRoot: worktree, cwd: root });
  if (!requiredTools) return;
  const { prepareRemoteValidationWorkspace, sourceTestNativeScope } =
    await import(pathToFileURL(join(tooling, 'remote_validation_workspace.mjs')).href);
  await prepareRemoteValidationWorkspace({
    repoDir: worktree, componentRelativeDir: 'apps/cli', validationKind: 'source-test', focusedTest: true,
    requiredTools, preparationScope: sourceTestNativeScope?.('apps/cli', files, root), env: { ...process.env, ...rustEnv },
  });
}

async function runFocusedVitest(root, files, configs) {
  const require = createRequire(join(root, 'package.json'));
  const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
  const cwd = process.cwd();
  const previousExit = process.exitCode;
  const results = new Map();
  try {
    process.chdir(root);
    for (const config of configs) {
      try {
        await runVitestConfig(createVitest, root, config, files, results);
      } catch (error) {
        for (const file of files) addVitestResult(results, file, { status: 'unavailable', detail: diagnostic(error) });
      }
    }
  } finally {
    process.exitCode = previousExit;
    process.chdir(cwd);
  }
  return files.map(file => results.get(file) ?? {
    status: 'unavailable', detail: 'No owning Vitest project ran a test in this file.',
  });
}

export async function runChangedTests({ worktree, installDir, tree, files }) {
  worktree = await realpath(worktree);
  const packages = await readWorkspacePackages(worktree);
  const dirs = [...packages.values()].map(workspace => relative(worktree, workspace.root)).filter(Boolean);
  // Server generation takes mutation custody of this capture. Its package
  // leaves can be borrowed, but pnpm's writable scope directories must be local.
  await mountCapturedWorkspaceDependencies({
    sourceDir: installDir, captureDir: worktree, workspaceDirs: dirs, capturedOnly: true, ownRootScopes: true,
  });
  process.chdir(worktree);
  const rustEnv = resolveTestRustEnvironment();
  const home = installTestHomeEnvironment();
  // This checkout consumes the prepared lane installation mounted above.
  // Set this after Home isolation, which clears inherited Stack settings.
  process.env.HAPPIER_STACK_SKIP_REFRESH_DEPS = '1';
  try {
    return { tree, rows: await runFiles(worktree, dirs, files, tree, packages, rustEnv) };
  } finally {
    home.cleanup();
  }
}

async function runFiles(worktree, dirs, files, tree, packages, rustEnv) {
  const load = path => import(pathToFileURL(join(worktree, 'scripts/testing', path)).href);
  const rows = [];
  const vitestBatches = new Map();
  const serverRoot = packages.get('@happier-dev/server')?.root;
  let lanes;
  let uiPreparation;
  let serverPreparation;
  const unitPreparation = new Map();
  for (const file of files) {
    process.stderr.write(`[rolling-changed-tests] ${tree} ${file}\n`);
    const source = await readFile(join(worktree, file), 'utf8');
    const ownerDir = dirs.filter(dir => file.startsWith(`${dir}/`)).sort((left, right) => right.length - left.length)[0] ?? '';
    try {
      if (serverRoot && (join(worktree, ownerDir) === serverRoot
        || await usesServerSources({ worktree, file, source, serverRoot }))) {
        serverPreparation ??= prepareRunLocalServerClients({ dir: worktree, env: process.env });
        await serverPreparation;
      }
    } catch (error) {
      rows.push({ file, status: 'unavailable', detail: diagnostic(error) });
      continue;
    }
    if (NODE_TEST_IMPORT.test(source) && !file.includes('.real.integration.')) {
      const cwd = join(worktree, ownerDir);
      // The packed author suite and its plain Node children read installed exports.
      if (file === 'packages/tests/scripts/plugin-platform/run-packed-author-ui-compat.test.mjs'
        && packages.get('@happier-dev/tests')?.manifest.scripts?.['test:prepare:packed-author-fixture'] !== undefined) {
        try {
          const { runPnpmCommand } = await load('lib/runPnpmCommand.ts');
          await runPnpmCommand({ id: ownerDir, args: ['--dir', cwd, '--silent', 'run', 'test:prepare:packed-author-fixture'] }, worktree);
        } catch (error) {
          rows.push({ file, status: 'unavailable', detail: diagnostic(error) });
          continue;
        }
      }
      const passed = await nodeTest(worktree, cwd, relative(cwd, join(worktree, file)), source);
      rows.push({ file, status: passed ? 'pass' : 'fail', ...(passed ? {} : { detail: 'Node test failed on the checked tree.' }) });
      continue;
    }
    if (!lanes) {
      const { discoverWorkspaceManifests } = await load('lib/workspaceManifests.ts');
      const { buildTestLaneContext, classifyTestFile } = await load('lib/testLaneMap.ts');
      const manifests = await discoverWorkspaceManifests(worktree);
      const { scripts } = JSON.parse(await readFile(join(worktree, 'package.json'), 'utf8'));
      lanes = { manifests, classifyTestFile, context: buildTestLaneContext({ workspaceManifests: manifests, rootScripts: scripts ?? {} }) };
    }
    const lane = lanes.classifyTestFile(lanes.context, file);
    const workspace = lanes.manifests.find(candidate => candidate.workspaceDirectory === ownerDir);
    try {
      if ((UNIT_LANES.has(lane) || INTEGRATION_SCRIPTS.has(lane)) && workspace) {
        const root = join(worktree, ownerDir);
        const packageConfig = join(root, 'vitest.config.ts');
        const isUnit = UNIT_LANES.has(lane);
        const configs = isUnit
          ? [existsSync(packageConfig) ? packageConfig : join(worktree, 'vitest.config.ts')]
          : integrationConfigs(workspace, INTEGRATION_SCRIPTS.get(lane)).map(config => join(root, config));
        try {
          if (ownerDir === 'apps/ui') {
            const producer = join(root, 'scripts', 'prepareSourceUiAssets.mjs');
            // Older judged trees may predate the source asset producer.
            if (existsSync(producer)) {
              const outputDir = join(root, '.expo', 'hstack', 'source-assets');
              uiPreparation ??= import(pathToFileURL(producer).href).then(({ prepareSourceUiAssets }) =>
                prepareSourceUiAssets({ uiPackageDir: root, outputDir, recordPath: join(outputDir, SOURCE_UI_ASSET_RECORD_FILENAME) }));
              await uiPreparation;
            }
          }
          if (isUnit && workspace.scripts['test:unit:prepare'] !== undefined) {
            if (!unitPreparation.has(ownerDir)) {
              const { runPnpmCommand } = await load('lib/runPnpmCommand.ts');
              unitPreparation.set(ownerDir, runPnpmCommand({ id: ownerDir, args: ['--dir', root, 'run', '--silent', 'test:unit:prepare'] }, worktree));
            }
            await unitPreparation.get(ownerDir);
          }
          const key = JSON.stringify([root, configs]);
          if (!vitestBatches.has(key)) vitestBatches.set(key, { root, configs, files: [], indices: [] });
          const batch = vitestBatches.get(key);
          batch.files.push(file);
          batch.indices.push(rows.length);
          rows.push({ file });
        } catch (error) {
          rows.push({ file, status: 'unavailable', detail: diagnostic(error) });
        }
        continue;
      } else if (JOURNEY_LANES.has(lane)) {
        const { planAffectedTestCommands } = await load('runAffectedTests.ts');
        const { runPnpmCommand } = await load('lib/runPnpmCommand.ts');
        const agent = lane === 'test:agents';
        const plan = planAffectedTestCommands({ journeyFiles: agent ? [] : [file], agentFiles: agent ? [file] : [], unitFiles: [] });
        for (const command of plan) await runPnpmCommand(command, worktree, { ...process.env, ...command.env });
      } else {
        rows.push({ file, status: 'unavailable', detail: `${lane ?? 'Unwired test'} has no focused runner on this worker.` });
        continue;
      }
      rows.push({ file, status: 'pass' });
    } catch (error) {
      const detail = redactFailureDiagnostic(error.message).replace(/\s+/gu, ' ');
      const unavailable = error.signal || (error.code && error.exitCode == null) || /no test files matched|failed to initialize projects/iu.test(detail);
      rows.push({ file, status: unavailable ? 'unavailable' : 'fail', detail });
    }
  }
  let cliPreparation;
  for (const { root, configs, files, indices } of vitestBatches.values()) {
    let results;
    try {
      if (root === join(worktree, 'apps/cli')) {
        // All CLI projects consume the same native outputs. Include every selected target.
        cliPreparation ??= prepareCliTests(worktree, root, [...vitestBatches.values()]
          .filter(batch => batch.root === root).flatMap(batch => batch.files.map(file => join(worktree, file))), rustEnv);
        await cliPreparation;
      }
      results = await runFocusedVitest(root, files.map(file => join(worktree, file)), configs);
    } catch (error) {
      const cause = error?.cause;
      const detail = cause?.step && Array.isArray(cause.errorLines)
        ? diagnostic([error.message, cause.step, ...cause.errorLines].join('\n')) : diagnostic(error);
      results = files.map(() => ({ status: 'unavailable', detail }));
    }
    indices.forEach((index, i) => Object.assign(rows[index], results[i]));
  }
  return rows;
}
