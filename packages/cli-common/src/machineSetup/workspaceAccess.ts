import type { MachineElevationMissingProgramV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { globalGitConfigCommand } from './globalGitConfig.js';
import { isGitConfigProgramAvailable } from './nativeGitConfig.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { MachineSetupEffectError, readMachineSetupObservationFailureV1, type MachineRecipeStepV1, type MachineSetupStepObservationV1 } from './index.js';
import { readLocalAccount, type NativeRun } from './nativeSystemBackend.js';
import { MISSING_ACL_REMEDY, parsePosixAcl, posixAclEntryAllows, posixAclMaskAdmittingTraversal } from './posixAcl.js';
import { inspectNativeAncestors, isMissingNativeFile } from './nativeFileSafety.js';

type WorkspaceStep = Extract<MachineRecipeStepV1, { kind: 'workspaceAccess' | 'pathTraversal' }>;
const safeGitEnvironment = { LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };

/** Git configuration belongs only to metadata at the reviewed Workspace root,
 * never an enclosing repository. Plain folder Workspaces need filesystem access. */
async function hasLocalGitMetadata(path: string): Promise<boolean> {
    try { await lstat(join(path, '.git')); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

function missingWorkspacePrograms(step: WorkspaceStep, programs: [MachineElevationMissingProgramV1, ...MachineElevationMissingProgramV1[]]): MachineSetupStepObservationV1 {
    return { stepId: step.id, status: 'unavailable', reason: 'required_fact_unavailable',
        facts: { requiredFact: 'commandExecutable', executable: programs[0], missingPrograms: programs,
            ...(step.kind === 'pathTraversal' ? { remedy: MISSING_ACL_REMEDY } : {}) } };
}

type WorkspaceTreeEntry = { path: string; dev: number; ino: number; uid: number; gid: number; mode: number; directory: boolean };

function createConcurrencyLimiter(maxConcurrent: number) {
    let active = 0;
    const queue: Array<() => void> = [];
    const acquire = async (): Promise<void> => {
        if (active < maxConcurrent) { active += 1; return; }
        await new Promise<void>(resolve => queue.push(resolve));
        active += 1;
    };
    const release = () => {
        active -= 1;
        const next = queue.shift();
        if (next) next();
    };
    return async <T>(fn: () => Promise<T>): Promise<T> => {
        await acquire();
        try { return await fn(); }
        finally { release(); }
    };
}

function desiredWorkspaceEntryMode(entry: Pick<WorkspaceTreeEntry, 'mode' | 'directory'>): number {
    // Shared writable files must not retain executable privilege bits.
    const ordinaryMode = entry.mode & ~(entry.directory ? 0o4000 : 0o6000);
    return ordinaryMode | 0o060 | (entry.directory || (entry.mode & 0o111) ? 0o010 : 0) | (entry.directory ? 0o2000 : 0);
}

function isWorkspaceEntryCompliant(entry: WorkspaceTreeEntry, targetGid: number): boolean {
    return entry.gid === targetGid && entry.mode === desiredWorkspaceEntryMode(entry);
}

/** Only the setup interpreter walks a reviewed tree; launches read held roots. */
export function createWorkspaceAccessBackend(run: NativeRun) {
    const requirePath = async (path: string) => {
        if (await realpath(path) !== path) throw new MachineSetupEffectError('foreign_effect_conflict');
        for (let parent = path; ; parent = dirname(parent)) {
            if ((await lstat(parent)).isSymbolicLink()) throw new MachineSetupEffectError('foreign_effect_conflict');
            if (parent === dirname(parent)) break;
        }
    };
    const tree = async (root: string): Promise<WorkspaceTreeEntry[]> => {
        await requirePath(root);
        const limit = createConcurrencyLimiter(32);
        type TreeNode = { entry: WorkspaceTreeEntry; children: TreeNode[] };
        const visit = async (path: string): Promise<TreeNode | null> => {
            const stat = await limit(() => lstat(path));
            if (stat.isSymbolicLink()) return null;
            if (!stat.isDirectory() && !stat.isFile()) throw new MachineSetupEffectError('foreign_effect_conflict');
            // Sharing a hard link would share the same file outside the Workspace too.
            if (stat.isFile() && stat.nlink > 1) return null;
            const entry: WorkspaceTreeEntry = { path, dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o7777, directory: stat.isDirectory() };
            if (!stat.isDirectory()) return { entry, children: [] };
            const names = (await limit(() => readdir(path))).sort();
            const rawChildren = await Promise.all(names.map(name => visit(join(path, name))));
            const children: TreeNode[] = [];
            for (const child of rawChildren) if (child) children.push(child);
            return { entry, children };
        };
        const rootNode = await visit(root);
        const entries: WorkspaceTreeEntry[] = [];
        const flatten = (node: TreeNode) => {
            entries.push(node.entry);
            for (const child of node.children) flatten(child);
        };
        if (rootNode) flatten(rootNode);
        return entries;
    };
    // Checkout metadata is Agent-writable. Even config-only Git must run with
    // Agent rights, so a planted gitdir/config link cannot borrow root access.
    const git = (step: WorkspaceStep, args: readonly string[]) => run('runuser', ['-u', step.agentUsername, '--',
        'git', '-c', `safe.directory=${step.path}`, '-C', step.path, 'config', '--local', ...args], safeGitEnvironment);
    const trust = (step: WorkspaceStep, args: readonly string[]) => {
        const command = globalGitConfigCommand(step.agentUsername, args);
        return run(command.executable, command.args, { LC_ALL: 'C' });
    };
    const writeAcl = async (args: readonly string[]) => {
        const result = await run('setfacl', args, { LC_ALL: 'C' });
        if (result.errorCode === 'ENOENT') throw new MachineSetupEffectError('required_fact_unavailable', {
            kind: 'native_effect_failed', reason: 'required_fact_unavailable', requiredFact: 'commandExecutable',
            missingPrograms: ['setfacl'], remedy: MISSING_ACL_REMEDY,
        });
        if (result.code !== 0) throw new MachineSetupEffectError('native_effect_failed');
    };
    const observeTraversal = async (step: Extract<WorkspaceStep, { kind: 'pathTraversal' }>): Promise<MachineSetupStepObservationV1> => {
        try { await lstat(step.path); }
        catch (error) {
            if (!isMissingNativeFile(error)) throw error;
            // Missing paths need no removal; present declarations can converge
            // after an earlier directory step. Neither accepts symlink ancestors.
            await inspectNativeAncestors(step.path);
            return { stepId: step.id, status: step.state === 'absent' ? 'satisfied' : 'drifted', facts: { present: false,
                ...(step.state !== 'absent' ? { requiredFact: step.kind, path: step.path, pendingReason: 'path_missing' } : {}) } };
        }
        await requirePath(step.path);
        const user = await readLocalAccount(run, 'passwd', step.agentUsername);
        if (!user && step.state === 'absent') return { stepId: step.id, status: 'satisfied', facts: { agentUid: null } };
        const acl = await run('getfacl', ['-n', '-c', '-p', step.path], { LC_ALL: 'C' });
        if (acl.errorCode === 'ENOENT') return missingWorkspacePrograms(step, ['getfacl']);
        if (acl.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
        const lines = parsePosixAcl(acl.stdout);
        const entry = `user:${user?.[2]}:`;
        const ready = step.state === 'absent' ? !lines.some(line => line.startsWith(entry))
            : !!user && posixAclEntryAllows(lines, entry, 'x');
        const pendingReason = step.state === 'absent' ? 'acl_entry_present' : !user ? 'agent_user_missing'
            : posixAclEntryAllows(lines.filter(line => !line.startsWith('mask::')), entry, 'x') ? 'acl_mask_denied' : 'acl_entry_missing';
        return { stepId: step.id, status: ready ? 'satisfied' : 'drifted', facts: {
            acl: lines, agentUid: user ? Number(user[2]) : null,
            ...(!ready ? { requiredFact: step.kind, path: step.path, pendingReason } : {}),
        } };
    };
    return {
        async observe(step: WorkspaceStep): Promise<MachineSetupStepObservationV1> {
            if (step.kind === 'pathTraversal') {
                const traversal = await observeTraversal(step);
                if (traversal.status === 'satisfied' || traversal.facts.present === false) return traversal;
                // Check the write tool before any reviewed mutation. Only a
                // spawn-level absence establishes that a program is missing.
                const writer = await run('setfacl', ['--version'], { LC_ALL: 'C' });
                if (writer.errorCode !== 'ENOENT') return traversal;
                return missingWorkspacePrograms(step, traversal.facts.executable === 'getfacl'
                    ? ['getfacl', 'setfacl'] : ['setfacl']);
            }
            await requirePath(step.path);
            const [user, group, entries, gitMetadata] = await Promise.all([
                readLocalAccount(run, 'passwd', step.agentUsername),
                readLocalAccount(run, 'group', step.group),
                tree(step.path),
                hasLocalGitMetadata(step.path),
            ]);
            // Git config still runs only as the Agent. Resolve the tool without
            // executing it, including before the Agent account is created.
            if (gitMetadata && !isGitConfigProgramAvailable()) return missingWorkspacePrograms(step, ['git']);
            const [shared, safe] = user && gitMetadata
                ? await Promise.all([
                    git(step, ['--get', 'core.sharedRepository']),
                    trust(step, ['--get-all', 'safe.directory']),
                ])
                : [null, null];
            if (safe && safe.code !== 0 && safe.code !== 1) throw new MachineSetupEffectError('required_fact_unavailable');
            const trusted = gitMetadata ? safe?.stdout.trim().split('\n').includes(step.path) === true : null;
            const sharedGit = gitMetadata ? shared?.code === 0 && ['group', '1', 'true', '2', 'all', 'world', 'everybody'].includes(shared.stdout.trim()) : null;
            const gid = group ? Number(group[2]) : null;
            const ready = !!user && gid !== null && (!gitMetadata || trusted && sharedGit)
                && entries.every(entry => isWorkspaceEntryCompliant(entry, gid));
            return { stepId: step.id, status: ready ? 'satisfied' : 'drifted', facts: {
                groupId: gid, agentUid: user ? Number(user[2]) : null, gitMetadata, sharedGit, trusted,
                treeDigest: createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
            } };
        },
        async apply(step: WorkspaceStep): Promise<void> {
            if (step.kind === 'pathTraversal' && step.state === 'absent') {
                const current = await observeTraversal(step);
                if (current.status === 'satisfied') return;
                if (current.status === 'unavailable') throw new MachineSetupEffectError(
                    'required_fact_unavailable', readMachineSetupObservationFailureV1(current));
                const uid = current.facts.agentUid;
                if (typeof uid !== 'number') throw new MachineSetupEffectError('required_fact_unavailable');
                // Keep the mask unchanged: removing this UID must not change
                // another named user's or group's effective permissions.
                await writeAcl(['-n', '-x', `u:${uid}`, '--', step.path]);
                return;
            }
            await requirePath(step.path);
            const user = await readLocalAccount(run, 'passwd', step.agentUsername);
            if (!user) throw new MachineSetupEffectError('required_fact_unavailable');
            if (step.kind === 'pathTraversal') {
                const observation = await observeTraversal(step);
                if (observation.status === 'satisfied') return;
                if (observation.status === 'unavailable') throw new MachineSetupEffectError(
                    'required_fact_unavailable', readMachineSetupObservationFailureV1(observation));
                const { facts } = observation;
                if (!Array.isArray(facts.acl)) throw new MachineSetupEffectError('required_fact_unavailable');
                // setfacl would work the mask out again from every entry and so undo a chmod that shut others out.
                const access = posixAclMaskAdmittingTraversal(facts.acl.map(String), `user:${user[2]}:`);
                if ('shutOut' in access) throw new MachineSetupEffectError('foreign_effect_conflict', {
                    kind: 'native_effect_failed', reason: 'foreign_effect_conflict', requiredFact: step.kind,
                    remedy: `Letting the Agent through ${step.path} would also let others back in who are shut out now (${access.shutOut}). Remove that entry from the folder or allow it again, then try again.`,
                });
                await writeAcl(['-n', '-m', `u:${user[2]}:--x,m::${access.mask}`, '--', step.path]);
                return;
            }
            const group = await readLocalAccount(run, 'group', step.group);
            if (!group) throw new MachineSetupEffectError('required_fact_unavailable');
            const targetGid = Number(group[2]);
            const drifted = (await tree(step.path)).filter(entry => !isWorkspaceEntryCompliant(entry, targetGid));
            const applyLimit = createConcurrencyLimiter(16);
            await Promise.all(drifted.map(entry => applyLimit(async () => {
                // Pin the reviewed inode without following a replacement link.
                // Path-based chown/chmod would follow a swap after lstat.
                const file = await open(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    const current = await file.stat();
                    if (current.dev !== entry.dev || current.ino !== entry.ino || current.uid !== entry.uid
                        || current.isDirectory() !== entry.directory || !current.isDirectory() && !current.isFile()) {
                        throw new MachineSetupEffectError('foreign_effect_conflict');
                    }
                    if (current.isFile() && current.nlink > 1) return;
                    if (current.gid !== targetGid) await file.chown(entry.uid, targetGid);
                    const desiredMode = desiredWorkspaceEntryMode(entry);
                    if ((current.mode & 0o7777) !== desiredMode) await file.chmod(desiredMode);
                } finally { await file.close(); }
            })));
            if (!await hasLocalGitMetadata(step.path)) return;
            if ((await git(step, ['core.sharedRepository', 'group'])).code !== 0) throw new MachineSetupEffectError('native_effect_failed');
            const safe = await trust(step, ['--get-all', 'safe.directory']);
            if (safe.code !== 0 && safe.code !== 1) throw new MachineSetupEffectError('required_fact_unavailable');
            if (!safe.stdout.trim().split('\n').includes(step.path) && (await trust(step, ['--add', 'safe.directory', step.path])).code !== 0) {
                throw new MachineSetupEffectError('native_effect_failed');
            }
        },
    };
}
