import type { MachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';

import type { ProjectWorkerMemoryObservation } from './projectWorkerAdmission';

/** The sampler's memory reading, and a current-demand hold for work queued on available memory. */
export function createProjectWorkerMemorySource(readSampler: () => Pick<MachineVitalsSampler, 'isMonitoringOff' | 'latest' | 'state' | 'demand' | 'subscribeSampling'> | null) {
  const readMemory = (): ProjectWorkerMemoryObservation | null => {
    const sampler = readSampler();
    if (!sampler || sampler.isMonitoringOff()) return null;
    const sample = sampler.latest();
    if (!sample || sampler.state().state !== 'reporting' || !sample.memory.reported
      || Date.now() - sample.sampledAt > 2 * sample.intervalMs) return null;
    return { totalBytes: sample.memory.totalBytes, availableBytes: sample.memory.availableBytes };
  };
  return Object.freeze({
    readMemory,
    holdMemoryDemand: (onSamplingChanged: () => void) => {
      const sampler = readSampler();
      // A reading taken before this hold or the most recent pause cannot start the worker.
      let baseline = sampler?.latest() ?? null;
      const releaseDemand = sampler?.demand('live');
      const releaseSampling = sampler?.subscribeSampling(() => {
        if (sampler.isMonitoringOff()) baseline = sampler.latest();
        onSamplingChanged();
      });
      return Object.freeze({
        isMonitoringOff: () => sampler?.isMonitoringOff() === true,
        readFresh: () => (readSampler()?.latest() ?? null) === baseline ? null : readMemory(),
        release() {
          releaseSampling?.();
          releaseDemand?.();
        },
      });
    },
  });
}
