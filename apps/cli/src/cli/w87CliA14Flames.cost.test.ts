import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as cliDistBuildManifest from '@happier-dev/cli-common/cliDistBuildManifest';

import { projectPath } from '@/projectPath';

const execFileAsync = promisify(execFile);
const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, '../..');

type CliProbe = Readonly<{
  total: number;
  zod: number;
  ajv: number;
  loadedDispatch: boolean;
  loadedBootstrap: boolean;
  loadedConfigureZodLocale: boolean;
  loadedConfiguration: boolean;
  loadedPersistence: boolean;
  loadedEvaluateOwner: boolean;
  loadedDaemonDoctor: boolean;
  loadedStatusSnapshot: boolean;
  loadedDaemonServiceCli: boolean;
  loadedAuthReadiness: boolean;
  loadedDoctorRedaction: boolean;
  loadedPluginsManagement: boolean;
  loadedBundleDaemonRuntime: boolean;
  loadedRuntimeStagingSource: boolean;
  loadedPluginToolchain: boolean;
  loadedSessionHost: boolean;
  loadedBackendSessionRunner: boolean;
  intlDateTimeCalls: number;
}>;

async function probeSourceCli(
  cliArgs: readonly string[],
  opts: Readonly<{ homeDir?: string; extraEnv?: Record<string, string> }> = {},
): Promise<{ status: number; stdout: string; stderr: string; probe: CliProbe }> {
  const entry = resolve(cliRoot, 'src/index.ts');
  const ownedHome = !opts.homeDir;
  const home = opts.homeDir ?? mkdtempSync(join(tmpdir(), 'happier-w87-probe-'));
  try {
    const script = `
      import { writeSync } from 'node:fs';
      import { registerHooks } from 'node:module';
      import Module from 'node:module';
      const files = new Set();
      registerHooks({
        resolve(spec, ctx, next) {
          const r = next(spec, ctx);
          if (r?.url?.startsWith('file://')) files.add(r.url);
          return r;
        },
      });
      const origLoad = Module._load;
      Module._load = function(request, parent, isMain) {
        try {
          const resolved = Module._resolveFilename(request, parent, isMain);
          if (resolved && resolved.startsWith('/')) files.add('file://' + resolved);
        } catch {}
        return origLoad.apply(this, arguments);
      };
      let intlDateTimeCalls = 0;
      const OrigDTF = Intl.DateTimeFormat;
      Intl.DateTimeFormat = new Proxy(OrigDTF, {
        construct(t, a, nt) { intlDateTimeCalls++; return Reflect.construct(t, a, nt); },
        apply(t, th, a) { intlDateTimeCalls++; return Reflect.apply(t, th, a); },
      });
      process.on('exit', () => {
        const list = [...files];
        const has = (frag) => list.some((u) => u.includes(frag));
        writeSync(2, '\\nW87_CLI_PROBE=' + JSON.stringify({
          total: list.length,
          zod: list.filter((u) => u.includes('/zod')).length,
          ajv: list.filter((u) => u.includes('/ajv')).length,
          loadedDispatch: has('/cli/dispatch.'),
          loadedBootstrap: has('/cli/bootstrap.'),
          loadedConfigureZodLocale: has('configureZodLocale'),
          loadedConfiguration: has('/src/configuration.ts') || has('/src/configuration.js'),
          loadedPersistence: has('/src/persistence.ts') || has('/src/persistence.js'),
          loadedEvaluateOwner: has('evaluateCurrentDaemonOwner'),
          loadedDaemonDoctor: has('/daemon/doctor.'),
          loadedStatusSnapshot: has('/daemon/statusSnapshot.'),
          loadedDaemonServiceCli: has('/daemon/service/cli.'),
          loadedAuthReadiness: has('resolveActiveServerAuthReadiness'),
          loadedDoctorRedaction: has('/ui/doctorRedaction.'),
          loadedPluginsManagement: has('pluginsManagementCommands'),
          loadedBundleDaemonRuntime: has('bundleDaemonRuntime'),
          loadedRuntimeStagingSource: has('runtimeStagingSource'),
          loadedPluginToolchain: has('/plugins/authoring/toolchain.'),
          loadedSessionHost: has('/commands/sessionHost.'),
          loadedBackendSessionRunner: has('runBackendSessionCliCommand'),
          intlDateTimeCalls,
        }) + '\\n');
      });
      process.argv = [process.execPath, ${JSON.stringify(entry)}, ...${JSON.stringify(cliArgs)}];
      await import(${JSON.stringify(pathToFileURL(entry).href)});
    `;
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('HAPPIER_') && k !== 'NODE_OPTIONS' && k !== 'DEBUG'),
    );
    let status = 0;
    let stdout = '';
    let stderr = '';
    try {
      const out = await execFileAsync(process.execPath, [
        '--conditions=happier-source',
        '--import', resolve(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'),
        '--input-type=module', '-e', script,
      ], {
        cwd: repoRoot,
        env: {
          ...cleanEnv,
          HAPPIER_HOME_DIR: home,
          HAPPIER_CLI_RUNTIME_DISABLE: '1',
          HAPPIER_CLI_UPDATE_CHECK: '0',
          TSX_TSCONFIG_PATH: resolve(cliRoot, 'tsconfig.json'),
          ...(opts.extraEnv ?? {}),
        },
        maxBuffer: 32 * 1024 * 1024,
      });
      stdout = out.stdout;
      stderr = out.stderr;
    } catch (err: unknown) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      status = typeof e.code === 'number' ? e.code : 1;
      stdout = String(e.stdout ?? '');
      stderr = String(e.stderr ?? '');
    }
    const line = stderr.split('\n').find((l) => l.startsWith('W87_CLI_PROBE='));
    expect(line, stderr).toBeDefined();
    return {
      status,
      stdout,
      stderr: stderr.replace(/\n?W87_CLI_PROBE=\{.*\}\n?/, ''),
      probe: JSON.parse(line!.slice('W87_CLI_PROBE='.length)) as CliProbe,
    };
  } finally {
    if (ownedHome) rmSync(home, { recursive: true, force: true });
  }
}

