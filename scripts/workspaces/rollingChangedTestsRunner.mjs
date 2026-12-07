import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redactFailureDiagnostic } from '../../apps/stack/scripts/utils/proc/proc.mjs';
import { SOURCE_UI_ASSET_RECORD_FILENAME } from '../../apps/ui/scripts/sourceUiAssetPaths.mjs';
import { readWorkspacePackages } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
import { installTestHomeEnvironment } from '../testing/testHomeEnvironment.mjs';
import { mountCapturedWorkspaceDependencies } from './buildInputConvergence.mjs';

const NODE_TEST_IMPORT = /(?:\bimport\s*(?:[^;]*?\sfrom\s*)?|\brequire\(\s*)['"]node:test['"]/u;
const JOURNEY_LANES = new Set(['test:e2e:core:fast', 'test:e2e:core:slow', 'test:e2e:ui', 'test:agents']);
const UNIT_LANES = new Set(['test', 'workspace:test', 'test:plugin-workspaces', 'website:test']);
const INTEGRATION_SCRIPTS = new Map([['test:integration', 'test:integration'], ['cli:test:slow', 'test:slow']]);

async function nodeTest(cwd, path) {
  return await new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ['--conditions=source', '--test', '--test-reporter=tap', `./${path}`], { cwd, env, stdio: ['ignore', 2, 2] });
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

async function runFocusedVitest(root, file, configs) {
  const require = createRequire(join(root, 'package.json'));
  const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
  const cwd = process.cwd();
  const previousExit = process.exitCode;
  let passed = false;
  let unavailable;
  try {
    process.chdir(root);
    for (const config of configs) {
      try {
        const vitest = await createVitest('test', { root, config, run: true, watch: false, allowOnly: false });
        try {
          const specs = (await vitest.globTestSpecifications([file])).filter(spec => resolve(spec.moduleId) === file);
          if (!specs.length) continue;
          await vitest.init();
          const { testModules, unhandledErrors } = await vitest.runTestSpecifications(specs);
          const tests = testModules.flatMap(module => [...module.children.allTests()]);
          // Collection and suite-setup failures can mark the module failed without a test outcome.
          const completed = tests.filter(test => test.diagnostic());
          const failed = completed.find(test => test.result().state === 'failed');
          if (failed) return { status: 'fail', detail: diagnostic(failed.result().errors[0] ?? 'Vitest test failed.') };
          const error = unhandledErrors[0] ?? testModules.flatMap(module => module.errors())[0];
          if (error || testModules.some(module => module.state() === 'failed')) {
            unavailable ??= error ? diagnostic(error) : `Suite setup failed in ${config}.`;
          }
          passed ||= completed.some(test => test.result().state === 'passed');
        } finally {
          await vitest.close();
        }
      } catch (error) {
        unavailable ??= diagnostic(error);
      }
    }
  } finally {
    process.exitCode = previousExit;
    process.chdir(cwd);
  }
  if (unavailable || !passed) return { status: 'unavailable', detail: unavailable ?? 'No owning Vitest project ran a test in this file.' };
  return { status: 'pass' };
}

export async function runChangedTests({ worktree, installDir, tree, files }) {
  worktree = await realpath(worktree);
  const dirs = [...(await readWorkspacePackages(worktree)).values()].map(workspace => relative(worktree, workspace.root)).filter(Boolean);
  await mountCapturedWorkspaceDependencies({ sourceDir: installDir, captureDir: worktree, workspaceDirs: dirs, capturedOnly: true });
  process.chdir(worktree);
  const home = installTestHomeEnvironment();
  try {
    return { tree, rows: await runFiles(worktree, dirs, files, tree) };
  } finally {
    home.cleanup();
  }
}

async function runFiles(worktree, dirs, files, tree) {
  const load = path => import(pathToFileURL(join(worktree, 'scripts/testing', path)).href);
  const rows = [];
  let lanes;
  let uiPreparation;
  const unitPreparation = new Map();
  for (const file of files) {
    process.stderr.write(`[rolling-changed-tests] ${tree} ${file}\n`);
    const source = await readFile(join(worktree, file), 'utf8');
    const ownerDir = dirs.filter(dir => file.startsWith(`${dir}/`)).sort((left, right) => right.length - left.length)[0] ?? '';
    if (NODE_TEST_IMPORT.test(source) && !file.includes('.real.integration.')) {
      const cwd = join(worktree, ownerDir);
      const passed = await nodeTest(cwd, relative(cwd, join(worktree, file)));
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
          rows.push({ file, ...await runFocusedVitest(root, join(worktree, file), configs) });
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
  return rows;
}
