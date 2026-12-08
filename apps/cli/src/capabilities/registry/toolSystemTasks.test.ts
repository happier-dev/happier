import {
  SSH_TUNNEL_SYSTEM_TASK_KINDS,
  SYSTEM_TASK_PROTOCOL_VERSION,
} from '@happier-dev/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { describe, expect, it, vi } from 'vitest';
import { SystemTaskResultSchema } from '@happier-dev/protocol/system/tasks/spec';

import {
  createProtocolSystemTasksRunnerAdapter,
  createSystemTasksCapability,
} from './toolSystemTasks';
import { createDaemonSshTunnelEnsureTaskKind } from '../systemTasks/ssh/daemonSshTunnelSystemTasks';
import * as liveSystemTasksRunner from '../systemTasks/liveSystemTasksRunner';
import { createSystemTasksRunner } from '../systemTasks/systemTasksRunner';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';

async function waitForResult(
  capability: ReturnType<typeof createSystemTasksCapability>,
  taskId: string,
): Promise<unknown> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const polled = await capability.invoke?.({
      method: 'poll',
      params: { taskId, cursor: 0 },
    });
    if (polled?.ok === true) {
      const result = (polled.result as { result?: unknown }).result;
      if (result) return result;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for system task result: ${taskId}`);
}

describe('systemTasksCapability', () => {
  it('delivers an establishment secret only once to its exact pending prompt without retaining the response', async () => {
    const delivered: unknown[] = [];
    const runner = createSystemTasksRunner({ kinds: {} });
    await runner.startAdmitted({ taskId: 'establish-task', kind: 'remote.ssh.bootstrapMachine.v1', params: {} }, {
      async run(context) {
        for (const promptId of ['administrator-1', 'administrator-2']) {
          delivered.push(await context.prompt({ kind: 'administrator.establish', message: 'Establish reviewed administrator',
            data: { promptId, administratorUsername: 'operator' } }));
        }
        return { established: true };
      },
    });
    const capability = createSystemTasksCapability(createProtocolSystemTasksRunnerAdapter(runner));
    const answer = (promptId: unknown, password = 'private-establishment-password') => capability.invoke?.({ method: 'respond',
      params: { taskId: 'establish-task', expectedPromptKind: 'administrator.establish', expectedPromptId: promptId, answer: { password } } });
    expect(await answer(undefined)).toMatchObject({ ok: false, error: { code: 'no_prompt' } });
    expect(await answer('old-administrator')).toMatchObject({ ok: false, error: { code: 'no_prompt' } });
    expect(await answer(3)).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(delivered).toEqual([]);
    expect(await answer('administrator-1')).toMatchObject({ ok: true });
    expect(delivered).toEqual([{ password: 'private-establishment-password' }]);
    // Same kind, later prompt: the previous response must not answer it.
    expect(await answer('administrator-1')).toMatchObject({ ok: false, error: { code: 'no_prompt' } });
    expect(delivered).toHaveLength(1);
    const pending = await capability.invoke?.({ method: 'poll', params: { taskId: 'establish-task', cursor: 0 } });
    expect(JSON.stringify(pending)).not.toContain('private-establishment-password');
    expect(await answer('administrator-2', 'fresh-password')).toMatchObject({ ok: true });
    expect(delivered).toEqual([{ password: 'private-establishment-password' }, { password: 'fresh-password' }]);
    expect(await answer('administrator-2')).toMatchObject({ ok: false, error: { code: 'no_prompt' } });
    const coldSnapshot = JSON.parse(JSON.stringify(await capability.invoke?.({ method: 'poll', params: { taskId: 'establish-task', cursor: 0 } })));
    expect(coldSnapshot).toMatchObject({ ok: true, result: { pendingPrompt: null, result: { ok: true, data: { established: true } } } });
    expect(JSON.stringify(coldSnapshot)).not.toMatch(/private-establishment-password|fresh-password/);
  });
  it('refuses an establishment response after the task is cancelled', async () => {
    let delivered = false;
    const runner = createSystemTasksRunner({ kinds: {} });
    await runner.startAdmitted({ taskId: 'cancelled-establishment', kind: 'remote.ssh.bootstrapMachine.v1', params: {} }, {
      async run(context) {
        await context.prompt({ kind: 'administrator.establish', message: 'Establish reviewed administrator',
          data: { promptId: 'administrator-1', administratorUsername: 'operator' } });
        delivered = true;
        return { established: true };
      },
    });
    const capability = createSystemTasksCapability(createProtocolSystemTasksRunnerAdapter(runner));
    await runner.cancel({ taskId: 'cancelled-establishment' });
    expect(await capability.invoke?.({ method: 'respond', params: { taskId: 'cancelled-establishment',
      expectedPromptKind: 'administrator.establish', expectedPromptId: 'administrator-1', answer: { password: 'never-delivered' } } }))
      .toMatchObject({ ok: false, error: { code: 'no_prompt' } });
    expect(delivered).toBe(false);
  });
  it('waits for the same admitted task to settle and preserves terminal failure', async () => {
    let failRestart!: () => void;
    const restart = new Promise<void>((resolve) => { failRestart = resolve; });
    const runner = createSystemTasksRunner({ kinds: {
      'relay.runtime.restart.v1': { async run() { await restart; throw new Error('Runtime could not start'); } },
    } });
    const capability = createSystemTasksCapability(createProtocolSystemTasksRunnerAdapter(runner, { createTaskId: () => 'restart-task' }));
    await capability.invoke?.({ method: 'start', params: { spec: { protocolVersion: 1, kind: 'relay.runtime.restart.v1', params: {} } } });
    let settled = false;
    const waiting = capability.invoke?.({ method: 'wait', params: { taskId: 'restart-task' } }).then((result) => { settled = true; return result; });
    await Promise.resolve();
    expect(settled).toBe(false);
    failRestart();
    const waited = await waiting;
    expect(waited?.ok).toBe(true);
    if (!waited?.ok) throw new Error('Task completion was not returned');
    expect(SystemTaskResultSchema.parse(waited.result)).toEqual({ protocolVersion: 1, taskId: 'restart-task', ok: false,
      error: { code: 'system_task_failed', message: 'Runtime could not start' } });
  });

  it('defaults tool.systemTasks start, poll, wait, and respond to machine_install unless the kind is explicitly requester-scoped', async () => {
    let nextId = 0;
    const capability = createSystemTasksCapability({
      start: async () => ({ taskId: `task-${++nextId}` }),
      poll: async () => ({ events: [], nextCursor: 0, pendingPrompt: null, result: null }),
      wait: async ({ taskId }) => ({ protocolVersion: 1, taskId, ok: true, data: { started: true } }),
      respond: async () => undefined,
    });
    const startEffects = capability.effects?.invoke?.start;
    const pollEffects = capability.effects?.invoke?.poll;
    const waitEffects = capability.effects?.invoke?.wait;
    const respondEffects = capability.effects?.invoke?.respond;
    expect(typeof startEffects).toBe('function');
    expect(typeof pollEffects).toBe('function');
    expect(typeof waitEffects).toBe('function');
    expect(typeof respondEffects).toBe('function');
    if (
      typeof startEffects !== 'function'
      || typeof pollEffects !== 'function'
      || typeof waitEffects !== 'function'
      || typeof respondEffects !== 'function'
    ) {
      throw new Error('Expected dynamic effect classifiers for tool.systemTasks');
    }

    for (const adminKind of [
      'cli.update.v1',
      'daemon.service.stop.v1',
      'setup.thisComputer.v1',
      'relay.runtime.installOrUpdate.v1',
      'relay.runtime.status.v1',
      'remote.ssh.bootstrapMachine.v1',
      'relay.runtime.personal_home.erase.v1',
      'future.unknown.admin.v1',
    ]) {
      expect(startEffects({
        id: 'tool.systemTasks',
        method: 'start',
        params: { spec: { protocolVersion: 1, kind: adminKind, params: {} } },
      }), `expected ${adminKind} to require machine_install`).toContain('machine_install');
    }

    // Missing or malformed specs fail closed as machine_install.
    expect(startEffects({
      id: 'tool.systemTasks',
      method: 'start',
      params: {},
    })).toContain('machine_install');

    // Explicitly allowlisted requester-scoped diagnostic kinds retain requester scope.
    for (const requesterKind of ['system.ping.v1', 'system.noop.v1']) {
      expect(startEffects({
        id: 'tool.systemTasks',
        method: 'start',
        params: { spec: { protocolVersion: 1, kind: requesterKind, params: {} } },
      }), `expected ${requesterKind} to remain requester-scoped`).not.toContain('machine_install');
    }

    // Admin tasks record their taskId so poll, wait, and respond also require machine_install.
    const adminStarted = await capability.invoke?.({
      method: 'start',
      params: { spec: { protocolVersion: 1, kind: 'daemon.service.stop.v1', params: {} } },
    });
    expect(adminStarted).toEqual({ ok: true, result: { taskId: 'task-1' } });
    expect(pollEffects({ id: 'tool.systemTasks', method: 'poll', params: { taskId: 'task-1' } })).toContain('machine_install');
    expect(waitEffects({ id: 'tool.systemTasks', method: 'wait', params: { taskId: 'task-1' } })).toContain('machine_install');
    expect(respondEffects({ id: 'tool.systemTasks', method: 'respond', params: { taskId: 'task-1', answer: {} } })).toContain('machine_install');

    // Allowlisted requester-scoped tasks do not record their taskId as machine_install.
    const pingStarted = await capability.invoke?.({
      method: 'start',
      params: { spec: { protocolVersion: 1, kind: 'system.ping.v1', params: {} } },
    });
    expect(pingStarted).toEqual({ ok: true, result: { taskId: 'task-2' } });
    expect(pollEffects({ id: 'tool.systemTasks', method: 'poll', params: { taskId: 'task-2' } })).not.toContain('machine_install');
    expect(waitEffects({ id: 'tool.systemTasks', method: 'wait', params: { taskId: 'task-2' } })).not.toContain('machine_install');
    expect(respondEffects({ id: 'tool.systemTasks', method: 'respond', params: { taskId: 'task-2', answer: {} } })).not.toContain('machine_install');
  });

  it('refuses use-role callers for non-allowlisted system task kinds through capabilities.invoke while preserving requester scope for system.ping.v1', async () => {
    const start = vi.fn(async ({ taskId }: { taskId: string }) => ({ taskId }));
    const runnerAdapter = createProtocolSystemTasksRunnerAdapter({
      start,
      wait: async ({ taskId }) => ({ protocolVersion: 1, taskId, ok: true, data: { acknowledged: true } }),
      poll: async () => ({ events: [], nextCursor: 0, pendingPrompt: null, result: null }),
      respond: async () => undefined,
    }, { createTaskId: () => 'live-task-1' });
    const liveRunnerSpy = vi.spyOn(liveSystemTasksRunner, 'getLiveSystemTasksRunnerAdapter')
      .mockReturnValue(runnerAdapter as ReturnType<typeof liveSystemTasksRunner.getLiveSystemTasksRunnerAdapter>);
    const handlers = new Map<string, RpcHandler>();
    registerCapabilitiesHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
    });
    const invoke = handlers.get(RPC_METHODS.CAPABILITIES_INVOKE)!;
    const context = (actorAccountId: string, role: 'use' | 'manage'): RpcHandlerContext => ({
      signal: new AbortController().signal,
      callerAuthority: 'present_user',
      machineAdmission: {
        actorAccountId,
        custodianAccountId: 'custodian',
        machineId: 'machine-1',
        installationId: 'installation-1',
        role,
        encryptionMode: 'plain',
      },
      verifyMachineAdmissionCurrent: async () => true,
    });

    try {
      for (const useContext of [context('guest', 'use'), context('custodian', 'use')]) {
        for (const kind of [
          'daemon.service.stop.v1',
          'setup.thisComputer.v1',
          'relay.runtime.installOrUpdate.v1',
          'future.unknown.admin.v1',
        ]) {
          await expect(invoke({
            id: 'tool.systemTasks',
            method: 'start',
            params: { spec: { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, kind, params: {} } },
          }, useContext)).resolves.toMatchObject({ ok: false, error: { code: RPC_ERROR_CODES.FORBIDDEN } });
        }
      }
      expect(start).not.toHaveBeenCalled();

      // A daemon-placed Use caller (custodian with role: 'use') retains requester scope for allowlisted system.ping.v1.
      await expect(invoke({
        id: 'tool.systemTasks',
        method: 'start',
        params: { spec: { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, kind: 'system.ping.v1', params: {} } },
      }, context('custodian', 'use'))).resolves.toEqual({ ok: true, result: { taskId: 'live-task-1' } });
      expect(start).toHaveBeenCalledOnce();
    } finally {
      liveRunnerSpy.mockRestore();
    }
  });

  it('advertises the remote cli.update.v1 only where this machine can update its CLI remotely (K5)', async () => {
    const detect = async (canUpdate: boolean) => await createSystemTasksCapability(undefined, () => canUpdate).detect({
      request: { id: 'tool.systemTasks' },
      context: { cliSnapshot: null },
    }) as { kinds: string[] };
    expect((await detect(true)).kinds).toContain('cli.update.v1');
    expect((await detect(false)).kinds).not.toContain('cli.update.v1');
  });

  it('detects the supported methods and kinds', async () => {
    // The remote CLI update kind depends on this host's CLI install; its own test covers it.
    await expect(createSystemTasksCapability(undefined, () => false).detect({
      request: { id: 'tool.systemTasks' },
      context: { cliSnapshot: null },
    })).resolves.toEqual({
      available: true,
      kinds: [
        'local.ssh.discoverConfiguredHosts.v1',
        SSH_TUNNEL_SYSTEM_TASK_KINDS.ensure,
        SSH_TUNNEL_SYSTEM_TASK_KINDS.list,
        SSH_TUNNEL_SYSTEM_TASK_KINDS.release,
        SSH_TUNNEL_SYSTEM_TASK_KINDS.stop,
        'remote.ssh.bootstrapMachine.v1',
        'relay.runtime.installOrUpdate.v1',
        'relay.runtime.start.v1',
        'relay.runtime.restart.v1',
        'relay.runtime.status.v1',
        'relay.runtime.stop.v1',
        'relay.runtime.uninstall.v1',
        'relay.runtime.personal_home.inspect.v1',
        'relay.runtime.personal_home.backup.v1',
        'relay.runtime.personal_home.verify_backup.v1',
        'relay.runtime.personal_home.restore.v1',
        'relay.runtime.personal_home.erase.v1',
        'relay.runtime.personal_home.relocation_destination.stage.v1',
        'relay.runtime.personal_home.relocation_destination.status.v1',
        'relay.runtime.personal_home.relocation_destination.commit.v1',
        'relay.runtime.personal_home.relocation_destination.abort.v1',
      ],
      methods: ['start', 'poll', 'respond', 'wait'],
      taskGroups: [
        {
          id: 'ssh-tunnel-supervisor',
          title: 'SSH tunnel supervisor',
          owner: 'local-daemon',
          surface: 'host-internal-system-task',
          kinds: [
            SSH_TUNNEL_SYSTEM_TASK_KINDS.ensure,
            SSH_TUNNEL_SYSTEM_TASK_KINDS.list,
            SSH_TUNNEL_SYSTEM_TASK_KINDS.release,
            SSH_TUNNEL_SYSTEM_TASK_KINDS.stop,
          ],
        },
      ],
    });
  });

  it('starts an SSH tunnel through the capability protocol adapter and daemon task kind seam', async () => {
    const ensureDaemonSshTunnel = vi.fn(async () => ({
      ok: true as const,
      lease: {
        leaseId: 'lease-1',
        tunnelKey: 'ssh-tunnel:host-a',
        httpBaseUrl: 'http://127.0.0.1:49152',
        localPort: 49152,
        remoteHost: '127.0.0.1',
        remotePort: 3005,
        expiresAt: null,
        status: 'available' as const,
      },
    }));
    const runner = createSystemTasksRunner({
      kinds: {
        [SSH_TUNNEL_SYSTEM_TASK_KINDS.ensure]: createDaemonSshTunnelEnsureTaskKind({ ensureDaemonSshTunnel }),
      },
    });
    const capability = createSystemTasksCapability(createProtocolSystemTasksRunnerAdapter(runner, {
      createTaskId: () => 'task-ssh-tunnel-ensure',
    }));

    await expect(capability.invoke?.({
      method: 'start',
      params: {
        spec: {
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          kind: SSH_TUNNEL_SYSTEM_TASK_KINDS.ensure,
          params: {
            remoteHostId: 'host-a',
            ssh: { target: 'dev@example.test', auth: 'agent' },
            remoteHost: '127.0.0.1',
            remotePort: 3005,
            purpose: 'remote-host-access',
          },
        },
      },
    })).resolves.toEqual({
      ok: true,
      result: { taskId: 'task-ssh-tunnel-ensure' },
    });

    await expect(waitForResult(capability, 'task-ssh-tunnel-ensure')).resolves.toEqual(expect.objectContaining({
      ok: true,
      data: expect.objectContaining({
        ok: true,
        lease: expect.objectContaining({
          tunnelKey: 'ssh-tunnel:host-a',
        }),
      }),
    }));
    expect(ensureDaemonSshTunnel).toHaveBeenCalledWith(expect.objectContaining({
      remoteHostId: 'host-a',
      remoteHost: '127.0.0.1',
      remotePort: 3005,
      purpose: 'remote-host-access',
    }));
  });

  it('delegates start, poll, and respond through the stateful runner', async () => {
    const calls: Array<Readonly<{ method: string; params: Record<string, unknown> }>> = [];
    const capability = createSystemTasksCapability({
      wait: async () => ({ protocolVersion: 1, taskId: 'task-1', ok: true }),
      start: async (params) => {
        calls.push({ method: 'start', params: params as Record<string, unknown> });
        return { taskId: 'task-1' };
      },
      poll: async (params) => {
        calls.push({ method: 'poll', params: params as Record<string, unknown> });
        return {
          events: [],
          nextCursor: 0,
          pendingPrompt: null,
          result: null,
        };
      },
      respond: async (params) => {
        calls.push({ method: 'respond', params: params as Record<string, unknown> });
      },
    });

    await expect(capability.invoke?.({
      method: 'start',
      params: {
        spec: {
          protocolVersion: 1,
          kind: 'relay.runtime.status.v1',
          params: {},
        },
      },
    })).resolves.toEqual({
      ok: true,
      result: { taskId: 'task-1' },
    });

    await expect(capability.invoke?.({
      method: 'poll',
      params: {
        taskId: 'task-1',
        cursor: 0,
      },
    })).resolves.toEqual({
      ok: true,
      result: {
        events: [],
        nextCursor: 0,
        pendingPrompt: null,
        result: null,
      },
    });

    await expect(capability.invoke?.({
      method: 'respond',
      params: {
        taskId: 'task-1',
        answer: { approved: true },
      },
    })).resolves.toEqual({
      ok: true,
      result: { ok: true },
    });

    expect(calls).toEqual([
      {
        method: 'start',
        params: {
          spec: {
            protocolVersion: 1,
            kind: 'relay.runtime.status.v1',
            params: {},
          },
        },
      },
      {
        method: 'poll',
        params: {
          taskId: 'task-1',
          cursor: 0,
        },
      },
      {
        method: 'respond',
        params: {
          taskId: 'task-1',
          answer: { approved: true },
        },
      },
    ]);
  });
});
