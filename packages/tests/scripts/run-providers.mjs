import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { resolvePnpmCommandInvocation } from '../../../scripts/workspaces/execPnpmCommand.mjs';
import { PROVIDER_PRESET_IDS, resolveProviderRunPreset } from '../src/testkit/providers/presets/presets.mjs';
import { terminateProcessTreeByPid } from '../../../scripts/testing/process/processTree.mjs';

const KNOWN_FLAGS = new Set(['--update-baselines', '--strict-keys', '--flake-retry', '--no-flake-retry']);

export function resolveProviderRunPnpmInvocation(args, options = {}) {
  return resolvePnpmCommandInvocation(args, options);
}

export function resolveProvidersRunTimeoutFallbackMs({ presetId, tier }) {
  // Provider suites can take a long time, especially when running multiple providers sequentially.
  // Keep the defaults bounded so smoke runs always terminalize in practical time, while still
  // allowing explicit overrides via HAPPIER_E2E_PROVIDER_RUN_TIMEOUT_MS / HAPPY_E2E_PROVIDER_RUN_TIMEOUT_MS.
  const normalizedTier = tier === 'extended' ? 'extended' : 'smoke';
  const isAll = presetId === 'all' || presetId.includes(',');

  // The real CLI check spends at most 15 minutes per Agent.
  if (tier === 'check') return isAll ? 2 * 60 * 60 * 1000 : 30 * 60 * 1000;

  if (normalizedTier === 'extended') {
    // Extended runs can legitimately be multi-hour.
    return isAll ? 6 * 60 * 60 * 1000 : 3 * 60 * 60 * 1000;
  }

  // smoke
  return isAll ? 45 * 60 * 1000 : 20 * 60 * 1000;
}

export function parseArgs(argv) {
  const args = argv.slice(2);
  const positional = [];
  const flags = new Set();

  for (const a of args) {
    if (a.startsWith('-')) {
      if (!KNOWN_FLAGS.has(a)) throw new Error(`Unknown flag: ${a}`);
      flags.add(a);
      continue;
    }

    positional.push(a);
  }
  if (positional.length > 2) {
    throw new Error(`Unexpected positional argument: ${positional[2]}`);
  }

  const presetId = positional[0] ?? null;
  const tier = positional[1] ?? null;
  if (flags.has('--flake-retry') && flags.has('--no-flake-retry')) {
    throw new Error('Conflicting flags: --flake-retry and --no-flake-retry');
  }
  return {
    presetId,
    tier,
    updateBaselines: flags.has('--update-baselines'),
    strictKeys: flags.has('--strict-keys'),
    flakeRetry: !flags.has('--no-flake-retry'),
  };
}

/**
 * What one run starts. `check` is the short turn, Stop and reopen against the real CLI; its test
 * selects Agents from the catalog, which this plain Node script cannot load. The other tiers run
 * the tool-format scenarios.
 */
export function resolveProvidersRun({ presetId, tier }) {
  if (tier === 'check') {
    return { env: { HAPPIER_E2E_REAL_CLI_CHECK: presetId }, testArgs: ['suites/agents/realCliCheck.test.ts'] };
  }
  const preset = resolveProviderRunPreset(presetId, tier);
  return preset ? { env: preset.env, testArgs: [] } : null;
}

export function resolveProvidersRunTimeoutMs(raw, fallbackMs = 1_800_000) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallbackMs;
  return Math.max(60_000, parsed);
}

function usage(exitCode, message) {
  // eslint-disable-next-line no-console
  if (message) console.error(message);
  console.error(
    [
      'Usage:',
      '  pnpm providers:run <preset> <tier> [--update-baselines] [--strict-keys] [--flake-retry|--no-flake-retry]',
      '',
      `Presets: ${[...PROVIDER_PRESET_IDS, 'all'].join(' | ')}`,
      'Tiers:   smoke | extended | check',
      'Several: a comma-separated list, for example codex,claude',
      'check:   any catalog Agent id, a list or all; the flags do not apply',
      '',
      'Examples:',
      '  pnpm providers:run codex check',
      '  pnpm providers:run all check',
      '  pnpm providers:opencode:smoke',
      '  pnpm providers:codex:smoke',
      '  pnpm providers:qwen:extended',
      '  pnpm providers:grok:smoke',
      '  pnpm providers:all:smoke --strict-keys',
      '  pnpm providers:opencode:smoke:update-baselines',
    ].join('\n'),
  );
  return exitCode;
}

