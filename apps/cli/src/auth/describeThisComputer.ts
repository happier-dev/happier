import { initialMachineMetadata } from '@/daemon/machine/metadata';

const SYSTEM_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };

/** How this computer names itself to the person who is asked to approve it, for example `werkbank (Linux)`. */
export function describeThisComputer(): string {
  const system = SYSTEM_NAMES[process.platform];
  return system ? `${initialMachineMetadata.host} (${system})` : initialMachineMetadata.host;
}
