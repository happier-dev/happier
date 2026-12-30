import axios from 'axios';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { getActionSpec } from '@happier-dev/protocol';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { encodeTerminalStreamBytes } from '@happier-dev/protocol/terminal/stream';

import {
  bindContextualActionToolInput,
  projectSessionBoundActionToolInputSchema,
  resolveSessionDefaultWorkspaceAddress,
} from '@/agent/tools/happierTools/actionToolContext';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { resolveSessionNativeToolDescriptors } from '@/agent/tools/happierTools/resolveSessionNativeToolBridge';
import { reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { prepareHappierMcpToolInventory } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { findCompiledActionCliCommand } from './compiledCommands';
import { resolveDefaultCliWorkspaceForCwd, runCompiledActionCliCommand } from './executeCommand';
import { composeActionCliInput, parseActionCliCommandInput } from './parseCommandInput';

const workspace = {
  serverId: 'home-1',
  workspaceId: 'ws-1',
  machineId: 'laptop-1',
  rootPath: '/repo',
} as const;

function composeCommand(argv: readonly string[]) {
  const command = findCompiledActionCliCommand(argv);
  if (!command) throw new Error(`No compiled command matched: ${argv.join(' ')}`);
  const parsed = parseActionCliCommandInput(command, argv);
  if (!parsed.ok) return parsed;
  return composeActionCliInput({
    parsed,
    canonicalSchema: command.spec.inputSchema,
    wholeInputSchema: command.wholeInputSchema,
    callerSchema: command.callerSchema,
    bindInput: command.spec.cli?.bindInput,
    context: {
      actionId: command.actionId,
      invocationId: 'cli-test-invocation',
      commandPath: command.path,
    },
  });
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe('Project compute CLI binders', () => {
  it('parses `happier project script run <name> [--on <machineId>]` into canonical projects.script.run input', () => {
    const onWorker = composeCommand([
      'project', 'script', 'run', 'test',
      '--on', 'worker-1',
      '--workspace-json', JSON.stringify(workspace),
    ]);
    expect(onWorker).toMatchObject({
      ok: true,
      input: {
        workspace,
        selection: { kind: 'named', name: 'test' },
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } },
      },
    });

    const defaultPlacement = composeCommand([
      'project', 'script', 'run', 'typecheck',
      '--workspace-json', JSON.stringify(workspace),
    ]);
    expect(defaultPlacement).toMatchObject({
      ok: true,
      input: {
        workspace,
        selection: { kind: 'named', name: 'typecheck' },
      },
    });
    if (defaultPlacement.ok) {
      expect(defaultPlacement.input).not.toHaveProperty('choice');
    }
  });

  it('binds accepted exit codes from the named Project script command', () => {
    const argv = ['project', 'script', 'run', 'inspect', '--workspace-json', JSON.stringify(workspace)];
    expect(composeCommand([...argv, '--success-exit-codes-json', '[0, 1]'])).toMatchObject({
      ok: true, input: { selection: { kind: 'named', name: 'inspect' }, successExitCodes: [0, 1] },
    });
    expect(composeCommand([...argv, '--success-exit-codes-json', '[256]'])).toMatchObject({ ok: false });
    expect(composeCommand(argv)).not.toHaveProperty('input.successExitCodes');
  });

  it('preserves backwards-compatible `--selection-json` and `--choice-json` flags on projects.script.run and rejects duplicates', () => {
    const legacy = composeCommand([
      'project', 'script', 'run',
      '--workspace-json', JSON.stringify(workspace),
      '--selection-json', JSON.stringify({ kind: 'named', name: 'lint' }),
      '--choice-json', JSON.stringify({ kind: 'primary' }),
    ]);
    expect(legacy).toMatchObject({
      ok: true,
      input: {
        workspace,
        selection: { kind: 'named', name: 'lint' },
        choice: { kind: 'primary' },
      },
    });

    const duplicateSelection = composeCommand([
      'project', 'script', 'run', 'lint',
      '--workspace-json', JSON.stringify(workspace),
      '--selection-json', JSON.stringify({ kind: 'named', name: 'lint' }),
    ]);
    expect(duplicateSelection.ok).toBe(false);

    const duplicatePlacement = composeCommand([
      'project', 'script', 'run', 'lint',
      '--on', 'worker-1',
      '--choice-json', JSON.stringify({ kind: 'primary' }),
      '--workspace-json', JSON.stringify(workspace),
    ]);
    expect(duplicatePlacement.ok).toBe(false);
  });

  it('parses `happier project compute exec [--on <machineId>] [--cwd <dir>] -- <executable> [args...]` cleanly', () => {
    const withArgsAndFlags = composeCommand([
      'project', 'compute', 'exec',
      '--on', 'worker-nl1',
      '--cwd', '/repo/apps/cli',
      '--workspace-json', JSON.stringify(workspace),
      '--', 'pnpm', 'test', '--maxWorkers=1',
    ]);
    expect(withArgsAndFlags).toMatchObject({
      ok: true,
      input: {
        workspace,
        executable: 'pnpm',
        argv: ['test', '--maxWorkers=1'],
        cwd: '/repo/apps/cli',
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-nl1' } },
      },
    });

    const defaultCwdAndEmptyArgs = composeCommand([
      'project', 'compute', 'exec',
      '--workspace-json', JSON.stringify(workspace),
      '--', 'uname',
    ]);
    expect(defaultCwdAndEmptyArgs).toMatchObject({
      ok: true,
      input: {
        workspace,
        executable: 'uname',
        argv: [],
        cwd: '/repo',
      },
    });
  });

  it('derives compute cwd from the canonical JSON checkout when mixed with CLI arguments', () => {
    const baseArgs = ['project', 'compute', 'exec', '--input-json', JSON.stringify({ workspace })];
    expect(composeCommand([...baseArgs, '--', 'pwd'])).toMatchObject({
      ok: true, input: { workspace, executable: 'pwd', argv: [], cwd: '/repo' },
    });
    expect(composeCommand([...baseArgs, '--cwd', 'sub', '--on', 'worker-1', '--', 'pwd'])).toMatchObject({
      ok: true, input: { workspace, executable: 'pwd', cwd: '/repo/sub',
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } } },
    });
    expect(composeCommand([...baseArgs, '--cwd', '/repo/other', '--', 'pwd'])).toMatchObject({
      ok: true, input: { workspace, executable: 'pwd', cwd: '/repo/other' },
    });
  });

  it('preserves backwards-compatible flags, supports --input-json composition, and rejects conflicting executable/argv or blocked env keys', () => {
    const legacy = composeCommand([
      'project', 'compute', 'exec',
      '--workspace-json', JSON.stringify(workspace),
      '--executable', 'printf',
      '--argv-json', JSON.stringify(['a b', 'c']),
      '--cwd', '/repo/subdir',
      '--env-json', JSON.stringify({ CI: '1', NODE_ENV: 'test' }),
    ]);
    expect(legacy).toMatchObject({
      ok: true,
      input: {
        workspace,
        executable: 'printf',
        argv: ['a b', 'c'],
        cwd: '/repo/subdir',
        env: { CI: '1', NODE_ENV: 'test' },
      },
    });

    // Composes --input-json with friendly --on flag cleanly.
    const composedWithInputJson = composeCommand([
      'project', 'compute', 'exec',
      '--input-json', JSON.stringify({
        workspace,
        executable: 'pnpm',
        argv: ['test'],
        cwd: '/repo',
      }),
      '--on', 'worker-nl1',
    ]);
    expect(composedWithInputJson).toMatchObject({
      ok: true,
      input: {
        workspace,
        executable: 'pnpm',
        argv: ['test'],
        cwd: '/repo',
        choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-nl1' } },
      },
    });

    // Rejects conflicting --executable with positional executable.
    const conflictingExecutable = composeCommand([
      'project', 'compute', 'exec',
      '--workspace-json', JSON.stringify(workspace),
      '--executable', 'pnpm',
      '--', 'npm', 'test',
    ]);
    expect(conflictingExecutable.ok).toBe(false);

    // Rejects conflicting --argv-json with variadic positional args.
    const conflictingArgv = composeCommand([
      'project', 'compute', 'exec',
      '--workspace-json', JSON.stringify(workspace),
      '--argv-json', JSON.stringify(['test']),
      '--', 'pnpm', 'lint',
    ]);
    expect(conflictingArgv.ok).toBe(false);

    // Rejects blocked/invalid env keys.
    for (const badEnv of [{ 'BAD=NAME': '1' }, { PATH: '/tmp' }, { LD_PRELOAD: '/tmp/x.so' }, { HAPPIER_SERVER_URL: 'http://evil' }]) {
      const invalidEnv = composeCommand([
        'project', 'compute', 'exec',
        '--workspace-json', JSON.stringify(workspace),
        '--executable', 'env',
        '--env-json', JSON.stringify(badEnv),
      ]);
      expect(invalidEnv.ok, JSON.stringify(badEnv)).toBe(false);
    }
  });

  it('binds session workspace contextualDefaults end-to-end across MCP inventory, native tool descriptors, and live bridge dispatch', async () => {
    const resolvedFromMetadata = resolveSessionDefaultWorkspaceAddress({
      serverId: workspace.serverId,
      metadata: { workspaceId: workspace.workspaceId, machineId: workspace.machineId, path: workspace.rootPath },
    });
    expect(resolvedFromMetadata).toEqual(workspace);

    // 1. Verify schema projection & binding for all four actions.
    const context = {
      defaultSessionId: 'session-1',
      defaultSessionMachineId: workspace.machineId,
      defaultSessionRootPath: workspace.rootPath,
      defaultSessionWorkspace: workspace,
    };
    for (const [actionId, input, expectedWorkspace] of [
      ['projects.script.run', { selection: { kind: 'named', name: 'test' } }, workspace],
      ['projects.compute.exec', { executable: 'pnpm', argv: ['test'], cwd: '/repo' }, workspace],
      ['projects.worker.preferences.get', {}, { serverId: workspace.serverId, refId: workspace.workspaceId }],
      ['projects.worker.status', { destination: { kind: 'machine', machineId: 'worker-1' }, purpose: 'finite' }, { serverId: workspace.serverId, refId: workspace.workspaceId }],
    ] as const) {
      const schema = getActionSpec(actionId).inputSchema;
      const projected = projectSessionBoundActionToolInputSchema({ actionId, inputSchema: schema, context }) as z.ZodMiniType;
      expect(projected.safeParse(input).success, actionId).toBe(true);
      expect(schema.safeParse(input).success, actionId).toBe(false);
      const bound = bindContextualActionToolInput({ actionId, input, context });
      expect(schema.parse(bound)).toMatchObject({ ...input, workspace: expectedWorkspace });
      expect(projectSessionBoundActionToolInputSchema({ actionId, inputSchema: schema, context: {} })).toBe(schema);
    }

    // 2. Live MCP tool inventory & native tool descriptors expose `workspace` as optional when sessionWorkspace is bound.
    const mcpInventory = prepareHappierMcpToolInventory({
      sessionId: 'session-1',
      sessionMachineId: workspace.machineId,
      sessionRootPath: workspace.rootPath,
      sessionWorkspace: workspace,
      inventory: createHappierToolInventory({
        surface: 'agent',
        requiredDirectActionIds: ['projects.script.run', 'projects.compute.exec'],
      }),
    });
    for (const toolName of ['projects_script_run', 'projects_compute_exec'] as const) {
      const registration = mcpInventory.registrations.find((entry) => entry.tool.name === toolName);
      expect(registration, toolName).toBeDefined();
      const jsonSchema = zodSchemaToJsonSchemaObject(registration!.meta.inputSchema);
      expect((jsonSchema.required as string[] | undefined) ?? [], toolName).not.toContain('workspace');
    }

    const prevActionsSettingsEnv = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    let nativeTools: ReturnType<typeof resolveSessionNativeToolDescriptors>;
    try {
      nativeTools = resolveSessionNativeToolDescriptors({
        accountSettings: {
          actionsSettingsV1: {
            v: 1,
            actions: {
              'projects.script.run': { toolExposureModes: { agent: 'direct' } },
              'projects.compute.exec': { toolExposureModes: { agent: 'direct' } },
            },
          },
        },
        isServerFeatureEnabled: () => true,
        sessionId: 'session-1',
        sessionMachineId: workspace.machineId,
        sessionRootPath: workspace.rootPath,
        sessionWorkspace: workspace,
        memoryRecallGuidanceEnabled: false,
      });
    } finally {
      if (prevActionsSettingsEnv !== undefined) {
        process.env.HAPPIER_ACTIONS_SETTINGS_V1 = prevActionsSettingsEnv;
      }
    }
    for (const toolName of ['projects_script_run', 'projects_compute_exec'] as const) {
      const descriptor = nativeTools.find((entry) => entry.name === toolName);
      expect(descriptor, toolName).toBeDefined();
      const schemaObj = descriptor!.inputSchema as Readonly<{ required?: readonly string[] }>;
      expect(schemaObj.required ?? [], toolName).not.toContain('workspace');
    }

    // 3. Composed live bridge dispatch: omit `workspace` in both direct MCP tool calls and `action_execute`.
    const executed: Array<Readonly<{ actionId: string; input: unknown }>> = [];
    const bridge = createActionToolExecutorBridge({
      surface: 'agent',
      requiredDirectActionIds: ['projects.script.run', 'projects.compute.exec'],
      defaultSessionMachineId: workspace.machineId,
      defaultSessionRootPath: workspace.rootPath,
      defaultSessionWorkspace: workspace,
      executor: {
        execute: async (actionId, input) => {
          const spec = getActionSpec(actionId);
          const parsed = spec.inputSchema.parse(input);
          executed.push({ actionId, input: parsed });
          return { ok: true, result: { accepted: true, actionId } };
        },
      },
    });

    const scriptRunResult = await dispatchBuiltInHappierTool({
      toolName: 'projects_script_run',
      args: { selection: { kind: 'named', name: 'test' } },
      sessionId: 'session-1',
      sessionMachineId: workspace.machineId,
      sessionRootPath: workspace.rootPath,
      sessionWorkspace: workspace,
      surface: 'agent',
      requiredDirectActionIds: ['projects.script.run', 'projects.compute.exec'],
      deps: {
        executeActionByToolName: bridge.executeActionByToolName,
        changeTitle: async () => ({ success: true }),
      },
    });
    expect(scriptRunResult).toMatchObject({ ok: true, result: { accepted: true, actionId: 'projects.script.run' } });

    const computeExecResult = await dispatchBuiltInHappierTool({
      toolName: 'projects_compute_exec',
      args: { executable: 'pnpm', argv: ['test'], cwd: '/repo', env: { CI: '1' } },
      sessionId: 'session-1',
      sessionMachineId: workspace.machineId,
      sessionRootPath: workspace.rootPath,
      sessionWorkspace: workspace,
      surface: 'agent',
      requiredDirectActionIds: ['projects.script.run', 'projects.compute.exec'],
      deps: {
        executeActionByToolName: bridge.executeActionByToolName,
        changeTitle: async () => ({ success: true }),
      },
    });
    expect(computeExecResult).toMatchObject({ ok: true, result: { accepted: true, actionId: 'projects.compute.exec' } });

    expect(executed).toEqual([
      {
        actionId: 'projects.script.run',
        input: { workspace, selection: { kind: 'named', name: 'test' } },
      },
      {
        actionId: 'projects.compute.exec',
        input: { workspace, executable: 'pnpm', argv: ['test'], cwd: '/repo', env: { CI: '1' } },
      },
    ]);
  });

  it('executes advertised CLI commands end-to-end without --workspace-json in Session MCP and standalone checkouts, and fails closed outside a checkout', async () => {
    const stdoutChunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: unknown,
      encodingOrCb?: unknown,
      maybeCb?: unknown,
    ) => {
      stdoutChunks.push(String(chunk));
      const cb = typeof encodingOrCb === 'function' ? encodingOrCb : maybeCb;
      if (typeof cb === 'function') (cb as (err?: Error | null) => void)(null);
      return true;
    }) as typeof process.stdout.write);

    try {

    const scriptCommand = findCompiledActionCliCommand(['project', 'script', 'run', 'test'])!;
    const execCommand = findCompiledActionCliCommand(['project', 'compute', 'exec', '--', 'pnpm', 'test'])!;

    // 1. Inside Session MCP: workspace is omitted locally so Session MCP fills defaultSessionWorkspace.
    const mcpCalls: Array<Readonly<{ actionId: string; input: unknown }>> = [];
    await runCompiledActionCliCommand({
      command: scriptCommand,
      argv: ['project', 'script', 'run', 'test', '--on', 'worker-1', '--json'],
      deps: {
        hasSessionMcpContextFn: () => true,
        executeSessionMcpActionFn: async (actionId, input) => {
          mcpCalls.push({ actionId, input });
          return { ok: true, result: { ok: true } };
        },
      },
    });
    await runCompiledActionCliCommand({
      command: execCommand,
      argv: ['project', 'compute', 'exec', '--on', 'worker-1', '--', 'pnpm', 'test', '--json'],
      deps: {
        hasSessionMcpContextFn: () => true,
        getCwdFn: () => '/repo/apps/cli',
        executeSessionMcpActionFn: async (actionId, input) => {
          mcpCalls.push({ actionId, input });
          return { ok: true, result: { ok: true } };
        },
      },
    });
    expect(mcpCalls).toEqual([
      {
        actionId: 'projects.script.run',
        input: {
          selection: { kind: 'named', name: 'test' },
          choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } },
        },
      },
      {
        actionId: 'projects.compute.exec',
        input: {
          executable: 'pnpm',
          argv: ['test', '--json'],
          cwd: '/repo/apps/cli',
          choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } },
        },
      },
    ]);

    // 2. Standalone CLI inside a registered checkout: resolves workspace from cwd and executes canonically.
    const standaloneCalls: Array<Readonly<{ actionId: string; input: unknown }>> = [];
    const fakeCredentials = {
      token: 'standalone-token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32) },
    };
    const standaloneDeps = {
      hasSessionMcpContextFn: () => false,
      getCwdFn: () => '/repo/apps/cli',
      readCredentialsFn: async () => fakeCredentials,
      createServerFeaturesSnapshotStoreFn: () => ({
        refresh: async () => ({ status: 'ready' as const, features: { features: {}, capabilities: {} } }),
        getSnapshot: () => undefined,
      }) as never,
      resolveWorkspaceForCwdFn: async () => ({ ok: true as const, workspace }),
      createExecutorFn: async () => ({
        execute: async (actionId: string, input: unknown) => {
          standaloneCalls.push({ actionId, input });
          return { ok: true as const, result: { ok: true } };
        },
        resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
      }),
    };

    await runCompiledActionCliCommand({
      command: scriptCommand,
      argv: ['project', 'script', 'run', 'test', '--on', 'worker-nl1', '--json'],
      deps: standaloneDeps,
    });
    await runCompiledActionCliCommand({
      command: execCommand,
      argv: ['project', 'compute', 'exec', '--json', '--', 'pnpm', 'typecheck'],
      deps: standaloneDeps,
    });
    expect(standaloneCalls).toEqual([
      {
        actionId: 'projects.script.run',
        input: {
          workspace,
          selection: { kind: 'named', name: 'test' },
          choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-nl1' } },
        },
      },
      {
        actionId: 'projects.compute.exec',
        input: {
          workspace,
          executable: 'pnpm',
          argv: ['typecheck'],
          cwd: '/repo/apps/cli',
        },
      },
    ]);

    // 3. Standalone CLI outside a registered checkout: fails closed without invoking executor.
    const outsideCalls: unknown[] = [];
    stdoutChunks.length = 0;
    await runCompiledActionCliCommand({
      command: scriptCommand,
      argv: ['project', 'script', 'run', 'test', '--json'],
      deps: {
        ...standaloneDeps,
        resolveWorkspaceForCwdFn: async () => ({
          ok: false as const,
          errorCode: 'invalid_arguments',
          errorMessage: 'No registered project checkout found for the current directory.',
        }),
        createExecutorFn: async () => ({
          execute: async (actionId: string, input: unknown) => {
            outsideCalls.push({ actionId, input });
            return { ok: true as const, result: { ok: true } };
          },
          resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
        }),
      },
    });
    expect(outsideCalls).toEqual([]);
    expect(JSON.parse(stdoutChunks.join(''))).toMatchObject({
      ok: false,
      error: { code: 'invalid_arguments' },
    });
    } finally {
      writeSpy.mockRestore();
      process.exitCode = undefined;
    }
  });

  it('fails closed in resolveDefaultCliWorkspaceForCwd when --machine-id differs from the local registered machine', async () => {
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID']);
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-ws-cwd-'));
    try {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: 'home-1' });
      reloadConfiguration();
      await updateMachineRegistration(() => ({ machineId: 'laptop-1', accountId: 'acct-1' }), 'home-1');

      const token = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: 'acct-1' })).toString('base64url')}.sig`;
      const credentials = { token, encryption: null };
      const remoteRef = { id: 'ws-remote', serverId: 'home-1', machineId: 'remote-1', rootPath: '/repo', createdAtMs: 1, projectKey: 'proj' };
      const localRef = { id: 'ws-local', serverId: 'home-1', machineId: 'laptop-1', rootPath: '/repo', createdAtMs: 1, projectKey: 'proj' };
      const rows = [remoteRef, localRef].map((value) => {
        const key = { kind: 'workspace-ref', serverId: 'home-1', id: value.id };
        return { key, revision: 1, content: { t: 'plain', v: { key, value } } };
      });
      const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
      const postSpy = vi.spyOn(axios, 'post').mockImplementation(async (url, body) =>
        projectAccountRowsReadHttpResponse(rows, String(url), body));

      // Explicit remote --machine-id must fail closed before matching local cwd against remote checkouts.
      const remoteAttempt = await resolveDefaultCliWorkspaceForCwd({
        cwd: '/repo/apps/cli',
        credentials,
        serverId: 'home-1',
        serverIdentityId: 'home-1',
        serverApiUrl: 'https://home.example',
        machineId: 'remote-1',
      });
      expect(remoteAttempt).toMatchObject({ ok: false, errorCode: 'invalid_arguments' });
      expect(postSpy).not.toHaveBeenCalled();

      // Matching local --machine-id resolves the local checkout normally.
      const localAttempt = await resolveDefaultCliWorkspaceForCwd({
        cwd: '/repo/apps/cli',
        credentials,
        serverId: 'home-1',
        serverIdentityId: 'home-1',
        serverApiUrl: 'https://home.example',
        machineId: 'laptop-1',
      });
      expect(localAttempt).toEqual({
        ok: true,
        workspace: { serverId: 'home-1', workspaceId: 'ws-local', machineId: 'laptop-1', rootPath: '/repo' },
      });
      expect(getSpy).toHaveBeenCalled();
    } finally {
      envScope.restore();
      reloadConfiguration();
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('supports --pool, rejects conflicting placement flags, and preserves compute cwd spelling', async () => {
    const poolId = '00000000-0000-4000-8000-000000000001';
    const scriptOnPool = composeCommand([
      'project', 'script', 'run', 'test',
      '--pool', poolId,
      '--workspace-json', JSON.stringify(workspace),
    ]);
    expect(scriptOnPool).toMatchObject({
      ok: true,
      input: {
        workspace,
        selection: { kind: 'named', name: 'test' },
        choice: { kind: 'workers', destination: { kind: 'pool', poolId, selection: 'automatic' } },
      },
    });

    const execOnPoolWithRelCwd = composeCommand([
      'project', 'compute', 'exec',
      '--pool', poolId,
      '--cwd', 'apps/cli',
      '--workspace-json', JSON.stringify(workspace),
      '--', 'pnpm', 'test',
    ]);
    expect(execOnPoolWithRelCwd).toMatchObject({
      ok: true,
      input: {
        workspace,
        executable: 'pnpm',
        argv: ['test'],
        cwd: '/repo/apps/cli',
        choice: { kind: 'workers', destination: { kind: 'pool', poolId, selection: 'automatic' } },
      },
    });

    // Rejects conflicting --pool with --on or --choice-json.
    expect(composeCommand([
      'project', 'compute', 'exec', '--pool', poolId, '--on', 'worker-1',
      '--workspace-json', JSON.stringify(workspace), '--', 'echo', 'hi',
    ]).ok).toBe(false);
    expect(composeCommand([
      'project', 'script', 'run', 'test', '--pool', poolId,
      '--choice-json', JSON.stringify({ kind: 'primary' }),
      '--workspace-json', JSON.stringify(workspace),
    ]).ok).toBe(false);

    // Rejects relative --cwd escaping workspace.rootPath.
    expect(composeCommand([
      'project', 'compute', 'exec', '--cwd', '../escape',
      '--workspace-json', JSON.stringify(workspace), '--', 'pwd',
    ]).ok).toBe(false);

    // Contextual binding resolves relative cwd against defaultSessionWorkspace.rootPath.
    const bound = bindContextualActionToolInput({
      actionId: 'projects.compute.exec',
      input: { executable: 'pwd', argv: [], cwd: './subdir' },
      context: { defaultSessionWorkspace: workspace },
    });
    expect(bound).toMatchObject({ workspace, cwd: '/repo/subdir' });

    // Standalone CLI resolves relative --cwd after inferring workspace from cwd, and rejects traversal.
    for (const cwd of ['notes ', '/repo/notes ']) {
      expect.soft(composeCommand([
        'project', 'compute', 'exec', '--cwd', cwd,
        '--workspace-json', JSON.stringify(workspace), '--', 'pwd',
      ])).toMatchObject({ ok: true, input: { cwd: '/repo/notes ' } });
    }
    const execCommand = findCompiledActionCliCommand(['project', 'compute', 'exec', '--', 'pwd'])!;
    const calls: Array<Readonly<{ actionId: string; input: unknown }>> = [];
    const stdoutChunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, encOrCb?: unknown, maybeCb?: unknown) => {
      stdoutChunks.push(String(chunk));
      const cb = typeof encOrCb === 'function' ? encOrCb : maybeCb;
      if (typeof cb === 'function') (cb as (err?: Error | null) => void)(null);
      return true;
    }) as typeof process.stdout.write);
    const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fakeCredentials = { token: 't', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
      const baseDeps = {
        hasSessionMcpContextFn: () => false,
        getCwdFn: () => '/repo',
        readCredentialsFn: async () => fakeCredentials,
        createServerFeaturesSnapshotStoreFn: () => ({
          refresh: async () => ({ status: 'ready' as const, features: { features: {}, capabilities: {} } }),
          getSnapshot: () => undefined,
        }) as never,
        resolveWorkspaceForCwdFn: async () => ({ ok: true as const, workspace }),
        createExecutorFn: async () => ({
          execute: async (actionId: string, input: unknown) => {
            calls.push({ actionId, input });
            return { ok: true as const, result: { ok: true } };
          },
          resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
        }),
      };
      for (const cwd of ['subdir', 'notes ', '/repo/notes ']) {
        await runCompiledActionCliCommand({
          command: execCommand,
          argv: ['project', 'compute', 'exec', '--cwd', cwd, '--json', '--', 'pwd'],
          deps: baseDeps,
        });
      }
      expect(calls).toEqual(['/repo/subdir', '/repo/notes ', '/repo/notes '].map(cwd => ({
        actionId: 'projects.compute.exec',
        input: { workspace, executable: 'pwd', argv: [], cwd },
      })));

      calls.length = 0;
      stdoutChunks.length = 0;
      await runCompiledActionCliCommand({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--cwd', '../outside', '--json', '--', 'pwd'],
        deps: baseDeps,
      });
      expect(calls).toEqual([]);
      expect(JSON.parse(stdoutChunks.join(''))).toMatchObject({ ok: false, error: { code: 'outside_root' } });
    } finally {
      writeSpy.mockRestore();
      stderrSpy.mockRestore();
      process.exitCode = undefined;
    }
  });

  it('auto-waits, streams multi-page output to stdout without JSON wrapper, propagates real exit codes, honors --no-wait, and exits 3 on non-interactive approval pending', async () => {
    const execCommand = findCompiledActionCliCommand(['project', 'compute', 'exec', '--', 'echo', 'hi'])!;
    const scriptCommand = findCompiledActionCliCommand(['project', 'script', 'run', 'qa-witness'])!;
    const stdoutChunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, encOrCb?: unknown, maybeCb?: unknown) => {
      stdoutChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
      const cb = typeof encOrCb === 'function' ? encOrCb : maybeCb;
      if (typeof cb === 'function') (cb as (err?: Error | null) => void)(null);
      return true;
    }) as typeof process.stdout.write);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const makeOperation = (overrides: Readonly<{
      actionId?: string;
      state: 'accepted' | 'succeeded' | 'failed' | 'cancelled';
      exitCode?: number;
      terminalId?: string;
      error?: { errorCode: string; error: string };
    }>) => ({
      version: 1,
      operationId: 'op-1',
      revision: overrides.state === 'accepted' ? 1 : 2,
      actionId: overrides.actionId ?? 'projects.compute.exec',
      state: overrides.state,
      scope: { accountId: 'acct-1', machineId: 'worker-1' },
      title: 'Run command',
      createdAt: 1000,
      ...(overrides.state === 'accepted' ? {} : { startedAt: 1001, settledAt: 1005 }),
      ...(overrides.error ? { error: overrides.error } : {}),
      domainRef: {
        kind: 'projectCommand',
        purpose: overrides.actionId === 'projects.script.run' ? 'script' : 'exec',
        serverId: workspace.serverId,
        machineId: 'worker-1',
        workspaceRefId: workspace.workspaceId,
        cwd: '/repo',
        ...(overrides.terminalId ? { terminalId: overrides.terminalId } : {}),
        ...(overrides.exitCode !== undefined ? { exitCode: overrides.exitCode } : {}),
      },
      cancellation: 'supported',
    });

    const page1Bytes = Buffer.from('out-line\n', 'utf8');
    const page2Bytes = Buffer.from('err-line\n', 'utf8');
    const fakeCredentials = { token: 't', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };

    const runScenario = async (params: Readonly<{
      command: typeof execCommand;
      argv: readonly string[];
      settledState: 'succeeded' | 'failed' | 'cancelled';
      exitCode?: number;
      approvalPending?: boolean;
      error?: { errorCode: string; error: string };
    }>) => {
      stdoutChunks.length = 0;
      process.exitCode = undefined;
      const seenActions: Array<Readonly<{ actionId: string; input: unknown }>> = [];
      await runCompiledActionCliCommand({
        command: params.command,
        argv: params.argv,
        deps: {
          hasSessionMcpContextFn: () => false,
          getCwdFn: () => '/repo',
          readCredentialsFn: async () => fakeCredentials,
          createServerFeaturesSnapshotStoreFn: () => ({
            refresh: async () => ({ status: 'ready' as const, features: { features: {}, capabilities: {} } }),
            getSnapshot: () => undefined,
          }) as never,
          resolveWorkspaceForCwdFn: async () => ({ ok: true as const, workspace }),
          createExecutorFn: async () => ({
            execute: async (actionId: string, input: unknown) => {
              seenActions.push({ actionId, input });
              if (actionId === 'projects.compute.exec' || actionId === 'projects.script.run') {
                if (params.approvalPending) {
                  return { ok: true as const, result: { kind: 'approval_request_created', artifactId: 'approval-99' } };
                }
                return { ok: true as const, result: { operation: makeOperation({ actionId, state: 'accepted' }) } };
              }
              if (actionId === 'action.operations.get') {
                return {
                  ok: true as const,
                  result: {
                    kind: 'found',
                    operation: makeOperation({
                      actionId: params.command.actionId,
                      state: params.settledState,
                      terminalId: params.exitCode !== undefined ? 'term-1' : undefined,
                      exitCode: params.exitCode,
                      error: params.error,
                    }),
                  },
                };
              }
              if (actionId === 'projects.execution.output.read') {
                const offset = (input as { byteOffset: number }).byteOffset;
                if (offset === 0) {
                  return {
                    ok: true as const,
                    result: {
                      ok: true,
                      terminalId: 'term-1',
                      frames: [{
                        t: 'bytes', terminalId: 'term-1', seq: 0, byteOffset: 0,
                        byteLength: page1Bytes.byteLength, encoding: 'base64',
                        data: encodeTerminalStreamBytes(page1Bytes),
                      }],
                      nextByteOffset: page1Bytes.byteLength,
                      availableByteOffset: page1Bytes.byteLength + page2Bytes.byteLength,
                      droppedBeforeByteOffset: 0,
                      done: true,
                    },
                  };
                }
                return {
                  ok: true as const,
                  result: {
                    ok: true,
                    terminalId: 'term-1',
                    frames: [{
                      t: 'bytes', terminalId: 'term-1', seq: 1, byteOffset: page1Bytes.byteLength,
                      byteLength: page2Bytes.byteLength, encoding: 'base64',
                      data: encodeTerminalStreamBytes(page2Bytes),
                    }],
                    nextByteOffset: page1Bytes.byteLength + page2Bytes.byteLength,
                    availableByteOffset: page1Bytes.byteLength + page2Bytes.byteLength,
                    droppedBeforeByteOffset: 0,
                    done: true,
                  },
                };
              }
              throw new Error(`Unexpected action: ${actionId}`);
            },
            resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
          }),
        },
      });
      return { stdout: stdoutChunks.join(''), exitCode: process.exitCode, seenActions };
    };

    try {
      // 1. Failing remote command (exit 7): drains both output pages and exits 7 (no JSON wrapper!).
      const exit7 = await runScenario({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--', 'sh', '-c', 'exit 7'],
        settledState: 'failed',
        exitCode: 7,
        error: { errorCode: 'command_failed', error: 'Exited with code 7' },
      });
      expect(exit7.stdout).toBe('out-line\nerr-line\n');
      expect(exit7.exitCode).toBe(7);
      expect(exit7.seenActions.map(a => a.actionId)).toEqual([
        'projects.compute.exec',
        'action.operations.get',
        'projects.execution.output.read',
        'projects.execution.output.read',
      ]);
      expect(exit7.seenActions[1]!.input).toMatchObject({
        serverId: workspace.serverId,
        machineId: 'worker-1',
        operationId: 'op-1',
        waitForTerminal: true,
        includeSetupReview: true,
      });

      // 2. Succeeded script run (exit 0): drains output and exits 0.
      const scriptOk = await runScenario({
        command: scriptCommand,
        argv: ['project', 'script', 'run', 'qa-witness'],
        settledState: 'succeeded',
        exitCode: 0,
      });
      expect(scriptOk.stdout).toBe('out-line\nerr-line\n');
      expect(scriptOk.exitCode).toBe(0);

      // 3. Cancelled without numeric exit code -> exits 1.
      const cancelled = await runScenario({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--', 'sleep', '60'],
        settledState: 'cancelled',
      });
      expect(cancelled.exitCode).toBe(1);

      // 4. --no-wait skips action.operations.get and output drain.
      const noWait = await runScenario({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--no-wait', '--', 'echo', 'bg'],
        settledState: 'succeeded',
        exitCode: 0,
      });
      expect(noWait.seenActions.map(a => a.actionId)).toEqual(['projects.compute.exec']);
      expect(noWait.exitCode ?? 0).toBe(0);

      // 5. Non-interactive pending approval sets exit code 3 (approval_waiting), not 0!
      const pending = await runScenario({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--', 'echo', 'needs-approval'],
        settledState: 'succeeded',
        approvalPending: true,
      });
      expect(pending.exitCode).toBe(3);

      // 6. --json remains backwards-compatible: returns envelope without waiting.
      const jsonMode = await runScenario({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--json', '--', 'echo', 'json'],
        settledState: 'succeeded',
        exitCode: 0,
      });
      expect(jsonMode.seenActions.map(a => a.actionId)).toEqual(['projects.compute.exec']);
      expect(JSON.parse(jsonMode.stdout)).toMatchObject({ ok: true, data: { operation: { operationId: 'op-1', state: 'accepted' } } });
    } finally {
      writeSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
      process.exitCode = undefined;
    }
  });

  it('rejects absolute and drive-relative out-of-root --cwd pre-approval in CLI binders, standalone CLI, and MCP executor bridge', async () => {
    // 1. CLI binder rejects absolute & drive-relative escapes when --workspace-json is supplied.
    for (const badCwd of ['/etc/passwd', '/repo/../etc/passwd', 'C:foo', 'C:']) {
      expect(composeCommand([
        'project', 'compute', 'exec', '--cwd', badCwd,
        '--workspace-json', JSON.stringify(workspace), '--', 'pwd',
      ]).ok, badCwd).toBe(false);
    }

    // 2. Standalone CLI rejects absolute & drive-relative escapes after resolving workspace from cwd.
    const execCommand = findCompiledActionCliCommand(['project', 'compute', 'exec', '--', 'pwd'])!;
    const calls: unknown[] = [];
    const stdoutChunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, encOrCb?: unknown, maybeCb?: unknown) => {
      stdoutChunks.push(String(chunk));
      const cb = typeof encOrCb === 'function' ? encOrCb : maybeCb;
      if (typeof cb === 'function') (cb as (err?: Error | null) => void)(null);
      return true;
    }) as typeof process.stdout.write);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fakeCredentials = { token: 't', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
      const deps = {
        hasSessionMcpContextFn: () => false,
        getCwdFn: () => '/repo',
        readCredentialsFn: async () => fakeCredentials,
        createServerFeaturesSnapshotStoreFn: () => ({
          refresh: async () => ({ status: 'ready' as const, features: { features: {}, capabilities: {} } }),
          getSnapshot: () => undefined,
        }) as never,
        resolveWorkspaceForCwdFn: async () => ({ ok: true as const, workspace }),
        createExecutorFn: async () => ({
          execute: async (actionId: string, input: unknown) => {
            calls.push({ actionId, input });
            return { ok: true as const, result: { ok: true } };
          },
          resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
        }),
      };
      for (const [badCwd, expectedCode] of [
        ['/etc/passwd', 'outside_root'],
        ['/repo/../etc/passwd', 'outside_root'],
        ['C:foo', 'invalid_arguments'],
      ] as const) {
        stdoutChunks.length = 0;
        await runCompiledActionCliCommand({
          command: execCommand,
          argv: ['project', 'compute', 'exec', '--cwd', badCwd, '--json', '--', 'pwd'],
          deps,
        });
        expect(calls, badCwd).toEqual([]);
        expect(JSON.parse(stdoutChunks.join('')), badCwd).toMatchObject({ ok: false, error: { code: expectedCode } });
      }
    } finally {
      writeSpy.mockRestore();
      errSpy.mockRestore();
      process.exitCode = undefined;
    }

    // 3. ActionToolExecutorBridge rejects out-of-root cwd pre-approval for BOTH direct tool and action_execute.
    const executed: unknown[] = [];
    const bridge = createActionToolExecutorBridge({
      surface: 'agent',
      requiredDirectActionIds: ['projects.compute.exec'],
      defaultSessionMachineId: workspace.machineId,
      defaultSessionRootPath: workspace.rootPath,
      defaultSessionWorkspace: workspace,
      executor: {
        execute: async (actionId, input) => {
          executed.push({ actionId, input });
          return { ok: true, result: { accepted: true } };
        },
      },
    });
    for (const badCwd of ['../secret', '/etc/passwd', '/repo/../etc/passwd']) {
      const directRes = await bridge.executeActionByToolName(
        'projects_compute_exec',
        { executable: 'pwd', argv: [], cwd: badCwd },
        'session-1',
      );
      expect(directRes, `direct:${badCwd}`).toMatchObject({ ok: false, errorCode: 'outside_root' });

      const genericRes = await bridge.executeActionByToolName(
        'action_execute',
        { actionId: 'projects.compute.exec', input: { executable: 'pwd', argv: [], cwd: badCwd } },
        'session-1',
      );
      expect(genericRes, `action_execute:${badCwd}`).toMatchObject({ ok: false, errorCode: 'outside_root' });
    }
    const driveRelativeRes = await bridge.executeActionByToolName(
      'projects_compute_exec',
      { executable: 'pwd', argv: [], cwd: 'C:foo' },
      'session-1',
    );
    expect(driveRelativeRes).toMatchObject({ ok: false, errorCode: 'invalid_action_input' });
    expect(executed).toEqual([]);
  });

  it('preserves compute cwd spelling in the direct and generic agent tools on a spaced checkout', async () => {
    const spacedWorkspace = { ...workspace, rootPath: '/repo ' };
    const resolved = resolveSessionDefaultWorkspaceAddress({
      serverId: spacedWorkspace.serverId,
      metadata: { workspaceId: spacedWorkspace.workspaceId, machineId: spacedWorkspace.machineId, path: spacedWorkspace.rootPath },
    });
    expect.soft(resolved).toEqual(spacedWorkspace);
    const executed: unknown[] = [];
    const bridge = createActionToolExecutorBridge({
      surface: 'agent',
      requiredDirectActionIds: ['projects.compute.exec'],
      defaultSessionWorkspace: spacedWorkspace,
      executor: {
        execute: async (actionId, input) => {
          executed.push(getActionSpec(actionId).inputSchema.parse(input));
          return { ok: true, result: { accepted: true } };
        },
      },
    });
    const input = { executable: 'pwd', argv: [] };
    expect.soft(await bridge.executeActionByToolName(
      'projects_compute_exec', { ...input, cwd: 'notes ' }, 'session-1',
    )).toMatchObject({ ok: true });
    expect.soft(await bridge.executeActionByToolName(
      'action_execute', { actionId: 'projects.compute.exec', input: { ...input, cwd: '/repo /notes ' } }, 'session-1',
    )).toMatchObject({ ok: true });
    expect.soft(await bridge.executeActionByToolName(
      'projects_compute_exec', { ...input, cwd: '/repo/notes ' }, 'session-1',
    )).toMatchObject({ ok: false, errorCode: 'outside_root' });
    expect(executed).toEqual([
      { ...input, workspace: spacedWorkspace, cwd: '/repo /notes ' },
      { ...input, workspace: spacedWorkspace, cwd: '/repo /notes ' },
    ]);
  });

  it('prevents cross-Home fallback in resolveSessionDefaultWorkspaceAddress when profile Home identity is known or snapshot scope mismatches', async () => {
    const otherHomeRef = {
      id: 'ws-other',
      serverId: 'srv_other_home',
      machineId: 'machine-1',
      rootPath: '/repo',
      createdAtMs: 1,
      projectKey: 'proj-other',
    };
    // Profile's canonical Home identity is explicitly known to be srv_my_home: MUST NOT match srv_other_home.
    expect(resolveSessionDefaultWorkspaceAddress({
      serverId: 'my-profile',
      profileHomeIdentityId: 'srv_my_home',
      machineId: 'machine-1',
      rootPath: '/repo',
      workspaceRefs: [otherHomeRef],
    })).toBeNull();

    // Snapshot scope belongs to a different local profile: MUST NOT cross-match.
    expect(resolveSessionDefaultWorkspaceAddress({
      serverId: 'my-profile',
      workspaceRefsScopeKey: 'other-profile:acct-1',
      machineId: 'machine-1',
      rootPath: '/repo',
      workspaceRefs: [otherHomeRef],
    })).toBeNull();

    // Same local profile scope with no known Home identity yet: unambiguous srv_ match still works.
    expect(resolveSessionDefaultWorkspaceAddress({
      serverId: 'my-profile',
      workspaceRefsScopeKey: 'my-profile:acct-1',
      machineId: 'machine-1',
      rootPath: '/repo',
      workspaceRefs: [otherHomeRef],
    })).toEqual({
      serverId: 'srv_other_home',
      workspaceId: 'ws-other',
      machineId: 'machine-1',
      rootPath: '/repo',
    });

    // Persisted settings.json homeConnectionDescriptor for the local profile pins matching to ONLY that Home!
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-m1-profile-'));
    try {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();
      await writeFile(join(homeDir, 'settings.json'), JSON.stringify({
        schemaVersion: 6,
        activeServerId: 'my-profile',
        servers: {
          'my-profile': {
            id: 'my-profile',
            name: 'My Home',
            serverUrl: 'https://my-home.example',
            webappUrl: 'https://my-home.example',
            createdAt: 1,
            updatedAt: 1,
            homeConnectionDescriptorAuthority: 'exact',
            homeConnectionDescriptor: {
              v: 1,
              homeServerIdentityId: 'srv_saved_home',
              canonicalServerUrl: 'https://my-home.example',
              revision: 1,
              endpoints: [{ kind: 'https', url: 'https://my-home.example' }],
            },
          },
        },
      }), 'utf8');

      // Does NOT cross-match srv_other_home because my-profile belongs to srv_saved_home!
      expect(resolveSessionDefaultWorkspaceAddress({
        serverId: 'my-profile',
        machineId: 'machine-1',
        rootPath: '/repo',
        workspaceRefs: [otherHomeRef],
      })).toBeNull();

      // Matches srv_saved_home directly even when another Home also has a checkout at the same rootPath!
      const savedHomeRef = { ...otherHomeRef, id: 'ws-saved', serverId: 'srv_saved_home' };
      expect(resolveSessionDefaultWorkspaceAddress({
        serverId: 'my-profile',
        machineId: 'machine-1',
        rootPath: '/repo',
        workspaceRefs: [otherHomeRef, savedHomeRef],
      })).toEqual({
        serverId: 'srv_saved_home',
        workspaceId: 'ws-saved',
        machineId: 'machine-1',
        rootPath: '/repo',
      });
    } finally {
      envScope.restore();
      reloadConfiguration();
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('handles setup review holds, MAX_OUTPUT_DRAIN_PAGES truncation notices, and outcome_uncertain exit code 5 in CLI auto-wait', async () => {
    const execCommand = findCompiledActionCliCommand(['project', 'compute', 'exec', '--', 'echo', 'hi'])!;
    const stdoutChunks: string[] = [];
    const stderrLines: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, encOrCb?: unknown, maybeCb?: unknown) => {
      stdoutChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
      const cb = typeof encOrCb === 'function' ? encOrCb : maybeCb;
      if (typeof cb === 'function') (cb as (err?: Error | null) => void)(null);
      return true;
    }) as typeof process.stdout.write);
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      stderrLines.push(args.map(String).join(' '));
    });
    const fakeCredentials = { token: 't', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
    const baseDeps = {
      hasSessionMcpContextFn: () => false,
      getCwdFn: () => '/repo',
      readCredentialsFn: async () => fakeCredentials,
      createServerFeaturesSnapshotStoreFn: () => ({
        refresh: async () => ({ status: 'ready' as const, features: { features: {}, capabilities: {} } }),
        getSnapshot: () => undefined,
      }) as never,
      resolveWorkspaceForCwdFn: async () => ({ ok: true as const, workspace }),
    };

    try {
      // 1. Setup review hold: action.operations.get receives includeSetupReview: true and exits 3.
      process.exitCode = undefined;
      stderrLines.length = 0;
      const setupGetInputs: unknown[] = [];
      await runCompiledActionCliCommand({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--', 'echo', 'hi'],
        deps: {
          ...baseDeps,
          createExecutorFn: async () => ({
            execute: async (actionId: string, input: unknown) => {
              if (actionId === 'projects.compute.exec') {
                return {
                  ok: true as const,
                  result: {
                    operation: {
                      version: 1, operationId: 'op-setup', revision: 1, actionId, state: 'accepted',
                      scope: { accountId: 'acct-1', machineId: 'worker-1' }, title: 'Run', createdAt: 1,
                      domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: workspace.serverId, machineId: 'worker-1', workspaceRefId: workspace.workspaceId, cwd: '/repo' },
                      cancellation: 'supported',
                    },
                  },
                };
              }
              if (actionId === 'action.operations.get') {
                setupGetInputs.push(input);
                return {
                  ok: true as const,
                  result: {
                    kind: 'found',
                    operation: {
                      version: 1, operationId: 'op-setup', revision: 2, actionId: 'projects.compute.exec', state: 'running',
                      scope: { accountId: 'acct-1', machineId: 'worker-1' }, title: 'Run', createdAt: 1, startedAt: 2,
                      setupReview: {
                        kind: 'pendingApproval',
                        code: 'project_setup_consent_required',
                        reviewedEffect: { steps: [] },
                        reviewedEffectDigest: 'digest-1',
                      },
                      domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: workspace.serverId, machineId: 'worker-1', workspaceRefId: workspace.workspaceId, cwd: '/repo' },
                      cancellation: 'supported',
                    },
                  },
                };
              }
              throw new Error(`Unexpected action: ${actionId}`);
            },
            resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
          }),
        },
      });
      expect(setupGetInputs[0]).toMatchObject({ waitForTerminal: true, includeSetupReview: true });
      expect(process.exitCode).toBe(3);

      // 2. Outcome uncertain observation sets exit code 5 (finiteActionExitCode('outcome_uncertain')).
      for (const obsKind of ['outcome_uncertain', 'stop_unconfirmed'] as const) {
        process.exitCode = undefined;
        stderrLines.length = 0;
        await runCompiledActionCliCommand({
          command: execCommand,
          argv: ['project', 'compute', 'exec', '--', 'echo', 'hi'],
          deps: {
            ...baseDeps,
            createExecutorFn: async () => ({
              execute: async (actionId: string) => {
                if (actionId === 'projects.compute.exec') {
                  return {
                    ok: true as const,
                    result: {
                      operation: {
                        version: 1, operationId: 'op-unc', revision: 1, actionId, state: 'accepted',
                        scope: { accountId: 'acct-1', machineId: 'worker-1' }, title: 'Run', createdAt: 1,
                        domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: workspace.serverId, machineId: 'worker-1', workspaceRefId: workspace.workspaceId, cwd: '/repo' },
                        cancellation: 'supported',
                      },
                    },
                  };
                }
                return {
                  ok: true as const,
                  result: {
                    kind: 'found',
                    operation: {
                      version: 1, operationId: 'op-unc', revision: 2, actionId: 'projects.compute.exec', state: 'running',
                      scope: { accountId: 'acct-1', machineId: 'worker-1' }, title: 'Run', createdAt: 1, startedAt: 2,
                      observation: { kind: obsKind, code: 'daemon_restarted' },
                      error: { errorCode: 'action_outcome_unknown', error: 'Outcome uncertain' },
                      domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: workspace.serverId, machineId: 'worker-1', workspaceRefId: workspace.workspaceId, cwd: '/repo' },
                      cancellation: 'supported',
                    },
                  },
                };
              },
              resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
            }),
          },
        });
        expect(process.exitCode, obsKind).toBe(5);
      }

      // 3. Output drain hitting MAX_OUTPUT_DRAIN_PAGES prints a clear truncation notice to stderr.
      process.exitCode = undefined;
      stderrLines.length = 0;
      stdoutChunks.length = 0;
      const chunkBytes = Buffer.from('x', 'utf8');
      await runCompiledActionCliCommand({
        command: execCommand,
        argv: ['project', 'compute', 'exec', '--', 'yes'],
        deps: {
          ...baseDeps,
          createExecutorFn: async () => ({
            execute: async (actionId: string, input: unknown) => {
              if (actionId === 'projects.compute.exec') {
                return {
                  ok: true as const,
                  result: {
                    operation: {
                      version: 1, operationId: 'op-big', revision: 1, actionId, state: 'accepted',
                      scope: { accountId: 'acct-1', machineId: 'worker-1' }, title: 'Run', createdAt: 1,
                      domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: workspace.serverId, machineId: 'worker-1', workspaceRefId: workspace.workspaceId, cwd: '/repo' },
                      cancellation: 'supported',
                    },
                  },
                };
              }
              if (actionId === 'action.operations.get') {
                return {
                  ok: true as const,
                  result: {
                    kind: 'found',
                    operation: {
                      version: 1, operationId: 'op-big', revision: 2, actionId: 'projects.compute.exec', state: 'succeeded',
                      scope: { accountId: 'acct-1', machineId: 'worker-1' }, title: 'Run', createdAt: 1, startedAt: 2, settledAt: 3,
                      domainRef: { kind: 'projectCommand', purpose: 'exec', serverId: workspace.serverId, machineId: 'worker-1', workspaceRefId: workspace.workspaceId, cwd: '/repo', terminalId: 'term-big', exitCode: 0 },
                      cancellation: 'supported',
                    },
                  },
                };
              }
              const offset = (input as { byteOffset: number }).byteOffset;
              return {
                ok: true as const,
                result: {
                  ok: true,
                  terminalId: 'term-big',
                  frames: [{
                    t: 'bytes', terminalId: 'term-big', seq: offset, byteOffset: offset,
                    byteLength: 1, encoding: 'base64', data: encodeTerminalStreamBytes(chunkBytes),
                  }],
                  nextByteOffset: offset + 1,
                  availableByteOffset: 2048,
                  droppedBeforeByteOffset: 0,
                  done: true,
                },
              };
            },
            resolveSessionTarget: async () => ({ ok: false as const, code: 'session_not_found' as const }),
          }),
        },
      });
      expect(stderrLines.some(line => /output truncated after 1024 bytes/i.test(line))).toBe(true);
    } finally {
      writeSpy.mockRestore();
      errSpy.mockRestore();
      process.exitCode = undefined;
    }
  });
});