function signalExitCode(signal) {
  return signal ? 128 : 1;
}

export async function main(argv = process.argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return usage(2, reason);
  }
  if (!parsed.presetId || !parsed.tier) return usage(2);

  const run = resolveProvidersRun(parsed);
  if (!run) return usage(2);

  // Provider suites validate provider contracts (tooltrace + normalization), not DB engine behavior.
  // Prefer sqlite for stability; allow overrides via HAPPIER_E2E_DB_PROVIDER / HAPPY_E2E_DB_PROVIDER.
  const dbProviderRaw = (process.env.HAPPIER_E2E_DB_PROVIDER ?? process.env.HAPPY_E2E_DB_PROVIDER ?? '').toString().trim();

  const env = {
    ...process.env,
    ...run.env,
    ...(dbProviderRaw ? null : { HAPPIER_E2E_DB_PROVIDER: 'sqlite', HAPPY_E2E_DB_PROVIDER: 'sqlite' }),
    ...(parsed.updateBaselines ? { HAPPIER_E2E_PROVIDER_UPDATE_BASELINES: '1' } : null),
    ...(parsed.strictKeys ? { HAPPIER_E2E_PROVIDER_STRICT_KEYS: '1' } : null),
    ...(parsed.flakeRetry ? { HAPPIER_E2E_PROVIDER_FLAKE_RETRY: '1' } : null),
  };

  const fallbackTimeoutMs = resolveProvidersRunTimeoutFallbackMs({ presetId: parsed.presetId, tier: parsed.tier });
  const timeoutMs = resolveProvidersRunTimeoutMs(
    process.env.HAPPIER_E2E_PROVIDER_RUN_TIMEOUT_MS ?? process.env.HAPPY_E2E_PROVIDER_RUN_TIMEOUT_MS,
    fallbackTimeoutMs,
  );
  if (!(env.HAPPIER_TEST_WRAPPER_TIMEOUT_MS ?? '').trim() && !(env.HAPPY_TEST_WRAPPER_TIMEOUT_MS ?? '').trim()) {
    env.HAPPIER_TEST_WRAPPER_TIMEOUT_MS = String(timeoutMs);
  }
  const activeChildren = new Set();
  let shuttingDown = false;

  async function stopActiveChildren() {
    const children = [...activeChildren];
    await Promise.all(
      children.map(async (child) => {
        if (!child?.pid) return;
        await terminateProcessTreeByPid(child.pid, { graceMs: 5_000, pollMs: 100 });
      }),
    );
  }

  async function shutdownAndExit(code) {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await stopActiveChildren();
    } finally {
      process.exit(code);
    }
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      void shutdownAndExit(128);
    });
  }

  const invocation = resolveProviderRunPnpmInvocation(['run', '--silent', 'test:agents', ...run.testArgs]);
  const child = spawn(invocation.command, invocation.args, {
    stdio: 'inherit',
    env,
    detached: process.platform !== 'win32',
    ...(invocation.windowsVerbatimArguments
      ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
      : {}),
  });
  activeChildren.add(child);
  child.once('exit', () => {
    activeChildren.delete(child);
  });

  const result = await new Promise((resolve) => {
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      resolve({ code });
    };

    const timeoutHandle = setTimeout(() => {
      const pid = child.pid;
      // eslint-disable-next-line no-console
      console.error(
        `[providers] timed out after ${timeoutMs}ms while running test:agents ` +
          `(preset=${parsed.presetId}, tier=${parsed.tier}). ` +
          'Set HAPPIER_E2E_PROVIDER_RUN_TIMEOUT_MS to override.',
      );
      if (!pid) {
        done(124);
        return;
      }
      void terminateProcessTreeByPid(pid, { graceMs: 5_000, pollMs: 100 })
        .catch(() => undefined)
        .finally(() => done(124));
    }, timeoutMs);

    child.once('error', () => {
      activeChildren.delete(child);
      done(1);
    });
    child.once('exit', (code, signal) => {
      done(code ?? signalExitCode(signal));
    });
  });

  await shutdownAndExit(result.code ?? 1);
  return result.code ?? 1;
}

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isMain()) {
  main()
    .then((code) => {
      if (typeof code === 'number' && Number.isFinite(code) && code !== 0) process.exit(code);
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error(error instanceof Error ? error.stack ?? error.message : String(error));
      process.exit(1);
    });
}
