import { isSuccessfulProcessResult } from '@happier-dev/plugin-sdk/exec';
import { PluginError } from '@happier-dev/plugin-sdk';
import { projectMachineProvisionerActionFailure, projectMachineProvisionerGuestCommandFailure, type MachineProvisionerNativeCauseV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import { DockerSandboxesLaunchV1Schema, DockerSandboxesNameSchema, DockerSandboxesResourceV1Schema, isDockerSandboxesPreparedTemplateId } from './schemas.js';
import type { DockerSandboxesLaunchV1 } from './schemas.js';
import type { DockerSandboxesResourceV1 as SandboxLocator } from './schemas.js';

function isSandboxName(value: string) {
  return DockerSandboxesNameSchema.safeParse(value).success;
}

function readLocator(resource: SandboxLocator): SandboxLocator {
  return {
    sandboxName: resource.sandboxName,
  };
}


function checkExecTermination(termination: PluginProcessResult['termination']) {
  // Local sbx exec never creates a missing sandbox and starts stopped ones.
  // https://docs.docker.com/reference/cli/sbx/exec/
  if (termination.requestedBy.kind === 'none' && termination.observed.kind === 'exit'
    && termination.observed.exitCode === 125) {
    throw new PluginError({ code: 'docker_sandbox_absent' });
  }
  return termination;
}

const invalidName = () => ({ status: 'refused', code: 'docker_sandbox_name_invalid' } as const);
const invalidResource = () => ({ status: 'refused', code: 'docker_sandbox_resource_invalid' } as const);

function execArguments(resource: SandboxLocator, command: readonly string[], interactive: boolean) {
  if (!DockerSandboxesResourceV1Schema.safeParse(resource).success) {
    throw Object.assign(new Error('invalid native resource'), { code: 'docker_sandbox_resource_invalid' });
  }
  if (command.length === 0 || command.some(argument => argument.includes('\0'))) {
    throw Object.assign(new Error('invalid native command'), { code: 'invalid_request' });
  }
  return ['exec', ...(interactive ? ['--interactive'] : []), '--', resource.sandboxName, ...command];
}

/** Native evidence only. Registration, enrollment and lifecycle policy stay with the host. */
export function createDockerSandboxesNativeClient(exec: Pick<ExecService, 'run'> & Partial<Pick<ExecService, 'spawn'>>, executable: ManagedExecutableRef) {
  const run = (args: readonly string[], signal?: AbortSignal, stdin?: Uint8Array) => {
    signal?.throwIfAborted();
    return exec.run({ executable, args, ...(stdin === undefined ? {} : { stdin }) }, { signal });
  };
  function commandFailure(command: 'create' | 'run', result?: PluginProcessResult) {
    const observed = result?.termination.observed;
    const exitCode = observed?.kind === 'exit' && result?.termination.requestedBy.kind === 'none' ? observed.exitCode : null;
    return projectMachineProvisionerGuestCommandFailure({
      command, exitCode, stderr: result?.stderr, stderrTruncated: result?.stderrTruncated,
    });
  }
  async function startPresent(resource: SandboxLocator, signal?: AbortSignal) {
    let failed: PluginProcessResult | undefined;
    try {
      const result = await run(['run', '-d', '--name', resource.sandboxName], signal);
      if (isSuccessfulProcessResult(result)) {
        return { status: 'start-accepted', resource: readLocator(resource) } as const;
      }
      failed = result;
    } catch (error) { projectMachineProvisionerActionFailure(error, () => {}); /* Native acceptance may precede loss of the process reply. */ }
    return { status: 'unknown', resource: readLocator(resource), nativeAbsence: 'unproven', nativeCause: commandFailure('run', failed) } as const;
  }
  const client = {
    async stream(resource: SandboxLocator, command: readonly string[], signal?: AbortSignal) {
      const args = execArguments(resource, command, true);
      signal?.throwIfAborted();
      if (!exec.spawn) throw new PluginError({ code: 'plugin_service_unavailable' });
      // sbx 0.53.0: -i keeps stdin open; omitting -t preserves binary bytes.
      // Exec owns channel delivery/cancellation. Its exit says nothing about
      // the retained guest's power; inspect remains the native power owner.
      const channel = await exec.spawn({ executable, args },
        { signal, outputDelivery: 'invocation' });
      return {
        write: (data: Uint8Array) => channel.write(data),
        closeStdin: () => channel.closeStdin(),
        onOutput: (listener: Parameters<typeof channel.onOutput>[0]) => channel.onOutput(listener),
        dispose: () => channel.dispose(),
        waitForExit: async () => checkExecTermination(await channel.waitForExit()),
        wait: async () => {
          const result = await channel.wait();
          checkExecTermination(result.termination);
          return result;
        },
      };
    },
    async create(input: DockerSandboxesLaunchV1, signal?: AbortSignal, options?: { hostIntegrations: 'disabled' }) {
      const launch = DockerSandboxesLaunchV1Schema.safeParse(input);
      if (!launch.success) return { status: 'refused', code: 'docker_sandbox_launch_invalid' } as const;
      const resource = { sandboxName: launch.data.name };
      let failed: PluginProcessResult | undefined;
      try {
        const result = await run(['create', '--name', launch.data.name, '--template', launch.data.templateId,
          ...(isDockerSandboxesPreparedTemplateId(launch.data.templateId) ? ['--pull', 'never'] : []),
          ...(options?.hostIntegrations === 'disabled' ? ['--skills', 'off', '--static-mcp', 'none'] : []), 'shell'], signal);
        if (isSuccessfulProcessResult(result)) return { status: 'allocated', resource, readiness: 'unqualified' } as const;
        failed = result;
      } catch (error) {
        projectMachineProvisionerActionFailure(error, () => {});
        // The native effect may precede loss of its process result. Keep its
        // preselected locator; the host decides recovery, never a new acquire.
      }
      return { status: 'unknown', resource, nativeAbsence: 'unproven', nativeCause: commandFailure('create', failed) } as const;
    },
    async probe(signal?: AbortSignal) {
      try {
        const result = await run(['version'], signal);
        return { status: isSuccessfulProcessResult(result) ? 'available' : 'unavailable', readiness: 'unqualified' } as const;
      } catch (error) {
        return projectMachineProvisionerActionFailure(error, () => ({ status: 'unavailable', readiness: 'unqualified' } as const));
      }
    },
    async createAndStart(input: DockerSandboxesLaunchV1, signal?: AbortSignal, options?: { hostIntegrations: 'disabled' }) {
      const allocation = await client.create(input, signal, options);
      if (allocation.status !== 'allocated') return allocation;
      // Only a successful create of this exact name can supply presence here.
      return startPresent(allocation.resource, signal);
    },
    async templates(signal?: AbortSignal) {
      try {
        const result = await run(['template', 'ls', '--quiet'], signal);
        const stderr = new TextDecoder().decode(result.stderr);
        if (/not signed in to Docker/iu.test(stderr)) {
          throw new PluginError({ code: 'credential_unavailable', message: 'Sign in to Docker: run sbx login', retryable: true });
        }
        if (isSuccessfulProcessResult(result) && !result.stdoutTruncated) {
          const templateIds = new TextDecoder('utf-8', { fatal: true }).decode(result.stdout).split(/\r?\n/u).filter(Boolean);
          if (templateIds.every(templateId => DockerSandboxesLaunchV1Schema.safeParse({ templateId, name: 'happier' }).success)) {
            return { status: 'available', templateIds } as const;
          }
        }
      } catch (error) {
        projectMachineProvisionerActionFailure(error, () => {});
        /* A failed/partial native catalog cannot supply choices. */
      }
      return { status: 'unavailable' } as const;
    },
    async inspect(resource: SandboxLocator, signal?: AbortSignal) {
      if (!isSandboxName(resource.sandboxName)) return invalidName();
      if (!DockerSandboxesResourceV1Schema.safeParse(resource).success) return invalidResource();
      const locator = readLocator(resource);
      try {
        // v0.46.0 wraps rows in sandboxes; v0.48+ returns the rows directly.
        // Both supply presence and power from one complete native inventory.
        // Neither native presence nor power is enrollment evidence.
        const result = await run(['ls', '--json'], signal);
        if (!isSuccessfulProcessResult(result) || result.stdoutTruncated) return { presence: 'unknown', resource: locator, readiness: 'unqualified' } as const;
        const inventory: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.stdout));
        const values: readonly unknown[] | undefined = Array.isArray(inventory) ? inventory
          : typeof inventory === 'object' && inventory !== null && 'sandboxes' in inventory && Array.isArray(inventory.sandboxes)
            ? inventory.sandboxes : undefined;
        if (!values) return { presence: 'unknown', resource: locator, readiness: 'unqualified' } as const;
        let power: 'running' | 'stopped' | 'unknown' | undefined;
        for (const value of values) {
          if (typeof value !== 'object' || value === null || !('name' in value) || typeof value.name !== 'string' || !isSandboxName(value.name)) {
            return { presence: 'unknown', resource: locator, readiness: 'unqualified' } as const;
          }
          if (value.name !== resource.sandboxName) continue;
          if (power !== undefined) return { presence: 'unknown', resource: locator, readiness: 'unqualified' } as const;
          if ('guest_unresponsive' in value && value.guest_unresponsive !== false) power = 'unknown';
          else power = 'status' in value && (value.status === 'running' || value.status === 'stopped') ? value.status : 'unknown';
        }
        return power === undefined ? { presence: 'absent', resource: locator, readiness: 'unqualified' } as const
          : { presence: 'present', power, resource: locator, readiness: 'unqualified' } as const;
      } catch (error) {
        // A failed, malformed or partial inventory cannot establish absence.
        return projectMachineProvisionerActionFailure(error, () => ({ presence: 'unknown', resource: locator, readiness: 'unqualified' } as const));
      }
    },
    async power(resource: SandboxLocator, signal?: AbortSignal): Promise<'running' | 'stopped' | 'unknown'> {
      const observation = await client.inspect(resource, signal);
      return 'presence' in observation && observation.presence === 'present' ? observation.power : 'unknown';
    },
    async exec(resource: SandboxLocator, command: readonly string[], signal?: AbortSignal, input?: Uint8Array) {
      // No TTY, environment variable, uploaded script or public command argument
      // carries private bytes. Native stdin and buffered binary output remain
      // with the admitted invocation's existing ExecService owner.
      const result = await run(execArguments(resource, command, input !== undefined), signal, input);
      checkExecTermination(result.termination);
      return result;
    },
    async start(resource: SandboxLocator, signal?: AbortSignal) {
      const observation = await client.inspect(resource, signal);
      if (!('presence' in observation)) return observation;
      if (observation.presence !== 'present') return { status: 'refused', code: observation.presence === 'absent'
        ? 'docker_sandbox_absent' : 'docker_sandbox_presence_unknown' } as const;
      return startPresent(observation.resource, signal);
    },
    async stop(resource: SandboxLocator, signal?: AbortSignal) {
      if (!isSandboxName(resource.sandboxName)) return invalidName();
      if (!DockerSandboxesResourceV1Schema.safeParse(resource).success) return invalidResource();
      const locator = readLocator(resource);
      try {
        const result = await run(['stop', locator.sandboxName], signal);
        if (isSuccessfulProcessResult(result)) return { status: 'stop-accepted', resource: locator, nativeAbsence: 'unproven' } as const;
      } catch (error) {
        projectMachineProvisionerActionFailure(error, () => {});
        // Stop leaves the same retained resource; acceptance is not power proof.
      }
      return { status: 'unknown', resource: locator, nativeAbsence: 'unproven' } as const;
    },
    async delete(resource: SandboxLocator, signal?: AbortSignal) {
      if (!isSandboxName(resource.sandboxName)) return invalidName();
      if (!DockerSandboxesResourceV1Schema.safeParse(resource).success) return invalidResource();
      const locator = readLocator(resource);
      try {
        const result = await run(['rm', '--force', locator.sandboxName], signal);
        if (isSuccessfulProcessResult(result)) return { status: 'delete-accepted', resource: locator, nativeAbsence: 'unproven' } as const;
      } catch (error) {
        projectMachineProvisionerActionFailure(error, () => {});
        // A failed/lost command result cannot prove native deletion.
      }
      return { status: 'unknown', resource: locator, nativeAbsence: 'unproven' } as const;
    },
  };
  return client;
}
