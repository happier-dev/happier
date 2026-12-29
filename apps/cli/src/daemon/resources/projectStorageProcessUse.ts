import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute } from 'node:path';
import { compareProcessPrincipals } from '@/processes/ownership/principal';
import type { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import type { StoragePathUse } from '@/storage/categories/types';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';

type ProcessOwnershipRead = Awaited<ReturnType<ReturnType<typeof createProcessOwnershipRuntime>['readOwners']>>;

/** Services, desktop programs and sandboxes name home or a folder above it; that says nothing about the folders below. */
function createStartFolderCheck(): (path: string) => boolean {
    const home = homedir();
    const homes = [home];
    try { homes.push(realpathSync.native(home)); } catch { /* The configured spelling still applies. */ }
    return path => dirname(path) === path || homes.some(home => isCanonicalAbsolutePathInsideRoot(path, home));
}

/**
 * Projects the ownership runtime's census into Storage "in use" facts (plan 40 §4.6, §7(h)).
 * The census exposes cwd only for the same principal; Windows exposes none. Other programs
 * hold their cwd, ancestors and ordinary descendants. A cwd or argument at or
 * above home holds nothing. A registered workspace is
 * also a cwd fact, allowing the worktree owner to exempt an unused exact child
 * worktree. Explicit executables and absolute arguments remain dependency paths.
 */
export function projectStorageProcessUse(owners: ProcessOwnershipRead): StoragePathUse {
    if (owners.status !== 'ok') return { reliable: false, paths: [], cwdPaths: [], sessions: [] };
    const paths: string[] = [];
    const cwdPaths: string[] = [];
    const sessions: { path: string; sessionId: string; tree?: boolean }[] = [];
    const byPid = new Map(owners.snapshot.rows.map(row => [row.pid, row]));
    const daemonPrincipal = byPid.get(process.pid)?.principal ?? null;
    const partialByPid = new Map(owners.snapshot.partial?.map(entry => [entry.pid, entry.missing]));
    const unrelatedPartialPids = new Set(owners.rows.filter(owner => {
        const row = byPid.get(owner.pid);
        const principal = compareProcessPrincipals(row?.principal ?? null, daemonPrincipal);
        if (principal === 'other') return owner.owner === null && owner.level === 'not_happier';
        if (principal !== 'self' || owners.processBirthClock.platform !== 'linux') return false;
        const missing = partialByPid.get(owner.pid);
        // Linux may withhold links and text for an ambient process as a group.
        // Keep observed holds and any uncertainty about managed custody.
        if (!missing?.length || !missing.every(field => field === 'cwd' || field === 'exe' || field === 'environ' || field === 'cmdline'))
            return false;
        // A Linux zombie has released its cwd and executable, even if its owner still has a live root.
        return row?.state === 'zombie' || (owner.owner === null
            && owner.evidence.some(fact => fact.kind === 'fence' && fact.reason === 'outside_fence')
            && owner.evidence.some(fact => fact.kind === 'marker' && fact.state === 'not_met'));
    }).map(owner => owner.pid));
    const liveSessions = new Set(owners.roots.flatMap(root => root.live && root.owner.kind === 'session' ? [root.owner.sessionId] : []));
    const isStartFolder = createStartFolderCheck();
    for (const owner of owners.rows) {
        const row = byPid.get(owner.pid);
        if (row?.cwd && !isStartFolder(row.cwd)) cwdPaths.push(row.cwd);
        const heldPaths = [row?.executablePath,
            // argv[0] may be a display title. The census supplies the executable path separately.
            ...(row?.argv ?? []).filter((arg, index) => index > 0 && isAbsolute(arg) && !isStartFolder(arg))].filter((path): path is string => !!path);
        if (owner.level === 'not_happier') {
            // A project folder named by an editor doesn't hold its unused child worktrees.
            cwdPaths.push(...heldPaths);
            continue;
        }
        paths.push(...heldPaths);
        if (owner.workspacePath) cwdPaths.push(owner.workspacePath);
        // Ownership already selected the canonical live root; storage only projects its session binding.
        const ownerSessionId = owner.owner?.kind === 'session' && !owner.ownerEnded ? owner.owner.sessionId : undefined;
        if (ownerSessionId && liveSessions.has(ownerSessionId)) {
            for (const path of heldPaths) sessions.push({ path, sessionId: ownerSessionId });
            if (owner.workspacePath) sessions.push({ path: owner.workspacePath, sessionId: ownerSessionId, tree: false });
            if (row?.cwd) sessions.push({ path: row.cwd, sessionId: ownerSessionId, tree: false });
        }
    }
    return { reliable: !owners.snapshot.partial?.some(entry => !unrelatedPartialPids.has(entry.pid)) && !owners.rows.some(owner => owner.level === 'unknown' && !unrelatedPartialPids.has(owner.pid)), paths, cwdPaths, sessions };
}
