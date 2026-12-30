import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';
import type { ModalShowConfig } from '../../../../ui/sources/modal/types';
import { t } from '../../../../ui/sources/text';

import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

// Load the real App presenter in the engine worker without its native platform SDKs.
vi.mock('expo-updates', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('react-native-typography', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());

installVitestRnShim();
const { presentMachineAgentStartRefusal } = await import('../../../../ui/sources/components/machines/agents/presentMachineAgentStartRefusal');
const { Modal } = await import('../../../../ui/sources/modal/ModalManager');
const { resolveResumeFailurePresentation } = await import('../../../../ui/sources/sync/domains/session/resume/resolveResumeFailurePresentation');

async function writeAuthenticatedCodexCliFixture(dir: string): Promise<string> {
  // Substitute the native executable boundary, not auth interpretation. Only
  // Codex's declared noninteractive login-status command succeeds.
  return await writeExecutableShim({
    dir,
    fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
    contents: process.platform === 'win32'
      ? '@echo off\r\nif not "%~1"=="login" exit /b 2\r\nif not "%~2"=="status" exit /b 2\r\nif not "%~3"=="" exit /b 2\r\necho Logged in\r\nexit /b 0\r\n'
      : '#!/bin/sh\nif [ "$#" -eq 2 ] && [ "$1" = "login" ] && [ "$2" = "status" ]; then\n  echo "Logged in"\n  exit 0\nfi\nexit 2\n',
  });
}

async function writeLocalExtensionPackageFixture(params: Readonly<{
  pluginRoot: string;
  daemonModuleContents: string;
  manifest: Record<string, unknown>;
}>): Promise<void> {
  const manifestDir = join(params.pluginRoot, '.happier-plugin');
  await mkdir(manifestDir, { recursive: true });
  await writeFile(join(params.pluginRoot, 'daemon.mjs'), params.daemonModuleContents, 'utf8');
  await writeFile(join(manifestDir, 'plugin.json'), JSON.stringify(params.manifest, null, 2), 'utf8');
}

async function seedEnabledLocalExtensionPackageState(params: Readonly<{
  happyHomeDir: string;
  pluginRoot: string;
  pluginId: string;
}>): Promise<void> {
  await seedEnabledLocalExtensionPackageStates({
    happyHomeDir: params.happyHomeDir,
    plugins: [params],
  });
}

async function seedEnabledLocalExtensionPackageStates(params: Readonly<{
  happyHomeDir: string;
  plugins: readonly Readonly<{
    pluginRoot: string;
    pluginId: string;
  }>[];
}>): Promise<void> {
  for (const plugin of params.plugins) {
    await seedCurrentLocalPathPluginFixture({
      happyHomeDir: params.happyHomeDir,
      pluginRoot: plugin.pluginRoot,
      pluginId: plugin.pluginId,
      manifestVersion: '1.0.0',
    });
  }
}

type AppliedPluginRuntime = Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

async function acquireAppliedPluginRuntime(happyHomeDir: string): Promise<AppliedPluginRuntime> {
  return await createAdmittedPluginRuntimeFixture({ happyHomeDir });
}

async function releaseAppliedPluginRuntime(runtime: AppliedPluginRuntime | null): Promise<void> {
  if (!runtime) return;
  await runtime.dispose();
}

async function writeSpawnHookPluginFixture(params: Readonly<{
  pluginRoot: string;
  pluginId: string;
  markerPath: string;
  denySpawn?: boolean;
  agentId?: string;
  registerDecisionHandler?: boolean;
  resolveInstallableInDecision?: string;
}>): Promise<void> {
  if (params.agentId) {
    await writeFile(
      join(params.pluginRoot, 'agentRuntime.mjs'),
      [
        'export function createSpawnHookAgentRuntime() {',
        '  return {',
        '    sessions: {',
        '      async open(request) {',
        '        return {',
        '          async send() { return { status: "admitted" }; },',
        '          watch() { return { dispose() {} }; },',
        '          async dispose() {},',
        '          sessionId: request.sessionId,',
        '        };',
        '      },',
        '    },',
        '  };',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  await writeLocalExtensionPackageFixture({
    pluginRoot: params.pluginRoot,
    daemonModuleContents: [
      'import { appendFile } from "node:fs/promises";',
      ...(params.agentId
        ? ['import { createSpawnHookAgentRuntime } from "./agentRuntime.mjs";']
        : []),
      '',
      'export async function validateSpawn(event = {}, context = {}) {',
      `  await appendFile(${JSON.stringify(params.markerPath)}, JSON.stringify({ type: "decision", event, hasToolContext: typeof context?.tools?.resolveManagedInstallable === "function", hasRunToolContext: typeof context?.tools?.runSystemTool === "function" }) + "\\n", "utf8");`,
      ...(params.resolveInstallableInDecision
        ? [
          `  const installable = await context.tools.resolveManagedInstallable({ installableId: ${JSON.stringify(params.resolveInstallableInDecision)}, reason: "spawn hook fixture" });`,
          `  await appendFile(${JSON.stringify(params.markerPath)}, JSON.stringify({ type: "installable", ok: installable?.ok ?? null, reasonCode: installable?.reasonCode ?? null }) + "\\n", "utf8");`,
        ]
        : []),
      ...(params.denySpawn
        ? ['  return { decision: "deny", reasonCode: "fixture_denied", errorMessage: "fixture spawn denied" };']
        : ['  return { decision: "allow" };']),
      '}',
      '',
      'export async function augmentSpawnEnv(event = {}, context = {}) {',
      `  await appendFile(${JSON.stringify(params.markerPath)}, JSON.stringify({ type: "augment", event, hasToolContext: typeof context?.tools?.resolveManagedInstallable === "function", hasRunToolContext: typeof context?.tools?.runSystemTool === "function" }) + "\\n", "utf8");`,
      '  return { HAPPIER_PLUGIN_SPAWN_ENV: "plugin-hook" };',
      '}',
      '',
      'export function activate(api) {',
      ...(params.agentId
        ? [
          `  api.agents.register(${JSON.stringify(params.agentId)}, createSpawnHookAgentRuntime, {`,
          '    sessionRunnerFactory: {',
          '      module: "./agentRuntime.mjs",',
          '      export: "createSpawnHookAgentRuntime",',
          '      runtimeApiVersion: 1,',
          '    },',
          '  });',
        ]
        : []),
      ...(params.registerDecisionHandler === false
        ? []
        : ['  api.hooks.register("resolve-prerequisites", validateSpawn);']),
      '  api.hooks.register("augment-spawn-env", augmentSpawnEnv);',
      '}',
      '',
    ].join('\n'),
    manifest: createPluginManifestV2Fixture({
      schemaVersion: 2,
      id: params.pluginId,
      version: '1.0.0',
      displayName: 'Spawn Hook Fixture',
      description: 'Exercises daemon spawn hook dispatch through resolveSpawnChildEnvironment',
      engines: {
        happier: '^0.3.0',
      },
      runtime: {
        apiVersion: 1,
      },
      entrypoints: {
        daemon: './daemon.mjs',
      },
      hostAccess: { required: [], optional: [] },
      contributes: {
        ...(params.agentId
          ? {
            agents: [
              {
                id: params.agentId,
                title: 'Spawn Hook Owner Fixture',
                runtime: { kind: 'custom' },
                primary: 'sessions',
                capabilities: {
                  sessions: {
                    open: ['create', 'resume'],
                    delivery: ['newTurn'],
                    cancel: true,
                  },
                },
                cli: {
                  executable: { binaryName: params.agentId, sourcePreference: 'system-first' },
                  install: { manual: { kind: 'none' } },
                  auth: { support: 'unsupported', loginLaunches: [] },
                },
              },
            ],
          }
          : {}),
        hooks: [
          {
            id: 'resolve-prerequisites',
            on: 'agent.resolvePrerequisites',
            category: 'decision',
            scope: 'agent',
            executionKind: 'decide',
          },
          {
            id: 'augment-spawn-env',
            on: 'agent.spawnEnv.augment',
            category: 'augmentation',
            scope: 'daemon',
            executionKind: 'augment',
          },
        ],
      },
    }),
  });
}

async function readMarkerRecords(markerPath: string): Promise<ReadonlyArray<{
  type: string;
  event: Record<string, unknown>;
  hasToolContext?: boolean;
  hasRunToolContext?: boolean;
}>> {
  return (await readFile(markerPath, 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as {
      type: string;
      event: Record<string, unknown>;
      hasToolContext?: boolean;
      hasRunToolContext?: boolean;
    });
}

async function readOptionalMarkerRecords(markerPath: string): Promise<ReadonlyArray<Record<string, unknown>>> {
  try {
    return (await readFile(markerPath, 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch (error) {
    if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

describe('resolveSpawnChildEnvironment (plugin hooks)', () => {
  it('offers setup for missing Gemini credentials without blocking a Provider binding', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bundled-gemini-spawn-hook-home-'));
    let appliedRuntime: AppliedPluginRuntime | null = null;
    try {
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);
      const geminiPath = await writeExecutableShim({
        dir: happyHomeDir,
        fileName: process.platform === 'win32' ? 'gemini.cmd' : 'gemini',
        contents: process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
      });
      const spawn = {
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        options: {
          directory: happyHomeDir,
          backendTarget: { kind: 'backend', backendId: 'gemini', sourceKind: 'built_in' },
        } satisfies SpawnSessionOptions,
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', HAPPIER_GEMINI_PATH: geminiPath } satisfies NodeJS.ProcessEnv,
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      };
      const bound = {
        ...spawn,
        providerBindingContext: {
          v: 1 as const,
          agentTargetKey: 'agent:happier.agent.gemini/gemini',
          connectionId: 'pc_gateway',
          modelId: 'gemini-2.5-pro',
        },
      };
      const preflight = await resolveSpawnChildEnvironment({ ...bound, providerBindingPrerequisitesOnly: true });
      if (!preflight.ok) throw new Error(`${preflight.errorCode}: ${preflight.errorMessage}`);
      expect(await resolveSpawnChildEnvironment({
        ...bound,
        runtimePrerequisitesAlreadyResolved: true,
        providerEnvironmentOverlay: [{ name: 'GEMINI_API_KEY', value: 'dummy-invalid-key', source: 'provider' }],
      })).toMatchObject({ ok: true, extraEnvForChild: { GEMINI_API_KEY: 'dummy-invalid-key' } });

      const native = await resolveSpawnChildEnvironment(spawn);
      if (native.ok) throw new Error('Gemini started without credentials');
      const refused = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(native));
      if (refused.type !== 'error' || refused.code !== 'spawn_failed') throw new Error('Expected a launch refusal');

      const windows: ModalShowConfig[] = [];
      const unregister = Modal.registerProvider({
        showModal: window => { windows.push(window); return 'gemini-refusal'; },
        hideModal: () => {},
        hideAllModals: () => {},
        updateCustomModalProps: () => {},
      });
      try {
        const opened: unknown[] = [];
        const setup = { agentId: 'gemini', agentTitle: 'Gemini', machineName: 'Build box',
          setupTarget: { machineId: 'machine-1', serverId: 'server-1' }, openSetup: (href: unknown) => opened.push(href) };
        presentMachineAgentStartRefusal({ ...setup, code: 'agent_cli_missing' });
        const missingCli = windows.pop();
        if (missingCli?.type !== 'alert') throw new Error('Missing CLI setup control did not appear');
        missingCli.buttons?.find(button => button.text === t('machineAgents.setUp'))?.onPress?.();

        expect.soft(refused.launchError).toMatchObject({
          code: 'gemini_acp_credentials_unavailable',
          message: expect.stringContaining('GEMINI_API_KEY'),
        });
        expect(presentMachineAgentStartRefusal({ ...setup, code: refused.launchError?.code })).toBe(true);
        expect(windows).toHaveLength(1);
        const [missingKey] = windows;
        if (missingKey?.type !== 'alert') throw new Error('Missing key setup did not appear');
        expect(missingKey.title).toMatch(/Gemini.*API key/);
        expect(missingKey.title).not.toContain('GEMINI_API_KEY');
        missingKey.buttons?.find(button => button.text === t('machineAgents.setUp'))?.onPress?.();
        expect(opened).toHaveLength(2);
        expect(opened[1]).toEqual(opened[0]);

        const resume = resolveResumeFailurePresentation(native, 'Could not resume');
        expect(resume).toMatchObject({ kind: 'agent_setup', errorCode: refused.launchError?.code });
        if (resume.kind !== 'agent_setup') throw new Error('Resume lost the Gemini setup action');
        windows.length = 0;
        expect(presentMachineAgentStartRefusal({ ...setup, code: resume.errorCode })).toBe(true);
        const [resumeDialog] = windows;
        if (resumeDialog?.type !== 'alert') throw new Error('Resume setup did not appear');
        resumeDialog.buttons?.find(button => button.text === t('machineAgents.setUp'))?.onPress?.();
        expect(opened).toEqual([opened[0], opened[0], opened[0]]);

        const incompleteVertex = await resolveSpawnChildEnvironment({
          ...spawn, profileEnvironmentVariables: { GOOGLE_GENAI_USE_VERTEXAI: '1' },
        });
        expect(incompleteVertex).toMatchObject({
          ok: false, errorDetail: { code: 'gemini_acp_vertex_configuration_incomplete' },
          errorMessage: expect.stringContaining('GOOGLE_CLOUD_PROJECT'),
        });
        if (incompleteVertex.ok) throw new Error('Gemini started with incomplete Vertex settings');
        const vertexRefusal = projectSessionSpawnFailure(incompleteVertex);
        expect(presentMachineAgentStartRefusal({
          ...setup, code: 'launchError' in vertexRefusal ? vertexRefusal.launchError?.code : null,
        })).toBe(false);
        expect(windows).toHaveLength(1);
      } finally {
        unregister();
      }
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('activates the copied bundled Codex prerequisite hook in a fresh daemon registry', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bundled-codex-spawn-hook-home-'));
    let appliedRuntime: AppliedPluginRuntime | null = null;

    try {
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);

      const result = await resolveSpawnChildEnvironment({
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        options: {
          directory: '/repo',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'appServer' },
          },
        },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', HAPPIER_CODEX_PATH: await writeAuthenticatedCodexCliFixture(happyHomeDir) },
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      });

      if (!result.ok) throw new Error(`${result.errorCode}: ${result.errorMessage}`);
      expect(result).toMatchObject({ ok: true });
      expect(appliedRuntime.lease.registry.activatedPluginIds).toContain('happier.agent.codex');
      expect(
        appliedRuntime.lease.registry.hookHandlersByHookId.get('agent.resolvePrerequisites'),
      ).toEqual(expect.arrayContaining([
        expect.objectContaining({
          pluginId: 'happier.agent.codex',
          localId: 'resolve-prerequisites',
          handler: expect.any(Function),
        }),
      ]));
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('runs plugin-owned spawn prerequisite and env augmentation hooks through the executable runtime registry', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-root-'));
    const markerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-marker-'));
    const markerPath = join(markerDir, 'spawn-hook-events.jsonl');
    const pluginId = 'acme.spawn.hook';
    let appliedRuntime: AppliedPluginRuntime | null = null;

    try {
      await writeSpawnHookPluginFixture({
        pluginRoot,
        pluginId,
        markerPath,
      });
      await seedEnabledLocalExtensionPackageState({
        happyHomeDir,
        pluginRoot,
        pluginId,
      });
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);

      const options: SpawnSessionOptions = {
        directory: '/repo',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: { backendMode: 'appServer' },
        },
      };

      const result = await resolveSpawnChildEnvironment({
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        options,
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', HAPPIER_CODEX_PATH: await writeAuthenticatedCodexCliFixture(happyHomeDir) },
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      });

      if (!result.ok) throw new Error(`${result.errorCode}: ${result.errorMessage}`);
      expect(result.ok).toBe(true);

      expect(result.extraEnvForChild.HAPPIER_PLUGIN_SPAWN_ENV).toBe('plugin-hook');

      const records = await readMarkerRecords(markerPath);
      const decision = records.find((record) => record.type === 'decision');
      const augment = records.find((record) => record.type === 'augment');
      expect(decision?.event).toMatchObject({
        agentId: 'codex',
        backendId: 'codex',
        runtimeTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
      });
      expect(augment?.event).toMatchObject({
        agentId: 'codex',
        backendId: 'codex',
        runtimeTarget: {
          kind: 'backend',
          backendId: 'codex',
          sourceKind: 'built_in',
        },
      });
      expect(decision?.hasToolContext).toBe(true);
      expect(decision?.hasRunToolContext).toBe(true);
      expect(augment?.hasToolContext).toBe(true);
      expect(augment?.hasRunToolContext).toBe(true);
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(markerDir, { recursive: true, force: true });
    }
  });

  it('resolves spawn-hook tool installables without activating unrelated plugin daemon modules', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-tools-home-'));
    const targetPluginRoot = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-tools-target-root-'));
    const unrelatedPluginRoot = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-tools-unrelated-root-'));
    const markerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-tools-marker-'));
    const targetMarkerPath = join(markerDir, 'target-events.jsonl');
    const unrelatedMarkerPath = join(markerDir, 'unrelated-imports.jsonl');
    let appliedRuntime: AppliedPluginRuntime | null = null;

    try {
      await writeSpawnHookPluginFixture({
        pluginRoot: targetPluginRoot,
        pluginId: 'acme.spawn.hook.tools.target',
        markerPath: targetMarkerPath,
        resolveInstallableInDecision: 'acme.missing-installable',
      });
      await writeLocalExtensionPackageFixture({
        pluginRoot: unrelatedPluginRoot,
        daemonModuleContents: [
          'import { appendFile } from "node:fs/promises";',
          `await appendFile(${JSON.stringify(unrelatedMarkerPath)}, JSON.stringify({ type: "imported" }) + "\\n", "utf8");`,
          'export async function validateSpawn() {',
          '  return { decision: "allow" };',
          '}',
          'export function activate(api) {',
          '  api.hooks.register("unrelated-prerequisite", validateSpawn);',
          '}',
          '',
        ].join('\n'),
        manifest: createPluginManifestV2Fixture({
          schemaVersion: 2,
          id: 'acme.spawn.hook.tools.unrelated',
          version: '1.0.0',
          displayName: 'Unrelated Spawn Hook Fixture',
          description: 'Must not be imported when another targeted spawn hook resolves installables.',
          engines: {
            happier: '^0.3.0',
          },
          runtime: {
            apiVersion: 1,
          },
          entrypoints: {
            daemon: './daemon.mjs',
          },
          hostAccess: { required: [], optional: [] },
          contributes: {
            hooks: [
              {
                id: 'unrelated-prerequisite',
                on: 'agent.resolvePrerequisites',
                category: 'decision',
                scope: 'agent',
                executionKind: 'decide',
                filters: {
                  agentId: 'acme.unrelated',
                },
              },
            ],
          },
        }),
      });
      await seedEnabledLocalExtensionPackageStates({
        happyHomeDir,
        plugins: [
          {
            pluginRoot: targetPluginRoot,
            pluginId: 'acme.spawn.hook.tools.target',
          },
          {
            pluginRoot: unrelatedPluginRoot,
            pluginId: 'acme.spawn.hook.tools.unrelated',
          },
        ],
      });
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);

      const result = await resolveSpawnChildEnvironment({
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        options: {
          directory: '/repo',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'appServer' },
          },
        },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', HAPPIER_CODEX_PATH: await writeAuthenticatedCodexCliFixture(happyHomeDir) },
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      });

      if (!result.ok) throw new Error(`${result.errorCode}: ${result.errorMessage}`);
      expect(result.ok).toBe(true);
      const targetRecords = await readOptionalMarkerRecords(targetMarkerPath);
      expect(targetRecords).toContainEqual({
        type: 'installable',
        ok: false,
        reasonCode: 'installable_unavailable',
      });
      expect(await readOptionalMarkerRecords(unrelatedMarkerPath)).toEqual([]);
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
      await rm(targetPluginRoot, { recursive: true, force: true });
      await rm(unrelatedPluginRoot, { recursive: true, force: true });
      await rm(markerDir, { recursive: true, force: true });
    }
  });

  it('returns spawn validation failure when a plugin prerequisite hook denies launch', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-deny-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-deny-root-'));
    const markerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-deny-marker-'));
    const markerPath = join(markerDir, 'spawn-hook-events.jsonl');
    const pluginId = 'acme.spawn.hook.deny';
    let appliedRuntime: AppliedPluginRuntime | null = null;

    try {
      await writeSpawnHookPluginFixture({
        pluginRoot,
        pluginId,
        markerPath,
        denySpawn: true,
      });
      await seedEnabledLocalExtensionPackageState({
        happyHomeDir,
        pluginRoot,
        pluginId,
      });
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);

      const result = await resolveSpawnChildEnvironment({
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        options: {
          directory: '/repo',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'appServer' },
          },
        },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', HAPPIER_CODEX_PATH: await writeAuthenticatedCodexCliFixture(happyHomeDir) },
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      });

      expect(result).toMatchObject({
        ok: false,
        errorCode: 'SPAWN_VALIDATION_FAILED',
        errorMessage: 'fixture spawn denied',
        errorDetail: {
          kind: 'launch_error',
          code: 'plugin_spawn_prerequisite_denied',
          message: 'fixture spawn denied',
        },
      });

      const records = await readMarkerRecords(markerPath);
      expect(records.map((record) => record.type)).toEqual(['decision']);
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(markerDir, { recursive: true, force: true });
    }
  });

  it('returns spawn validation failure when a fail-closed plugin prerequisite hook handler is unresolved', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-missing-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-missing-root-'));
    const markerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-missing-marker-'));
    const markerPath = join(markerDir, 'spawn-hook-events.jsonl');
    const pluginId = 'acme.spawn.hook.missing';
    let appliedRuntime: AppliedPluginRuntime | null = null;

    try {
      await writeSpawnHookPluginFixture({
        pluginRoot,
        pluginId,
        markerPath,
        registerDecisionHandler: false,
      });
      await seedEnabledLocalExtensionPackageState({
        happyHomeDir,
        pluginRoot,
        pluginId,
      });
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);

      const result = await resolveSpawnChildEnvironment({
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        options: {
          directory: '/repo',
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: { backendMode: 'appServer' },
          },
        },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', HAPPIER_CODEX_PATH: await writeAuthenticatedCodexCliFixture(happyHomeDir) },
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      });

      expect(result).toMatchObject({
        ok: false,
        errorCode: 'SPAWN_VALIDATION_FAILED',
      });
      if (!result.ok) {
        expect(result.errorMessage).toMatch(/plugin.*prerequisite.*unavailable|plugin.*hook/i);
      }
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(markerDir, { recursive: true, force: true });
    }
  });

  it('sends owning agent identity for plugin spawn hooks', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-owner-home-'));
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-owner-root-'));
    const markerDir = await mkdtemp(join(tmpdir(), 'happier-spawn-hook-owner-marker-'));
    const markerPath = join(markerDir, 'spawn-hook-events.jsonl');
    const pluginId = 'acme.spawn.owner';
    const agentId = 'spawn-owner';
    let appliedRuntime: AppliedPluginRuntime | null = null;

    try {
      await writeSpawnHookPluginFixture({
        pluginRoot,
        pluginId,
        markerPath,
        agentId,
      });
      await seedEnabledLocalExtensionPackageState({
        happyHomeDir,
        pluginRoot,
        pluginId,
      });
      appliedRuntime = await acquireAppliedPluginRuntime(happyHomeDir);
      const registry = appliedRuntime.lease.registry.contributes;
      const resolvedAgentId = readAgentRoutingIdForContributionIdentity(
        indexAgentRoutingIdsByContributionIdentity([...registry.agentDefinitionsById.values()]),
        { pluginId, localId: agentId },
      );
      if (!resolvedAgentId) throw new Error('Expected admitted owning Agent identity');
      const backendTarget = { kind: 'backend', backendId: resolvedAgentId, sourceKind: 'built_in' } as const;
      await writeExecutableShim({
        dir: happyHomeDir,
        fileName: process.platform === 'win32' ? `${agentId}.cmd` : agentId,
        contents: process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
      });

      expect(registry.pluginDiagnosticsByPluginId[pluginId]).toBeUndefined();
      expect(registry.agentDefinitionsById.get(resolvedAgentId)?.identity).toEqual({ pluginId, localId: agentId });
      expect(registry.agentDefinitionsById.get(resolvedAgentId)?.definition.ownedBackendIds).toEqual([]);
      expect(registry).not.toHaveProperty('agentRuntimeDefinitionsById');

      const result = await resolveSpawnChildEnvironment({
        happyHomeDir,
        pluginRuntimeRegistry: appliedRuntime.lease.registry,
        resolvedAgentId,
        options: {
          directory: '/repo',
          backendTarget,
        },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: null,
        processEnv: { NODE_ENV: 'test', PATH: happyHomeDir },
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        connectedServiceAuth: null,
      });

      if (!result.ok) {
        throw new Error(`${result.errorCode}: ${result.errorMessage}`);
      }
      expect(result.ok).toBe(true);

      const records = await readMarkerRecords(markerPath);
      const decision = records.find((record) => record.type === 'decision');
      const augment = records.find((record) => record.type === 'augment');

      expect(decision?.event).toMatchObject({
        agentId: resolvedAgentId,
        backendId: resolvedAgentId,
        targetRef: backendTarget,
        runtimeTarget: {
          kind: 'backend',
          backendId: resolvedAgentId,
          sourceKind: 'built_in',
        },
      });
      expect(augment?.event).toMatchObject({
        agentId: resolvedAgentId,
        backendId: resolvedAgentId,
        runtimeTarget: {
          kind: 'backend',
          backendId: resolvedAgentId,
          sourceKind: 'built_in',
        },
      });
    } finally {
      await releaseAppliedPluginRuntime(appliedRuntime);
      await rm(happyHomeDir, { recursive: true, force: true });
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(markerDir, { recursive: true, force: true });
    }
  });
});
