import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redactFailureDiagnostic } from '../../apps/stack/scripts/utils/proc/proc.mjs';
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

async function integrationTest(workspace, root, file, script) {
  // Use the owning package's configs and let Vitest decide which ones collect
  // this file. The UI and server integration commands own several configs.
  const configs = new Set();
  for (const [name, command] of Object.entries(workspace.scripts)) {
    if (name !== script && !name.startsWith(`${script}:`)) continue;
    for (const match of command.matchAll(/(?:^|\s)(?:--config(?:=|\s+)|-c\s+)(vitest\.[\w.-]+\.config\.[cm]?[jt]s)(?=\s|$)/gu)) configs.add(match[1]);
  }
  if (!configs.size) return false;
  const require = createRequire(join(root, 'package.json'));
  const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
  const cwd = process.cwd();
  const previousExit = process.exitCode;
  try {
    process.chdir(root);
    let matched = false;
    for (const config of configs) {
      let outcome;
      try {
        const vitest = await createVitest('test', { root, config: join(root, config), run: true, watch: false, allowOnly: false });
        try {
          if (!(await vitest.globTestSpecifications([file])).some(spec => spec.moduleId === file)) continue;
          outcome = await vitest.start([file]);
        } finally {
          await vitest.close();
        }
      } catch (error) {
        throw Object.assign(new Error(`Could not run ${config}: ${error.message}`), { code: 'TEST_CONFIG_UNAVAILABLE' });
      }
      const { testModules, unhandledErrors } = outcome;
      if (unhandledErrors.length || testModules.some(module => module.state() === 'failed')) throw new Error(`Vitest failed in ${config}.`);
      matched ||= testModules.some(module => module.moduleId === file && module.state() === 'passed');
    }
    return matched;
  } finally {
    process.exitCode = previousExit;
    process.chdir(cwd);
  }
}

export async function runChangedTests({ worktree, installDir, tree, files }) {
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
      if (UNIT_LANES.has(lane) && workspace) {
        const { runWorkspaceUnitProjects } = await load('runWorkspaceUnitProjects.ts');
        await runWorkspaceUnitProjects({ rootDir: worktree, workspaces: [workspace], filters: [join(worktree, file)] });
      } else if (INTEGRATION_SCRIPTS.has(lane) && workspace) {
        if (!await integrationTest(workspace, join(worktree, ownerDir), join(worktree, file), INTEGRATION_SCRIPTS.get(lane))) {
          rows.push({ file, status: 'unavailable', detail: `No ${lane} config ran this file on the worker.` });
          continue;
        }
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
