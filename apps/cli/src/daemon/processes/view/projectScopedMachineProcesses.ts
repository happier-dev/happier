import type {
    MachineProcessesScopedDetailV1, OwnerRowV1, ProcessRowV1, ScopedLinkedProcessOwnerV1, ScopedProcessOwnerV1, ScopedProcessRowV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { indexSessionHeldAgentProcesses } from '@/daemon/local/services/sessionHeldAgents';
import { processOwnerKey } from '../ownership/types';
import type { ProcessMetricSample, ProcessMetrics } from './processMetrics';
import { readProcessMetricsForRow, sessionProcessTotal, type indexProcessDiscovery } from './projectMachineProcesses';

/** Custody comes from discovery. Positive exits retire it before the next sum. */
export function readScopedProcessTotal(
    pids: Iterable<number>,
    discovery: ReturnType<typeof indexProcessDiscovery>,
    metrics: ReadonlyMap<number, ProcessMetrics>,
) {
    function* samples() {
        for (const pid of pids) {
            if (discovery.ownership.get(pid)?.level !== 'proven') continue;
            const row = discovery.index.byPid.get(pid);
            if (!row) continue;
            const { metric, memoryBytes, cpuPercent } = readProcessMetricsForRow(row, metrics);
            yield { memoryBytes, cpuPercent, cpuWarming: !metric || metric.cpuReading.state === 'warming' };
        }
    }
    return sessionProcessTotal(samples());
}

export function toScopedDetail(
    base: Pick<MachineProcessesScopedDetailV1, 'kind' | 'sessionId' | 'evidenceModel' | 'platform'>,
    owners: readonly OwnerRowV1[],
    discovery: ReturnType<typeof indexProcessDiscovery>,
    metrics: ReadonlyMap<number, ProcessMetrics>,
    observedAtMs: number,
    selected?: Readonly<{ ref: string; readHistory(): readonly ProcessMetricSample[] | undefined }>,
): MachineProcessesScopedDetailV1 {
    const memberTotal = (rows: readonly ProcessRowV1[]) => readScopedProcessTotal(rows.map(row => row.pid), discovery, metrics);
    function metricFor(row: ProcessRowV1) {
        const metric = metrics.get(row.pid);
        return metric?.ref === row.ref ? metric : undefined;
    }
    const scopedOwner = ({ totals: _totals, members, ...owner }: OwnerRowV1): ScopedProcessOwnerV1 => {
        const byRef = new Map(members.map(row => [row.ref, row]));
        return { ...owner, members: members.map(row => {
            const { cwd: _cwd, evidence: _evidence, chain: _chain, principalName: _principal,
                memoryBytes, cpuPercent: _cpu, browserGroup, ...presentation } = row;
            const metric = metricFor(row);
            return { ...presentation, cpuPercent: metric?.cpuReading ?? { state: 'warming' },
                memoryBytes: metric?.memoryReading ?? (memoryBytes === null ? { state: 'missing' } : { state: 'known', value: memoryBytes }),
                ...(browserGroup ? { browserGroup: { memberRefs: browserGroup.memberRefs,
                    total: memberTotal(browserGroup.memberRefs.flatMap(ref => { const member = byRef.get(ref); return member ? [member] : []; })) } } : {}) };
        }) };
    };
    let sessionOwner: ScopedProcessOwnerV1 | undefined;
    const associatedOwners: ScopedLinkedProcessOwnerV1[] = [];
    let total: Extract<MachineProcessesScopedDetailV1, { state: 'live' }>['total'] = { state: 'empty' };
    let process: Extract<MachineProcessesScopedDetailV1, { state: 'live' }>['process'];
    for (const owner of owners) {
        let visible = owner;
        if (owner.owner.kind === 'session') {
            const heldAgents = discovery.byOwner.get(processOwnerKey(owner.owner))?.flatMap(root => root.heldAgents ?? []);
            if (heldAgents?.length) {
                const { isHolderProcess } = indexSessionHeldAgentProcesses(heldAgents, pid => discovery.index.byPid.get(pid)?.name);
                visible = { ...owner, members: owner.members.filter(row => {
                    const native = discovery.index.byPid.get(row.pid);
                    return !isHolderProcess(row.pid, native?.ppid, native?.name);
                }) };
            }
        }
        const projected = scopedOwner(visible);
        if (selected) {
            const index = visible.members.findIndex(row => row.ref === selected.ref);
            if (index >= 0) {
                const { cwd, evidence, chain, principalName } = visible.members[index];
                const row: ScopedProcessRowV1 = projected.members[index];
                const history = selected.readHistory();
                process = { row: { ...row, ...(cwd === undefined ? {} : { cwd }), ...(evidence ? { evidence } : {}),
                    ...(chain ? { chain } : {}), ...(principalName === undefined ? {} : { principalName }) },
                    ...(history === undefined ? {} : { history: [...history] }) };
            }
        }
        if (owner.owner.kind === 'session') {
            sessionOwner = projected;
            total = memberTotal(owner.members);
        } else {
            associatedOwners.push({ ...projected, total: memberTotal(owner.members) });
        }
    }
    return sessionOwner || associatedOwners.length
        ? { ...base, state: 'live', observedAtMs, total, ...(sessionOwner ? { sessionOwner } : {}), associatedOwners, ...(process ? { process } : {}) }
        : { ...base, state: 'empty' };
}
