import { runMachineSetupNativeCommand, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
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
  native?: MachineSecurityNativeSystem;
  signal: AbortSignal;
}>) {
  const { native, signal } = input;
  const platform = native?.platform ?? process.platform;
  const nativeRun = native?.run ?? runMachineSetupNativeCommand;
  const uid = native?.getEffectiveUid ? native.getEffectiveUid() : process.geteuid?.();
  return observeNativeMachineSecurity({
    run: (name, args, env) => {
      const executable = name === 'ss' || name === 'systemctl' ? `/usr/bin/${name}` : name;
      return nativeRun({ executable, args, env, signal });
    },
    platform, signal, privileged: uid === 0,
    readInterfaces: native?.readInterfaces, readFile: native?.readFile,
    readExecutable: native?.readExecutable, assertExecutable: native?.assertExecutable,
  });
}
