import { SSH_TUNNEL_SYSTEM_TASK_KIND_IDS, SSH_TUNNEL_SYSTEM_TASK_KINDS } from '@happier-dev/protocol/ssh/tunnels';
import { SystemTaskSpecSchema } from '@happier-dev/protocol/system/tasks/spec';
import type { SystemTaskJsonValue } from '@happier-dev/protocol';
import { PERSONAL_HOME_SYSTEM_TASK_KIND_IDS, SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks';

import { type Capability, type CapabilityEffects } from '../service';
import type { CapabilitiesInvokeRequest } from '../types';
import { DISCOVER_CONFIGURED_SSH_HOSTS_SYSTEM_TASK_KIND } from '../systemTasks/ssh/discoverConfiguredSshHosts/task';
import { CLI_UPDATE_SYSTEM_TASK_KIND } from '../systemTasks/kinds/cliUpdateRemote';
import { readCliUpdateFactsForThisCli } from '@/cli/runtime/update/cliUpdateFacts';
import { ManagedInstallationResponseV1Schema, readManagedInstallationPurposeV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

export const SYSTEM_TASK_KIND_IDS = [
  DISCOVER_CONFIGURED_SSH_HOSTS_SYSTEM_TASK_KIND,
  ...SSH_TUNNEL_SYSTEM_TASK_KIND_IDS,
  'remote.ssh.bootstrapMachine.v1',
  'relay.runtime.installOrUpdate.v1',
  'relay.runtime.start.v1',
  'relay.runtime.restart.v1',
  'relay.runtime.status.v1',
  'relay.runtime.stop.v1',
  'relay.runtime.uninstall.v1',
  ...PERSONAL_HOME_SYSTEM_TASK_KIND_IDS,
] as const;

/**
 * The kinds this daemon advertises. The list is the capability negotiation: an app offers an
 * action only for a listed kind, so `cli.update.v1` (plan R13 K5) is listed only when this machine
 * can actually run its CLI update remotely (a managed install on a service manager that lets the
 * updater outlive the restart). Older daemons never list it.
 */
export function listAdvertisedSystemTaskKinds(params: Readonly<{ canUpdateCliRemotely: boolean }>): string[] {
  return [...SYSTEM_TASK_KIND_IDS, ...(params.canUpdateCliRemotely ? [CLI_UPDATE_SYSTEM_TASK_KIND] : [])];
}

type SystemTasksRunnerAdapter = Readonly<{
  start: (params: Record<string, unknown>) => Promise<unknown>;
  poll: (params: Record<string, unknown>) => Promise<unknown>;
  wait: (params: Readonly<{ taskId: string }>) => Promise<unknown>;
  respond: (params: Record<string, unknown>) => Promise<SystemTaskJsonValue | undefined>;
}>;

function createUnsupportedRunner(): SystemTasksRunnerAdapter {
  return {
    start: async () => {
      throw new Error('systemTasks runner is not initialized');
    },
    poll: async () => {
      throw new Error('systemTasks runner is not initialized');
    },
    wait: async () => {
      throw new Error('systemTasks runner is not initialized');
    },
    respond: async () => {
      throw new Error('systemTasks runner is not initialized');
    },
  };
}

export function createProtocolSystemTasksRunnerAdapter(
  runner: Readonly<{
    start: (params: Readonly<{ taskId: string; kind: string; params: SystemTaskJsonValue }>) => Promise<unknown>;
    poll: (params: Readonly<{ taskId: string; cursor: number }>) => Promise<unknown>;
    wait: (params: Readonly<{ taskId: string }>) => Promise<unknown>;
    respond: (params: Readonly<{ taskId: string; answer: unknown; delivery?: unknown; responseAuthorization?: unknown; expectedPromptKind?: unknown; expectedPromptId?: unknown }>) => Promise<SystemTaskJsonValue | undefined>;
  }>,
  params: Readonly<{
    createTaskId?: () => string;
  }> = {},
): SystemTasksRunnerAdapter {
  const createTaskId = params.createTaskId ?? (() => `system-task:${Date.now()}`);
  return {
    wait: (input) => runner.wait({ taskId: input.taskId.trim() }),
    start: async (input) => {
      const parsed = SystemTaskSpecSchema.parse((input as { spec?: unknown }).spec);
      return await runner.start({
        taskId: createTaskId(),
        kind: parsed.kind,
        params: parsed.params,
      });
    },
    poll: async (input) => {
      return await runner.poll({
        taskId: String((input as { taskId?: unknown }).taskId ?? '').trim(),
        cursor: typeof (input as { cursor?: unknown }).cursor === 'number'
          ? (input as { cursor: number }).cursor
          : Number((input as { cursor?: unknown }).cursor ?? 0),
      });
    },
    respond: async (input) => {
      return await runner.respond({
        taskId: String((input as { taskId?: unknown }).taskId ?? '').trim(),
        answer: (input as { answer?: unknown }).answer,
        ...(input.delivery !== undefined ? { delivery: input.delivery } : {}),
        ...(input.responseAuthorization !== undefined ? { responseAuthorization: input.responseAuthorization } : {}),
        ...(input.expectedPromptKind !== undefined ? { expectedPromptKind: input.expectedPromptKind } : {}),
        ...(input.expectedPromptId !== undefined ? { expectedPromptId: input.expectedPromptId } : {}),
      });
    },
  };
}

/**
 * Explicit allowlist of `tool.systemTasks` kinds that perform no Machine administration
 * (no host commands, installs, setup, daemon/relay/SSH control, or Personal Home operations)
 * and may therefore run under requester scope for `use`-role callers.
 *
 * Every other kind — including unknown or future kinds — defaults to `machine_install`
 * (Manage-only) so new administrative kinds fail closed automatically.
 */
const REQUESTER_SCOPED_SYSTEM_TASK_KINDS: ReadonlySet<string> = new Set([
  'system.ping.v1',
  'system.noop.v1',
]);
const MACHINE_ADMIN_START_EFFECTS: CapabilityEffects = ['machine_install', 'private_read', 'file_write', 'process'];
const REQUESTER_SCOPED_START_EFFECTS: CapabilityEffects = ['private_read', 'file_write', 'process'];
const MACHINE_ADMIN_READ_EFFECTS: CapabilityEffects = ['machine_install', 'private_read'];
const REQUESTER_SCOPED_READ_EFFECTS: CapabilityEffects = ['private_read'];

function isRequesterScopedSystemTaskKind(kind: unknown): boolean {
  return typeof kind === 'string' && REQUESTER_SCOPED_SYSTEM_TASK_KINDS.has(kind);
}

export function createSystemTasksCapability(
  runner: SystemTasksRunnerAdapter = createUnsupportedRunner(),
  canUpdateCliRemotely: () => boolean = () => readCliUpdateFactsForThisCli()?.canUpdateRemotely === true,
): Capability {
  const machineAdminTaskIds = new Set<string>();
  const readTaskId = (request: CapabilitiesInvokeRequest): string =>
    typeof request.params?.taskId === 'string' ? request.params.taskId.trim() : '';
  const readTaskEffects = (request: CapabilitiesInvokeRequest): CapabilityEffects => {
    const taskId = readTaskId(request);
    return taskId && machineAdminTaskIds.has(taskId)
      ? MACHINE_ADMIN_READ_EFFECTS
      : REQUESTER_SCOPED_READ_EFFECTS;
  };
  const respondTaskEffects = (request: CapabilitiesInvokeRequest): CapabilityEffects => {
    const taskId = readTaskId(request);
    return taskId && machineAdminTaskIds.has(taskId)
      ? MACHINE_ADMIN_START_EFFECTS
      : REQUESTER_SCOPED_START_EFFECTS;
  };
  return {
    effects: { detect: ['private_read'], invoke: {
      start: (request) => {
        const spec = request.params?.spec;
        const kind = spec && typeof spec === 'object' ? (spec as { kind?: unknown }).kind : undefined;
        return isRequesterScopedSystemTaskKind(kind)
          ? REQUESTER_SCOPED_START_EFFECTS
          : MACHINE_ADMIN_START_EFFECTS;
      },
      poll: readTaskEffects,
      wait: readTaskEffects,
      respond: respondTaskEffects,
    } },
    descriptor: {
      id: 'tool.systemTasks',
      kind: 'tool',
      title: 'System tasks',
      methods: {
        start: { title: 'Start' },
        poll: { title: 'Poll' },
        wait: { title: 'Wait for completion' },
        respond: { title: 'Respond' },
      },
    },
    detect: async () => ({
      available: true,
      kinds: listAdvertisedSystemTaskKinds({ canUpdateCliRemotely: canUpdateCliRemotely() }),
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
    }),
    invoke: async ({ method, params, managedInstallationAuthorization, machineSystemTaskResponse }) => {
      if (method === 'start') {
        const parsed = SystemTaskSpecSchema.safeParse((params ?? {}).spec);
        if (!parsed.success) {
          return {
            ok: false,
            error: {
              code: 'invalid-system-task-spec',
              message: 'Invalid system task spec',
            },
          };
        }
        const result = await runner.start(params ?? {});
        if (!isRequesterScopedSystemTaskKind(parsed.data.kind)) {
          const taskId = result && typeof result === 'object' ? (result as { taskId?: unknown }).taskId : undefined;
          if (typeof taskId === 'string' && taskId.trim()) machineAdminTaskIds.add(taskId.trim());
        }
        return {
          ok: true,
          result,
        };
      }

      if (method === 'poll') {
        return {
          ok: true,
          result: await runner.poll(params ?? {}),
        };
      }

      if (method === 'wait') {
        const taskId = typeof params?.taskId === 'string' ? params.taskId.trim() : '';
        if (!taskId) return { ok: false, error: { code: 'invalid-system-task-id', message: 'System task id is required' } };
        return { ok: true, result: await runner.wait({ taskId }) };
      }

      if (method === 'respond') {
        let response: SystemTaskJsonValue | undefined;
        try {
          let input = params ?? {};
          if (managedInstallationAuthorization) {
            const parsed = ManagedInstallationResponseV1Schema.safeParse(input);
            if (!parsed.success || !sameStrictJsonValue(readManagedInstallationPurposeV1(parsed.data), managedInstallationAuthorization.purpose)) {
              return { ok: false, error: { code: 'permission_denied', message: 'Managed installation purpose is unavailable' } };
            }
            input = { taskId: parsed.data.taskId, expectedPromptKind: parsed.data.expectedPromptKind,
              ...(parsed.data.expectedPromptId ? { expectedPromptId: parsed.data.expectedPromptId } : {}),
              ...(parsed.data.delivery ? { delivery: { request: parsed.data.delivery, authorization: managedInstallationAuthorization } }
                : { answer: parsed.data.answer, responseAuthorization: managedInstallationAuthorization }) };
          } else {
            if (input.delivery !== undefined) return { ok: false, error: { code: 'permission_denied', message: 'Managed installation purpose is unavailable' } };
            const { responseAuthorization: _untrustedAuthorization, ...ordinary } = input;
            input = { ...ordinary, ...(machineSystemTaskResponse ? { responseAuthorization: machineSystemTaskResponse } : {}) };
          }
          response = await runner.respond(input);
        }
        catch (error) {
          if (error instanceof SystemTaskExecutionError) return { ok: false, error: { code: error.code, message: error.message } };
          throw error;
        }
        return {
          ok: true,
          result: response ?? { ok: true },
        };
      }

      return {
        ok: false,
        error: {
          code: 'unsupported-method',
          message: `Unsupported systemTasks method: ${method}`,
        },
      };
    },
  };
}

async function loadLiveSystemTasksRunner(): Promise<SystemTasksRunnerAdapter> {
  const { getLiveSystemTasksRunnerAdapter } = await import('../systemTasks/liveSystemTasksRunner');
  return getLiveSystemTasksRunnerAdapter();
}

export const systemTasksCapability: Capability = createSystemTasksCapability({
  start: async input => (await loadLiveSystemTasksRunner()).start(input),
  poll: async input => (await loadLiveSystemTasksRunner()).poll(input),
  wait: async input => (await loadLiveSystemTasksRunner()).wait(input),
  respond: async input => (await loadLiveSystemTasksRunner()).respond(input),
});
