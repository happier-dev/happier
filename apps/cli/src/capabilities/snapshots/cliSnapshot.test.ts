import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { projectMachineAgentsDetectResponse, resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';

import { detectCliSnapshotOnDaemonPath, invalidateCliSnapshots, probeAgentCliForInstall } from './cliSnapshot';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { reloadConfiguration } from '@/configuration';
import { resolveAgentCliManagedCommandPath } from '@/packagedRuntime/managedTools/agentCliResolution';
import { applyEnvValues, restoreEnvValues, snapshotEnvValues } from '@/testkit/env/envSnapshot';
import { resolveSystemJavaScriptRuntimeBinary, writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { projectPath } from '@/projectPath';
import { buildCliCapabilityData } from '@/capabilities/probes/cliBase';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { detectNativeAgentCliAuthStatus } from '@/capabilities/cliAuth/detectNativeAgentCliAuthStatus';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { resolveCliSnapshotProbeTimeoutMs } from './cliSnapshotProbeTimeout';
import { buildDetectContext } from '../context/buildDetectContext';
import type { CapabilityDetectRequest } from '../types';

const SCOPED_ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'LOCALAPPDATA',
  'PATH',
  'HAPPIER_HOME_DIR',
  'HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON',
  'HAPPIER_CLAUDE_PATH',
  'HAPPIER_CODEX_PATH',
  'HAPPIER_OHMYPI_PATH',
  'HAPPIER_OPENCODE_PATH',
  'HAPPIER_PNPM_BIN',
  'HAPPIER_JS_RUNTIME_PATH',
  'HAPPIER_MANAGED_NODE_BIN',
  'HAPPIER_NODE_PATH',
  'HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS',
  'HAPPIER_CLI_SNAPSHOT_LOGIN_STATUS_PROBE_TIMEOUT_MS',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'HAPPIER_ANTIGRAVITY_PATH',
  'HAPPIER_PI_PATH',
  'PI_CODING_AGENT_DIR',
  'COPILOT_GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
] as const;

type ScopedEnvKey = (typeof SCOPED_ENV_KEYS)[number];

function setEnv(key: ScopedEnvKey, value: string | undefined) {
  applyEnvValues({ [key]: value });
}

function makeTempDir(prefix: string): string {
  return createTempDirSync(prefix);
}

function makeExecutableShim(params: { dir: string; name: string; stdout: string }): string {
  const isWin = process.platform === 'win32';
  const content = isWin
    ? `@echo off\r\n${params.stdout}\r\n`
    : `#!/bin/sh\n${params.stdout}\n`;
  return writeExecutableShimSync({
    dir: params.dir,
    fileName: isWin ? `${params.name}.cmd` : params.name,
    contents: content,
  });
}

describe('detectCliSnapshotOnDaemonPath', () => {
  let workDir: string;
  let homeDir: string;
  let envBaseline: Record<ScopedEnvKey, string | undefined>;
  let nativeRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;

  beforeAll(async () => {
    // Native CLI availability is supplied by admitted Agent contributions,
    // not by the cold, non-executable manifest projection.
    nativeRuntime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController });
  });

  beforeEach(() => {
    envBaseline = snapshotEnvValues(SCOPED_ENV_KEYS) as Record<ScopedEnvKey, string | undefined>;

    workDir = makeTempDir('happier-cliSnapshot-');
    homeDir = join(workDir, 'home');
    mkdirSync(homeDir, { recursive: true });

    setEnv('HOME', homeDir);
    setEnv('USERPROFILE', homeDir);
    setEnv('LOCALAPPDATA', join(homeDir, 'AppData', 'Local'));
    setEnv('HAPPIER_HOME_DIR', homeDir);
    setEnv('PATH', join(workDir, 'empty-path'));
    mkdirSync(process.env.PATH!, { recursive: true });
    setEnv('HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON', undefined);
    setEnv('HAPPIER_CLAUDE_PATH', undefined);
    setEnv('HAPPIER_CODEX_PATH', undefined);
    setEnv('HAPPIER_OHMYPI_PATH', undefined);
    setEnv('HAPPIER_OPENCODE_PATH', undefined);
    setEnv('HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS', undefined);
    setEnv('HAPPIER_CLI_SNAPSHOT_LOGIN_STATUS_PROBE_TIMEOUT_MS', undefined);
    setEnv('ANTHROPIC_API_KEY', undefined);
    setEnv('ANTHROPIC_AUTH_TOKEN', undefined);
    setEnv('OPENAI_API_KEY', undefined);
    setEnv('CODEX_API_KEY', undefined);
    setEnv('HAPPIER_ANTIGRAVITY_PATH', undefined);
    setEnv('HAPPIER_PI_PATH', undefined);
    setEnv('PI_CODING_AGENT_DIR', undefined);
    setEnv('COPILOT_GITHUB_TOKEN', undefined);
    setEnv('GH_TOKEN', undefined);
    setEnv('GITHUB_TOKEN', undefined);
    reloadConfiguration();
    invalidateCliSnapshots();
  });

  it('re-probes Pi when its configured vendor install root changes', async () => {
    if (process.platform === 'win32') return;
    const firstRoot = join(workDir, 'pi-first');
    const secondRoot = join(workDir, 'pi-second');
    const firstPath = makeExecutableShim({ dir: join(firstRoot, 'bin'), name: 'pi', stdout: 'echo "pi 1.0.2"' });
    const secondPath = makeExecutableShim({ dir: join(secondRoot, 'bin'), name: 'pi', stdout: 'echo "pi 1.0.3"' });
    setEnv('PI_CODING_AGENT_DIR', firstRoot);
    const first = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['pi'] });
    expect(first.clis.pi).toMatchObject({ installed: true, resolvedPath: firstPath, version: '1.0.2' });
    setEnv('PI_CODING_AGENT_DIR', secondRoot);
    const second = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['pi'] });
    expect(second.clis.pi).toMatchObject({ installed: true, resolvedPath: secondPath, version: '1.0.3' });
  });

  afterEach(() => {
    invalidateCliSnapshots();
    restoreEnvValues(envBaseline);
    try {
      reloadConfiguration();
    } finally {
      if (workDir) removeTempDirSync(workDir);
    }
  });

  afterAll(async () => {
    await nativeRuntime?.dispose();
  });

  it.each([
    { output: 'exit 1', installed: false, version: undefined },
    { output: 'echo 1.2.3\nexit 1', installed: false, version: '1.2.3' },
    { output: 'echo development', installed: true, version: undefined },
    { output: process.platform === 'win32'
      ? 'if "%1"=="--version" (echo 1.2.3 & exit /b 1)\r\necho 2.3.4'
      : 'if [ "$1" = "--version" ]; then echo 1.2.3; exit 1; fi\necho 2.3.4', installed: true, version: '2.3.4' },
  ])('probes own CLI execution independently of version parsing: $output', async ({ output, installed, version }) => {
    const command = makeExecutableShim({ dir: workDir, name: 'fixture-agent', stdout: output });
    const entry = await probeAgentCliForInstall({
      runtimeSpec: {
        id: 'fixture-agent', title: 'Fixture agent', binaryName: 'fixture-agent',
        sourcePreferenceDefault: 'system-first', managedInstall: null,
        manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
      },
      env: { ...process.env, HAPPIER_FIXTURE_AGENT_PATH: command },
    });
    expect(entry.installed).toBe(installed);
    expect(entry.version).toBe(version);
  });

  it('keeps a resolved CLI installed when optional version metadata fails', async () => {
    const codexPath = makeExecutableShim({
      dir: workDir,
      name: 'codex-broken',
      stdout: 'exit 1',
    });
    setEnv('HAPPIER_CODEX_PATH', codexPath);
    const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'] });
    expect(snapshot.clis.codex.installed).toBe(true);
  });

  it('observes executable readiness without metadata processes and keeps rich snapshots separate', async () => {
    const callsPath = join(workDir, 'metadata-calls');
    const codexPath = makeExecutableShim({ dir: workDir, name: 'codex-ready', stdout: process.platform === 'win32'
      ? `echo called>>"${callsPath}"\r\necho 1.2.3`
      : `echo called >> '${callsPath}'\necho 1.2.3` });
    setEnv('HAPPIER_CODEX_PATH', codexPath);

    const minimal = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'], requestedTools: [], includeVersion: false });
    expect(minimal.clis.codex).toMatchObject({ installed: true, available: true, resolvedPath: codexPath });
    expect(minimal.clis.codex.version).toBeUndefined();
    expect(existsSync(callsPath)).toBe(false);

    const rich = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'], requestedTools: [] });
    expect(rich.clis.codex).toMatchObject({ installed: true, version: '1.2.3' });
    expect(readFileSync(callsPath, 'utf8').trim().split(/\r?\n/)).toEqual(['called']);
  });

  it.each([
    { mode: 'minimal', params: [{ includeVersion: false }], probesVersion: false },
    { mode: 'mixed', params: [{ includeVersion: false }, {}], probesVersion: true },
    { mode: 'verification', params: [{ includeVersion: false, verifyVersion: true }], probesVersion: true },
  ])('honors $mode metadata needs through capability context composition', async ({ params, probesVersion }) => {
    const callsPath = join(workDir, 'context-metadata-calls');
    const codexPath = makeExecutableShim({ dir: workDir, name: 'codex-context', stdout: process.platform === 'win32'
      ? `echo called>>"${callsPath}"\r\necho 1.2.3`
      : `echo called >> '${callsPath}'\necho 1.2.3` });
    setEnv('HAPPIER_CODEX_PATH', codexPath);
    const requests: CapabilityDetectRequest[] = params.map(params => ({ id: 'cli.codex', params }));
    const context = await buildDetectContext(requests);
    expect(context.cliSnapshot?.clis.codex).toMatchObject({ installed: true, available: true });
    expect(context.cliSnapshot?.clis.codex.version).toBe(probesVersion ? '1.2.3' : undefined);
    expect(existsSync(callsPath)).toBe(probesVersion);
  });

  it.skipIf(process.platform === 'win32')('keeps resolved installation when version metadata times out, while install verification still fails', async () => {
    const codexPath = makeExecutableShim({
      dir: workDir,
      name: 'codex-slow',
      stdout: 'exec /bin/sleep 2',
    });
    setEnv('HAPPIER_CODEX_PATH', codexPath);
    setEnv('HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS', '100');

    const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'] });
    expect(buildCliCapabilityData({ request: { id: 'cli.codex' }, entry: snapshot.clis.codex }))
      .toMatchObject({ installed: true, resolvedPath: codexPath });
    await expect(probeAgentCliForInstall({
      runtimeSpec: {
        id: 'codex', title: 'Codex', binaryName: 'codex',
        sourcePreferenceDefault: 'system-first', managedInstall: null,
        manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
      },
      env: process.env,
    })).rejects.toMatchObject({ code: 'cli-detection-timeout' });

    writeFileSync(codexPath, '#!/bin/sh\necho "codex 1.2.3"\n', { mode: 0o755 });
    const recovered = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'], bypassCache: true });
    expect(recovered.clis.codex).toMatchObject({ installed: true, version: '1.2.3' });
  });

  it('invalidates native sign-in facts when a manifest-declared env key changes', async () => {
    const codexPath = makeExecutableShim({
      dir: workDir,
      name: 'codex-auth',
      stdout: process.platform === 'win32'
        ? 'if "%1"=="--version" (echo 1.2.3 & exit /b 0)\r\nexit /b 1'
        : 'if [ "$1" = "--version" ]; then echo 1.2.3; exit 0; fi\nexit 1',
    });
    setEnv('HAPPIER_CODEX_PATH', codexPath);
    setEnv('OPENAI_API_KEY', undefined);
    const initial = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['codex'] });
    expect(initial.clis.codex.isLoggedIn).toBe(false);
    setEnv('CODEX_API_KEY', 'test-key');
    const updated = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['codex'] });
    expect(updated.clis.codex.isLoggedIn).toBe(true);
    expect(updated.clis.codex.signIn).toMatchObject({ status: 'signedIn', loginSupport: 'login_terminal' });
  });

  it('counts a successfully running CLI as installed even when its version is unknown', async () => {
    const codexPath = makeExecutableShim({ dir: workDir, name: 'codex-development', stdout: 'echo development' });
    setEnv('HAPPIER_CODEX_PATH', codexPath);
    const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'] });
    expect(snapshot.clis.codex.installed).toBe(true);
    expect(snapshot.clis.codex.version ?? null).toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'detects Claude Code in ~/.local/bin/claude even when it is not on PATH',
    async () => {
      const localBin = join(homeDir, '.local', 'bin');
      mkdirSync(localBin, { recursive: true });
      const claudePath = makeExecutableShim({
        dir: localBin,
        name: 'claude',
        stdout: 'echo "2.0.69 (Claude Code)"',
      });

      expect(readAgentCatalogSnapshot().agentDefinitionsById.get('custom-acp')?.runtimeSpec).toBeNull();
      const snapshot = await detectCliSnapshotOnDaemonPath({});
      expect(snapshot.clis.claude.available).toBe(true);
      expect(snapshot.clis.claude.resolvedPath).toBe(claudePath);
      expect(snapshot.clis.claude.version).toBe('2.0.69');
      // Native runtime readiness is independent of an Agent CLI executable.
      expect(snapshot.clis['custom-acp'], snapshot.clis['custom-acp'].detectionError?.message).toMatchObject({ available: true, installed: true,
        signIn: { status: 'unknown', loginSupport: 'unsupported' } });
      expect(snapshot.clis['custom-acp'].detectionError).toBeUndefined();
      const requested = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['custom-acp', 'claude'], bypassCache: true });
      expect(requested.clis.claude).toMatchObject({ available: true, resolvedPath: claudePath });
      expect(requested.clis['custom-acp'].detectionError).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'prefers Claude native install discovery over PATH wrappers',
    async () => {
      const wrapperBin = join(workDir, 'wrapper-bin');
      mkdirSync(wrapperBin, { recursive: true });
      makeExecutableShim({
        dir: wrapperBin,
        name: 'claude',
        stdout: 'echo "9.9.9 (Wrapper)"',
      });
      setEnv('PATH', wrapperBin);

      const localBin = join(homeDir, '.local', 'bin');
      mkdirSync(localBin, { recursive: true });
      const claudePath = makeExecutableShim({
        dir: localBin,
        name: 'claude',
        stdout: 'echo "2.0.72 (Claude Code)"',
      });

      const snapshot = await detectCliSnapshotOnDaemonPath({});
      expect(snapshot.clis.claude.available).toBe(true);
      expect(snapshot.clis.claude.resolvedPath).toBe(claudePath);
      expect(snapshot.clis.claude.version).toBe('2.0.72');
    },
  );

  it.skipIf(process.platform === 'win32').each([
    ['0.4.1', '0.4.1'],
    ['opencode v2.2.5', '2.2.5'],
  ])(
    'detects OpenCode in ~/.opencode/bin with version output %s',
    async (output, version) => {
      const opencodeBinDir = join(homeDir, '.opencode', 'bin');
      mkdirSync(opencodeBinDir, { recursive: true });
      const opencodePath = makeExecutableShim({
        dir: opencodeBinDir,
        name: 'opencode',
        stdout: `echo "${output}"`,
      });

      const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['opencode'] });
      expect(snapshot.clis.opencode.available).toBe(true);
      expect(snapshot.clis.opencode.resolvedPath).toBe(opencodePath);
      expect(snapshot.clis.opencode.version).toBe(version);
    },
  );

  it('detects Claude when HAPPIER_CLAUDE_PATH is set even when it is not on PATH', async () => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const claudePath = makeExecutableShim({
      dir: binDir,
      name: 'claude',
      stdout: 'echo "2.0.70 (Claude Code)"',
    });

    setEnv('HAPPIER_CLAUDE_PATH', claudePath);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.claude.available).toBe(true);
    expect(snapshot.clis.claude.resolvedPath).toBe(claudePath);
    expect(snapshot.clis.claude.version).toBe('2.0.70');
  });

  it('detects Claude when HAPPIER_CLAUDE_PATH points to a JavaScript entrypoint file', async () => {
    const entryDir = join(workDir, 'claude-js');
    mkdirSync(entryDir, { recursive: true });
    const claudePath = join(entryDir, 'claude.js');
    writeFileSync(
      claudePath,
      [
        '#!/usr/bin/env node',
        'if (process.argv.includes("--version")) console.log("2.0.71 (Claude Code)");',
        'else console.log("ok");',
        '',
      ].join('\n'),
      'utf8',
    );
    if (process.platform !== 'win32') {
      chmodSync(claudePath, 0o644);
    }

    setEnv('HAPPIER_CLAUDE_PATH', claudePath);
    setEnv('HAPPIER_JS_RUNTIME_PATH', resolveSystemJavaScriptRuntimeBinary(envBaseline.PATH));

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.claude.available).toBe(true);
    expect(snapshot.clis.claude.resolvedPath).toBe(claudePath);
    expect(snapshot.clis.claude.version).toBe('2.0.71');
  });

  it('uses the configured snapshot budget when probing JavaScript entrypoint versions', async () => {
    const entryDir = join(workDir, 'claude-js-slow');
    mkdirSync(entryDir, { recursive: true });
    const claudePath = join(entryDir, 'claude.js');
    writeFileSync(
      claudePath,
      [
        '#!/usr/bin/env node',
        'if (process.argv.includes("--version")) {',
        '  setTimeout(() => console.log("2.0.73 (Claude Code)"), 1300);',
        '} else {',
        '  console.log("ok");',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    if (process.platform !== 'win32') {
      chmodSync(claudePath, 0o644);
    }

    setEnv('HAPPIER_CLAUDE_PATH', claudePath);
    setEnv('HAPPIER_JS_RUNTIME_PATH', resolveSystemJavaScriptRuntimeBinary(envBaseline.PATH));
    setEnv('HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS', '3000');

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.claude.available).toBe(true);
    expect(snapshot.clis.claude.resolvedPath).toBe(claudePath);
    expect(snapshot.clis.claude.version).toBe('2.0.73');
  });

  it.skipIf(process.platform === 'win32')(
    'fails closed when HAPPIER_CLAUDE_PATH is set but invalid even if a common install location exists',
    async () => {
      const localBin = join(homeDir, '.local', 'bin');
      mkdirSync(localBin, { recursive: true });
      makeExecutableShim({
        dir: localBin,
        name: 'claude',
        stdout: 'echo "2.0.70 (Claude Code)"',
      });

      setEnv('HAPPIER_CLAUDE_PATH', join(workDir, 'missing-claude'));

      const snapshot = await detectCliSnapshotOnDaemonPath({});
      expect(snapshot.clis.claude.available).toBe(false);
      expect(snapshot.clis.claude.resolvedPath).toBeUndefined();
    },
  );

  it('detects OpenCode when HAPPIER_OPENCODE_PATH is set even when it is not on PATH', async () => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const opencodePath = makeExecutableShim({
      dir: binDir,
      name: 'opencode',
      stdout: 'echo "0.0.0-test (OpenCode)"',
    });

    setEnv('HAPPIER_OPENCODE_PATH', opencodePath);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.opencode.available).toBe(true);
    expect(snapshot.clis.opencode.resolvedPath).toBe(opencodePath);
    expect(snapshot.clis.opencode.version).toBe('0.0.0-test');
  });

  it.skipIf(process.platform === 'win32')(
    'fails closed for a system node-shebang CLI when the explicit JavaScript runtime override is invalid',
    async () => {
      const systemBin = join(workDir, 'bin');
      mkdirSync(systemBin, { recursive: true });
      const geminiPath = join(systemBin, 'gemini');
      writeFileSync(
        geminiPath,
        ['#!/usr/bin/env node', 'console.log("1.2.3");', ''].join('\n'),
        'utf8',
      );
      chmodSync(geminiPath, 0o755);
      setEnv('PATH', systemBin);
      setEnv('HAPPIER_JS_RUNTIME_PATH', join(workDir, 'missing-node'));

      const snapshot = await detectCliSnapshotOnDaemonPath({});
      expect(snapshot.clis.gemini.available).toBe(false);
      expect(snapshot.clis.gemini.resolvedPath).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'detects ohMyPi when a bun-shebang CLI is paired with a sibling bun runtime',
    async () => {
      const binDir = join(workDir, 'omp-bin');
      mkdirSync(binDir, { recursive: true });

      const ompPath = join(binDir, 'omp');
      writeFileSync(
        ompPath,
        [
          '#!/usr/bin/env bun',
          'const version: string = "omp/14.0.4";',
          'if (process.argv.includes("--version")) process.stdout.write(version + "\\n");',
          '',
        ].join('\n'),
        'utf8',
      );
      chmodSync(ompPath, 0o755);

      writeExecutableShimSync({
        dir: binDir,
        fileName: 'bun',
        contents: '#!/bin/sh\nif [ "$2" = "--version" ]; then\n  printf \'omp/14.0.4\\n\'\n  exit 0\nfi\nexit 1\n',
      });

      setEnv('PATH', '');
      setEnv('HAPPIER_OHMYPI_PATH', ompPath);

      const snapshot = await detectCliSnapshotOnDaemonPath({});
      expect(snapshot.clis.ohMyPi.available).toBe(true);
      expect(snapshot.clis.ohMyPi.resolvedPath).toBe(ompPath);
      expect(snapshot.clis.ohMyPi.version).toBe('14.0.4');
    },
  );

  it('detects managed Codex installs when the system CLI is unavailable', async () => {
    const managedPath = resolveAgentCliManagedCommandPath('codex', { happyHomeDir: homeDir });
    mkdirSync(join(managedPath, '..'), { recursive: true });
    writeFileSync(
      managedPath,
      process.platform === 'win32' ? '@echo off\r\necho "0.111.0"\r\n' : '#!/bin/sh\necho "0.111.0"\n',
      'utf8',
    );
    if (process.platform !== 'win32') chmodSync(managedPath, 0o755);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.codex.available).toBe(true);
    expect(snapshot.clis.codex.resolvedPath).toBe(managedPath);
    expect(snapshot.clis.codex.version).toBe('0.111.0');
  });

  it('prefers the system Codex CLI over a managed install by default', async () => {
    const systemBin = join(workDir, 'bin');
    mkdirSync(systemBin, { recursive: true });
    const systemCodexPath = makeExecutableShim({
      dir: systemBin,
      name: 'codex',
      stdout: 'echo "0.112.0"',
    });
    setEnv('PATH', systemBin);

    const managedPath = resolveAgentCliManagedCommandPath('codex', { happyHomeDir: homeDir });
    mkdirSync(join(managedPath, '..'), { recursive: true });
    writeFileSync(
      managedPath,
      process.platform === 'win32' ? '@echo off\r\necho "0.111.0"\r\n' : '#!/bin/sh\necho "0.111.0"\n',
      'utf8',
    );
    if (process.platform !== 'win32') chmodSync(managedPath, 0o755);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.codex.available).toBe(true);
    expect(snapshot.clis.codex.resolvedPath).toBe(systemCodexPath);
    expect(snapshot.clis.codex.resolutionSource).toBe('system');
    expect(snapshot.clis.codex.version).toBe('0.112.0');
  });

  it('prefers HAPPIER_CODEX_PATH over a managed Codex install', async () => {
    const overrideBin = join(workDir, 'override-bin');
    mkdirSync(overrideBin, { recursive: true });
    const overrideCodexPath = makeExecutableShim({
      dir: overrideBin,
      name: 'codex',
      stdout: 'echo "0.113.0"',
    });
    setEnv('HAPPIER_CODEX_PATH', overrideCodexPath);

    const managedPath = resolveAgentCliManagedCommandPath('codex', { happyHomeDir: homeDir });
    mkdirSync(join(managedPath, '..'), { recursive: true });
    writeFileSync(
      managedPath,
      process.platform === 'win32' ? '@echo off\r\necho "0.111.0"\r\n' : '#!/bin/sh\necho "0.111.0"\n',
      'utf8',
    );
    if (process.platform !== 'win32') chmodSync(managedPath, 0o755);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.codex.available).toBe(true);
    expect(snapshot.clis.codex.resolvedPath).toBe(overrideCodexPath);
    expect(snapshot.clis.codex.resolutionSource).toBe('override');
    expect(snapshot.clis.codex.version).toBe('0.113.0');
  });

  it('prefers HAPPIER_CODEX_PATH over a system Codex install on PATH', async () => {
    const systemBin = join(workDir, 'system-bin');
    mkdirSync(systemBin, { recursive: true });
    const systemCodexPath = makeExecutableShim({
      dir: systemBin,
      name: 'codex',
      stdout: 'echo "0.112.0"',
    });
    setEnv('PATH', systemBin);

    const overrideBin = join(workDir, 'override-bin');
    mkdirSync(overrideBin, { recursive: true });
    const overrideCodexPath = makeExecutableShim({
      dir: overrideBin,
      name: 'codex',
      stdout: 'echo "0.113.0"',
    });
    setEnv('HAPPIER_CODEX_PATH', overrideCodexPath);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.codex.available).toBe(true);
    expect(snapshot.clis.codex.resolvedPath).toBe(overrideCodexPath);
    expect(snapshot.clis.codex.resolutionSource).toBe('override');
    expect(snapshot.clis.codex.version).toBe('0.113.0');
    expect(snapshot.clis.codex.resolvedPath).not.toBe(systemCodexPath);
  });

  it('fails closed when HAPPIER_CODEX_PATH is set but invalid even if PATH has codex', async () => {
    const systemBin = join(workDir, 'system-bin');
    mkdirSync(systemBin, { recursive: true });
    makeExecutableShim({
      dir: systemBin,
      name: 'codex',
      stdout: 'echo "0.112.0"',
    });
    setEnv('PATH', systemBin);
    setEnv('HAPPIER_CODEX_PATH', join(workDir, 'missing-codex'));

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.codex.available).toBe(false);
    expect(snapshot.clis.codex.resolvedPath).toBeUndefined();
    expect(snapshot.clis.codex.resolutionSource).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    'probes JS-backed CLI overrides through the resolved JS runtime when PATH lacks node',
    async () => {
      const codexPath = join(workDir, 'fake-codex-auth-cli.js');
      writeFileSync(
        codexPath,
        [
          '#!/usr/bin/env node',
          'const args = process.argv.slice(2);',
          'if (args[0] === "--version" || args[0] === "version" || args[0] === "-v") {',
          '  console.log("codex 0.0.0-fake");',
          '  process.exit(0);',
          '}',
          'if (args[0] === "login" && args[1] === "status") {',
          '  process.exit(1);',
          '}',
          'process.exit(1);',
        ].join('\n'),
        'utf8',
      );
      chmodSync(codexPath, 0o755);

      setEnv('PATH', '');
      setEnv('HAPPIER_CODEX_PATH', codexPath);
      const runtimeBinary = resolveSystemJavaScriptRuntimeBinary(envBaseline.PATH);
      setEnv('HAPPIER_JS_RUNTIME_PATH', runtimeBinary);

      const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, bypassCache: true });
      expect(snapshot.clis.codex.available).toBe(true);
      expect(snapshot.clis.codex.resolvedPath).toBe(codexPath);
      expect(snapshot.clis.codex.resolvedCommand).toBe(`'${runtimeBinary}' '${codexPath}'`);
      expect(snapshot.clis.codex.version).toBe('0.0.0-fake');
      expect(snapshot.clis.codex.isLoggedIn).toBe(false);
      expect(snapshot.clis.codex.authStatus).toMatchObject({
        state: 'logged_out',
        reason: 'missing_credentials',
      });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'fails closed for JS-backed system CLIs in compiled bundles when only PATH node exists',
    async () => {
      const binDir = join(workDir, 'bin');
      mkdirSync(binDir, { recursive: true });
      const codexPath = join(binDir, 'codex');
      const nodePath = join(binDir, 'node');
      const hostNodePath = process.execPath;
      writeFileSync(nodePath, `#!/bin/sh\nexec '${hostNodePath}' "$@"\n`, 'utf8');
      chmodSync(nodePath, 0o755);
      writeFileSync(
        codexPath,
        [
          '#!/usr/bin/env node',
          'if (process.argv.includes("--version")) console.log("codex 0.200.0");',
          'else process.exit(0);',
        ].join('\n'),
        'utf8',
      );
      chmodSync(codexPath, 0o755);

      const originalExecPath = process.execPath;
      const originalBunDescriptor = Object.getOwnPropertyDescriptor(process.versions, 'bun');
      Object.defineProperty(process, 'execPath', {
        configurable: true,
        // Keep genuine bundled metadata at its source root while simulating
        // the packaged executable's inability to act as a Node runtime.
        value: join(projectPath(), 'happier'),
      });
      Object.defineProperty(process.versions, 'bun', {
        configurable: true,
        value: '1.2.23',
      });
      setEnv('PATH', binDir);
      setEnv('HAPPIER_JS_RUNTIME_PATH', undefined);
      setEnv('HAPPIER_MANAGED_NODE_BIN', undefined);
      setEnv('HAPPIER_NODE_PATH', undefined);

      try {
        const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'], bypassCache: true });
        expect(snapshot.clis.codex.available).toBe(false);
        expect(snapshot.clis.codex.resolvedPath).toBeUndefined();
      } finally {
        Object.defineProperty(process, 'execPath', {
          configurable: true,
          value: originalExecPath,
        });
        if (originalBunDescriptor) {
          Object.defineProperty(process.versions, 'bun', originalBunDescriptor);
        } else {
          delete (process.versions as NodeJS.ProcessVersions & { bun?: string }).bun;
        }
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'fails closed for a JS-backed Claude override when the explicit JS runtime override is invalid',
    async () => {
      const entryDir = join(workDir, 'claude-js-invalid-runtime');
      mkdirSync(entryDir, { recursive: true });
      const claudePath = join(entryDir, 'claude.js');
      writeFileSync(
        claudePath,
        [
          '#!/usr/bin/env node',
          'if (process.argv.includes("--version")) console.log("2.0.72 (Claude Code)");',
          'else console.log("ok");',
          '',
        ].join('\n'),
        'utf8',
      );
      chmodSync(claudePath, 0o644);

      setEnv('HAPPIER_CLAUDE_PATH', claudePath);
      setEnv('HAPPIER_JS_RUNTIME_PATH', join(workDir, 'missing-runtime', 'node'));

      const snapshot = await detectCliSnapshotOnDaemonPath({ bypassCache: true });
      expect(snapshot.clis.claude.available).toBe(false);
      expect(snapshot.clis.claude.resolvedPath).toBeUndefined();
      expect(snapshot.clis.claude.resolvedCommand).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refreshes Codex login status when bypassCache is set',
    async () => {
      const binDir = join(workDir, 'bin');
      mkdirSync(binDir, { recursive: true });
      makeExecutableShim({
        dir: binDir,
        name: 'codex',
        stdout: [
          'if [ "$1" = "--version" ] || [ "$1" = "version" ] || [ "$1" = "-v" ]; then',
          '  echo "0.0.0-fake"',
          '  exit 0',
          'fi',
          'if [ "$1" = "login" ] && [ "$2" = "status" ]; then',
          '  if [ -f "$HOME/.codex/auth.json" ]; then',
          '    exit 0',
          '  fi',
          '  exit 1',
          'fi',
          'exit 1',
        ].join('\n'),
      });
      setEnv('PATH', binDir);

      // Keep one admitted daemon generation; each case owns only its OS/env fixture.
      nativeRuntime ??= await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController,
      });
      const initial = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['codex'] });
      expect(initial.clis.codex.available).toBe(true);
      expect(initial.clis.codex.isLoggedIn).toBe(false);
      expect(initial.clis.codex.signIn?.status).toBe('signedOut');
      expect(initial.clis.codex.authStatus).toMatchObject({
        state: 'logged_out',
        reason: 'missing_credentials',
      });

      const authDir = join(homeDir, '.codex');
      mkdirSync(authDir, { recursive: true });
      writeFileSync(
        join(authDir, 'auth.json'),
        JSON.stringify({
          tokens: {
            id_token: 'header.payload.signature',
            access_token: 'header.payload.signature',
          },
        }),
        'utf8',
      );

      const refreshed = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['codex'], bypassCache: true });
      expect(refreshed.clis.codex.available).toBe(true);
      expect(refreshed.clis.codex.isLoggedIn).toBe(true);
      expect(refreshed.clis.codex.signIn?.status).toBe('signedIn');
      expect(refreshed.clis.codex.authStatus).toMatchObject({
        state: 'logged_in',
        method: 'oauth_cli',
        source: 'command',
      });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not run `gemini auth status` when probing login status',
    async () => {
      const binDir = join(workDir, 'bin');
      mkdirSync(binDir, { recursive: true });

      const invocationsPath = join(workDir, 'gemini-invocations.txt');
      const geminiPath = makeExecutableShim({
        dir: binDir,
        name: 'gemini',
        stdout: [
          `echo "$@" >> "${invocationsPath}"`,
          'if [ "$1" = "--version" ] || [ "$1" = "version" ] || [ "$1" = "-v" ]; then',
          '  echo "1.2.3"',
          '  exit 0',
          'fi',
          'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then',
          '  exit 1',
          'fi',
          'exit 0',
        ].join('\n'),
      });

      setEnv('PATH', binDir);

      const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true });
      expect(snapshot.clis.gemini.available).toBe(true);
      expect(snapshot.clis.gemini.resolvedPath).toBe(geminiPath);
      expect(snapshot.clis.gemini.isLoggedIn).toBe(false);

      const invocations = readFileSync(invocationsPath, 'utf8');
      expect(invocations).not.toContain('auth status');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'does not treat Gemini native OAuth files as Happier-managed login status',
    async () => {
      const binDir = join(workDir, 'bin');
      mkdirSync(binDir, { recursive: true });

      const invocationsPath = join(workDir, 'gemini-invocations.txt');
      makeExecutableShim({
        dir: binDir,
        name: 'gemini',
        stdout: [
          `echo "$@" >> "${invocationsPath}"`,
          // Version detection should still work.
          'if [ "$1" = "--version" ] || [ "$1" = "version" ] || [ "$1" = "-v" ]; then',
          '  echo "1.2.3"',
          '  exit 0',
          'fi',
          // The old probe (`gemini auth status`) is intentionally non-zero to catch regressions.
          'if [ "$1" = "auth" ] && [ "$2" = "status" ]; then',
          '  exit 1',
          'fi',
          'exit 0',
        ].join('\n'),
      });

      const geminiDir = join(homeDir, '.gemini');
      mkdirSync(geminiDir, { recursive: true });
      writeFileSync(
        join(geminiDir, 'oauth_creds.json'),
        JSON.stringify({ access_token: 'token', token_type: 'Bearer' }),
        'utf8',
      );

      setEnv('PATH', binDir);

      const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true });
      expect(snapshot.clis.gemini.available).toBe(true);
      expect(snapshot.clis.gemini.isLoggedIn).toBe(false);
      expect(snapshot.clis.gemini.authStatus).toMatchObject({
        state: 'logged_out',
        reason: 'missing_credentials',
      });

      const invocations = readFileSync(invocationsPath, 'utf8');
      expect(invocations).not.toContain('auth status');
    },
  );

  it('reports Claude auth details when ANTHROPIC_API_KEY is set', async () => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    makeExecutableShim({
      dir: binDir,
      name: 'claude',
      stdout: 'echo "2.0.70 (Claude Code)"',
    });

    setEnv('PATH', binDir);
    setEnv('ANTHROPIC_API_KEY', 'sk-ant-test');

    const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['claude'] });
    expect(snapshot.clis.claude.available).toBe(true);
    expect(snapshot.clis.claude.isLoggedIn).toBe(true);
    expect(snapshot.clis.claude.authStatus).toMatchObject({
      state: 'logged_in',
      method: 'api_key_env',
      source: 'env',
    });
  });

  it.skipIf(process.platform === 'win32')(
    'preserves Claude native auth when version probing times out',
    async () => {
      const binDir = join(workDir, 'bin');
      mkdirSync(binDir, { recursive: true });
      // Nonsecret status payload reported for Claude Code 2.1.133:
      // https://github.com/anthropics/claude-code/issues/57285
      // This tests the current contributed parser, not live vendor-version parity.
      const claudePath = makeExecutableShim({
        dir: binDir,
        name: 'claude',
        stdout: [
          'if [ "$1" = "auth" ] && [ "$2" = "status" ] && [ "$3" = "--json" ]; then',
          '  echo \'{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty"}\'',
          '  exit 0',
          'fi',
          `if [ "$1" = "--version" ]; then exec /bin/sleep ${2 * resolveCliSnapshotProbeTimeoutMs(true) / 1000}; fi`,
          'echo "development"',
        ].join('\n'),
      });
      setEnv('PATH', binDir);
      const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['claude'], bypassCache: true });
      expect(snapshot.clis.claude.available).toBe(true);
      expect(snapshot.clis.claude.resolvedPath).toBe(claudePath);
      expect(snapshot.clis.claude.version).toBeUndefined();
      expect(snapshot.clis.claude.isLoggedIn).toBe(true);
      expect(snapshot.clis.claude.authStatus).toMatchObject({ state: 'logged_in', source: 'command' });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'reports OpenCode native auth from an admitted lazy Agent runtime',
    async () => {
      const binDir = join(workDir, 'bin');
      mkdirSync(binDir, { recursive: true });

      makeExecutableShim({
        dir: binDir,
        name: 'opencode',
        stdout: [
          'if [ "$1" = "--version" ] || [ "$1" = "version" ] || [ "$1" = "-v" ]; then',
          '  echo "1.4.1"',
          '  exit 0',
          'fi',
          'if [ "$1" = "auth" ] && [ "$2" = "list" ]; then',
          '  echo "openai alice@example.com default"',
          '  exit 0',
          'fi',
          'exit 1',
        ].join('\n'),
      });

      setEnv('PATH', binDir);

      nativeRuntime ??= await createAdmittedPluginRuntimeFixture({
        controller: pluginReloadController,
      });
      const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['opencode'] });
      expect(snapshot.clis.opencode.available).toBe(true);
      expect(snapshot.clis.opencode.isLoggedIn).toBe(true);
      expect(snapshot.clis.opencode.signIn?.status).toBe('signedIn');
      expect(snapshot.clis.opencode.authStatus).toMatchObject({
        state: 'logged_in',
        method: 'oauth_cli',
        source: 'command',
        accountLabel: 'alice@example.com',
      });
    },
  );

  it.skipIf(process.platform === 'win32')('does not turn an empty OpenCode credential inventory into a launch refusal', async () => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    makeExecutableShim({ dir: binDir, name: 'opencode', stdout: [
      'if [ "$1" = "auth" ] && [ "$2" = "list" ]; then',
      '  echo "0 credentials"',
      '  exit 0',
      'fi',
      'echo "2.5.1"',
    ].join('\n') });
    setEnv('PATH', binDir);
    nativeRuntime ??= await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController });

    const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['opencode'] });
    const data = buildCliCapabilityData({
      request: { id: 'cli.opencode', params: { includeLoginStatus: true } },
      entry: snapshot.clis.opencode,
    });
    expect(data.authStatus).toMatchObject({ state: 'logged_out', reason: 'missing_credentials' });
    const inventory = projectMachineAgentsDetectResponse({
      agents: [{ agentId: 'opencode', title: 'OpenCode' }],
      response: { protocolVersion: 1, results: { 'cli.opencode': { ok: true, data } } },
    });
    expect(inventory.items).toHaveLength(1);
    expect(inventory.items[0]!.signIn).toMatchObject({ status: 'unknown', required: false });
    expect(resolveMachineAgentExecutionStateV1(inventory.items[0]!)).toBe('ready');
  });

  it.skipIf(process.platform === 'win32').each([
    // Kilo's free models answer without a Kilo sign-in; a guest's start there still needs a credential of their own.
    ['kilo', 'ready', 'unknown'],
    // Copilot's sign-in can't be observed for certain either, but it needs one.
    ['copilot', 'unknown', 'unknown'],
  ] as const)('tells an installed %s that works without a sign-in from one whose sign-in is only unobserved', async (agentId, ownerState, guestState) => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    makeExecutableShim({ dir: binDir, name: agentId, stdout: 'echo "7.11.2"' });
    setEnv('PATH', binDir);
    nativeRuntime ??= await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController });

    const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: [agentId] });
    const stateFor = (askedByGuest: boolean) => {
      const data = buildCliCapabilityData({
        request: { id: `cli.${agentId}`, params: { includeLoginStatus: true } },
        entry: snapshot.clis[agentId], askedByGuest,
      });
      return resolveMachineAgentExecutionStateV1(projectMachineAgentsDetectResponse({
        agents: [{ agentId, title: agentId }],
        response: { protocolVersion: 1, results: { [`cli.${agentId}`]: { ok: true, data } } },
      }).items[0]!);
    };
    expect(stateFor(false)).toBe(ownerState);
    expect(stateFor(true)).toBe(guestState);
  });

  it.skipIf(process.platform === 'win32').each([
    // A model provider of the person's own. A guest's start there still needs a credential of their own.
    [false, 'ready', { status: 'unknown', required: false }, 'unknown'],
    [true, 'needsSignIn', { status: 'signedOut' }, 'needsSignIn'],
  ] as const)('takes Codex\'s own answer whether its model provider needs an OpenAI sign-in (%s)', async (requiresOpenaiAuth, ownerState, ownerSignIn, guestState) => {
    // Answers as Codex 0.180.0 does without an auth.json.
    const script = join(workDir, 'codex.cjs');
    writeFileSync(script, `
      if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0); }
      if (process.argv[2] === 'login') { console.error('Not logged in'); process.exit(1); }
      if (process.argv[2] !== 'app-server') process.exit(2);
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === 'account/read' ? { account: null, requiresOpenaiAuth: ${requiresOpenaiAuth} } : { userAgent: 'codex' };
        process.stdout.write(JSON.stringify({ id, result }) + '\\n');
      });
    `);
    setEnv('HAPPIER_CODEX_PATH', makeExecutableShim({ dir: workDir, name: 'codex-own-provider', stdout: `exec '${process.execPath}' '${script}' "$@"` }));
    nativeRuntime ??= await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController });

    const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true, requestedCliNames: ['codex'], bypassCache: true });
    const itemFor = (askedByGuest: boolean) => {
      const data = buildCliCapabilityData({
        request: { id: 'cli.codex', params: { includeLoginStatus: true } }, entry: snapshot.clis.codex, askedByGuest,
      });
      return projectMachineAgentsDetectResponse({
        agents: [{ agentId: 'codex', title: 'Codex' }],
        response: { protocolVersion: 1, results: { 'cli.codex': { ok: true, data } } },
      }).items[0]!;
    };
    expect(itemFor(false).signIn).toMatchObject(ownerSignIn);
    expect(resolveMachineAgentExecutionStateV1(itemFor(false))).toBe(ownerState);
    expect(resolveMachineAgentExecutionStateV1(itemFor(true))).toBe(guestState);
  });

  it('detects Kilo from the canonical `kilo` binary', async () => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const kiloPath = makeExecutableShim({
      dir: binDir,
      name: 'kilo',
      stdout: 'echo "1.0.0"',
    });

    setEnv('PATH', binDir);

    const snapshot = await detectCliSnapshotOnDaemonPath({});
    expect(snapshot.clis.kilo.available).toBe(true);
    expect(snapshot.clis.kilo.resolvedPath).toBe(kiloPath);
  });

  it('reports Pi auth details from OPENAI_API_KEY', async () => {
    const binDir = join(workDir, 'bin');
    mkdirSync(binDir, { recursive: true });
    makeExecutableShim({
      dir: binDir,
      name: 'pi',
      stdout: 'echo "0.1.0"',
    });

    setEnv('PATH', binDir);
    setEnv('OPENAI_API_KEY', 'sk-openai-test');

    const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: true });
    expect(snapshot.clis.pi.available).toBe(true);
    expect(snapshot.clis.pi.isLoggedIn).toBe(true);
    expect(snapshot.clis.pi.authStatus).toMatchObject({
      state: 'logged_in',
      method: 'api_key_env',
      source: 'env',
    });
  });

  it('refuses a retained native auth result after its admitted occurrence is disposed', async () => {
    nativeRuntime ??= await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController });
    const retainedSpec = await readCurrentCatalogHook('codex', async entry => await entry.getCliAuthSpec?.());
    expect(retainedSpec?.detectAuthStatus).toBeTypeOf('function');
    await nativeRuntime.dispose();
    nativeRuntime = undefined;

    // Even a credential that would otherwise answer signed-in must not revive
    // a retired native callback. Disposal is through the real runtime owner.
    const status = await detectNativeAgentCliAuthStatus({ agentId: 'codex',
      resolvedPath: 'unused-for-retired-occurrence', authSpec: retainedSpec,
      processEnv: { ...process.env, CODEX_API_KEY: 'fixture-api-key' },
    });
    expect(status).toMatchObject({ state: 'unknown', reason: 'probe_failed' });
    // The retained declaration can still report the bundled environment credential.
    expect(await detectNativeAgentCliAuthStatus({ agentId: 'codex',
      resolvedPath: 'unused-for-declaration-only-auth',
      processEnv: { CODEX_API_KEY: 'fixture-api-key' },
    })).toMatchObject({ state: 'logged_in', method: 'api_key_env', source: 'env' });
    expect(await detectNativeAgentCliAuthStatus({ agentId: 'missing-fixture-agent', resolvedPath: 'unused-without-authority' })).toBeNull();
  });
});
