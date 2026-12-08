import { performance } from 'node:perf_hooks';
import type { DoctorDaemonSelfVitals } from '@happier-dev/protocol/diagnostics/doctorSnapshot';

export function createDaemonSelfVitalsReader(): Readonly<{
  sample: () => void;
  snapshot: () => DoctorDaemonSelfVitals;
}> {
  // Bun exposes placeholders for ELU and active handles.
  const reportsRuntimeCounters = !process.versions.bun;
  let utilizationBaseline = reportsRuntimeCounters ? performance.eventLoopUtilization() : null;

  return {
    sample: () => {
      if (reportsRuntimeCounters) utilizationBaseline = performance.eventLoopUtilization();
    },
    snapshot: () => {
      const memory = process.memoryUsage();
      // Handle enumeration is an untyped Node boundary, never inferred from timers/RPCs.
      const runtime = process as typeof process & { _getActiveHandles?: () => readonly unknown[] };
      const activeHandleCount = reportsRuntimeCounters ? runtime._getActiveHandles?.().length ?? null : null;
      return { sampledAt: Date.now(), eventLoopBusyFraction: utilizationBaseline
        ? performance.eventLoopUtilization(utilizationBaseline).utilization : null,
        rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal, activeHandleCount,
        ...(!reportsRuntimeCounters || activeHandleCount === null ? { unavailableReason: 'runtime_not_reported' as const } : {}) };
    },
  };
}
