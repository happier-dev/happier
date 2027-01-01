import { beforeAll, describe, expect, it } from 'vitest';

import { eagerSourceModules, readSourceModuleInputs, type SourceModuleInputs } from '@/testkit/sourceModuleGraph';

// What the shipped daemon and session host evaluate at start: the static closure of their role
// modules (P03-RUNTIME-SHAPE: 85-93 % of the code each process loads). V8 precise coverage
// (P03-CODE-COVERAGE) runs ~10 % of it; every loaded module keeps its source text, module record
// and loader cache entries for the process lifetime (P03-BOOT-STRUCTURE).
const SESSION_RUNNER_PRELOAD = 'src/agent/runtime/lifecycle/sessionRunnerPreload.ts';
// Dynamic imports awaited by the full auth handler and compiled Session status preparation.
const COMMAND_ENTRY = [
  'src/index.ts', 'src/cli/compileCache.ts', 'src/cli/bootstrap.ts', 'src/configureZodLocale.ts',
  'src/cli/runtime/update/autoUpdateNotice.ts', 'src/cli/dispatch.ts', 'src/configuration.ts',
] as const;
const ROLE_ROOTS = {
  authStatus: [...COMMAND_ENTRY, 'src/cli/commands/auth.ts', 'src/cli/commands/auth/status.ts'],
  sessionStatus: [
    ...COMMAND_ENTRY, 'src/cli/actions/executeCommand.ts', 'src/cli/actions/compileSingleCommand.ts',
    'src/cli/actions/executeCommandRuntime.ts', 'src/cli/commands/session/sessionLeafPresentation.ts',
  ],
  preload: [SESSION_RUNNER_PRELOAD],
  host: ['src/agent/runtime/session/loop/runHostSessionRuntime.ts'],
  daemon: ['src/daemon/startDaemon.ts', 'src/api/apiMachine.ts'],
} as const;
type Role = keyof typeof ROLE_ROOTS;
const START_ROOTS = { ...ROLE_ROOTS, voice: ['src/daemon/roles/voice/entry.ts'], actions: [
  'src/cli/commands/actions.ts', 'src/session/actions/createCliActionExecutorFromCredentials.ts',
] } as const;
type StartRole = keyof typeof START_ROOTS;

// Protocol barrels re-export whole families. A runtime import of one evaluates every module it
// re-exports, including UI-only and generated tables no CLI process runs. Consumers import the
// declaring module's subpath (the Protocol export map publishes every public module).
const PROTOCOL_BARRELS = [
  'packages/protocol/src/index.ts',
  'packages/protocol/src/plugins/ui/index.ts',
] as const;
// Daemon owners the host reached through a shared module and never ran.
const HOST_NEVER_RUN_DAEMON_OWNERS = [
  // The automation claim/run worker; the host only resolves the Account encryption it shares.
  'src/daemon/automation/automationWorker.ts',
  // The daemon's Action operation runtime; the host's Action harness reads one confirmation predicate.
  'src/daemon/actionOperations/createHostActionOperationRuntime.ts',
  // Daemon service status and install planning; only a daemon-service system task reads them.
  'src/daemon/statusSnapshot.ts',
  'src/daemon/service/cli.ts',
] as const;

// Eager modules and source bytes measured on 2026-12-25, with a require() in our own modules counted as lazy.
// Host and daemon each get 1.5% headroom on their measured modules and source bytes.
// The other roles and dynamic entrypoints use the fixed headroom below.
// Growth with a real start-time consumer raises the measured value in the same change and names the
// consumer; anything else belongs behind a dynamic import.
const HEADROOM = { modules: 45, sourceBytes: 0.29 * 1024 * 1024 };
const MEASURED_START: Record<Role, { modules: number; sourceBytes: number }> = {
  authStatus: { modules: 1_350, sourceBytes: 9_547_347 },
  // Session restart recovery and worker-start accounting expanded the status closure.
  sessionStatus: { modules: 2_319, sourceBytes: 19_659_756 },
  // Agent catalog, Plan runner, Session host bridge and interrupted-start recovery grew the preload closure.
  preload: { modules: 2_279, sourceBytes: 18_530_442 },
  // The host wires the first Agent turn's MCP bridge and runtime controls, whose SDK entry includes usage pricing (d5b8c46dbe6).
  host: { modules: 5_543, sourceBytes: 55_097_787 },
  // The daemon restores restart, Workflow and Plan work and registers Machine and Session RPCs before readiness (e60f88763c2).
  daemon: { modules: 8_482, sourceBytes: 87_764_324 },
};
// A splitting build makes every import() target its own entry file and cuts the shared code around
// it: more files to read at each start and more memory for the build. One generated table with an
// import() per public Protocol subpath once made 3,774 of 5,310.
// Features since 1,827 added operation code that loads on its first use; the last one is the joined Work Suggestion decoder.
const MEASURED_LAZY_TARGETS = 1_930;
// The host runs no daemon owner of its own; daemon modules reach it only through shared owners.
const HOST_DAEMON_MODULE_BUDGET = 201;

const normalize = (path: string) => path.replaceAll('\\', '/');
let inputs: SourceModuleInputs;
const eagerGraphs = new Map<StartRole, readonly string[]>();

