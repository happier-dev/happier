import { appendMachineVitalsSeriesV1, type MachineResourceAttentionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import type { MachineVitalsSnapshotV1, MachineVitalsWatchView } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import type { MachineVitalsSampler } from './createMachineVitalsSampler';

export function omitMachineVitalsInotify(sample: MachineVitalsSampleV1): MachineVitalsSampleV1 {
    if (!sample.limits?.inotify) return sample;
    const { inotify: _inotify, ...limits } = sample.limits;
    return { ...sample, limits };
}

/** Independent Overview extras are filtered; a memory observation stays whole. */
export function projectMachineVitalsSample(sampler: MachineVitalsSampler, read: MachineVitalsSampleV1, view: MachineVitalsWatchView): MachineVitalsSampleV1 {
    // A viewer judges freshness and gaps by the interval of what it is sent.
    const intervalMs = Math.max(read.intervalMs, sampler.deliveryIntervalMs());
    const sample = intervalMs === read.intervalMs ? read : { ...read, intervalMs };
    if (view === 'overview_details') return sample;
    if (view === 'overview') return omitMachineVitalsInotify(sample);
    const { gpu: _gpu, battery: _battery, thermal: _thermal, sharedMemory: _sharedMemory, ...base } = sample;
    return omitMachineVitalsInotify(base);
}

export function projectMachineVitalsSnapshot(
    sampler: MachineVitalsSampler, view: MachineVitalsWatchView, attention?: MachineResourceAttentionV1,
): MachineVitalsSnapshotV1 {
    const latest = sampler.latest();
    const end = latest?.sampledAt ?? Date.now();
    const start = end - 5 * 60_000;
    const live = sampler.samplesSince(start);
    const firstLive = live[0]?.sampledAt ?? end + 1;
    const memoryTotal = latest?.memory.reported ? latest.memory.totalBytes : sampler.host()?.memoryTotalBytes;
    const series: MachineVitalsSnapshotV1['series5m'] = { cpu: [], memory: [], networkRx: [], networkTx: [] };
    if (latest || sampler.hasMinutes()) {
        const minutes = new Map(sampler.minutes(start).map(record => [record.t, record]));
        for (let at = (Math.floor(start / 60_000) + 1) * 60_000; at < firstLive && at <= end; at += 60_000) {
            const minute = minutes.get(at);
            series.cpu.push({ t: at, y: minute?.cpu ?? null });
            series.memory.push({ t: at, y: minute?.mem != null && memoryTotal !== undefined ? Math.max(0, memoryTotal - minute.mem) : null });
            series.networkRx.push({ t: at, y: minute?.rx != null ? minute.rx / 60 : null });
            series.networkTx.push({ t: at, y: minute?.tx != null ? minute.tx / 60 : null });
        }
    }
    const series5m = appendMachineVitalsSeriesV1(series, null, live);
    if (sampler.isMonitoringOff()) return { state: 'unavailable', reason: 'monitoring_off', sample: null, series5m };
    return { ...sampler.state(), sample: latest ? projectMachineVitalsSample(sampler, latest, view) : null,
        series5m, ...(attention ? { attention } : {}) };
}
