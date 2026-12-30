/**
 * Correlates a plugin-runtime managed process to the loopback listener it owns.
 *
 * This lived in `daemon/local/services/managed/registry.ts` until that dormant spine was
 * removed (RU2 surfaces finalization, DEC-6): the registry had no producer, but this
 * selector does — `managedProcessSupervisor.ts` is its live consumer and now its owner.
 * It is deliberately pure: the supervisor supplies inventory candidates from a real scan
 * and this decides which one, if any, belongs to the managed process tree.
 */

export type ManagedEndpointConfidence = 'high' | 'medium' | 'low';

export type ManagedInventoryCandidate = Readonly<{
    id: string;
    port: number;
    address?: Readonly<{ family: 'ipv4' | 'ipv6' | 'unknown' }>;
    confidence: ManagedEndpointConfidence;
    processOwnershipConfidence: ManagedEndpointConfidence;
    provenance?: Readonly<{
        process?: Readonly<{
            pid: number;
            ppid?: number;
            lineagePids?: readonly number[];
            redacted: true;
            command: string;
        }>;
    }>;
}>;

function confidenceRank(confidence: ManagedEndpointConfidence): number {
    if (confidence === 'high') return 3;
    if (confidence === 'medium') return 2;
    return 1;
}

function isCorrelatedProcess(entry: ManagedInventoryCandidate, managedPid: number): boolean {
    const process = entry.provenance?.process;
    if (!process) return false;
    return process.pid === managedPid
        || process.ppid === managedPid
        || process.lineagePids?.includes(managedPid) === true;
}

export function readManagedOwnedTreeEndpointCandidates(input: Readonly<{
    entries: readonly ManagedInventoryCandidate[];
    managedPid: number;
    minimumConfidence: ManagedEndpointConfidence;
}>): ManagedInventoryCandidate[] {
    return input.entries.filter((entry) => (
        isCorrelatedProcess(entry, input.managedPid)
        && confidenceRank(
            entry.provenance?.process?.pid === input.managedPid
                ? 'high'
                : entry.processOwnershipConfidence,
        )
            >= confidenceRank(input.minimumConfidence)
    ));
}

/**
 * Returns the single endpoint owned by `managedPid` (directly, as its parent, or through
 * process lineage) that clears `minimumConfidence`. An exact pid match is treated as `high`
 * regardless of the scanner's ownership grade. Returns `null` when nothing matches **or when
 * several ports do** — ambiguity must never be resolved by picking arbitrarily, because the
 * result becomes a managed service's advertised endpoint. The declared port settles it, and one port
 * bound on both loopback families is one endpoint, addressed over IPv4.
 */
export function selectManagedOwnedTreeEndpoint(input: Readonly<{
    entries: readonly ManagedInventoryCandidate[];
    managedPid: number;
    minimumConfidence: ManagedEndpointConfidence;
    declaredPort?: number;
}>): ManagedInventoryCandidate | null {
    const matches = readManagedOwnedTreeEndpointCandidates(input);
    const declared = matches.filter(entry => entry.port === input.declaredPort);
    const candidates = declared.length > 0 ? declared : matches;
    if (new Set(candidates.map(entry => entry.port)).size !== 1) return null;
    return candidates.find(entry => entry.address?.family !== 'ipv6') ?? candidates[0]!;
}
