import { createLinuxMachineVitalsReader, type LinuxMachineVitalsReaderOptions } from './readers/linux';
import { createDarwinMachineVitalsReader } from './readers/darwin';
import { createWindowsMachineVitalsReader } from './readers/windows';
import type { NativeMachineVitalsReaderOptions } from './readers/native';
import type { MachinePlatformFactsReader, MachineVitalsReader } from './readers/types';
import { configuration } from '@/configuration';

export interface MachineVitalsReaderOptions {
    platform?: NodeJS.Platform;
    signal?: AbortSignal;
    linux?: LinuxMachineVitalsReaderOptions;
    native?: NativeMachineVitalsReaderOptions;
}

/** Selects the platform OS boundary without changing the sampler's contract. */
export function createMachineVitalsReader(options: MachineVitalsReaderOptions = {}): MachineVitalsReader & MachinePlatformFactsReader {
    switch (options.platform ?? process.platform) {
        case 'linux': return createLinuxMachineVitalsReader({ dataPath: configuration.happyHomeDir, ...options.linux, signal: options.signal });
        case 'darwin': return createDarwinMachineVitalsReader({ dataPath: configuration.happyHomeDir, ...options.native, signal: options.signal });
        case 'win32': return createWindowsMachineVitalsReader({ dataPath: configuration.happyHomeDir, ...options.native, signal: options.signal });
        default: throw new Error(`Unsupported machine vitals platform: ${options.platform ?? process.platform}`);
    }
}
