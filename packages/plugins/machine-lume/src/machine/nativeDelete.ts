import { projectMachineProvisionerGuestCommandFailure } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import type { LumeNativeResource } from './schemas.js';
import type { LumeNativeResourceUnknown } from './nativeClient.js';

/** Mitigation for pinned Lume v0.6.1 (3350f504014c85416009a90fcb339fe556ce02fc):
 * HTTP LumeController.delete stops any cached VM, including an already-stopped
 * VM, and then throws notRunning. Run the same native Delete in a fresh CLI
 * process so its cache is empty and vendor resize/directory guards stay intact.
 */
export async function deleteLumeNativeVm(input: Readonly<{
  exec: Pick<ExecService, 'run'>; executable: ManagedExecutableRef;
  resource: LumeNativeResource; force: boolean; signal?: AbortSignal;
}>): Promise<{ kind: 'delete-accepted'; resource: LumeNativeResource } | LumeNativeResourceUnknown> {
  input.signal?.throwIfAborted();
  // The pinned CLI prompts on standard input unless --force is passed.
  const process = await input.exec.run({ executable: input.executable,
    args: ['delete', ...(input.force ? ['--force'] : []), '--storage', input.resource.storage, '--', input.resource.vmName],
    ...(input.force ? {} : { stdin: new TextEncoder().encode('y\n') }),
  }, { signal: input.signal });
  const observed = process.termination.observed;
  const exitCode = observed.kind === 'exit' && process.termination.requestedBy.kind === 'none' ? observed.exitCode : null;
  // Command exit acknowledges the attempt. The destroy owner verifies absence.
  if (exitCode === 0) return { kind: 'delete-accepted', resource: input.resource };
  return { kind: 'unknown', reason: 'native_command_failed', resource: input.resource,
    nativeCause: projectMachineProvisionerGuestCommandFailure({
      command: 'delete', exitCode, stderr: process.stderr, stderrTruncated: process.stderrTruncated,
    }) };
}
