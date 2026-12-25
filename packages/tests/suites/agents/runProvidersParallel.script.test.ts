import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as runProvidersParallelScript from '../../scripts/run-providers-parallel.mjs';
import {
  parseArgs,
  filterProviderIdsByScenarioRegistry,
  buildProviderChildEnv,
  mergeTokenLedgersFromPaths,
} from '../../scripts/run-providers-parallel.mjs';

type PnpmInvocationResolver = (
  args: readonly string[],
  options?: Readonly<{ platform?: NodeJS.Platform; npmExecPath?: string; comspec?: string }>,
) => Readonly<{ command: string; args: string[]; windowsVerbatimArguments?: boolean }>;

describe('providers parallel run script args', () => {
  it('defaults flake retry to enabled', () => {
    const parsed = parseArgs(['node', 'run-providers-parallel.mjs', 'all', 'extended']);

    expect(parsed.flakeRetry).toBe(true);
  });

  it('parses retry options and flags', () => {
    const parsed = parseArgs([
      'node',
      'run-providers-parallel.mjs',
      'all',
      'extended',
      '--max-parallel',
      '5',
      '--update-baselines',
      '--strict-keys',
      '--flake-retry',
    ]);

    expect(parsed).toEqual({
      presetId: 'all',
      tier: 'extended',
      maxParallelRaw: '5',
      retrySerial: true,
      updateBaselines: true,
      strictKeys: true,
      flakeRetry: true,
    });
  });

  it('allows explicit flake retry opt-out', () => {
    const parsed = parseArgs(['node', 'run-providers-parallel.mjs', 'all', 'extended', '--no-flake-retry']);

    expect(parsed.flakeRetry).toBe(false);
  });

  it('disables serial retry with --no-retry-serial', () => {
    const parsed = parseArgs([
      'node',
      'run-providers-parallel.mjs',
      'all',
      'extended',
      '--no-retry-serial',
    ]);

    expect(parsed.retrySerial).toBe(false);
  });

  it('rejects unknown flags', () => {
    expect(() => parseArgs(['node', 'run-providers-parallel.mjs', 'all', 'extended', '--bad-flag'])).toThrow(
      /Unknown flag/,
    );
  });

  it('rejects conflicting flake retry flags', () => {
    expect(() =>
      parseArgs([
        'node',
        'run-providers-parallel.mjs',
        'all',
        'extended',
        '--flake-retry',
        '--no-flake-retry',
      ]),
    ).toThrow(/Conflicting flags/);
  });

  it('wraps the Windows Pnpm shim through cmd.exe', () => {
    const resolveProviderRunPnpmInvocation = (runProvidersParallelScript as {
      resolveProviderRunPnpmInvocation?: PnpmInvocationResolver;
    }).resolveProviderRunPnpmInvocation;

    expect(resolveProviderRunPnpmInvocation).toBeTypeOf('function');
    if (!resolveProviderRunPnpmInvocation) throw new Error('missing provider run Pnpm invocation resolver');

    const invocation = resolveProviderRunPnpmInvocation(['-s', 'workspace', '@happier-dev/server', 'generate:providers'], {
      platform: 'win32',
      npmExecPath: 'C:\\npm\\node_modules\\npm\\bin\\npm-cli.js',
      comspec: 'C:\\Windows\\System32\\cmd.exe',
    });

    expect(invocation.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(invocation.windowsVerbatimArguments).toBe(true);
    expect(invocation.args.join(' ')).toContain('pnpm.cmd');
    expect(invocation.args.join(' ')).not.toContain('npm-cli.js');
  });
});

// Stands in for the package manager, the runner's process boundary. Like the harness it stops at the first failed scenario.
const CHILD = `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
if (process.argv.includes('providers:run')) {
  const { CHILD_CALLS, CHILD_ONCE, CHILD_SCENARIOS, HAPPIER_E2E_PROVIDER_SCENARIOS } = process.env;
  const ids = (HAPPIER_E2E_PROVIDER_SCENARIOS || CHILD_SCENARIOS).split(',');
  appendFileSync(CHILD_CALLS, ids.join(',') + '\\n');
  const [, second, ...rest] = CHILD_SCENARIOS.split(',');
  const failed = ids.find((id) => id === rest.at(-1) || (id === second && !existsSync(CHILD_ONCE)));
  if (failed === second) writeFileSync(CHILD_ONCE, '');
  process.exit(failed ? 1 : 0);
}
`;

describe('providers parallel retry', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { selection: 'claude', code: 0, missing: false, recovered: true },
    { selection: 'claude,qwen', code: 1, missing: true, recovered: true },
    { selection: 'qwen', code: 1, missing: true, recovered: false },
  ])('reports missing and recovered engines for $selection', async ({ selection, code, missing, recovered }) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-providers-results-'));
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await writeFile(join(dir, 'child.mjs'), CHILD);
      vi.stubEnv('npm_execpath', join(dir, 'child.mjs'));
      vi.stubEnv('CHILD_CALLS', join(dir, 'calls'));
      vi.stubEnv('CHILD_ONCE', join(dir, 'once'));
      vi.stubEnv('CHILD_SCENARIOS', 'first,agent_sdk_read_known_file,last');
      vi.stubEnv('HAPPIER_E2E_PROVIDER_SCENARIOS', 'agent_sdk_read_known_file');

      const exitCode = await runProvidersParallelScript.main(['node', 'run-providers-parallel.mjs', selection, 'extended']);
      const summary = output.mock.calls.flat().join('\n');
      expect({
        exitCode,
        missing: summary.includes('no result: qwen'),
        recovered: summary.includes('passed only on the repeat: claude'),
      }).toEqual({ exitCode: code, missing, recovered });
    } finally {
      output.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('repeats the whole selection, so a scenario the first run never reached still decides', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-providers-retry-'));
    try {
      const { tiersByAuthMode } = JSON.parse(await readFile(new URL('../../../plugins/claude/src/agent/e2e/providerScenarios.json', import.meta.url), 'utf8'));
      const scenarios = tiersByAuthMode.env.extended.join(',');
      await writeFile(join(dir, 'child.mjs'), CHILD);
      vi.stubEnv('npm_execpath', join(dir, 'child.mjs'));
      vi.stubEnv('CHILD_CALLS', join(dir, 'calls'));
      vi.stubEnv('CHILD_ONCE', join(dir, 'once'));
      vi.stubEnv('CHILD_SCENARIOS', scenarios);

      const code = await runProvidersParallelScript.main(['node', 'run-providers-parallel.mjs', 'claude', 'extended']);

      const runs = (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n');
      expect({ code, runs }).toEqual({ code: 1, runs: [scenarios, scenarios] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('providers parallel scenario registry filtering', () => {
  it('keeps only providers that declare the selected scenario in the requested tier', async () => {
    const filtered = await filterProviderIdsByScenarioRegistry({
      providerIds: ['qwen', 'kilo', 'codex'],
      tier: 'extended',
      scenarioSelectionRaw: 'acp_set_model_dynamic',
    });

    expect(filtered).toEqual(['kilo', 'codex']);
  });

  it('keeps a provider whose scenario is listed for one kind of sign-in only', async () => {
    await expect(filterProviderIdsByScenarioRegistry({
      providerIds: ['claude', 'codex'], tier: 'extended', scenarioSelectionRaw: 'agent_sdk_read_known_file',
    })).resolves.toEqual(['claude']);
  });

  it('refuses a malformed scenario filter', async () => {
    await expect(filterProviderIdsByScenarioRegistry({
      providerIds: ['claude'], tier: 'extended', scenarioSelectionRaw: ',',
    })).rejects.toThrow(/scenario filter/i);
  });

  it('returns the original provider list when no scenario filter is provided', async () => {
    const filtered = await filterProviderIdsByScenarioRegistry({
      providerIds: ['qwen', 'kilo', 'codex'],
      tier: 'extended',
      scenarioSelectionRaw: '',
    });

    expect(filtered).toEqual(['qwen', 'kilo', 'codex']);
  });

  it('does not fall back to the full provider list when an explicit scenario matches no registry', async () => {
    const filtered = await filterProviderIdsByScenarioRegistry({
      providerIds: ['qwen', 'kilo', 'codex'],
      tier: 'extended',
      scenarioSelectionRaw: 'scenario_not_declared_by_any_provider',
    });

    expect(filtered).toEqual([]);
  });
});

describe('providers parallel child env defaults', () => {
  it('disables preflight CLI dist rebuilds by default to avoid parallel build churn', () => {
    const env = buildProviderChildEnv({
      baseEnv: {},
      tokenLedgerPath: null,
    });

    expect(env.HAPPIER_E2E_PROVIDER_ALLOW_CLI_PREBUILD_REBUILD).toBe('0');
    expect(env.HAPPY_E2E_PROVIDER_ALLOW_CLI_PREBUILD_REBUILD).toBe('0');
    expect(env.HAPPIER_E2E_PROVIDER_SKIP_SERVER_GENERATE).toBe('1');
    expect(env.HAPPY_E2E_PROVIDER_SKIP_SERVER_GENERATE).toBe('1');
  });

  it('forwards token ledger path into child env when provided', () => {
    const env = buildProviderChildEnv({
      baseEnv: {},
      tokenLedgerPath: '/tmp/provider-token-ledger.qwen.json',
    });

    expect(env.HAPPIER_E2E_PROVIDER_TOKEN_LEDGER_PATH).toBe('/tmp/provider-token-ledger.qwen.json');
    expect(env.HAPPY_E2E_PROVIDER_TOKEN_LEDGER_PATH).toBe('/tmp/provider-token-ledger.qwen.json');
  });
});

describe('providers parallel token ledger merge', () => {
  it('merges entries and summarizes totals', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-token-ledger-'));
    const aPath = join(dir, 'a.json');
    const bPath = join(dir, 'b.json');

    await writeFile(
      aPath,
      JSON.stringify(
        {
          v: 1,
          runId: 'r1',
          generatedAt: 1,
          entries: [
            { providerId: 'qwen', modelId: 'qwen-small', tokens: { total: 10, input: 6, output: 4 } },
            { providerId: 'qwen', modelId: 'qwen-small', tokens: { total: 2 } },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      bPath,
      JSON.stringify(
        {
          v: 1,
          runId: 'r2',
          generatedAt: 2,
          entries: [{ providerId: 'kilo', modelId: null, tokens: { total: 5 } }],
        },
        null,
        2,
      ),
      'utf8',
    );

    const merged = await mergeTokenLedgersFromPaths({ paths: [aPath, bPath] });
    expect(merged.entries).toHaveLength(3);
    expect(merged.totals).toEqual({ entries: 3, tokens: { total: 17, input: 6, output: 4 } });
    expect(merged.summary).toEqual([
      { providerId: 'kilo', modelId: null, entries: 1, tokens: { total: 5 } },
      { providerId: 'qwen', modelId: 'qwen-small', entries: 2, tokens: { total: 12, input: 6, output: 4 } },
    ]);
    expect(merged.summaryByProvider).toEqual([
      { providerId: 'kilo', entries: 1, tokens: { total: 5 } },
      { providerId: 'qwen', entries: 2, tokens: { total: 12, input: 6, output: 4 } },
    ]);
  });

  it('throws when a token ledger file has an unsupported schema version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-token-ledger-version-'));
    const badPath = join(dir, 'bad.json');

    await writeFile(
      badPath,
      JSON.stringify(
        {
          v: 2,
          runId: 'r3',
          generatedAt: 3,
          entries: [{ providerId: 'qwen', modelId: 'qwen-small', tokens: { total: 1 } }],
        },
        null,
        2,
      ),
      'utf8',
    );

    await expect(mergeTokenLedgersFromPaths({ paths: [badPath] })).rejects.toThrow(/unsupported token ledger version/i);
  });
});