async function startStubDaemon(homeDir: string): Promise<{ pid: number; port: number; stop: () => void }> {
  const serverDir = join(homeDir, 'servers', 'cloud');
  mkdirSync(serverDir, { recursive: true });
  const token = 'w87-cost-test-daemon-token';
  const statePath = join(serverDir, 'daemon.state.json');
  const lockPath = join(serverDir, 'daemon.state.json.lock');
  const childScript = `
    import http from 'node:http';
    import fs from 'node:fs';
    const [token, statePath, lockPath] = process.argv.slice(1);
    const server = http.createServer((req, res) => {
      if (req.headers['x-happier-daemon-token'] !== token) { res.writeHead(401); res.end('{}'); return; }
      if (req.url === '/ping') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"status":"ok"}'); return; }
      if (req.url === '/stop') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"status":"stopping"}');
        setTimeout(() => {
          try { fs.rmSync(statePath, { force: true }); } catch {}
          try { fs.rmSync(lockPath, { force: true }); } catch {}
          server.close(() => process.exit(0));
        }, 5);
        return;
      }
      res.writeHead(404); res.end('{}');
    });
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      fs.writeFileSync(statePath, JSON.stringify({
        pid: process.pid, httpPort: port, startedAt: 1765432100000,
        startedWithCliVersion: '0.3.0', startedWithPublicReleaseChannel: 'stable',
        controlToken: token, startupSource: 'manual', machineControlReady: true,
      }, null, 2));
      fs.writeFileSync(lockPath, String(process.pid));
      process.stdout.write('READY ' + port + '\\n');
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', childScript, token, statePath, lockPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const port = await new Promise<number>((resolveReady, rejectReady) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      const m = /READY (\d+)/.exec(buf);
      if (m) resolveReady(Number(m[1]));
    });
    child.on('exit', (code) => rejectReady(new Error(`stub exited early ${code}`)));
  });
  return {
    pid: child.pid!,
    port,
    stop: () => { try { process.kill(child.pid!, 'SIGKILL'); } catch {} },
  };
}

describe('W87 A14 CLI Top-7 non-protocol flame cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('NP-1: verifies valid dist SHA-256 without AST closure walk, detects tampering, and doctor skips verification', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-w87-np1-'));
    try {
      const distDir = join(root, 'dist');
      mkdirSync(distDir, { recursive: true });
      const entry = join(distDir, 'index.mjs');
      const chunk = join(distDir, 'chunk.mjs');
      writeFileSync(entry, 'import "./chunk.mjs";\nexport const ok = 1;\n', 'utf8');
      writeFileSync(chunk, 'export const chunk = 2;\n', 'utf8');
      cliDistBuildManifest.writeCliDistBuildManifest(entry, {
        outputDir: distDir,
        builtAt: '2026-12-11T00:00:00.000Z',
      });

      const readManifestSpy = vi.spyOn(cliDistBuildManifest, 'readCliDistBuildManifest');
      const { resolveRunningCliRuntimeIdentity } = await import('@/packagedRuntime/resolveRunningCliRuntimeIdentity');
      const { buildDoctorRuntimeDiagnostics } = await import('@/ui/doctorRuntimeDiagnostics');

      const verified = resolveRunningCliRuntimeIdentity(pathToFileURL(chunk).href);
      expect(verified).toEqual({
        entrypoint: entry,
        tree: 'dist',
        builtAt: '2026-12-11T00:00:00.000Z',
        manifestVerified: true,
      });
      // Fast SHA-256 verification must NOT fall through to the slow AST closure walk on a valid dist!
      expect(readManifestSpy).toHaveBeenCalledTimes(0);

      // Doctor only needs `.entrypoint` and must skip manifest verification entirely.
      const doctorDiag = buildDoctorRuntimeDiagnostics({ projectRoot: root, moduleUrl: pathToFileURL(chunk).href });
      expect(doctorDiag.cliEntrypointPath).toBe(entry);
      expect(readManifestSpy).toHaveBeenCalledTimes(0);

      // Tampering with a single byte must still fail verification (manifestVerified: false, builtAt: null).
      writeFileSync(chunk, 'export const chunk = 999;\n', 'utf8');
      const tampered = resolveRunningCliRuntimeIdentity(pathToFileURL(chunk).href);
      expect(tampered).toEqual({
        entrypoint: entry,
        tree: 'dist',
        builtAt: null,
        manifestVerified: false,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('NP-2: running-daemon stop and status stay on lean controlClientCore', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-w87-np2-'));
    const stub = await startStubDaemon(home);
    try {
      const statusRes = await probeSourceCli(['daemon', 'status'], { homeDir: home });
      expect(statusRes.status).toBe(0);
      expect(statusRes.stdout).toContain('Daemon is running');
      expect(statusRes.stdout).toContain(`PID: ${stub.pid}`);
      expect(statusRes.stdout).toContain(`HTTP Port: ${stub.port}`);
      expect(statusRes.stdout).toContain('Machine RPCs:');
      expect(statusRes.stdout).toContain('"controlToken": "<redacted>"');
      expect(statusRes.probe.ajv).toBe(0);
      expect(statusRes.probe.zod).toBe(0);
      expect(statusRes.probe.loadedPersistence).toBe(false);
      expect(statusRes.probe.loadedConfiguration).toBe(false);
      expect(statusRes.probe.loadedAuthReadiness).toBe(false);
      expect(statusRes.probe.loadedDoctorRedaction).toBe(false);

      const stopRes = await probeSourceCli(['daemon', 'stop'], { homeDir: home });
      expect(stopRes.status).toBe(0);
      expect(stopRes.stdout).toContain('Stopped daemon');
      expect(stopRes.probe.ajv).toBe(0);
      // Stop first reads whose daemon it ends through the lock owner, which checks the record (2de15517246).
      expect(stopRes.probe.loadedEvaluateOwner).toBe(false);
      expect(stopRes.probe.loadedDaemonDoctor).toBe(false);
      expect(stopRes.probe.loadedPersistence).toBe(false);
      expect(stopRes.probe.loadedConfiguration).toBe(false);
    } finally {
      stub.stop();
      rmSync(home, { recursive: true, force: true });
    }
  }, 120_000);

  it('NP-3: cold and running daemon status --json stay lean with 0 Zod, 0 AJV, and exact JSON schema', async () => {
    const coldRes = await probeSourceCli(['daemon', 'status', '--json']);
    expect(coldRes.status).toBe(0);
    expect(JSON.parse(coldRes.stdout)).toMatchObject({
      server: { activeServerId: 'cloud' },
      daemon: { running: false, healthy: false, pid: null, httpPort: null },
      service: { installed: false, autostart: null, running: false },
      auth: { authenticated: false, credentialState: 'missing', needsAuth: true },
    });
    expect(coldRes.probe.zod).toBe(0);
    expect(coldRes.probe.ajv).toBe(0);
    expect(coldRes.probe.loadedStatusSnapshot).toBe(false);
    expect(coldRes.probe.loadedDaemonServiceCli).toBe(false);
    expect(coldRes.probe.loadedPersistence).toBe(false);
    expect(coldRes.probe.loadedConfiguration).toBe(false);
    expect(coldRes.probe.loadedAuthReadiness).toBe(false);
  }, 120_000);

  it('NP-4: installed bin/happier runtime importer skips full AST closure walk on manifest-backed snapshots', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-w87-np4-'));
    try {
      const distDir = join(root, 'dist');
      mkdirSync(distDir, { recursive: true });
      const chunk = join(distDir, 'chunk-a.mjs');
      writeFileSync(chunk, 'export const chunkVal = 42;\n', 'utf8');
      const entry = join(distDir, 'index.mjs');
      writeFileSync(entry, 'import { chunkVal } from "./chunk-a.mjs"; export const ready = chunkVal === 42;\n', 'utf8');
      cliDistBuildManifest.writeCliDistBuildManifest(entry, {
        outputDir: distDir,
        builtAt: '2026-12-11T00:00:00.000Z',
      });
      const importerUrl = pathToFileURL(resolve(cliRoot, 'bin', '_importRuntimeEntrypoint.mjs')).href;
      const launcher = await import(importerUrl) as {
        importPreparedRuntimeEntrypoint: (
          packageRoot: string,
          entrypoint: string,
          options: { importModule: (spec: string) => Promise<unknown> },
        ) => Promise<unknown>;
      };
      const imported: string[] = [];
      const readManifestSpy = vi.spyOn(cliDistBuildManifest, 'readCliDistBuildManifest');
      const mod = await launcher.importPreparedRuntimeEntrypoint(root, 'index.mjs', {
        importModule: async (spec: string) => {
          imported.push(spec);
          return { ready: true };
        },
      });
      expect(mod).toEqual({ ready: true });
      expect(imported).toHaveLength(1);
      expect(readManifestSpy).toHaveBeenCalledTimes(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('NP-5: cold unauthenticated auth status (text & --json) skips Zod, persistence, configuration, and dispatch', async () => {
    const textRes = await probeSourceCli(['auth', 'status']);
    expect(textRes.status).toBe(0);
    expect(textRes.stdout).toContain('Authentication');
    expect(textRes.stdout).toContain('Not authenticated');
    expect(textRes.stdout).toContain('happier auth login');
    expect(textRes.probe.zod).toBe(0);
    expect(textRes.probe.ajv).toBe(0);
    expect(textRes.probe.loadedDispatch).toBe(false);
    expect(textRes.probe.loadedConfigureZodLocale).toBe(false);
    expect(textRes.probe.loadedAuthReadiness).toBe(false);
    expect(textRes.probe.loadedPersistence).toBe(false);
    expect(textRes.probe.loadedConfiguration).toBe(false);

    const jsonRes = await probeSourceCli(['auth', 'status', '--json']);
    expect(jsonRes.status).toBe(1);
    expect(JSON.parse(jsonRes.stdout)).toEqual({
      v: 1,
      ok: false,
      kind: 'auth_status',
      error: { code: 'not_authenticated', credentialState: 'missing' },
    });
    expect(jsonRes.probe.zod).toBe(0);
    expect(jsonRes.probe.ajv).toBe(0);
    expect(jsonRes.probe.loadedDispatch).toBe(false);
    expect(jsonRes.probe.loadedAuthReadiness).toBe(false);
  }, 120_000);

  it('NP-6: plugins pack fast-dispatches directly to pack leaf without dispatch, pluginsManagementCommands, or code-authoring toolchain', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'happier-w87-np6-fix-'));
    const outDir = mkdtempSync(join(tmpdir(), 'happier-w87-np6-out-'));
    try {
      mkdirSync(join(fixture, '.happier-plugin'), { recursive: true });
      writeFileSync(join(fixture, 'package.json'), JSON.stringify({
        name: '@acme/w87-pack-cost',
        version: '1.0.0',
        keywords: ['happier-plugin'],
        happier: { manifest: '.happier-plugin/plugin.json' },
        files: ['.happier-plugin/plugin.json'],
      }, null, 2));
      writeFileSync(join(fixture, '.happier-plugin/plugin.json'), JSON.stringify({
        schemaVersion: 2,
        id: 'acme.w87-pack-cost',
        displayName: 'W87 Pack Cost',
        version: '1.0.0',
        contributes: {},
      }, null, 2));
      const outTgz = join(outDir, 'out.tgz');
      const res = await probeSourceCli(['plugins', 'pack', fixture, '--out', outTgz, '--json']);
      expect(res.status, res.stdout + res.stderr).toBe(0);
      expect(JSON.parse(res.stdout)).toMatchObject({
        v: 1,
        ok: true,
        kind: 'plugins_pack',
        data: { plugin: { pluginId: 'acme.w87-pack-cost' } },
      });
      expect(res.probe.loadedDispatch).toBe(false);
      expect(res.probe.loadedConfigureZodLocale).toBe(false);
      expect(res.probe.loadedPluginsManagement).toBe(false);
      expect(res.probe.loadedBundleDaemonRuntime).toBe(false);
      expect(res.probe.loadedRuntimeStagingSource).toBe(false);
      expect(res.probe.loadedPluginToolchain).toBe(false);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('NP-7: session-host --help, logger timestamp, and missing-claude --help stay lean with 0 Zod, 0 AJV, and 0 Intl.DateTimeFormat', async () => {
    const shRes = await probeSourceCli(['session-host', '--help']);
    expect(shRes.status).toBe(1);
    expect(shRes.stdout).toBe('');
    expect(shRes.stderr).toContain('session-host takes no arguments');
    expect(shRes.probe.zod).toBe(0);
    expect(shRes.probe.ajv).toBe(0);
    expect(shRes.probe.loadedDispatch).toBe(false);
    expect(shRes.probe.loadedSessionHost).toBe(false);
    expect(shRes.probe.intlDateTimeCalls).toBe(0);

    // Logger timestamp formatting must not construct Intl.DateTimeFormat even when called!
    let dtfCalls = 0;
    const OrigDTF = Intl.DateTimeFormat;
    vi.stubGlobal('Intl', {
      ...Intl,
      DateTimeFormat: new Proxy(OrigDTF, {
        construct(t, a, nt) { dtfCalls += 1; return Reflect.construct(t, a, nt); },
      }),
    });
    const { logger } = await import('@/ui/logger');
    const ts = logger.localTimezoneTimestamp();
    expect(ts).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
    expect(dtfCalls).toBe(0);

    const emptyHome = mkdtempSync(join(tmpdir(), 'happier-w87-np7-empty-'));
    try {
      for (const args of [['claude', '--help'], ['plugin', '--help']] as const) {
        const res = await probeSourceCli(args, {
          homeDir: emptyHome,
          extraEnv: { HOME: emptyHome, PATH: '/nonexistent' },
        });
        expect(res.status).toBe(1);
        expect(res.stdout).toContain('Happier session options:');
        expect(res.stdout).toContain('Provider CLI Options:');
        expect(res.stderr).toContain('Claude is not installed on this computer');
        // Naming the program a person chose for a missing Agent reads the Agent catalog (e1fdd65461f).
        expect(res.probe.loadedBootstrap).toBe(false);
        expect(res.probe.loadedDispatch).toBe(false);
        expect(res.probe.loadedBackendSessionRunner).toBe(false);
      }
    } finally {
      rmSync(emptyHome, { recursive: true, force: true });
    }
  }, 120_000);
});
