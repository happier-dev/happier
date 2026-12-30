import type { MachineProcessesAnswerV1, MachineProcessesTotalsV1, OwnerRowV1, ProcessRowV1, LeftBehindRowV1, AppGroupRowV1, SessionProcessTotalV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import type { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import { equalProcessStart, processOwnerKey, type ProcessOwnerRef, type HappierProcessRoot } from '../ownership/types';
import { createProcessRequesterRootSource, type ProcessOwnerRootSource } from '../ownership/resolveProcessOwnerRequester';
import { resolveProcessOwnershipLevel } from '../ownership/levelRules';
import type { LeftBehindItem } from '../leftBehind/leftBehindTracker';
import { compareProcessPrincipals } from '@/processes/ownership/principal';
import { ancestorsOf, indexCensus } from '@/processes/tree/processTree';
import { classifyProcessRole, type LocalServiceProcessClassification } from '@/processes/classification/classifyProcessRole';
import { serviceOwnerDisplayName, serviceOwnerRole } from '@/lsp/processOwner';
import { readLanguageServerDefinitions, type LanguageServerDefinition } from '@/lsp/languageServerDefinitions';
import type { ProcessRoleCatalog } from '@/processes/classification/processRoleCatalog';
import { redactProcessArgv, redactProcessCommand } from '@/processes/redaction/redactProcessCommand';
import type { ProcessCensusRow } from '@/processes/census/processCensus';
import type { NormalizedLocalServiceInventorySnapshot } from '@/daemon/local/services/inventory/scanner';
import { processRef } from './processRef';
import type { ProcessMetrics, ProcessMetricSample } from './processMetrics';

export type ProcessEnvironmentReadTarget = Readonly<{ serverId: string; environmentId: string }>;
export type ProcessRequester = Readonly<{ accountId: string; custodianAccountId: string;
    /** Captured Account read authority, never supplied by a Process request DTO. */
    canReadEnvironment?(target: ProcessEnvironmentReadTarget): Promise<boolean>;
}>;
export const processEnvironmentReadKey = (target: ProcessEnvironmentReadTarget): string => JSON.stringify([target.serverId, target.environmentId]);
export type ProcessRequesterIdentity = Readonly<{ accountId: string; displayName?: string }>;
export type ProcessRequesterEvidenceFailure = Readonly<{
    owner: ProcessOwnerRef;
    reason: 'requester_unavailable';
}>;
export type ProcessOwnershipRead = Awaited<ReturnType<ReturnType<typeof createProcessOwnershipRuntime>['readOwners']>>;
export type ProcessesProjectionInput = Readonly<{
    machineId: string; scope: 'happier' | 'all'; view: 'tree' | 'owners'; detailToken?: string; sessionId?: string; query?: string;
}>;
export type ProcessRequesterDisplayIdentities = ReadonlyMap<string, Readonly<{ accountId: string; displayName: string }>>;
export type ReadProcessRequesterIdentities = (accountIds: readonly string[]) => Promise<ProcessRequesterDisplayIdentities>;
export type ProcessesProjectionOptions = Readonly<{
    platform: 'linux' | 'darwin' | 'win32'; selfPid?: number; bootTimeMs?: number; allProcessesVisible: boolean;
    requesterForOwner(owner: ProcessOwnerRef, roots: ProcessOwnerRootSource): ProcessRequesterIdentity | null;
    requesterIdentities?: ProcessRequesterDisplayIdentities;
    readableEnvironments?: ReadonlySet<string>;
    onRequesterEvidenceUnavailable?(failure: ProcessRequesterEvidenceFailure): void;
    confirmed: readonly LeftBehindItem[]; metrics?: ReadonlyMap<number, ProcessMetrics>;
    history?(ref: string): readonly ProcessMetricSample[] | undefined;
    capturedAtMs?: number;
    ports?: NormalizedLocalServiceInventorySnapshot; indexedPorts?: ReturnType<typeof indexProcessPorts>; roleCatalog?: ProcessRoleCatalog;
    principalName?(row: ProcessCensusRow): string;
    discovery?: ReturnType<typeof indexProcessDiscovery>;
    candidates?: Iterable<number>;
    onDisclosedMember?(pid: number, owner: ProcessOwnerRef, custody: ProcessOwnershipReadOk['rows'][number]['level']): void;
    readCeiling?(root: HappierProcessRoot): OwnerRowV1['ceiling'];
}>;
type TotalMember = Readonly<{ memoryBytes: number | null; cpuPercent?: number; cpuWarming?: boolean }>;
type ProcessOwnershipReadOk = Extract<ProcessOwnershipRead, { status: 'ok' }>;

/** Match measurements to the census generation before reading either metric. */
export function readProcessMetricsForRow(row: ProcessCensusRow, metrics: ReadonlyMap<number, ProcessMetrics> | undefined,
    ref = processRef(row.pid, row.start)) {
    const candidate = metrics?.get(row.pid);
    const metric = candidate?.ref === ref ? candidate : undefined;
    return { metric, memoryBytes: metric ? metric.memoryBytes : row.memory?.bytes ?? null, cpuPercent: metric?.cpuPercent };
}
function accumulateProcessTotals(rows: Iterable<TotalMember>) {
    let count = 0;
    let memory = 0;
    let memoryMissing = 0;
    let cpu = 0;
    let warming = 0;
    let cpuMissing = 0;
    for (const row of rows) {
        count++;
        if (row.memoryBytes === null) memoryMissing++;
        else memory += row.memoryBytes;
        if (row.cpuPercent !== undefined) cpu += row.cpuPercent;
        else if (row.cpuWarming) warming++;
        else cpuMissing++;
    }
    return { count, memory, memoryMissing, cpu: Math.min(100, cpu), warming, cpuMissing };
}

export function processTotals(rows: readonly TotalMember[]): MachineProcessesTotalsV1 {
    const { count, memory, memoryMissing, cpu, warming, cpuMissing } = accumulateProcessTotals(rows);
    return { processCount: count, memoryBytes: memoryMissing ? null : memory,
        ...(warming + cpuMissing ? {} : { cpuPercent: cpu }) };
}

export function sessionProcessTotal(rows: Iterable<TotalMember>): SessionProcessTotalV1 {
    const { count, memory, memoryMissing, cpu, warming, cpuMissing } = accumulateProcessTotals(rows);
    if (!count) return { state: 'empty' };
    return { state: 'measured', processCount: count,
        cpuPercent: warming + cpuMissing === count
            ? { state: 'unknown', reason: warming ? 'warming' : 'missing_coverage' }
            : { state: 'known', value: cpu, warmingCount: warming, missingCount: cpuMissing },
        memoryBytes: memoryMissing === count ? { state: 'unknown', reason: 'missing_coverage' }
            : { state: 'known', value: memory, missingCount: memoryMissing } };
}
function appGroup(row: ProcessCensusRow, platform: ProcessesProjectionOptions['platform']): string {
    if (platform === 'darwin') return row.executablePath?.split(/[\\/]/u).find(part => part.endsWith('.app'))?.slice(0, -4) || row.name;
    if (platform === 'linux') return row.cgroup?.split('/').reverse().find(part => /^app-.*\.scope$|\.service$/u.test(part)) || row.name;
    return row.name;
}
function belongsToSession(owner: ProcessOwnerRef, sessionId: string): boolean {
    return 'sessionId' in owner && owner.sessionId === sessionId;
}
function processProgramName(name: string, executable?: string): string {
    if (name !== 'node-MainThread') return name || 'unknown';
    const basename = executable?.split(/[\\/]/u).at(-1);
    return basename ? redactProcessArgv([basename])[0] || 'node' : 'node';
}

function matches(row: ProcessRowV1, queryLower: string): boolean {
    if (!queryLower) return true;
    if (row.name.toLocaleLowerCase().includes(queryLower)) return true;
    if (row.command?.toLocaleLowerCase().includes(queryLower)) return true;
    if (row.role?.toLocaleLowerCase().includes(queryLower)) return true;
    if (row.browserEngine?.toLocaleLowerCase().includes(queryLower)) return true;
    if (row.driverLabel?.toLocaleLowerCase().includes(queryLower)) return true;
    if (String(row.pid).toLocaleLowerCase().includes(queryLower)) return true;
    if (row.ports) {
        for (const port of row.ports) {
            if (String(port.port).toLocaleLowerCase().includes(queryLower)) return true;
        }
    }
    return false;
}

export function indexProcessDiscovery(read: Extract<ProcessOwnershipRead, { status: 'ok' }>) {
    const index = indexCensus(read.snapshot.rows);
    const ownership = new Map(read.rows.map(row => [row.pid, row]));
    const byOwner = new Map<string, HappierProcessRoot[]>();
    const bySession = new Map<string, number[]>();
    for (const root of read.roots) {
        const key = processOwnerKey(root.owner);
        const matching = byOwner.get(key);
        if (matching) matching.push(root);
        else byOwner.set(key, [root]);
    }
    for (const row of read.rows) {
        const owner = row.owner;
        if (!owner || row.level === 'left_behind' || !('sessionId' in owner) || !owner.sessionId) continue;
        const matching = bySession.get(owner.sessionId);
        if (matching) matching.push(row.pid);
        else bySession.set(owner.sessionId, [row.pid]);
    }
    return { index, ownership, byOwner, bySession };
}

/** Availability needs no row projection; shared by answers and parked-watch admission. */
export function indexProcessPorts(snapshot?: NormalizedLocalServiceInventorySnapshot) {
    const portsByPid = new Map<number, Array<{ port: number; inventoryEntryId: string; startTimeMs?: number }>>();
    for (const entry of snapshot?.entries ?? []) {
        if (entry.state !== 'listening') continue;
        const process = entry.provenance?.process;
        if (!process) continue;
        const port = { port: entry.port, inventoryEntryId: entry.id, startTimeMs: process.processStartTimeMs };
        const matching = portsByPid.get(process.pid);
        if (matching) matching.push(port);
        else portsByPid.set(process.pid, [port]);
    }
    return portsByPid;
}

export function resolveMachineProcessesUnavailableReason(read: ProcessOwnershipRead, request: ProcessesProjectionInput,
    requester: ProcessRequester, options: Pick<ProcessesProjectionOptions, 'platform' | 'bootTimeMs' | 'allProcessesVisible'>
): MachineProcessesAnswerV1['reason'] {
    return read.status !== 'ok' ? read.reason : request.scope === 'all' && requester.accountId !== requester.custodianAccountId ? 'permission_denied'
        : request.scope === 'all' && !options.allProcessesVisible ? 'all_processes_disabled'
        : options.platform === 'linux' && options.bootTimeMs === undefined ? 'read_failed' : undefined;
}

/** Privacy is enforced on canonical ownership, before commands or histories enter any wire projection. */
export function projectMachineProcesses(read: ProcessOwnershipRead, request: ProcessesProjectionInput,
    requester: ProcessRequester, options: ProcessesProjectionOptions): MachineProcessesAnswerV1;
export function projectMachineProcesses(read: ProcessOwnershipRead, request: ProcessesProjectionInput,
    requester: ProcessRequester, options: ProcessesProjectionOptions, readRequesterIdentities: ReadProcessRequesterIdentities | undefined
): MachineProcessesAnswerV1 | Promise<MachineProcessesAnswerV1>;
export function projectMachineProcesses(read: ProcessOwnershipRead, request: ProcessesProjectionInput,
    requester: ProcessRequester, options: ProcessesProjectionOptions, readRequesterIdentities?: ReadProcessRequesterIdentities
): MachineProcessesAnswerV1 | Promise<MachineProcessesAnswerV1> {
    const zero = processTotals([]);
    const base = { v: 1 as const, machineId: request.machineId, capturedAtMs: options.capturedAtMs
        ?? (read.status === 'ok' ? read.snapshot.capturedAtMs : Date.now()),
        platform: options.platform, evidenceModel: options.platform === 'darwin' ? 'tree_and_marker' as const : 'fenced' as const };
    const custodian = requester.accountId === requester.custodianAccountId;
    const reason = resolveMachineProcessesUnavailableReason(read, request, requester, options);
    if (reason) return { ...base, state: 'unavailable', reason, owners: [], leftBehind: [], totals: { happier: zero, leftBehind: zero } };
    if (read.status !== 'ok') throw new Error('Unreachable unavailable process read');
    const { index, ownership, byOwner } = options.discovery ?? indexProcessDiscovery(read);
    const principal = index.byPid.get(options.selfPid ?? process.pid)?.principal ?? null;
    const queryLower = request.query?.trim().toLocaleLowerCase() ?? '';
    const rootSource = createProcessRequesterRootSource(byOwner, options.requesterForOwner);
    const redactedCommandByPid = new Map<number, string | undefined>();
    const redactedAncestorCommandByPid = new Map<number, string>();
    const readRedactedCommand = (target: ProcessCensusRow): string | undefined => {
        if (redactedCommandByPid.has(target.pid)) return redactedCommandByPid.get(target.pid);
        const argv = target.argv;
        const redacted = argv ? redactProcessCommand(argv)
            : target.commandLine ? redactProcessCommand(target.commandLine) : undefined;
        redactedCommandByPid.set(target.pid, redacted);
        if (redacted !== undefined) redactedAncestorCommandByPid.set(target.pid, redacted);
        return redacted;
    };
    const readRedactedAncestorCommand = (ancestor: ProcessCensusRow): string => {
        const cached = redactedAncestorCommandByPid.get(ancestor.pid);
        if (cached !== undefined) return cached;
        const argv = ancestor.argv;
        const redacted = argv ? redactProcessCommand(argv)
            : ancestor.commandLine ? redactProcessCommand(ancestor.commandLine)
            : redactProcessCommand(ancestor.commandLine ?? ancestor.name);
        redactedAncestorCommandByPid.set(ancestor.pid, redacted);
        if (argv || ancestor.commandLine) redactedCommandByPid.set(ancestor.pid, redacted);
        return redacted;
    };
    let languageServerDefinitions: readonly LanguageServerDefinition[] | undefined;
    const portsByPid = options.indexedPorts ?? indexProcessPorts(options.ports);
    const confirmed = new Map(options.confirmed.map(item => [item.ref, item]));
    const owners = new Map<string, OwnerRowV1>();
    const leftBehind: LeftBehindRowV1[] = [];
    const notHappier = new Map<string, AppGroupRowV1>();
    const foreign: Array<{ memoryBytes: number | null; cpuPercent?: number }> = [];
    const foreignNames = new Set<string>();
    const othersWork = new Set<string>();
    let unverifiableCount = 0;
    let liveDetail: ProcessRowV1 | undefined;
    const history: Record<string, ProcessMetricSample[]> = {};
    let displayIdentities = options.requesterIdentities;
    const openOwner = (ownerRef: ProcessOwnerRef, ownerKey: string, identity: ProcessRequesterIdentity | null): OwnerRowV1 => {
        const opened = owners.get(ownerKey);
        if (opened) return opened;
        // The Home names only people with access now. A former guest's work stays theirs, without a name.
        const displayIdentity = identity?.displayName ? { accountId: identity.accountId, displayName: identity.displayName }
            : identity ? displayIdentities?.get(identity.accountId)
                ?? (custodian ? { accountId: identity.accountId, displayName: '' } : undefined) : undefined;
        const roots = (byOwner.get(ownerKey) ?? []).filter(root => {
            const native = index.byPid.get(root.pid);
            return root.live && native && ownership.has(root.pid) && equalProcessStart(root.start, native.start);
        });
        const sessionRoot = roots.find(root => root.owner.kind === 'session');
        // A shared process belongs to no single Session, so a hosted Session's root is named by its own lifecycle fact.
        const root = sessionRoot?.hostedSession ? sessionRoot : roots.find(root => {
            const claim = ownership.get(root.pid);
            return claim?.owner && processOwnerKey(claim.owner) === ownerKey
                && equalProcessStart(root.start, claim.start)
                && (claim.level === 'proven' || claim.level === 'likely');
        });
        const rootLevel = root?.hostedSession ? 'proven' : root ? ownership.get(root.pid)?.level : undefined;
        const owner: OwnerRowV1 = { rowId: ownerKey, owner: ownerRef,
            state: roots.some(root => root.state === 'stopping') ? 'stopping' : 'running',
            // Sessions use the executor's next-message resume path, not a service launch callback.
            canStartAgain: !!sessionRoot && !sessionRoot.hostedSession || roots.some(root => !!root.startAgain),
            ...(sessionRoot?.hostedSession ? { hostedSession: true } : {}),
            ...(ownerRef.kind !== 'container' && root && (rootLevel === 'proven' || rootLevel === 'likely')
                ? { root: { ref: processRef(root.pid, index.byPid.get(root.pid)!.start), level: rootLevel } } : {}),
            members: [], totals: zero,
            ...(displayIdentity && displayIdentity.accountId !== requester.custodianAccountId ? { requester: displayIdentity } : {}) };
        const limit = sessionRoot && options.readCeiling?.(sessionRoot);
        if (limit) owner.ceiling = limit;
        owners.set(ownerKey, owner);
        return owner;
    };
    const append = (row: ProcessCensusRow, resolved: (ProcessOwnershipRead & { status: 'ok' })['rows'][number],
        ref: string, level: typeof resolved.level, facts: { memoryBytes: number | null; cpuPercent?: number },
        ownerKey: string, environmentOwner: boolean, identity: ProcessRequesterIdentity | null,
        ownerRef: ProcessOwnerRef) => {
        if (!environmentOwner && custodian && !identity) {
            options.onRequesterEvidenceUnavailable?.({ owner: ownerRef, reason: 'requester_unavailable' });
            if (!request.sessionId) unverifiableCount++;
            return;
        }
        const ownerMember = level === 'proven' || level === 'likely' || level === 'unknown';
        if (options.onDisclosedMember) {
            if (ownerMember) options.onDisclosedMember(row.pid, ownerRef, resolved.level);
            return;
        }
        const command = readRedactedCommand(row);
        const ownerRole = serviceOwnerRole(ownerRef);
        let classification: LocalServiceProcessClassification;
        if (ownerRole) {
            languageServerDefinitions ??= readLanguageServerDefinitions();
            const ownerDisplayName = serviceOwnerDisplayName(ownerRef, languageServerDefinitions);
            classification = { role: ownerRole, ...(ownerDisplayName ? { displayName: ownerDisplayName } : {}), signals: [] };
        } else {
            const ancestors = ancestorsOf(index, row.pid);
            const outsideNativeOwner = ownerRef.kind === 'container' ? ancestors.findIndex(ancestor => {
                const claim = ownership.get(ancestor.pid);
                return !claim?.owner || processOwnerKey(claim.owner) !== ownerKey || !equalProcessStart(claim.start, ancestor.start);
            }) : -1;
            const visibleAncestors = outsideNativeOwner < 0 ? ancestors : ancestors.slice(0, outsideNativeOwner);
            classification = classifyProcessRole({
                command: command ?? row.name,
                cwd: row.cwd,
                ...options.roleCatalog,
                ancestors: visibleAncestors.map(ancestor => ({ command: readRedactedAncestorCommand(ancestor) })),
            });
        }
        const parent = row.ppid === null ? undefined : index.byPid.get(row.ppid);
        const parentOwner = parent ? ownership.get(parent.pid) : undefined;
        const ports = portsByPid.get(row.pid)?.filter(port => port.startTimeMs === undefined || port.startTimeMs === row.start.startTimeMs)
            .map(({ port, inventoryEntryId }) => ({ port, inventoryEntryId }));
        const processRow: ProcessRowV1 = { rowId: ref, ref, name: processProgramName(row.name, row.executablePath ?? row.argv?.[0]), pid: row.pid,
            startedAtMs: options.platform === 'linux' ? options.bootTimeMs! + row.start.startTimeMs : row.start.startTimeMs,
            ...facts, memoryKind: row.memory?.kind ?? null, level: level === 'not_happier' ? 'unknown' : level,
            ...(parent && parentOwner?.owner && processOwnerKey(parentOwner.owner) === ownerKey ? { parentRowId: processRef(parent.pid, parent.start) } : { parentRowId: ownerKey }),
            ...(command === undefined ? {} : { command }), ...(row.cwd ? { cwd: row.cwd } : {}), ...(classification.role ? { role: classification.role } : {}),
            ...(classification.displayName ? { displayName: classification.displayName } : {}),
            ...(classification.browserEngine ? { browserEngine: classification.browserEngine, browserHelper: classification.browserHelper } : {}),
            ...(classification.driverLabel ? { driverLabel: classification.driverLabel } : {}),
            ...(ports?.length ? { ports } : {}), ...(request.detailToken === ref ? { evidence: [...resolved.evidence], chain: resolved.chain.map(link => ({ ...link, name: processProgramName(link.name) })),
                ...(options.principalName ? { principalName: options.principalName(row) } : {}) } : {}) };
        if (level === 'left_behind') {
            if (!matches(processRow, queryLower)) return;
            const item = confirmed.get(ref);
            if (!item || !resolved.ownerEnded) return;
            leftBehind.push({ ...processRow, level: 'left_behind', owner: ownerRef, confirmedAtMs: item.confirmedAtMs });
        } else if (ownerMember) {
            openOwner(ownerRef, ownerKey, identity).members.push(processRow);
            if (processRow.chain && !resolved.ownerEnded) liveDetail = processRow;
        }
        if (request.detailToken === ref) {
            const samples = options.history?.(ref);
            if (samples) history[ref] = [...samples];
        }
    };
    let pending: { rows: (() => void)[]; accountIds: Set<string> } | undefined;
    const awaitRequesterName = (identity: ProcessRequesterIdentity | null) => {
        if (!readRequesterIdentities || !custodian || !identity || identity.accountId === requester.custodianAccountId
            || identity.displayName || displayIdentities?.has(identity.accountId)) return;
        pending ??= { rows: [], accountIds: new Set() };
        pending.accountIds.add(identity.accountId);
    };
    const candidates = options.candidates
        ? [...options.candidates].flatMap(pid => { const row = index.byPid.get(pid); return row ? [row] : []; })
        : index.byPid.values();
    for (const row of candidates) {
        const resolved = ownership.get(row.pid);
        if (!resolved || !equalProcessStart(resolved.start, row.start)) continue;
        const ref = processRef(row.pid, row.start);
        const { metric, memoryBytes, cpuPercent } = readProcessMetricsForRow(row, options.metrics, ref);
        const level = metric?.identityUnavailable ? resolveProcessOwnershipLevel({ samePrincipal: undefined,
            ownerEnded: resolved.ownerEnded, evidence: resolved.evidence, observationsIncomplete: true }) : resolved.level;
        const facts = { memoryBytes, ...(cpuPercent === undefined ? {} : { cpuPercent }) };
        const ownPrincipal = compareProcessPrincipals(row.principal, principal);
        if (!resolved.owner) {
            if (level === 'unknown') { if (custodian && !request.sessionId) unverifiableCount++; continue; }
            if (custodian && ownPrincipal === 'other') { foreign.push(facts); foreignNames.add(options.principalName?.(row) ?? row.principal!.value); }
            if (custodian && request.scope === 'all' && ownPrincipal === 'self' && level === 'not_happier') {
                const group = appGroup(row, options.platform);
                const existing = notHappier.get(group) ?? { appGroup: group, members: [] };
                existing.members.push({ name: row.name, appGroup: group, pid: row.pid, ref, ...facts });
                notHappier.set(group, existing);
            }
            continue;
        }
        const ownerKey = processOwnerKey(resolved.owner);
        const environmentOwner = resolved.owner.kind === 'container' && resolved.owner.environmentId !== undefined;
        if (resolved.owner.kind === 'container' && resolved.owner.machineId !== request.machineId) continue;
        if (environmentOwner && !options.readableEnvironments?.has(processEnvironmentReadKey({
            serverId: resolved.owner.serverId, environmentId: resolved.owner.environmentId! }))) continue;
        const identity = environmentOwner ? null : rootSource.requesterFor(resolved.owner, ownerKey);
        if (!environmentOwner && !custodian && identity?.accountId !== requester.accountId) { othersWork.add(ownerKey); continue; }
        if (request.sessionId && !belongsToSession(resolved.owner, request.sessionId)) continue;
        awaitRequesterName(identity);
        // Keep group and member order across the asynchronous disclosure. The
        // ordinary path appends directly and never allocates the deferred queue.
        const ownerRef = resolved.owner;
        if (pending) pending.rows.push(() => append(row, resolved, ref, level, facts, ownerKey, environmentOwner, identity, ownerRef));
        else append(row, resolved, ref, level, facts, ownerKey, environmentOwner, identity, ownerRef);
    }
    // A Session in the shared host may have no process of its own. It is running all the same, so it
    // keeps its row; a search over processes has nothing of it to match.
    if ((!options.candidates || request.sessionId) && !queryLower) {
        const roots = request.sessionId
            ? byOwner.get(processOwnerKey({ kind: 'session', sessionId: request.sessionId })) ?? []
            : read.roots;
        for (const root of roots) {
            const native = index.byPid.get(root.pid);
            if (!root.hostedSession || !root.live || !native || !ownership.has(root.pid) || !equalProcessStart(root.start, native.start)) continue;
            const ownerKey = processOwnerKey(root.owner);
            const identity = rootSource.requesterFor(root.owner, ownerKey);
            if (!custodian && identity?.accountId !== requester.accountId) { othersWork.add(ownerKey); continue; }
            if (!identity) { options.onRequesterEvidenceUnavailable?.({ owner: root.owner, reason: 'requester_unavailable' }); continue; }
            awaitRequesterName(identity);
            if (options.onDisclosedMember) continue;
            if (pending) pending.rows.push(() => { openOwner(root.owner, ownerKey, identity); });
            else openOwner(root.owner, ownerKey, identity);
        }
    }
    const finish = (): MachineProcessesAnswerV1 => {
        // Scoped consumers aggregate typed readings using their retained custody set.
        // Leave the legacy totals untouched for the Machine Processes envelope.
        const legacyTotals = options.candidates ? () => zero : processTotals;
        const ownerRows = [...owners.values()].map(owner => {
            const members = new Map(owner.members.map(row => [row.pid, row]));
            const browserMembers = new Map<number, ProcessRowV1[]>();
            for (const row of owner.members) {
                if (!row.browserEngine) continue;
                const main = row.browserHelper ? ancestorsOf(index, row.pid).map(ancestor => members.get(ancestor.pid))
                    .find(ancestor => ancestor !== undefined && ancestor.browserEngine === row.browserEngine && !ancestor.browserHelper) : row;
                if (!main) continue;
                const group = browserMembers.get(main.pid) ?? [];
                group.push(row); browserMembers.set(main.pid, group);
                if (row !== main) row.parentRowId = main.rowId;
            }
            const selected = new Set(owner.members.filter(row => matches(row, queryLower)).map(row => row.ref));
            for (const [pid, group] of browserMembers) if (group.some(row => selected.has(row.ref))) selected.add(members.get(pid)!.ref);
            const visible = owner.members.filter(row => selected.has(row.ref));
            for (const [pid, group] of browserMembers) {
                const main = members.get(pid)!;
                const shown = [main, ...group.filter(row => row !== main && selected.has(row.ref))];
                main.browserGroup = { memberRefs: shown.map(row => row.ref), totals: legacyTotals(shown) };
            }
            // Its share of the shared process can't be told apart, so an empty row says "unknown", never 0.
            const totals = owner.members.length ? legacyTotals(visible) : { processCount: 0, memoryBytes: null };
            return { ...owner, members: visible, totals };
        }).filter(owner => owner.members.length || owner.hostedSession && !queryLower);
        // Reuse the labels already disclosed for these live members. An ancestor
        // outside this answer keeps the census program name, with no command data.
        if (liveDetail?.chain) {
            const names = new Map<number, string>();
            for (const owner of ownerRows) {
                for (const row of owner.members) names.set(row.pid, row.displayName ?? row.name);
            }
            liveDetail.chain = liveDetail.chain.map(link => {
                const shown = names.get(link.pid);
                if (shown) return { ...link, name: shown };
                const claim = ownership.get(link.pid);
                const native = index.byPid.get(link.pid);
                if (native && claim?.owner?.kind === 'happier' && claim.level === 'proven') {
                    return { ...link, name: processProgramName(native.name, native.executablePath ?? native.argv?.[0]) };
                }
                return link;
            });
        }
        // Owner observations were aggregated at capture time, before membership can change.
        // No process detail or recipient-hidden owner history enters the wire answer.
        if (options.history) for (const owner of ownerRows) {
            const samples = options.history(owner.rowId);
            if (samples) history[owner.rowId] = [...samples];
        }
        return { ...base, state: 'live', owners: ownerRows.map(owner => request.view === 'owners' ? { ...owner, members: [] } : owner), leftBehind,
            ...(custodian && request.scope === 'all' ? { notHappier: [...notHappier.values()] } : {}),
            ...(custodian && foreign.length ? { otherPrincipals: (() => {
                const { processCount: _count, ...totals } = processTotals(foreign);
                return { count: foreign.length, ...totals, names: [...foreignNames] };
            })() } : {}),
            ...(!custodian ? { othersWork: { count: othersWork.size } } : {}),
            ...(custodian && !request.sessionId ? { unverifiableCount } : {}),
            totals: { happier: options.candidates ? zero : processTotals(ownerRows.flatMap(owner => owner.members)),
                leftBehind: legacyTotals(leftBehind) },
            ...(Object.keys(history).length ? { history } : {}) };
    };
    if (!readRequesterIdentities || !pending) return finish();
    const deferred = pending;
    return readRequesterIdentities([...deferred.accountIds]).catch(() => undefined).then(identities => {
        if (identities) displayIdentities = identities;
        for (const row of deferred.rows) row();
        return finish();
    });
}
