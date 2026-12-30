import { execFileWithDeadline, parseDarwinBatteryFacts } from '@happier-dev/cli-common/process';
import { parseDarwinGpu, parseDarwinHardwarePorts, parseDarwinThermal, parseDarwinVmStat } from './darwinParsers';
import { createDarwinVolumeCapacityReader } from './darwinPurgeable';
import { createNativeMachineVitalsReader, type NativeMachineVitalsReaderOptions } from './native';

const OVERVIEW_NATIVE_PROBE_INTERVAL_MS = 15_000;

export function createDarwinMachineVitalsReader(options: NativeMachineVitalsReaderOptions = {}) {
    const core = createNativeMachineVitalsReader('darwin', options);
    const run = options.execFile ?? execFileWithDeadline;
    const readVolumeCapacities = createDarwinVolumeCapacityReader(options);
    let hardwarePorts: Map<string, string> | undefined;
    let powerMinute: number | undefined;
    let powerFacts: ReturnType<typeof parseDarwinBatteryFacts> = { present: false };
    let overviewFacts: {
        observedAt: number;
        thermal: ReturnType<typeof parseDarwinThermal>;
        gpu: ReturnType<typeof parseDarwinGpu>;
    } | undefined;
    const tool = async (command: string, args: string[]) => {
        try { return String((await run(command, args, { encoding: 'utf8', signal: options.signal })).stdout); } catch { return ''; }
    };
    const readPowerFacts = async () => {
        powerFacts = parseDarwinBatteryFacts(await tool('/usr/bin/pmset', ['-g', 'batt']));
        return powerFacts;
    };
    return {
        readDisk: core.readDisk,
        readOnAC: async () => (await readPowerFacts()).onAC ?? null,
        readVolumeCapacities,
        read: async (input: Parameters<typeof core.read>[0]) => {
            // Policy consumers share a minute power observation. Overview probes
            // use the same slow native cadence as other optional GPU readers.
            const minute = Math.floor(input.sampledAt / 60_000);
            const readOverview = input.overviewExtras && (!overviewFacts
                || input.monotonicMs - overviewFacts.observedAt >= OVERVIEW_NATIVE_PROBE_INTERVAL_MS);
            const readPower = readOverview || !input.overviewExtras && input.power && powerMinute !== minute;
            // Launch independent OS probes concurrently with the core sample;
            // volume capacity depends on disk.volumes and overlaps with any remaining probes.
            const [{ result, volumes }, names, vmStat, battery, thermal, gpu] = await Promise.all([
                (async () => {
                    const coreResult = await core.read(input);
                    if (coreResult.state !== 'reporting') return { result: coreResult, volumes: undefined };
                    const disk = input.overviewExtras && coreResult.sample.disk.reported ? coreResult.sample.disk : undefined;
                    const capacity = disk ? await readVolumeCapacities({ volumes: disk.volumes, monotonicMs: input.monotonicMs }) : undefined;
                    return { result: coreResult, volumes: capacity };
                })(),
                // Static display names are read once, never at the sampling cadence.
                hardwarePorts ? undefined : tool('/usr/sbin/networksetup', ['-listallhardwareports']),
                input.overview ? tool('/usr/bin/vm_stat', []) : undefined,
                readPower ? readPowerFacts() : undefined,
                readOverview ? tool('/usr/bin/pmset', ['-g', 'therm']) : undefined,
                readOverview ? tool('/usr/sbin/ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator']) : undefined,
            ]);
            if (names !== undefined) hardwarePorts ??= parseDarwinHardwarePorts(names);
            if (result.state !== 'reporting') return result;
            if (battery !== undefined) powerMinute = minute;
            const sample = result.sample;
            const memory = input.overview && sample.memory.reported ? sample.memory : undefined;
            const disk = input.overviewExtras && sample.disk.reported ? sample.disk : undefined;
            if (memory && vmStat !== undefined) {
                const composition = parseDarwinVmStat(vmStat, memory.usedBytes);
                if (composition) memory.composition = composition;
            }
            if (readOverview) overviewFacts = {
                observedAt: input.monotonicMs,
                thermal: parseDarwinThermal(thermal ?? ''), gpu: parseDarwinGpu(gpu ?? ''),
            };
            if ((input.power || input.overviewExtras) && powerFacts.onAC !== undefined) sample.power = { onAC: powerFacts.onAC };
            if (sample.network.reported) {
                for (const iface of sample.network.interfaces ?? []) iface.label = hardwarePorts?.get(iface.label) ?? iface.label;
                if (sample.network.label) sample.network.label = hardwarePorts?.get(sample.network.label) ?? sample.network.label;
            }
            if (input.overviewExtras) {
                if (disk && volumes) disk.volumes = volumes;
                if (powerFacts.battery) sample.battery = powerFacts.battery;
                if (overviewFacts?.thermal) sample.thermal = overviewFacts.thermal;
                if (overviewFacts?.gpu) sample.gpu = overviewFacts.gpu;
            }
            return result;
        },
    };
}
