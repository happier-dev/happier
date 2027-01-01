import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectPath } from '@/projectPath';

const execFileAsync = promisify(execFile);
const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, '../..');

async function probeColdCliCommand(cliArgs: readonly string[]) {
  const entry = resolve(cliRoot, 'src/index.ts');
  const home = mkdtempSync(join(tmpdir(), 'happier-w85-cli-flame-'));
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
      let intlCollatorCalls = 0;
      const OrigDTF = Intl.DateTimeFormat;
      Intl.DateTimeFormat = new Proxy(OrigDTF, {
        construct(t, a, nt) { intlDateTimeCalls++; return Reflect.construct(t, a, nt); },
        apply(t, th, a) { intlDateTimeCalls++; return Reflect.apply(t, th, a); },
      });
      const OrigCol = Intl.Collator;
      Intl.Collator = new Proxy(OrigCol, {
        construct(t, a, nt) { intlCollatorCalls++; return Reflect.construct(t, a, nt); },
        apply(t, th, a) { intlCollatorCalls++; return Reflect.apply(t, th, a); },
      });
      process.on('exit', () => {
        const list = [...files];
        writeSync(2, '\\nW85_CLI_PROBE=' + JSON.stringify({
          total: list.length,
          ajv: list.filter((u) => u.includes('/ajv')).length,
          loadedDoctor: list.some((u) => u.endsWith('/ui/doctor.ts') || u.endsWith('/ui/doctor.js')),
          loadedDoctorSnapshot: list.some((u) => u.includes('doctorSnapshot')),
          loadedDispatch: list.some((u) => u.endsWith('/cli/dispatch.ts') || u.endsWith('/cli/dispatch.js')),
          loadedConfigureZodLocale: list.some((u) => u.includes('configureZodLocale')),
          loadedEvaluateOwner: list.some((u) => u.includes('evaluateCurrentDaemonOwner')),
          loadedDaemonDoctor: list.some((u) => u.endsWith('/daemon/doctor.ts') || u.endsWith('/daemon/doctor.js')),
          loadedProcessCensus: list.some((u) => u.includes('processes/census')),
          intlDateTimeCalls,
          intlCollatorCalls,
        }) + '\\n');
      });
      process.argv = [process.execPath, ${JSON.stringify(entry)}, ...${JSON.stringify(cliArgs)}];
      await import(${JSON.stringify(pathToFileURL(entry).href)});
    `;
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('HAPPIER_') && k !== 'NODE_OPTIONS' && k !== 'DEBUG'),
    );
    const { stdout, stderr } = await execFileAsync(process.execPath, [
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
      },
    });
    const line = stderr.split('\n').find((l) => l.startsWith('W85_CLI_PROBE='));
    expect(line, stderr).toBeDefined();
    return {
      stdout,
      stderr,
      probe: JSON.parse(line!.slice('W85_CLI_PROBE='.length)) as Readonly<{
        total: number;
        ajv: number;
        loadedDoctor: boolean;
        loadedDoctorSnapshot: boolean;
        loadedDispatch: boolean;
        loadedConfigureZodLocale: boolean;
        loadedEvaluateOwner: boolean;
        loadedDaemonDoctor: boolean;
        loadedProcessCensus: boolean;
        intlDateTimeCalls: number;
        intlCollatorCalls: number;
      }>,
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe('W85 CLI cold-start flame cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('Flame #2: ui/logger.ts does not construct Intl.DateTimeFormat at module import time', async () => {
    let constructed = 0;
    const OrigDTF = Intl.DateTimeFormat;
    const spyDTF = new Proxy(OrigDTF, {
      construct(t, a, nt) {
        constructed += 1;
        return Reflect.construct(t, a, nt);
      },
    });
    vi.stubGlobal('Intl', Object.create(Intl, { DateTimeFormat: { value: spyDTF } }));
    vi.resetModules();
    await import('@/ui/logger');
    expect(constructed).toBe(0);
  });

  it('Flame #3: pluginCommandMetadata sorts deterministically with zero localeCompare calls', async () => {
    const localeCompareSpy = vi.spyOn(String.prototype, 'localeCompare');
    const { resolvePluginCommandMetadata } = await import('./pluginCommandMetadata');
    const declA = { id: 'z-cmd', title: 'Z', surfaces: ['cli'] as const, cli: { path: ['zeta', 'run'] } };
    const declB = { id: 'a-cmd', title: 'A', surfaces: ['cli'] as const, cli: { path: ['alpha', 'list'], aliases: [['alpha', 'ls']] } };
    const declC = { id: 'b-cmd', title: 'B', surfaces: ['cli'] as const, cli: { path: ['alpha', 'add'] } };
    const projection = resolvePluginCommandMetadata({
      registry: {
        actions: [
          { pluginId: 'acme.z', definition: declA, admittedTarget: { declaration: declA } },
          { pluginId: 'acme.b', definition: declB, admittedTarget: { declaration: declB } },
          { pluginId: 'acme.a', definition: declC, admittedTarget: { declaration: declC } },
        ],
      },
      reservedRoots: new Set(),
      resolveAvailability: () => ({ outcome: 'visible', code: 'plugin_contribution_available' }),
    });
    expect(localeCompareSpy).toHaveBeenCalledTimes(0);
    expect(projection.commands.map((c) => c.path.join(' '))).toEqual([
      'alpha add',
      'alpha list',
      'alpha ls',
      'zeta run',
    ]);
  });

  it('Flame #5 & #6: plain daemon status uses lean fast path without ui/doctor, dispatch, configureZodLocale, AJV, or Intl', async () => {
    const { stdout, probe } = await probeColdCliCommand(['daemon', 'status']);
    expect(stdout).toContain('Happier daemon');
    expect(stdout).toContain('Daemon is not running');
    expect(stdout).toContain('Doctor diagnosis complete!');
    expect(probe.loadedDoctor).toBe(false);
    expect(probe.loadedDoctorSnapshot).toBe(false);
    expect(probe.loadedDispatch).toBe(false);
    expect(probe.loadedConfigureZodLocale).toBe(false);
    expect(probe.ajv).toBe(0);
    expect(probe.intlDateTimeCalls).toBe(0);
    expect(probe.intlCollatorCalls).toBe(0);
  }, 120_000);

  it('Flame #5: daemon status --json skips dispatch and configureZodLocale', async () => {
    const { stdout, probe } = await probeColdCliCommand(['daemon', 'status', '--json']);
    expect(JSON.parse(stdout)).toMatchObject({ daemon: { running: false, healthy: false } });
    expect(probe.loadedDispatch).toBe(false);
    expect(probe.loadedConfigureZodLocale).toBe(false);
    expect(probe.ajv).toBe(0);
    expect(probe.intlDateTimeCalls).toBe(0);
  }, 120_000);

  it('Flame #5 & #7: daemon stop when no daemon exists skips evaluateCurrentDaemonOwner, processCensus, dispatch, and AJV', async () => {
    const { stdout, probe } = await probeColdCliCommand(['daemon', 'stop']);
    expect(stdout).toContain('No daemon was running');
    expect(probe.loadedEvaluateOwner).toBe(false);
    expect(probe.loadedDaemonDoctor).toBe(false);
    expect(probe.loadedProcessCensus).toBe(false);
    expect(probe.loadedDispatch).toBe(false);
    expect(probe.loadedConfigureZodLocale).toBe(false);
    expect(probe.ajv).toBe(0);
    expect(probe.intlDateTimeCalls).toBe(0);
    expect(probe.intlCollatorCalls).toBe(0);
  }, 120_000);
});