beforeAll(async () => {
  inputs = await readSourceModuleInputs(Object.values(START_ROOTS).flat());
  for (const [role, roots] of Object.entries(START_ROOTS) as [StartRole, readonly string[]][]) {
    // Every direct import() of the preload is awaited by preloadSessionRunner's Promise.all.
    const preloaded = role === 'preload' ? inputs[SESSION_RUNNER_PRELOAD]!.imports
      .filter((dependency) => dependency.kind === 'dynamic-import' && !dependency.external)
      .map((dependency) => dependency.path) : [];
    eagerGraphs.set(role, [...eagerSourceModules(inputs, [...roots, ...preloaded])]);
  }
}, 240_000);

const roleGraph = (role: StartRole) => eagerGraphs.get(role)!;
const endsWithAny = (path: string, suffixes: readonly string[]) => suffixes.some((suffix) => normalize(path).endsWith(suffix));

describe('daemon, session host, Session runner preload and finite Action start graphs', () => {
  it('have no runtime importer of a Protocol barrel', () => {
    const importerCounts = Object.fromEntries((Object.keys(START_ROOTS) as StartRole[]).map((role) => [role,
      roleGraph(role).filter((path) => (inputs[path]?.imports ?? []).some((dependency) =>
        dependency.kind !== 'dynamic-import' && !dependency.external && endsWithAny(dependency.path, PROTOCOL_BARRELS))).length]));
    expect(importerCounts).toEqual({ authStatus: 0, sessionStatus: 0, preload: 0, host: 0, daemon: 0, voice: 0, actions: 0 });
  });

  it('keep never-run daemon owners out of the session host', () => {
    expect(roleGraph('host').filter((path) => endsWithAny(path, HOST_NEVER_RUN_DAEMON_OWNERS)).map(normalize)).toEqual([]);
  });

  it('keep the Account Home Action executor out of eager Session host startup', () => {
    expect(roleGraph('host').filter((path) => endsWithAny(path, ['src/api/accountServerActionDeps.ts']))).toEqual([]);
  });

  it('keep speech workers, pack installers, and native inference engines out of boot and Voice role registration', () => {
    const inferenceModules = /(?:\/daemon\/inference\/worker\/|\/daemon\/voiceInference\/(?:voiceInferenceWorker\.ts|publicModelPacks\/runtime\.ts)|\/packages\/model-packs\/|\/node_modules\/(?:onnxruntime-node|@huggingface\/transformers|@xenova\/transformers|sharp|sherpa-onnx-node)\/)/;
    const nativeInference = /^(?:onnxruntime-node|@huggingface\/transformers|@xenova\/transformers|sharp|sherpa-onnx-node)(?:\/|$)/;
    const eagerInference = Object.fromEntries((['preload', 'host', 'daemon', 'voice'] as const).map(role => [
      role, roleGraph(role).flatMap(path => [
        ...(inferenceModules.test(`/${normalize(path)}`) ? [normalize(path)] : []),
        ...(inputs[path]?.imports ?? []).filter(dependency => dependency.external
          && dependency.kind !== 'dynamic-import' && nativeInference.test(dependency.path)).map(dependency => dependency.path),
      ]),
    ]));
    expect(eagerInference).toEqual({ preload: [], host: [], daemon: [], voice: [] });
  });

  it('keep the number of import() targets, each an entry file of the bundle, within budget', () => {
    const targets = new Set(Object.values(inputs).flatMap(({ imports }) => imports
      .filter(({ kind, external }) => kind === 'dynamic-import' && !external).map(({ path }) => path)));
    expect(Math.max(0, targets.size - MEASURED_LAZY_TARGETS - HEADROOM.modules), `import() targets ${targets.size}`).toBe(0);
  });

  it('stay within each role start budget', () => {
    const measured = Object.fromEntries((Object.keys(ROLE_ROOTS) as Role[]).map((role) => [role, {
      modules: roleGraph(role).length,
      sourceBytes: roleGraph(role).reduce((sum, path) => sum + (inputs[path]?.bytes ?? 0), 0),
    }]));
    const over = Object.fromEntries((Object.keys(ROLE_ROOTS) as Role[]).map((role) => {
      const start = MEASURED_START[role];
      const headroom = role === 'host' || role === 'daemon' ? {
        modules: Math.floor(start.modules * 0.015),
        sourceBytes: Math.floor(start.sourceBytes * 0.015),
      } : HEADROOM;
      return [role, {
        modules: Math.max(0, measured[role]!.modules - start.modules - headroom.modules),
        sourceBytes: Math.max(0, measured[role]!.sourceBytes - start.sourceBytes - headroom.sourceBytes),
      }];
    }));
    expect(over, `measured ${JSON.stringify(measured)}`).toEqual({
      authStatus: { modules: 0, sourceBytes: 0 },
      sessionStatus: { modules: 0, sourceBytes: 0 },
      preload: { modules: 0, sourceBytes: 0 },
      host: { modules: 0, sourceBytes: 0 },
      daemon: { modules: 0, sourceBytes: 0 },
    });
    const hostDaemonModules = roleGraph('host').filter((path) => normalize(path).startsWith('src/daemon/')).length;
    expect(Math.max(0, hostDaemonModules - HOST_DAEMON_MODULE_BUDGET), `host src/daemon modules ${hostDaemonModules}`).toBe(0);
  });
});
