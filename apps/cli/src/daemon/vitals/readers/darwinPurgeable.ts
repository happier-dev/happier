import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import type { ProcessCustodyExecFile } from '@/subprocess/supervision/processCustody';
import type { MachineVolumeFacts } from './types';

const script = `ObjC.import('Foundation'); function run(argv) {
    var url = $.NSURL.fileURLWithPath(argv[0]); var value = Ref(); var error = Ref();
    if (!url.getResourceValueForKeyError(value, $.NSURLVolumeAvailableCapacityForImportantUsageKey, error)) throw Error('Capacity unavailable');
    return String(ObjC.unwrap(value[0]));
}`;

/** One capacity owner for Overview and Storage; free-now bytes remain untouched. */
export function createDarwinVolumeCapacityReader(options: { execFile?: ProcessCustodyExecFile; signal?: AbortSignal } = {}) {
    const cached = new Map<string, { at: number; estimate: Promise<number | undefined> }>();
    const run = options.execFile ?? execFileWithDeadline;
    const readEstimate = async (mount: string) => {
        try {
            const result = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, mount], { encoding: 'utf8', signal: options.signal });
            const text = String(result.stdout).trim();
            const value = Number(text);
            if (/^\d+$/.test(text) && Number.isSafeInteger(value)) return value;
        } catch { /* An unavailable public estimate leaves its segment absent. */ }
        return undefined;
    };
    return async (input: { volumes: readonly MachineVolumeFacts[]; monotonicMs: number }): Promise<MachineVolumeFacts[]> => {
        const ids = new Set(input.volumes.map((volume) => volume.id));
        for (const id of cached.keys()) if (!ids.has(id)) cached.delete(id);
        return await Promise.all(input.volumes.map(async (volume) => {
            if (!volume.apfsContainerId) return volume;
            let entry = cached.get(volume.id);
            if (!entry || input.monotonicMs - entry.at >= 60_000) {
                entry = { at: input.monotonicMs, estimate: readEstimate(volume.mount) };
                cached.set(volume.id, entry);
            }
            const estimate = await entry.estimate;
            const { availableIncludingPurgeableBytes: _previousEstimate, ...facts } = volume;
            return estimate !== undefined && estimate >= volume.availableBytes
                ? { ...facts, availableIncludingPurgeableBytes: estimate } : facts;
        }));
    };
}
