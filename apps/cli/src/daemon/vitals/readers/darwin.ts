import { execFileWithDeadline, parseDarwinBatteryFacts } from '@happier-dev/cli-common/process';
import { parseDarwinGpu, parseDarwinHardwarePorts, parseDarwinThermal, parseDarwinVmStat } from './darwinParsers';
import { createDarwinVolumeCapacityReader } from './darwinPurgeable';
import { createNativeMachineVitalsReader, type NativeMachineVitalsReaderOptions } from './native';

export function createDarwinMachineVitalsReader(options: NativeMachineVitalsReaderOptions = {}) {
    const core = createNativeMachineVitalsReader('darwin', options);
    const run = options.execFile ?? execFileWithDeadline;
    const readVolumeCapacities = createDarwinVolumeCapacityReader(options);
    let hardwarePorts: Map<string, string> | undefined;
    let powerMinute: number | undefined;
    let powerFacts: ReturnType<typeof parseDarwinBatteryFacts> = { present: false };
    const tool = async (command: string, args: string[]) => {
        try { return String((await run(command, args, { encoding: 'utf8', signal: options.signal })).stdout); } catch { return ''; }
    };
    const readPowerFacts = async () => parseDarwinBatteryFacts(await tool('/usr/bin/pmset', ['-g', 'batt']));
    return {
        readDisk: core.readDisk,
        readOnAC: async () => (await readPowerFacts()).onAC ?? null,
        readVolumeCapacities,
        read: async (input: Parameters<typeof core.read>[0]) => {
            const result = await core.read(input);
            if (result.state !== 'reporting') return result;
            const sample = result.sample;
            const memory = input.overview && sample.memory.reported ? sample.memory : undefined;
            const disk = input.overviewExtras && sample.disk.reported ? sample.disk : undefined;
            // Policy consumers share a minute power observation; Overview reuses
            // this reader on each selected tick. Cadence alone creates no demand.
            const minute = Math.floor(input.sampledAt / 60_000);
            const readPower = input.power && powerMinute !== minute || input.overviewExtras;
            if (readPower) powerMinute = minute;
            const [names, vmStat, battery, thermal, gpu, volumes] = await Promise.all([
                // Static display names are read once, never at the sampling cadence.
                hardwarePorts ? undefined : tool('/usr/sbin/networksetup', ['-listallhardwareports']),
                memory ? tool('/usr/bin/vm_stat', []) : undefined,
                readPower ? readPowerFacts() : undefined,
                input.overviewExtras ? tool('/usr/bin/pmset', ['-g', 'therm']) : undefined,
                input.overviewExtras ? tool('/usr/sbin/ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator']) : undefined,
                disk ? readVolumeCapacities({ volumes: disk.volumes, monotonicMs: input.monotonicMs }) : undefined,
            ]);
            hardwarePorts ??= parseDarwinHardwarePorts(names ?? '');
            if (memory && vmStat !== undefined) {
                const composition = parseDarwinVmStat(vmStat, memory.usedBytes);
                if (composition) memory.composition = composition;
            }
            if (battery !== undefined) powerFacts = battery;
            if ((input.power || input.overviewExtras) && powerFacts.onAC !== undefined) sample.power = { onAC: powerFacts.onAC };
            if (sample.network.reported) {
                for (const iface of sample.network.interfaces ?? []) iface.label = hardwarePorts.get(iface.label) ?? iface.label;
                if (sample.network.label) sample.network.label = hardwarePorts.get(sample.network.label) ?? sample.network.label;
            }
            if (input.overviewExtras) {
                const extras = { battery: powerFacts.battery, thermal: parseDarwinThermal(thermal ?? ''), gpu: parseDarwinGpu(gpu ?? '') };
                if (disk && volumes) disk.volumes = volumes;
                if (extras.battery) sample.battery = extras.battery;
                if (extras.thermal) sample.thermal = extras.thermal;
                if (extras.gpu) sample.gpu = extras.gpu;
            }
            return result;
        },
    };
}
