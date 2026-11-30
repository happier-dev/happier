import { runMachineSetupNativeCommand, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
import { readlink } from 'node:fs/promises';
import { PASSWORDLESS_ROOT_SUDO_ARGS } from '../adminAccess/nativePreauthorization';
import type { MachineElevationDependencies } from '../adminAccess/runElevatedEffect';
import { observeNativeMachineSecurity } from './observeNativeMachineSecurity';

export type MachineSecurityNativeSystem = Readonly<{
  platform?: NodeJS.Platform;
  getEffectiveUid?: () => number | undefined;
  run?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
  readInterfaces?: Parameters<typeof observeNativeMachineSecurity>[0]['readInterfaces'];
  readFile?: Parameters<typeof observeNativeMachineSecurity>[0]['readFile'];
  readExecutable?: Parameters<typeof observeNativeMachineSecurity>[0]['readExecutable'];
  assertExecutable?: Parameters<typeof observeNativeMachineSecurity>[0]['assertExecutable'];
}>;

export async function inspectMachineSecurityHost(input: Readonly<{
  administrator: Pick<MachineElevationDependencies, 'readPolicy' | 'observe'>;
  native?: MachineSecurityNativeSystem;
  signal: AbortSignal;
}>) {
  const { native, administrator, signal } = input;
  const platform = native?.platform ?? process.platform;
  const nativeRun = native?.run ?? runMachineSetupNativeCommand;
  const uid = native?.getEffectiveUid ? native.getEffectiveUid() : process.geteuid?.();
  let readiness: 'authorized' | 'needs_admin' | 'unavailable' = 'unavailable';
  if (platform === 'linux') {
    if (uid === 0) readiness = 'authorized';
    else {
      try {
        const policy = await administrator.readPolicy();
        signal.throwIfAborted();
        readiness = 'needs_admin';
        if (policy.mode === 'preauthorized') {
          const sudo = await nativeRun({ executable: '/usr/bin/sudo', args: PASSWORDLESS_ROOT_SUDO_ARGS, signal });
          signal.throwIfAborted();
          if (sudo.code === 0) readiness = 'authorized';
        }
      }
      catch (error) { if (signal.aborted) throw error; }
    }
  }
  const elevated = uid !== 0 && readiness === 'authorized';
  const run = (name: string, args: readonly string[], env?: Readonly<Record<string, string>>) => {
    signal.throwIfAborted();
    // These are fixed native probes and system-derived operands only. Keep PATH outside the root invocation.
    const executable = name === 'ss' || name === 'systemctl' ? `/usr/bin/${name}` : name;
    return nativeRun(elevated ? { executable: '/usr/bin/sudo', args: ['-n', '-u', 'root', '--', executable, ...args], signal, env }
      : { executable, args, signal, env });
  };
  return observeNativeMachineSecurity({
    run, platform, signal, privileged: readiness === 'authorized',
    unavailableReason: readiness === 'unavailable' ? 'admin_access_unavailable' : 'needs_admin_to_check',
    readInterfaces: native?.readInterfaces, readFile: native?.readFile, assertExecutable: native?.assertExecutable,
    readExecutable: native?.readExecutable ?? (elevated ? async pid => {
      const path = `/proc/${pid}/exe`;
      try { return await readlink(path); }
      catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || !['EACCES', 'EPERM'].includes(String(error.code))) throw error;
        const result = await run('/usr/bin/readlink', ['--', path]);
        if (result.code !== 0) throw new Error('ssh_reachability_unobserved');
        return result.stdout.trim();
      }
    } : undefined),
  });
}
