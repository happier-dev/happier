import type { MachineVitalsSampleV1 } from './machineVitalsSampleV1.js';

/** Scarcity line shared by native pressure reporting and Memory Guard (earlyoom `-m 10`). */
export const MACHINE_MEMORY_SCARCE_AVAILABLE_PERCENT = 10;

/** Linux PSI measures stalls and can remain nonzero while most memory is available. */
export function isMachineMemoryScarceV1(memory: Readonly<{ totalBytes: number; availableBytes: number }>): boolean {
  return memory.totalBytes > 0 && memory.availableBytes * 100 <= memory.totalBytes * MACHINE_MEMORY_SCARCE_AVAILABLE_PERCENT;
}

/** Effective rule signal, not a fabricated native pressure percentage or UI metric. */
export function effectiveMachineMemoryPressureV1(memory: MachineVitalsSampleV1['memory']): 'calm' | 'elevated' | 'critical' | 'not_reported' {
  if (!memory.reported) return 'not_reported';
  const commitExhausted = memory.pressure.source === 'none' && memory.commitLimitBytes !== undefined
    && memory.commitLimitBytes > 0 && memory.commitUsedBytes !== undefined && memory.commitUsedBytes >= memory.commitLimitBytes;
  if (memory.lowMemorySignal || commitExhausted) return 'critical';
  // Windows exposes a binary low-memory notification, not a richer pressure metric.
  // Its observed negative supplies rule recovery while the raw UI metric stays unreported.
  if (memory.pressure.source === 'none' && memory.lowMemorySignal === false) return 'calm';
  return memory.pressure.level;
}
