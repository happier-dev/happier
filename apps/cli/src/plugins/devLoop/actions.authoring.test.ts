import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ActionIdSchema, ActionsSettingsV1Schema, createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
  preparePluginAuthorDependencies,
  runPluginAuthorToolchain,
  type PluginAuthorToolchainDeps,
  type PluginAuthorToolchainSpawnInput,
} from '@/plugins/authoring/toolchain';
import { runPluginAuthorDoctor } from '@/plugins/authoring/doctor';

import {
  executePluginDevLoopAction,
  type PluginDevLoopActionServices,
} from './actions';

type AuthoringActionServices = Readonly<
  Required<Pick<
    PluginDevLoopActionServices,
    'runPluginAuthorToolchain' | 'runPluginAuthorDoctor' | 'readUserPluginChangeStatus'
  >>
  & Pick<PluginDevLoopActionServices, 'controlPluginDevelopment' | 'resolvePluginInvocationLogTarget' | 'readPluginInvocationLogsOnMachine'>
>;

function createAgentActionExecutor(params: Readonly<{
  workspaceRoot: string;
  services: AuthoringActionServices;
  approvalsCreate?: ActionExecutorDeps['approvalsCreate'];
}>) {
  const deps: ActionExecutorDeps = {
    executionRunStart: async () => ({}),
    executionRunList: async () => ({}),
    executionRunGet: async () => ({}),
    detachedExecutionRunSend: async () => ({}),
    executionRunStop: async () => ({}),
    executionRunAction: async () => ({}),
    executionRunWait: async () => ({}),
    sessionOpen: async () => ({}),
    sessionFork: async () => ({}),
    sessionRollback: async () => ({}),
    sessionSpawnNew: async () => ({}),
    sessionModeSet: async () => ({}),
    sessionModesList: async () => ({ items: [] }),
    pathsListRecent: async () => ({ items: [] }),
    machinesList: async () => ({ items: [] }),
    serversList: async () => ({ items: [] }),
    reviewEnginesList: async () => ({ items: [] }),
    agentsBackendsList: async () => ({ items: [] }),
    agentsModelsList: async () => ({ items: [] }),
    sessionSendMessage: async () => ({}),
    sessionPermissionRespond: async () => ({}),
    sessionUserActionAnswer: async () => ({}),
    sessionTargetPrimarySet: async () => ({}),
    sessionTargetTrackedSet: async () => ({
      ok: true,
      status: 'ok',
      sessionIds: [],
      sessionAddresses: [],
      sessions: [],
    }),
    sessionList: async () => ({ sessions: [] }),
    sessionActivityGet: async () => ({}),
    daemonMemorySearch: async () => ({ v: 1, ok: true, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: async () => ({}),
    resetGlobalVoiceAgent: async () => {},
    ...(params.approvalsCreate ? { approvalsCreate: params.approvalsCreate } : {}),
    pluginsDevLoopAction: async ({ actionId, input, context }) => await executePluginDevLoopAction({
      actionId,
      input,
      workspaceRoot: params.workspaceRoot,
      context,
    }, params.services),
  };
  return createActionExecutor(deps);
}

function createToolchainServices(params: Readonly<{
  spawnCalls: PluginAuthorToolchainSpawnInput[];
}>): Pick<AuthoringActionServices, 'runPluginAuthorToolchain' | 'runPluginAuthorDoctor'> {
  const toolchainDeps: PluginAuthorToolchainDeps = {
    ensureManagedPnpmCommand: async () => '/managed/pnpm',
    managedPnpmBinPath: () => '/managed/pnpm',
    buildManagedPnpmEnvironment: (env = {}) => env,
    ensureManagedJavaScriptRuntimeCommand: async () => '/managed/js',
    managedJavaScriptRuntimeBinPath: () => '/managed/js',
    resolveNativeTypeScriptBin: () => '/managed/tsc',
    resolvePluginUiBuildBin: () => null,
    bundlePluginDaemonRuntime: async () => undefined,
    // A source checkout builds its SDK packages here; no install runs that would read them.
    materializeBundledPrepublicationPackages: async (packageNames) => ({
      packageRootsByName: new Map(packageNames.map((name) => [name, `/managed/packages/${name}`])),
      cleanup: async () => undefined,
    }),
    spawn: async (input) => {
      params.spawnCalls.push(input);
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
    processEnv: {},
  };
  return {
    runPluginAuthorToolchain: async (input) => await runPluginAuthorToolchain(input, toolchainDeps),
    runPluginAuthorDoctor: async (input) => await runPluginAuthorDoctor({
      ...input,
      prepareDependencies: async ({ projectRoot }) => await preparePluginAuthorDependencies({ projectRoot }, toolchainDeps),
    }),
  };
}

async function writeDescriptorOnlyPluginManifest(projectRoot: string): Promise<void> {
  await mkdir(join(projectRoot, '.happier-plugin'), { recursive: true });
  await writeFile(join(projectRoot, '.happier-plugin', 'plugin.json'), `${JSON.stringify({
    schemaVersion: 2,
    id: 'acme.external-author',
    version: '0.1.0',
    displayName: 'External Author',
    description: 'External Action authoring fixture.',
    engines: { happier: '^0.3.0' },
    runtime: { apiVersion: 1 },
    contributes: {},
  })}\n`, 'utf8');
  await writeFile(join(projectRoot, 'src', 'index.ts'), [
    'export const manifest = {',
    '  schemaVersion: 2,',
    "  id: 'acme.external-author',",
    "  version: '0.1.0',",
    "  displayName: 'External Author',",
    "  description: 'External Action authoring fixture.',",
    "  engines: { happier: '^0.3.0' },",
    '  runtime: { apiVersion: 1 },',
    '  contributes: {},',
    '};',
    'export function activate() {}',
    '',
  ].join('\n'), 'utf8');
}

describe('Plugin authoring Actions', () => {
  it('runs the external scaffold → typecheck/test/doctor journey through the real Agent Action caller', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-plugin-authoring-action-'));
    const workspaceRoot = join(root, 'session');
    const launcherDir = join(root, 'launcher');
    const relativeTarget = 'external-plugin';
    const targetDir = join(workspaceRoot, relativeTarget);
    const spawnCalls: PluginAuthorToolchainSpawnInput[] = [];
    const controlPluginDevelopment = vi.fn(async () => ({
      kind: 'status' as const,
      status: { roots: [], plugins: [] },
    }));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'submit-approval' }));
    const services: AuthoringActionServices = {
      ...createToolchainServices({ spawnCalls }),
      readUserPluginChangeStatus: async () => ({ kind: 'expired' }),
      controlPluginDevelopment,
    };
    const executor = createAgentActionExecutor({ workspaceRoot, services, approvalsCreate });

    const previousCwd = process.cwd();
    try {
      await Promise.all([mkdir(workspaceRoot), mkdir(launcherDir)]);
      process.chdir(launcherDir);
      await expect(executor.execute('plugins.scaffold', {
        targetDir: relativeTarget,
        id: 'acme.external-author',
        name: 'External Author',
        template: 'session-agent',
      }, { surface: 'agent', bypassApprovals: true })).resolves.toMatchObject({
        ok: true,
        result: {
          ok: true,
          kind: 'plugins_scaffold',
          plugin: { pluginId: 'acme.external-author' },
        },
      });
      await expect(access(join(launcherDir, relativeTarget))).rejects.toMatchObject({ code: 'ENOENT' });
      process.chdir(previousCwd);
      await expect(readFile(join(targetDir, 'package.json'), 'utf8')).resolves.toContain('happier-plugin-acme-external-author');
      await expect(readFile(join(targetDir, 'src', 'agent', 'sessionAgent.ts'), 'utf8'))
        .resolves.toContain('export const createSessionAgentRuntime');

      // Submitting asks the person first, and nothing is registered until they answer.
      await expect(executor.execute('plugins.dev.submit', {
        projectRoot: targetDir,
      }, {
        surface: 'agent', serverId: 'profile-1', serverIdentityId: 'home-1', runtimeAccountId: 'account-1',
      })).resolves.toMatchObject({
        ok: true,
        result: { kind: 'approval_request_created', artifactId: 'submit-approval' },
      });
      expect(controlPluginDevelopment).not.toHaveBeenCalled();

      // A person who allowed Agents to submit without asking gets exactly that.
      await expect(executor.execute('plugins.dev.submit', {
        projectRoot: targetDir,
      }, {
        surface: 'agent',
        actionsSettings: ActionsSettingsV1Schema.parse({
          v: 1, approvalWaivedSurfaces: { 'plugins.dev.submit': ['agent'] },
        }),
      })).resolves.toMatchObject({
        ok: true,
        result: { ok: true, kind: 'plugins_dev_submit' },
      });
      expect(approvalsCreate).toHaveBeenCalledTimes(1);
      expect(controlPluginDevelopment).toHaveBeenCalledWith({ kind: 'registerExplicit', rootPath: targetDir }, {});

      // The ordinary author journey edits the external scaffold. This descriptor
      // shape keeps the test focused on the public Action projection; the
      // process boundary below is the only substituted system boundary.
      await writeDescriptorOnlyPluginManifest(targetDir);

      for (const [actionId, input, kind] of [
        ['plugins.dev.typecheck', { projectRoot: targetDir }, 'plugins_dev_typecheck'],
        ['plugins.dev.test', { projectRoot: targetDir }, 'plugins_dev_test'],
        ['plugins.doctor', { locator: targetDir }, 'plugins_doctor'],
      ] as const) {
        await expect(executor.execute(actionId as never, input, {
          surface: 'agent',
          bypassApprovals: true,
        })).resolves.toMatchObject({
          ok: true,
          result: { ok: true, kind },
        });
      }

      expect(spawnCalls).toEqual(expect.arrayContaining([
        expect.objectContaining({
          command: '/managed/pnpm',
          args: expect.arrayContaining(['install', '--ignore-scripts']),
        }),
        expect.objectContaining({
          command: '/managed/js',
          args: expect.arrayContaining(['/managed/tsc', '--noEmit', '-p', 'tsconfig.json']),
        }),
      ]));
      expect(spawnCalls).toContainEqual(expect.objectContaining({
        command: '/managed/js',
        args: ['--test', 'test/index.test.mjs'],
      }));
    } finally {
      process.chdir(previousCwd);
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves daemon-issued pending review status but exposes no Agent decision Action', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-authoring-action-'));
    const services: AuthoringActionServices = {
      ...createToolchainServices({ spawnCalls: [] }),
      readUserPluginChangeStatus: async ({ pendingChangeId }) => ({
        kind: 'reviewRequired', reviewKind: 'projectTrust',
        pendingChangeId,
        review: { source: { kind: 'path', locator: '/external/plugin' } },
      }),
    };
    const executor = createAgentActionExecutor({ workspaceRoot, services });

    try {
      await expect(executor.execute('plugins.change.status' as never, {
        pendingChangeId: 'pending-source-root-1',
      }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
        ok: true,
        result: {
          ok: true,
          kind: 'plugins_change_status',
          status: {
            kind: 'reviewRequired', reviewKind: 'projectTrust',
            pendingChangeId: 'pending-source-root-1',
            review: { source: { kind: 'path', locator: '/external/plugin' } },
          },
        },
      });

      expect(ActionIdSchema.safeParse('plugins.change.decision').success).toBe(false);
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('lets an Agent read one plugin\'s invocation logs from one exact Machine through the daemon log reader', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-authoring-action-'));
    const target = {
      serverIdentityId: 'srv_identity_1', serverLabel: 'https://happier.example', serverUrl: 'https://happier.example',
      machineId: 'machine-1', machineLabel: 'Laptop',
    };
    const record = {
      version: 1 as const, kind: 'plugin_invocation_log' as const, level: 'info' as const, message: 'synced 3 items',
      context: {
        plugin: { id: 'acme.sync', version: '1.0.0' },
        contribution: { id: 'sync', qualifiedId: 'acme.sync/sync' },
        occurrenceId: 'occ-1', correlationId: 'corr-1', surface: 'action',
      },
      occurredAtMs: 1_700_000_000_000, sequence: 7,
    };
    const resolvedMachines: Array<string | undefined> = [];
    const services: AuthoringActionServices = {
      ...createToolchainServices({ spawnCalls: [] }),
      readUserPluginChangeStatus: async () => { throw new Error('unexpected change-status read'); },
      // System boundary: authenticated Machine inventory + exact machine RPC to the target daemon.
      resolvePluginInvocationLogTarget: async ({ requestedMachineId }) => {
        resolvedMachines.push(requestedMachineId);
        return requestedMachineId === target.machineId
          ? { kind: 'selected', target }
          : { kind: 'unavailable', code: 'machine_not_found', message: 'Machine not found.' };
      },
      readPluginInvocationLogsOnMachine: async ({ target: readTarget, request }) => readTarget.machineId === target.machineId
        && request.pluginId === 'acme.sync' && request.correlationId === 'corr-1' && request.limit === 50
        ? { version: 1, kind: 'available', records: [record], cursor: 512, hasMore: false, logId: 'log-1', cursorReset: false }
        : { kind: 'unavailable', code: 'daemon_plugin_log_target_mismatch' },
    };
    const executor = createAgentActionExecutor({ workspaceRoot, services });

    try {
      await expect(executor.execute('plugins.logs.read' as never, {
        machineId: 'machine-1', pluginId: 'acme.sync', correlationId: 'corr-1', limit: 50,
      }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
        ok: true,
        result: {
          ok: true, kind: 'plugins_logs_read', machineId: 'machine-1',
          records: [record], cursor: 512, hasMore: false, logId: 'log-1', cursorReset: false,
        },
      });
      await expect(executor.execute('plugins.logs.read' as never, {
        machineId: 'machine-2', pluginId: 'acme.sync',
      }, { surface: 'agent', bypassApprovals: true })).resolves.toEqual({
        ok: true,
        result: {
          ok: false, kind: 'plugins_logs_read',
          diagnostics: [{ code: 'machine_not_found', message: 'Machine not found.' }],
        },
      });
      expect(resolvedMachines).toEqual(['machine-1', 'machine-2']);
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });
});
