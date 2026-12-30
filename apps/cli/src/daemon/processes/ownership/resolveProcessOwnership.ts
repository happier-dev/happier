import type { ProcessCensusSnapshot, ProcessPrincipal } from '@/processes/census/processCensus';
import { parseHappierLinuxScopeName, parseProcessOwnerTag, parseWindowsJobCustodyOwnerTag } from '@/processes/ownerTag';
import { compareProcessPrincipals } from '@/processes/ownership/principal';
import { ancestorsOf, indexCensus } from '@/processes/tree/processTree';
import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';
import { equalProcessStart, processOwnerKey, type HappierProcessRoot, type ListenerFact, type ResolvedProcessOwnership, type ProcessEvidence } from './types';
import { resolveProcessOwnershipLevel } from './levelRules';
export type { HappierProcessRoot, ProcessOwnerRef, ProcessEvidence, ProcessOwnershipLevel, ResolvedProcessOwnership } from './types';

export function resolveProcessOwnership(input: Readonly<{
    snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }>;
    roots: readonly HappierProcessRoot[];
    daemonPrincipal: ProcessPrincipal | null;
    daemonScopeKey?: string;
    platform?: NodeJS.Platform;
    listeners?: readonly ListenerFact[];
    capturedOwnership?: readonly ResolvedProcessOwnership[];
}>): readonly ResolvedProcessOwnership[] {
    const platform = input.platform ?? process.platform;
    const index = indexCensus(input.snapshot.rows);
    type IndexedRoot = Readonly<{ root: HappierProcessRoot; ownerKey: string; live: boolean; index: number }>;
    type LinuxUnitFenceEntry = Readonly<{ root: HappierProcessRoot; index: number; exactPrefix: string; slashPrefix: string }>;
    const rootsByOwner = new Map<string, IndexedRoot>();
    const rootsByPid = new Map<number, IndexedRoot[]>();
    const liveByPid = new Map<number, IndexedRoot[]>();
    const endedByPid = new Map<number, IndexedRoot[]>();
    const indexedByRoot = new Map<HappierProcessRoot, IndexedRoot>();
    const linuxUnitPrefixes = new Map<string, LinuxUnitFenceEntry[]>();
    const windowsJobRoots = new Map<string, Readonly<{ root: HappierProcessRoot; index: number }>>();
    const nativePrefixes = new Map<string, Readonly<{ root: HappierProcessRoot; prefix: string }> | null>();
    for (let rootIndex = 0; rootIndex < input.roots.length; rootIndex += 1) {
        const root = input.roots[rootIndex]!;
        const ownerKey = processOwnerKey(root.owner);
        const live = root.live;
        const containment = root.containment;
        const entry: IndexedRoot = { root, ownerKey, live, index: rootIndex };
        indexedByRoot.set(root, entry);
        const byPid = rootsByPid.get(root.pid);
        if (byPid) byPid.push(entry);
        else rootsByPid.set(root.pid, [entry]);
        // An ended hosted Session leaves its host running: that process is never what it left behind.
        if (!live && !root.hostedSession) {
            const endedList = endedByPid.get(root.pid);
            if (endedList) endedList.push(entry);
            else endedByPid.set(root.pid, [entry]);
        }
        if (root.owner.kind !== 'container') {
            if (containment?.kind === 'linux_unit') {
                const normalized = containment.prefix.replace(/\/+$/u, '');
                const fenceEntry: LinuxUnitFenceEntry = {
                    root, index: rootIndex, exactPrefix: containment.prefix, slashPrefix: `${normalized}/`,
                };
                const bucket = linuxUnitPrefixes.get(normalized);
                if (bucket) bucket.push(fenceEntry);
                else linuxUnitPrefixes.set(normalized, [fenceEntry]);
            } else if (containment?.kind === 'windows_job' && !windowsJobRoots.has(containment.name)) {
                windowsJobRoots.set(containment.name, { root, index: rootIndex });
            }
        }
        const previous = rootsByOwner.get(ownerKey);
        if (!previous || live && !previous.live) rootsByOwner.set(ownerKey, entry);
        const current = index.byPid.get(root.pid);
        if (live && current && equalProcessStart(current.start, root.start)) {
            const liveList = liveByPid.get(root.pid);
            if (liveList) liveList.push(entry);
            else liveByPid.set(root.pid, [entry]);
            if (platform === 'linux' && root.owner.kind === 'container' && containment?.kind === 'linux_container') {
                const previousNative = nativePrefixes.get(containment.prefix);
                nativePrefixes.set(containment.prefix, previousNative === null
                    || previousNative && indexedByRoot.get(previousNative.root)?.ownerKey !== ownerKey ? null : { root, prefix: containment.prefix });
            }
        }
    }
    const workspaceRoots: IndexedRoot[] = [];
    for (const entry of rootsByOwner.values()) {
        if (entry.root.owner.kind !== 'container' && !entry.root.ancestryOnly && entry.root.workspacePath) workspaceRoots.push(entry);
    }
    // A mark that names a Session's own server leads to that Session.
    for (const entry of indexedByRoot.values()) for (const serviceId of entry.root.serviceIds ?? []) {
        const serviceKey = processOwnerKey({ kind: 'service', serviceId });
        const previous = rootsByOwner.get(serviceKey);
        if (!previous || entry.live && !previous.live) rootsByOwner.set(serviceKey, entry);
    }
    const findOrdinaryFence = (cgroup: string | undefined, jobs: readonly string[] | undefined): HappierProcessRoot | undefined => {
        let bestRoot: HappierProcessRoot | undefined;
        let bestIndex = Number.POSITIVE_INFINITY;
        if (linuxUnitPrefixes.size > 0 && cgroup) {
            const checkBucket = (key: string) => {
                const bucket = linuxUnitPrefixes.get(key);
                if (!bucket) return;
                for (const candidate of bucket) {
                    if (candidate.index >= bestIndex) break;
                    if (cgroup === candidate.exactPrefix || cgroup.startsWith(candidate.slashPrefix)) {
                        bestIndex = candidate.index;
                        bestRoot = candidate.root;
                        break;
                    }
                }
            };
            let path = cgroup.replace(/\/+$/u, '');
            for (;;) {
                checkBucket(path);
                if (!path) break;
                const slash = path.lastIndexOf('/');
                if (slash < 0) break;
                path = path.slice(0, slash);
            }
        }
        if (windowsJobRoots.size > 0 && jobs) {
            for (const job of jobs) {
                const candidate = windowsJobRoots.get(job);
                if (candidate && candidate.index < bestIndex) {
                    bestIndex = candidate.index;
                    bestRoot = candidate.root;
                }
            }
        }
        return bestRoot;
    };
    const listening = new Set(input.listeners?.flatMap(item => item.pid === undefined ? [] : [item.pid]) ?? []);
    const captured = new Map(input.capturedOwnership?.map(item => [item.pid, item]) ?? []);
    const partial = new Map(input.snapshot.partial?.map(item => [item.pid, item.missing]) ?? []);
    const baseResults: ResolvedProcessOwnership[] = input.snapshot.rows.map(row => {
        const principal = compareProcessPrincipals(row.principal, input.daemonPrincipal);
        const lineage = [row, ...ancestorsOf(index, row.pid)];
        const evidence: ProcessEvidence[] = [
            { kind: 'fence', state: 'not_available', reason: platform === 'darwin' ? 'macos_no_fence' : platform === 'win32' ? 'job_join_failed' : 'no_systemd_user_manager' },
            { kind: 'parent_chain', state: 'not_met', reason: 'no_live_root' },
            { kind: 'marker', state: 'not_met', reason: 'marker_cleared' },
            { kind: 'group_and_port', state: 'not_met', reason: 'no_group_or_port_match' },
        ];
        let nativeFence: Readonly<{ root: HappierProcessRoot; prefix: string }> | null | undefined;
        // Deepest admitted cgroup wins, including a genuinely nested container.
        // The immutable native root facts are indexed once, never rescanned per process.
        if (nativePrefixes.size) for (let path = row.cgroup; path && nativeFence === undefined; path = path.slice(0, path.lastIndexOf('/'))) {
            nativeFence = nativePrefixes.get(path);
        }
        const nativeConflict = nativeFence === null;
        const nativePrefix = nativeFence?.prefix;
        const outsideNativeFence = nativePrefix ? lineage.findIndex(item => item.cgroup !== nativePrefix
            && !item.cgroup?.startsWith(`${nativePrefix}/`)) : -1;
        const chain = [...(outsideNativeFence < 0 ? lineage : lineage.slice(0, outsideNativeFence))]
            .reverse().map(item => ({ pid: item.pid, name: item.name }));
        let fence = nativeFence?.root;
        let parent: HappierProcessRoot | undefined;
        let sharedHostPid: number | undefined;
        let marker: HappierProcessRoot | undefined;
        let markerUnknown = nativeConflict;
        if (principal === 'self' && nativeFence === undefined) {
            fence = findOrdinaryFence(row.cgroup, row.jobs);
            // A native fence survives its spawning root. Decode only the canonical
            // platform name and join it to a known lifecycle owner in this home.
            const fenceTags = platform === 'linux'
                ? (row.cgroup?.split('/').reverse().map(parseHappierLinuxScopeName) ?? [])
                : platform === 'win32' ? (row.jobs?.map(name => parseProcessOwnerTag(parseWindowsJobCustodyOwnerTag(name))) ?? []) : [];
            for (const tag of fence ? [] : fenceTags) {
                if (!tag || tag.daemonScopeKey !== input.daemonScopeKey) continue;
                const candidate = rootsByOwner.get(processOwnerKey(tag.owner));
                if (candidate && !candidate.root.ancestryOnly) { fence = candidate.root; break; }
                if (!candidate) markerUnknown = true;
            }
            if (fence) evidence[0] = { kind: 'fence', state: 'met', reason: platform === 'win32' ? 'windows_job' : 'linux_scope' };
            else if (platform === 'linux' && markerUnknown) evidence[0] = { kind: 'fence', state: 'not_available', reason: 'required_fields_unreadable' };
            else if (row.cgroup || row.jobs) evidence[0] = { kind: 'fence', state: 'not_met', reason: 'outside_fence' };
            // The nearest live root decides. A session host carries one live root per hosted
            // Session, so it is no single Session's chain: its own tag and each Agent's
            // tag or fence decide instead, never an arbitrary first hosted Session.
            for (const item of lineage) {
                const liveEntries = liveByPid.get(item.pid);
                if (!liveEntries) continue;
                const candidates = liveEntries.filter(entry => entry.root.owner.kind !== 'container' && row.start.startTimeMs >= entry.root.start.startTimeMs);
                if (!candidates.length) continue;
                const firstOwnerKey = candidates[0]!.ownerKey;
                if (candidates.every(entry => entry.ownerKey === firstOwnerKey)) parent = candidates[0]!.root;
                else if (candidates.some(entry => entry.root.owner.kind === 'session')) sharedHostPid = item.pid;
                break;
            }
            if (parent) evidence[1] = { kind: 'parent_chain', state: 'met', reason: 'live_root_chain' };
            {
                const tagged = lineage.find(item => item.ownerTag !== undefined);
                const parsed = parseProcessOwnerTag(tagged?.ownerTag);
                if (parsed) {
                    if (parsed.daemonScopeKey !== input.daemonScopeKey) evidence[2] = { kind: 'marker', state: 'not_met', reason: 'foreign_home_marker' };
                    else {
                        // Named components reuse a fixed tag across generations. The
                        // nearest exact native root wins over another live incarnation.
                        const parsedOwnerKey = processOwnerKey(parsed.owner);
                        const fixedDomain = parsed.owner.kind === 'happier' || parsed.owner.kind === 'browser_sidecar' || parsed.owner.kind === 'workspace_sync';
                        let fixedCandidate: HappierProcessRoot | undefined;
                        if (fixedDomain) {
                            for (const item of lineage) {
                                const pidRoots = rootsByPid.get(item.pid);
                                if (!pidRoots) continue;
                                const matched = pidRoots.find(entry => equalProcessStart(entry.root.start, item.start) && entry.ownerKey === parsedOwnerKey);
                                if (matched) { fixedCandidate = matched.root; break; }
                            }
                        }
                        const candidate = fixedCandidate ?? rootsByOwner.get(parsedOwnerKey)?.root;
                        if (!candidate) {
                            markerUnknown = true;
                            evidence[2] = { kind: 'marker', state: 'not_available', reason: 'marker_owner_unknown' };
                        } else if (candidate.ancestryOnly && (!parent || processOwnerKey(parent.owner) !== parsedOwnerKey)) {
                            evidence[2] = { kind: 'marker', state: 'not_met', reason: 'no_live_root' };
                        } else {
                            const created = platform === 'linux' ? candidate.ownerCreatedStartTimeMs : candidate.ownerCreatedAtMs;
                            if (created === undefined) {
                                markerUnknown = true;
                                evidence[2] = { kind: 'marker', state: 'not_available', reason: 'required_fields_unreadable' };
                            } else if (row.start.startTimeMs >= created) {
                                marker = candidate;
                                evidence[2] = { kind: 'marker', state: 'met', reason: 'marker_matches' };
                            } else evidence[2] = { kind: 'marker', state: 'not_met', reason: 'marker_predates_owner' };
                        }
                    }
                }
            }
        }
        if (fence?.owner.kind === 'container') evidence[0] = { kind: 'fence', state: 'met', reason: 'linux_container' };
        let selected = fence ?? parent ?? marker;
        // The daemon's Linux unit contains every provider in a shared host, also a program that outlives its
        // parent or its Session. The hosted Session's own birth-checked marker names it more closely.
        if (platform === 'linux' && fence?.owner.kind === 'happier' && marker?.owner.kind === 'session'
            && row.pid !== marker.pid && (sharedHostPid === undefined ? marker.hostedSession : marker.pid === sharedHostPid)) selected = marker;
        // A lifecycle owner can end one captured subtree while its daemon owner
        // remains live. Only the exact native generation is ended; a shared tag
        // or another member of the same process group does not inherit that fact.
        const selectedOwnerKey = selected ? indexedByRoot.get(selected)?.ownerKey : undefined;
        const endedCandidates = principal === 'self' && !liveByPid.has(row.pid) ? endedByPid.get(row.pid) : undefined;
        const exactEnded = endedCandidates
            ? endedCandidates.find(entry => equalProcessStart(entry.root.start, row.start)
                && (!selectedOwnerKey || entry.ownerKey === selectedOwnerKey))?.root : undefined;
        if (exactEnded) {
            selected = exactEnded;
            evidence[1] = { kind: 'parent_chain', state: 'met', reason: 'chain_broken_at_exit',
                at: { pid: exactEnded.pid, ...(exactEnded.endedAtMs === undefined ? {} : { exitedAtMs: exactEnded.endedAtMs }) } };
        }
        // A session swap keeps the physical launch fence but transfers this exact
        // runner generation. Do not let the ended launch owner reclaim its live
        // replacement (or descendants) merely because that fence cannot be renamed.
        if (fence && !indexedByRoot.get(fence)?.live && parent
            && indexedByRoot.get(parent)?.ownerKey !== indexedByRoot.get(fence)?.ownerKey
            && parent.pid === fence.pid && equalProcessStart(parent.start, fence.start)) selected = parent;
        // An exact Run root inside the shared Happier fence owns its own subtree.
        if (selected === fence && fence?.owner.kind === 'happier' && parent?.ancestryOnly) {
            selected = parent;
            evidence[0] = { kind: 'fence', state: 'not_met', reason: 'outside_fence' };
        }
        // Runs have their own invoking runtime inside a Session's hosting process/fence.
        if (marker?.owner.kind === 'run' && (!selected || selected.owner.kind === 'session'
            && (!marker.owner.sessionId || marker.owner.sessionId === selected.owner.sessionId))) selected = marker;
        const prior = captured.get(row.pid);
        if (!selected && principal === 'self' && prior?.owner && equalProcessStart(prior.start, row.start)
            && prior.evidence.some(item => item.kind === 'parent_chain' && item.state === 'met')) {
            const ended = rootsByOwner.get(processOwnerKey(prior.owner));
            if (ended && !ended.live) {
                selected = ended.root;
                evidence[1] = { kind: 'parent_chain', state: 'met', reason: 'chain_broken_at_exit',
                    at: { pid: ended.root.pid, ...(ended.root.endedAtMs === undefined ? {} : { exitedAtMs: ended.root.endedAtMs }) } };
            }
        }
        const ownerEnded = selected ? !(indexedByRoot.get(selected)?.live ?? false) : false;
        // A shared host cannot select a Session by itself, but is a real ancestor
        // once the child's marker or fence has attributed it to this hosted Session.
        if (selected?.hostedSession && !ownerEnded && selected.pid === sharedHostPid && row.pid !== sharedHostPid) {
            evidence[1] = { kind: 'parent_chain', state: 'met', reason: 'live_root_chain' };
        }
        const missing = partial.get(row.pid) ?? [];
        const observationsIncomplete = markerUnknown || missing.some(field => ['principal', 'start', 'ownerTag', 'environ', 'argv', 'cmdline', 'commandLine', 'ppid', 'cgroup'].includes(field));
        const result: ResolvedProcessOwnership = { pid: row.pid, start: row.start, owner: selected?.owner ?? null, ownerEnded,
            // Another host UID excludes ordinary Happier roots, but cannot exclude
            // a managed container when its native membership observation is unreadable.
            level: resolveProcessOwnershipLevel({ samePrincipal: nativeConflict
                || principal === 'other' && nativePrefixes.size > 0 && missing.includes('cgroup') ? undefined
                : principal === undefined ? undefined : principal === 'self', ownerEnded, evidence, observationsIncomplete }),
            evidence, chain: prior && selected && ownerEnded && equalProcessStart(prior.start, row.start) ? prior.chain : chain,
            ...(selected?.workspacePath ? { workspacePath: selected.workspacePath } : {}) };
        return result;
    });
    // Weak group/port evidence may only borrow a proven member's owner, never another weak claim.
    const provenGroupOwners = new Map<number, IndexedRoot | null>();
    for (const item of baseResults) {
        const row = index.byPid.get(item.pid);
        const indexedRoot = item.owner ? rootsByOwner.get(processOwnerKey(item.owner)) : undefined;
        if (item.level === 'proven' && row?.pgid !== undefined && indexedRoot && indexedRoot.root.owner.kind !== 'container'
            && !indexedRoot.root.ancestryOnly) {
            const previous = provenGroupOwners.get(row.pgid);
            if (!provenGroupOwners.has(row.pgid)) provenGroupOwners.set(row.pgid, indexedRoot);
            else if (previous && previous.ownerKey !== indexedRoot.ownerKey) provenGroupOwners.set(row.pgid, null);
        }
    }
    return baseResults.map(item => {
        if (item.owner || item.level === 'unknown'
            || compareProcessPrincipals(index.byPid.get(item.pid)?.principal ?? null, input.daemonPrincipal) !== 'self') return item;
        const row = index.byPid.get(item.pid)!;
        const workspaceCandidates = listening.has(row.pid) && row.cwd ? workspaceRoots.flatMap(entry => {
            const root = entry.root;
            const remainder = root.workspacePath ? getPathRemainderWithinBase(row.cwd!, root.workspacePath) : null;
            return remainder !== null
                && row.start.startTimeMs >= (platform === 'linux' ? root.ownerCreatedStartTimeMs ?? Number.POSITIVE_INFINITY : root.ownerCreatedAtMs)
                && (root.endedAtMs === undefined || (platform === 'linux'
                    ? root.ownerCreatedAtMs + row.start.startTimeMs - (root.ownerCreatedStartTimeMs ?? Number.POSITIVE_INFINITY)
                    : row.start.startTimeMs) <= root.endedAtMs)
                ? [{ entry, remainder }] : [];
        }).sort((left, right) => left.remainder.length - right.remainder.length) : [];
        const deepest = workspaceCandidates.filter(candidate => candidate.remainder.length === workspaceCandidates[0]?.remainder.length);
        const workspaceOwner = deepest.length === 1 ? deepest[0]?.entry : undefined;
        const groupOwner = row.pgid === undefined ? undefined : provenGroupOwners.get(row.pgid);
        const likely = groupOwner ?? workspaceOwner;
        if (!likely && (deepest.length > 1 || groupOwner === null)) return { ...item, level: 'unknown' as const,
            evidence: item.evidence.map(fact => fact.kind === 'group_and_port'
                ? { kind: fact.kind, state: 'not_available' as const, reason: 'required_fields_unreadable' as const } : fact) };
        if (!likely) return item;
        const evidence = item.evidence.map(fact => fact.kind === 'group_and_port'
            ? { kind: fact.kind, state: 'met' as const, reason: 'same_group_port_opened_while_running' as const } : fact);
        return { ...item, owner: likely.root.owner, ownerEnded: !likely.live, evidence,
            level: resolveProcessOwnershipLevel({ samePrincipal: true, ownerEnded: !likely.live, evidence, observationsIncomplete: false }),
            ...(likely.root.workspacePath ? { workspacePath: likely.root.workspacePath } : {}) };
    });
}
