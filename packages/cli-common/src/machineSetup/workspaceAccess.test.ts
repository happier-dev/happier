import { chmod, link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { applyMachineSetupEffectPlan, checkMachineSetupEffectPlan, createMachineSetupNativeBackend, type MachineRecipeStepV1 } from './index.js';

const hasAclTools = process.platform === 'linux'
    && ['getfacl', 'setfacl'].every(tool => spawnSync(tool, ['--version']).status === 0);

describe('reviewed workspace access at the setup interpreter', () => {
    it.skipIf(!hasAclTools)('lets the Agent through a folder without letting anybody back in whom the owner shut out', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-traversal-mask-'));
        try {
            // Only the account lookup stands in: the access lists are the real ones of a real folder.
            const native = (executable: string, args: readonly string[]) => {
                const result = spawnSync(executable, [...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
                return { code: result.status, stdout: result.stdout, stderr: result.stderr };
            };
            const backend = createMachineSetupNativeBackend({ run: async ({ executable, args }) => executable === 'getent'
                ? { code: 0, stdout: 'member:x:65534:65534::/nonexistent:/usr/sbin/nologin\n', stderr: '' } : native(executable, args) });
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: false } };
            const letThrough = async (path: string) => {
                const step: MachineRecipeStepV1 = { id: 'member-traversal', kind: 'pathTraversal', path, agentUsername: 'member' };
                return await applyMachineSetupEffectPlan({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend }), backend });
            };
            const entries = (path: string) => native('getfacl', ['-n', '-c', '-p', path]).stdout.trim().split('\n').sort();
            for (const [mode, group, mask] of [[0o755, 'r-x', 'r-x'], [0o750, 'r-x', 'r-x'], [0o740, 'r--', 'r-x'], [0o700, '---', '--x']] as const) {
                const path = join(root, mode.toString(8));
                await mkdir(path); await chmod(path, mode);
                for (const _time of ['first', 'again']) {
                    expect(await letThrough(path)).toMatchObject({ status: 'applied' });
                    expect(entries(path)).toEqual([`group::${group}`, `mask::${mask}`, `other::${mode & 1 ? 'r-x' : '---'}`, 'user:65534:--x', 'user::rwx']);
                }
            }
            const path = join(root, '750');
            await chmod(path, 0o700);
            const locked = entries(path);
            expect(locked).toContain('mask::---');
            expect(await letThrough(path)).toMatchObject({ status: 'failed', reason: 'foreign_effect_conflict',
                failure: { requiredFact: 'pathTraversal', remedy: expect.stringMatching(new RegExp(`${path}.*\\(group::r-x\\)`, 'u')) } });
            expect(entries(path)).toEqual(locked);
        } finally { await rm(root, { recursive: true, force: true }); }
    });

    it.skipIf(process.platform !== 'linux')('reports all missing Workspace programs before provisioning a fresh Agent user', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-workspace-programs-'));
        try {
            const workspace = join(root, 'workspace');
            await mkdir(workspace);
            await mkdir(join(workspace, '.git'));
            // No system Git is available to this interpreter. Its other OS calls stand in for a fresh machine.
            vi.stubEnv('PATH', root);
            const backend = createMachineSetupNativeBackend({ run: async ({ executable }) => {
                if (executable === 'getent') return { code: 2, stdout: '', stderr: '' };
                if (executable === 'getfacl' || executable === 'setfacl') {
                    return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
                }
                throw new Error(`The unavailable prerequisite must precede ${executable}`);
            } });
            const steps: MachineRecipeStepV1[] = [
                { id: 'member-user', kind: 'user', username: 'member' },
                { id: 'workspace-traversal', kind: 'pathTraversal', path: root, agentUsername: 'member' },
                { id: 'workspace', kind: 'workspaceAccess', path: workspace, agentUsername: 'member', group: 'shared' },
            ];
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: false } };
            const plan = await checkMachineSetupEffectPlan({ basis, steps, backend });
            await expect(applyMachineSetupEffectPlan({ plan, backend })).resolves.toMatchObject({
                status: 'unavailable', completedStepIds: [],
                failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable',
                    missingPrograms: ['getfacl', 'setfacl', 'git'] },
            });
        } finally {
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    });

    it.skipIf(process.platform !== 'linux').each(['getfacl', 'setfacl'] as const)(
        'retains the install-acl repair when %s is missing before native effects', async missing => {
        const root = await mkdtemp(join(tmpdir(), 'happier-missing-acl-'));
        try {
            const backend = createMachineSetupNativeBackend({ run: async ({ executable, args }) => {
                if (executable === 'getent') return { code: 0, stdout: 'member:x:41001:41000::/home/member:/usr/sbin/nologin\n', stderr: '' };
                if (executable === missing) return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
                if (executable === 'getfacl') return { code: 0, stdout: 'user::rwx\ngroup::---\nother::---\n', stderr: '' };
                if (executable === 'setfacl' && args[0] === '--version') return { code: 0, stdout: '', stderr: '' };
                throw new Error(`Unexpected native command ${executable}`);
            } });
            const step: MachineRecipeStepV1 = { id: 'member-traversal', kind: 'pathTraversal', path: root, agentUsername: 'member' };
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: false } };
            const plan = await checkMachineSetupEffectPlan({ basis, steps: [step], backend });
            const outcome = await applyMachineSetupEffectPlan({ plan, backend });
            expect(outcome).toMatchObject({ status: 'unavailable', completedStepIds: [],
                reason: 'required_fact_unavailable', failure: { kind: 'native_check_unavailable',
                    requiredFact: 'commandExecutable', missingPrograms: [missing],
                    remedy: 'Install the acl package on this Machine, then try again.' } });
        } finally { await rm(root, { recursive: true, force: true }); }
    });

    it.skipIf(process.platform !== 'linux')('names the missing ACL tool when account creation makes retirement require an ACL read', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-legacy-acl-'));
        try {
            let memberExists = false;
            const backend = createMachineSetupNativeBackend({ run: async ({ executable }) => {
                if (executable === 'getent') return { code: memberExists ? 0 : 2,
                    stdout: memberExists ? 'member:x:41001:41000::/home/member:/usr/sbin/nologin\n' : '', stderr: '' };
                if (executable === 'useradd') {
                    memberExists = true;
                    return { code: 0, stdout: '', stderr: '' };
                }
                if (executable === 'getfacl') return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
                if (executable === 'setfacl') return { code: 0, stdout: '', stderr: '' };
                throw new Error(`Unexpected native command ${executable}`);
            } });
            const steps: MachineRecipeStepV1[] = [
                { id: 'member-user', kind: 'user', username: 'member' },
                { id: 'plugin-code-ancestor-0', kind: 'pathTraversal', path: root, agentUsername: 'member', state: 'absent' },
            ];
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: false } };
            const plan = await checkMachineSetupEffectPlan({ basis, steps, backend });
            expect(plan.nativeFacts.map(fact => fact.status)).toEqual(['drifted', 'satisfied']);
            await expect(applyMachineSetupEffectPlan({ plan, backend })).resolves.toMatchObject({
                status: 'unavailable', stepId: 'plugin-code-ancestor-0', completedStepIds: ['member-user'],
                failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', requiredFact: 'commandExecutable',
                    remedy: 'Install the acl package on this Machine, then try again.' },
            });
        } finally { await rm(root, { recursive: true, force: true }); }
    });

    it.skipIf(process.platform !== 'linux')('removes only the selected traversal ACL and converges without changing other access', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-traversal-removal-'));
        try {
            const mode = (await lstat(root)).mode;
            let uid = 41001, userPresent = true;
            let acl = ['user::rwx', 'user:41001:--x', 'user:41002:r-x', 'group::r--', 'group:41003:r-x', 'mask::r-x', 'other::---'];
            const mutations: string[][] = [];
            const backend = createMachineSetupNativeBackend({ run: async ({ executable, args }) => {
                if (executable === 'getent') return { code: userPresent ? 0 : 2,
                    stdout: userPresent ? `member:x:${uid}:41000::/home/member:/usr/sbin/nologin\n` : '', stderr: '' };
                if (executable === 'getfacl') return { code: 0, stdout: acl.join('\n'), stderr: '' };
                if (executable === 'setfacl' && args[0] === '--version') return { code: 0, stdout: '', stderr: '' };
                if (executable === 'setfacl') {
                    mutations.push([...args]);
                    expect(args).toEqual(['-n', '-x', 'u:41001', '--', root]);
                    acl = acl.filter(entry => !entry.startsWith('user:41001:'));
                    return { code: 0, stdout: '', stderr: '' };
                }
                throw new Error(`Unexpected OS command ${executable}`);
            } });
            const step = { id: 'remove-traversal', kind: 'pathTraversal' as const, path: root, agentUsername: 'member', state: 'absent' as const };
            // The old present-only owner considers this retained grant satisfied.
            expect(await backend.observe(step)).toMatchObject({ status: 'drifted', facts: { agentUid: uid } });
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: true } };
            const plan = await checkMachineSetupEffectPlan({ basis, steps: [step], backend });
            uid++;
            expect(await applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'plan_changed' });
            expect(mutations).toEqual([]);
            uid--;
            expect(await applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'applied' });
            expect(acl).toEqual(['user::rwx', 'user:41002:r-x', 'group::r--', 'group:41003:r-x', 'mask::r-x', 'other::---']);
            expect((await lstat(root)).mode).toBe(mode);
            const settled = await checkMachineSetupEffectPlan({ basis, steps: [step], backend });
            expect(settled.nativeFacts[0]?.status).toBe('satisfied');
            expect(await applyMachineSetupEffectPlan({ plan: settled, backend })).toMatchObject({ status: 'applied' });
            await expect(backend.apply(step)).resolves.toBeUndefined();
            expect(mutations).toHaveLength(1);
            // A retained named entry must be removed even if its permissions
            // or the ACL mask already prevent traversal.
            acl.push('user:41001:---');
            expect((await backend.observe(step)).status).toBe('drifted');
            userPresent = false;
            expect((await backend.observe(step)).status).toBe('satisfied');
            await expect(backend.apply(step)).resolves.toBeUndefined();
            const missing = { ...step, path: join(root, 'missing') };
            expect(await backend.observe(missing)).toMatchObject({ status: 'satisfied', facts: { present: false } });
            await expect(backend.apply(missing)).resolves.toBeUndefined();
            expect(mutations).toHaveLength(1);
        } finally { await rm(root, { recursive: true, force: true }); }
    });
    it.skipIf(process.platform !== 'linux')('distinguishes an absent traversal parent from a symlink at the target or an ancestor', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-traversal-parent-'));
        try {
            const missing = join(root, 'missing', 'parent');
            const targetLink = join(root, 'target-link'), ancestorLink = join(root, 'ancestor-link');
            await symlink(join(root, 'absent'), targetLink);
            await symlink(root, ancestorLink);
            const backend = createMachineSetupNativeBackend({ run: async () => { throw new Error('No native commands before path qualification'); } });
            const step: MachineRecipeStepV1 = { id: 'traversal', kind: 'pathTraversal', path: missing, agentUsername: 'member' };
            expect(await backend.observe(step)).toMatchObject({ status: 'drifted', facts: { present: false } });
            expect(await backend.observe({ ...step, path: targetLink })).toMatchObject({ status: 'unavailable' });
            expect(await backend.observe({ ...step, path: join(ancestorLink, 'missing') })).toMatchObject({ status: 'unavailable' });
            await expect(backend.apply(step)).rejects.toBeDefined();
            await expect(lstat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally { await rm(root, { recursive: true, force: true }); }
    });
    it.skipIf(process.platform !== 'linux')('converges a plain admitted Workspace without configuring a nonexistent Git repository', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-plain-workspace-'));
        try {
            await chmod(root, 0o700);
            const file = join(root, 'note');
            await writeFile(file, 'plain Workspace', { mode: 0o600 });
            let gitCalls = 0;
            const backend = createMachineSetupNativeBackend({ run: async ({ executable, args }) => {
                if (executable === 'getent') return { code: 0, stdout: args.includes('group')
                    ? `happier-workspace:x:${process.getgid!()}:\n`
                    : `happier-agent:x:${process.getuid!()}:${process.getgid!()}::${root}:/usr/sbin/nologin\n`, stderr: '' };
                if (executable === 'runuser') {
                    gitCalls++;
                    // Genuine Git boundary: global trust can be empty anywhere,
                    // but config --local fails outside a repository.
                    return args.includes('--global') ? { code: 1, stdout: '', stderr: '' }
                        : { code: 128, stdout: '', stderr: 'fatal: --local can only be used inside a git repository' };
                }
                throw new Error(`Unexpected OS command ${executable}`);
            } });
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: true } };
            const steps: MachineRecipeStepV1[] = [{ id: 'plain', kind: 'workspaceAccess', path: root,
                group: 'happier-workspace', agentUsername: 'happier-agent' }];
            const plan = await checkMachineSetupEffectPlan({ basis, steps, backend });
            await expect(applyMachineSetupEffectPlan({ plan, backend })).resolves.toMatchObject({ status: 'applied' });
            expect((await lstat(root)).mode & 0o2070).toBe(0o2070);
            expect((await lstat(file)).mode & 0o660).toBe(0o660);
            const settled = await checkMachineSetupEffectPlan({ basis, steps, backend });
            expect(settled.nativeFacts[0]).toMatchObject({ status: 'satisfied', facts: { gitMetadata: false, sharedGit: null, trusted: null } });
            await expect(applyMachineSetupEffectPlan({ plan: settled, backend })).resolves.toMatchObject({ status: 'applied' });
            expect(gitCalls).toBe(0);
            // A newly initialized checkout is a new effect basis, not a silent
            // exemption from the existing Git configuration review.
            await mkdir(join(root, '.git'));
            expect((await applyMachineSetupEffectPlan({ plan: settled, backend })).status).toBe('plan_changed');
        } finally { await rm(root, { recursive: true, force: true }); }
    });
    it.skipIf(process.platform !== 'linux')('preserves owners and executable bits, shares only the admitted tree and rejects changed identity before effects', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-workspace-access-'));
        try {
            const checkout = join(root, 'checkout'), outside = join(root, 'outside');
            await mkdir(checkout); await mkdir(outside); await mkdir(join(checkout, '.git'));
            await writeFile(join(checkout, 'script'), 'selected'); await chmod(join(checkout, 'script'), 0o4700);
            await writeFile(join(outside, 'private'), 'outside'); await chmod(join(outside, 'private'), 0o600);
            await symlink(outside, join(checkout, 'outside'));
            // A package manager's store file and a local clone's object are the same file outside.
            await link(join(outside, 'private'), join(checkout, 'linked'));
            let sharedGit = false, trusted = false, agentUid = process.getuid!();
            const run = async (input: { executable: string; args: readonly string[] }) => {
                const { executable, args } = input;
                if (executable === 'git') throw new Error('Workspace-controlled Git must not run as root');
                if (executable === 'getent') return { code: 0, stdout: args.includes('group')
                    ? `happier-workspace:x:${process.getgid!()}:\n`
                    : `happier-agent:x:${agentUid}:${process.getgid!()}::${root}:/usr/sbin/nologin\n`, stderr: '' };
                if (executable === 'runuser') {
                    if (args.includes('--add')) trusted = true;
                    if (args.at(-1) === 'group') sharedGit = true;
                    const value = args.includes('safe.directory') ? (trusted ? checkout : '') : (sharedGit ? 'group' : '');
                    return { code: args.includes('--get-all') || args.includes('--get') ? (value ? 0 : 1) : 0, stdout: value + '\n', stderr: '' };
                }
                throw new Error(`Unexpected OS command ${executable}`);
            };
            const step: MachineRecipeStepV1 = { id: 'checkout', kind: 'workspaceAccess', path: checkout,
                group: 'happier-workspace', agentUsername: 'happier-agent' };
            const backend = createMachineSetupNativeBackend({ run });
            const basis = { kind: 'agentIsolation' as const, machineId: 'machine', enabled: true, expectedPolicy: { enabled: false } };
            const plan = await checkMachineSetupEffectPlan({ basis, steps: [step], backend });
            expect(plan.nativeFacts[0]?.status).toBe('drifted');
            expect((await applyMachineSetupEffectPlan({ plan, backend })).status).toBe('applied');
            expect((await lstat(join(checkout, 'script'))).mode & 0o7777).toBe(0o770);
            expect((await lstat(checkout)).mode & 0o2070).toBe(0o2070);
            expect((await lstat(checkout)).uid).toBe(process.getuid!());
            expect((await lstat(join(outside, 'private'))).mode & 0o777).toBe(0o600);
            expect(await readFile(join(checkout, 'script'), 'utf8')).toBe('selected');
            expect((await checkMachineSetupEffectPlan({ basis, steps: [step], backend })).nativeFacts[0]?.status).toBe('satisfied');
            const reviewed = await checkMachineSetupEffectPlan({ basis, steps: [step], backend });
            await writeFile(join(checkout, 'new'), 'new');
            // New ordinary files do not change the reviewed access target.
            expect((await applyMachineSetupEffectPlan({ plan: reviewed, backend })).status).toBe('applied');
            expect((await lstat(join(checkout, 'new'))).mode & 0o660).toBe(0o660);
            const retained = await checkMachineSetupEffectPlan({ basis, steps: [step], backend });
            agentUid++;
            expect((await applyMachineSetupEffectPlan({ plan: retained, backend })).status).toBe('plan_changed');
        } finally { await rm(root, { recursive: true, force: true }); }
    });
});
