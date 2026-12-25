#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runManagedChildCommand } from '../../../scripts/testing/process/managedChildLifecycle.mjs';
import { resolveVitestNodeCommand } from '../../../scripts/testing/vitestNodeCommand.mjs';
import { resolveVitestForwardArgs } from '../../../scripts/testing/vitestForwardArgs.mjs';
export { resolveVitestForwardArgs } from '../../../scripts/testing/vitestForwardArgs.mjs';
import {
  parseVitestListJson,
  shouldVitestShardRunProceedWithoutFiles,
} from '../../../scripts/testing/vitestShardCollection.mjs';
import {
  classifyVitestShardTermination,
  summarizeVitestShardOutcomes,
} from '../../../scripts/testing/vitestShardOutcomes.mjs';
import { resolvePnpmCommandInvocation } from '../../../scripts/workspaces/execPnpmCommand.mjs';
import { resolveMaxOldSpaceSizeMb, upsertMaxOldSpaceSize } from './withNodeHeapLimit.mjs';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const fileStartReporter = fileURLToPath(new URL('./vitestFileStartReporter.mjs', import.meta.url));

function parsePositiveInt(raw) {
  const parsed = Number.parseInt(String(raw ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resolveVitestShardCount(env, configPath) {
  const override = parsePositiveInt(env?.HAPPIER_CLI_VITEST_SHARDS);
  if (override !== null) return override;
  if (path.basename(configPath ?? '') !== 'vitest.config.ts') return 8;
  const part = parsePositiveInt(env?.HAPPIER_CLI_VITEST_PART);
  const parts = parsePositiveInt(env?.HAPPIER_CLI_VITEST_PARTS);
  return part !== null && parts !== null && part <= parts ? parts : 1;
}

export function resolveVitestShardRange(env, shardCount) {
  const part = parsePositiveInt(env?.HAPPIER_CLI_VITEST_PART);
  const parts = parsePositiveInt(env?.HAPPIER_CLI_VITEST_PARTS);
  if (part === null || parts === null || part > parts || parts > shardCount) {
    return { start: 1, end: shardCount, part: 1, parts: 1 };
  }
  const start = Math.floor(((part - 1) * shardCount) / parts) + 1;
  const end = Math.floor((part * shardCount) / parts);
  return { start, end, part, parts };
}

export function resolveVitestConfigPath(argv) {
  const inline = argv.find(arg => arg.startsWith('--config='));
  if (inline) return inline.slice('--config='.length).trim() || null;
  const idx = argv.indexOf('--config');
  if (idx === -1) return null;
  const value = argv[idx + 1];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Legacy and explicit diagnostic multi-shard runs tolerate an empty shard after
 * checking whole-lane admission. Native unit partitions do not tolerate empties.
 * Keeping this out of the config also preserves direct selected-pattern refusal.
 */
export function buildVitestShardArgs({ configPath, shardSpec, vitestArgs, allowEmptyShard = true }) {
  return [
    'run',
    '--config',
    configPath,
    ...(vitestArgs ?? []),
    ...(shardSpec ? [...(allowEmptyShard ? ['--passWithNoTests'] : []), '--shard', shardSpec] : []),
  ];
}

/**
 * The lane collection pass. It reuses the shard runs' own config and caller filters so
 * the count it reports is the one the shards will split.
 */
export function buildVitestListArgs({ configPath, vitestArgs, jsonPath }) {
  return [
    'list',
    '--config',
    configPath,
    ...(vitestArgs ?? []),
    '--filesOnly',
    '--json',
    jsonPath,
  ];
}

async function listVitestLaneTestFiles({ configPath, nodeOptions, vitestArgs }) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'happier-cli-vitest-list-'));
  const jsonPath = path.join(tmpDir, 'vitest-files.json');
  try {
    const vitestCommand = resolveVitestNodeCommand(packageRoot);
    const result = await runManagedChildCommand({
      command: vitestCommand.command,
      args: [...vitestCommand.argsPrefix, ...buildVitestListArgs({ configPath, vitestArgs, jsonPath })],
      spawnOptions: {
        env: { ...process.env, NODE_OPTIONS: nodeOptions },
        stdio: 'inherit',
      },
      cleanupPollMs: 25,
      signalCleanupGraceMs: 0,
      exitCleanupGraceMs: 1_000,
      parentWatchdogPollMs: Number.parseInt(process.env.HAPPIER_TEST_PARENT_WATCHDOG_MS ?? '1000', 10),
    });
    if (!result.ok) throw result.error;
    return parseVitestListJson(await fs.readFile(jsonPath, 'utf8'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Every shard run asks for `--passWithNoTests` because `--shard N/M` legitimately
 * produces empty shards. That per-shard tolerance must not become lane tolerance:
 * without this pass a lane whose config or filter collects nothing reports every
 * shard green and exits 0, which is the same vacuous green a skipped lane gives.
 */
export async function resolveCliVitestLaneAdmission({
  configPath,
  nodeOptions,
  vitestArgs,
  listTestFiles = listVitestLaneTestFiles,
}) {
  const files = await listTestFiles({ configPath, nodeOptions, vitestArgs });
  const fileCount = Array.isArray(files) ? files.length : 0;
  return {
    fileCount,
    admitted: shouldVitestShardRunProceedWithoutFiles({
      fileCount,
      passthroughArgs: vitestArgs ?? [],
    }),
  };
}

function spawnVitestRun({ configPath, shardSpec, nodeOptions, vitestArgs, allowEmptyShard }) {
  const vitestCommand = resolveVitestNodeCommand(packageRoot);
  const args = buildVitestShardArgs({ configPath, shardSpec, vitestArgs, allowEmptyShard });
  if (process.env.CI) {
    if (!vitestArgs?.some(arg => arg === '--reporter' || arg.startsWith('--reporter='))) {
      args.push('--reporter', 'default');
    }
    args.push('--reporter', fileStartReporter);
  }
  return runManagedChildCommand({
    command: vitestCommand.command,
    args: [...vitestCommand.argsPrefix, ...args],
    spawnOptions: {
      env: {
        ...process.env,
        NODE_OPTIONS: nodeOptions,
      },
      stdio: 'inherit',
    },
    cleanupPollMs: 25,
    signalCleanupGraceMs: 0,
    exitCleanupGraceMs: 1_000,
    parentWatchdogPollMs: Number.parseInt(process.env.HAPPIER_TEST_PARENT_WATCHDOG_MS ?? '1000', 10),
  });
}

export async function runCliVitestShardRuns({ shardCount, startShard = 1, endShard = shardCount, runShard }) {
  const outcomes = [];
  let aborted = false;

  for (let shard = startShard; shard <= endShard; shard += 1) {
    const shardSpec = `${shard}/${shardCount}`;
    if (aborted) break;

    const result = await runShard({ shard, shardSpec });
    if (!result.ok) throw result.error;
    const termination = classifyVitestShardTermination(result);
    outcomes.push({ ...termination, shardSpec });
    aborted = termination.outcome === 'aborted';
  }

  return outcomes;
}

async function main(argv) {
  if (argv.includes('--unit-checks-only')) {
    await runCliUnitChecks();
    return;
  }
  const configPath = resolveVitestConfigPath(argv);
  if (!configPath) {
    // eslint-disable-next-line no-console
    console.error('Usage: node scripts/runVitestShards.mjs --config <vitest.config.ts>');
    process.exit(1);
  }

  const shardCount = resolveVitestShardCount(process.env, configPath);
  const shardRange = resolveVitestShardRange(process.env, shardCount);
  const sizeMb = resolveMaxOldSpaceSizeMb(process.env);
  const nodeOptions = upsertMaxOldSpaceSize(process.env.NODE_OPTIONS, sizeMb);
  const vitestArgs = resolveVitestForwardArgs(argv);

  // Explicit caller scope runs once. The whole-lane path below owns native unit
  // partitions and the retained legacy/diagnostic multi-shard admission check.
  if (vitestArgs.length > 0) {
    const result = await spawnVitestRun({ configPath, nodeOptions, vitestArgs });
    if (!result.ok) throw result.error;
    process.exitCode = classifyVitestShardTermination(result).exitCode;
    return;
  }

  const automaticUnitRun = path.basename(configPath) === 'vitest.config.ts'
    && parsePositiveInt(process.env.HAPPIER_CLI_VITEST_SHARDS) === null;
  let outcomes;
  if (automaticUnitRun) {
    // One Vite graph serves the whole unit lane or its assigned CI partition.
    // Native Vitest collection fails empty selections without a second process.
    const shardSpec = shardCount > 1 ? `${shardRange.start}/${shardCount}` : null;
    const result = await spawnVitestRun({ configPath, shardSpec, nodeOptions, vitestArgs, allowEmptyShard: false });
    if (!result.ok) throw result.error;
    outcomes = [{ ...classifyVitestShardTermination(result), shardSpec: shardSpec ?? '1/1' }];
  } else {
    const admission = await resolveCliVitestLaneAdmission({ configPath, nodeOptions, vitestArgs });
    if (!admission.admitted) {
      // eslint-disable-next-line no-console
      console.error('[vitest] no test files matched — refusing to report a sharded run as green');
      process.exit(1);
      return;
    }

    outcomes = await runCliVitestShardRuns({
      shardCount,
      startShard: shardRange.start,
      endShard: shardRange.end,
      runShard: ({ shardSpec }) => {
        // eslint-disable-next-line no-console
        console.log(`[vitest] shard ${shardSpec}`);
        return spawnVitestRun({ configPath, shardSpec, nodeOptions, vitestArgs });
      },
    });
  }
  const summary = summarizeVitestShardOutcomes({ shardCount, outcomes });
  for (const line of summary.lines) {
    // eslint-disable-next-line no-console
    console.log(line);
  }
  if (summary.exitCode !== 0) {
    process.exitCode = summary.exitCode;
    return;
  }
  if (argv.includes('--unit-checks')) {
    // These are the existing unit lane's post-suite checks. Keeping them with
    // the runner lets Yarn append caller filters to one command on every OS.
    await runCliUnitChecks();
  }
}

export async function runCliUnitChecks() {
  for (const invocation of [
    { command: process.execPath, args: ['--test', 'scripts/prepack-script.test.mjs', 'scripts/stageManagedRuntimeArchives.test.mjs', 'scripts/runWorkspaceSyncRealIntegration.test.mjs', 'scripts/__tests__/daemonStartupImportBoundary.test.mjs', 'src/utils/diagnostics/eventLoopFreezeWatch.test.mjs'] },
    resolvePnpmCommandInvocation(['--silent', 'run', 'test:import-cycles']),
  ]) {
    const { windowsVerbatimArguments, ...command } = invocation;
    const result = await runManagedChildCommand({ ...command, spawnOptions: { stdio: 'inherit', windowsVerbatimArguments } });
    if (!result.ok) throw result.error;
    process.exitCode = classifyVitestShardTermination(result).exitCode;
    if (process.exitCode !== 0) return;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // eslint-disable-next-line no-void
  void main(process.argv);
}
