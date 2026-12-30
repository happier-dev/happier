import { createStorageCategoryDiscovery } from '../categoryDiscovery';
import { readStorageWorktrees } from '@/daemon/resources/readStorageWorktrees';
import { createProjectWorkspaceRetirement } from '@/workspaces/projectWorkspaceRetirement';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import * as filesystem from 'node:fs/promises';
import * as childProcesses from 'node:child_process';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createProcessCustodyFixture } from '@/testkit/processCustodyFixture';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { createTrashStore } from './trashStore';
import { measureNativeDisk } from '../measure/nativeDiskMeasure';
import { resolveTrashOsUserId } from './trashStore';
import { ensureProtectedLocalStateDirectory, writeProtectedLocalStateFileAtomic } from '@/utils/fs/protectedLocalState';
import { createStorageFilesystemAdapter } from './filesystemAdapter';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { sessionFolders } from '../categories/sessionFolders';
import { agentSessions } from '../categories/agentSessions';
import { readStoragePathIdentity } from './removeStoragePath';
import { MachineGuardActivityStoredReadV1Schema } from '@happier-dev/protocol/machines/guard/activityV1';
import { promisify } from 'node:util';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { createScmBackendRegistry } from '@/scm/registry';
import { createStorageWorktreeOperations } from '../worktrees/storageWorktreeOperations';
import { worktrees } from '../categories/worktrees';

vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});

let disposeNative: (() => Promise<void>) | undefined;
let scratch: string;
const emptySize = { allocatedBytes: 0, freesBytes: 0, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false };

async function fixture(name: string) {
    const base = join(scratch, name); const home = join(base, 'home'); const source = join(base, 'cache');
    await mkdir(home, { recursive: true }); await mkdir(source);
    await writeFile(join(source, 'bytes'), Buffer.alloc(8192, 9));
    const activityLog = await createActivityLog({ activeServerDir: home, resourceSummary: { reportAutomaticAction() {} } });
    const deps = { happyHomeDir: home, osUserId: await resolveTrashOsUserId(), target: { machineId: 'machine', serverId: 'home' },
        readVolumes: () => [{ id: 'fixture', mount: scratch }], activityLog,
        attributionFor: (accountId: string) => ({ serverId: 'home', machineId: 'machine', installationId: 'install', accountId }),
        classifyRestorePath: async () => null, readEmptyAfterDays: () => 7 };
    const store = createTrashStore(deps);
    return { base, home, source, activityLog, deps, store,
        prepare: () => store.prepare({ path: source, batchId: name, title: 'Cache', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } }) };
}

describe('Trash with the real filesystem and native measurement', () => {
    beforeAll(async () => {
        scratch = await realpath(await mkdtemp(join(tmpdir(), 'happier-trash-test-')));
        disposeNative = await createProcessCustodyFixture();
    });
    afterAll(async () => {
        await disposeNative?.();
        if (scratch) await rm(scratch, { recursive: true, force: true });
    });
    it('retires portable workspace references with the main checkout and restores them on Undo', async () => {
        const f = await fixture('portable-checkout-undo');
        const repositoryRoot = join(f.base, 'repository');
        const dependent = join(f.base, 'linked-checkout');
        await mkdir(repositoryRoot);
        const run = (await import('node:util')).promisify(childProcesses.execFile);
        const git = (...args: string[]) => run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: repositoryRoot });
        await git('init', '-b', 'main');
        await writeFile(join(repositoryRoot, 'file'), 'keep me');
        await git('add', '.');
        await git('commit', '-m', 'initial');
        await git('worktree', 'add', '-b', 'topic', dependent);
        const { createGitScmBackendRuntimeRegistration } = await import('../../../../../packages/plugins/scm-git/src/backend');
        const { createRegisteredScmBackendAdapter } = await import('@/scm/pluginBackends/registeredScmBackendAdapter');
        const { createHostScmHostingProviderRuntimeServices } = await import('@/scm/hostingProviders/runtimeServices');
        const { createScmBackendRegistry } = await import('@/scm/registry');
        const { createStorageWorktreeOperations } = await import('../worktrees/storageWorktreeOperations');
        const { worktrees } = await import('../categories/worktrees');
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
            executableDefinition: registration.runtime!, registration,
            hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({ contributes: {}, scmHostingProvidersById: new Map() }),
        })]);
        const serverId = 'local-profile';
        const homeId = 'portable-home';
        const credentials = { token: 'portable-checkout-undo', encryption: null };
        const target = { serverId, machineId: 'machine' };
        const refs = [repositoryRoot, dependent].map((rootPath, index) => ({
            id: `ref-${index}`, serverId: homeId, machineId: target.machineId, rootPath, createdAtMs: 1,
        }));
        const unrelated = { ...refs[0]!, id: 'other-home', serverId: 'unrelated-home' };
        const post = mockProjectAccountRowsHttpBoundary([...refs, unrelated].map(ref => createPlainProjectAccountRefRow(ref)));
        const read = () => readProjectAccountRows({ credentials, serverId, selection: { kinds: ['workspace-ref'] } });
        const deps = { happyHomeDir: f.home, activeServerDir: f.home,
            readProjects: () => ({ status: 'ready' as const, projects: [{ repositoryRoot }] }),
            readInUsePaths: () => ({ reliable: true, paths: [], cwdPaths: [] }),
            readWorktrees: () => readStorageWorktrees({ cwds: [repositoryRoot], happyHomeDir: f.home, registry }),
            worktreeOperations: createStorageWorktreeOperations({ happyHomeDir: f.home, registry }),
            checkoutReferences: createProjectWorkspaceRetirement({ ...target, readHomeServerIdentityId: () => homeId,
                authority: { credentials, serverId }, assertCurrentAuthority: async () => {} }),
        };
        try {
            const context = await createStorageCategoryDiscovery(deps, [worktrees]).context();
            const item = (await worktrees.items(context)).find(item => item.path === repositoryRoot)!;
            const adapter = await worktrees.bindAdapter!(item, context);
            const prepared = await f.store.prepare({ path: repositoryRoot, title: 'Main checkout', batchId: 'undo-worktree',
                categoryId: 'worktrees', ownerData: adapter.ownerData, restorable: adapter.restorable, size: emptySize,
                movedBy: { accountId: 'alice', kind: 'person' } });
            await prepared.commit(adapter.retire);
            expect((await read()).workspaceRefs).toEqual([unrelated]);
            await expect(lstat(repositoryRoot)).rejects.toMatchObject({ code: 'ENOENT' });

            const reopened = createTrashStore({ ...f.deps,
                resolveOwnerAdapter: (_categoryId, ownerData) => worktrees.adapterForEntry!(ownerData, deps) });
            expect(await reopened.restore({ entryIds: [prepared.entry.entryId] }, { actorAccountId: 'alice' }))
                .toMatchObject({ outcomes: [{ status: 'restored', path: repositoryRoot }] });
            expect((await read()).workspaceRefs).toEqual([...refs, unrelated]);
            expect(await readFile(join(dependent, 'file'), 'utf8')).toBe('keep me');
            expect((await git('worktree', 'list', '--porcelain')).stdout).toContain(dependent);
        } finally { post.mockRestore(); vi.restoreAllMocks(); }
    });

    it('observes an unreviewed source identity once at prepare and still refuses a replacement at commit', async () => {
        const f = await fixture('prepare-identity-cost');
        const actual = filesystem.lstat;
        let sourceReads = 0;
        const observation = vi.spyOn(filesystem, 'lstat').mockImplementation(async (...args: Parameters<typeof filesystem.lstat>) => {
            if (String(args[0]) === f.source) sourceReads++;
            return actual(...args);
        });
        try {
            const prepared = await f.prepare();
            expect(sourceReads).toBe(1);
            await rename(f.source, `${f.source}-old`);
            await mkdir(f.source);
            await expect(prepared.commit()).rejects.toMatchObject({ code: 'changed_since_review' });
            expect(await readFile(join(`${f.source}-old`, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
            expect(await f.store.list()).toEqual([]);
        } finally { observation.mockRestore(); }
    });

    it.skipIf(process.platform === 'win32')('excludes boot and EFI roots and refuses their descendants instead of falling back to the root volume', async () => {
        const f = await fixture('system-partitions');
        const store = createTrashStore({ ...f.deps, readVolumes: () => [{ id: 'root', mount: '/' },
            { id: 'boot', mount: '/boot' }, { id: 'efi', mount: '/boot/efi' }, { id: 'efi2', mount: '/efi' }] });
        expect((await store.roots()).map(root => root.volumeId)).toEqual(['root']);
        await expect(store.prepare({ path: '/boot/efi/EFI', batchId: 'system', title: 'EFI', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } })).rejects.toMatchObject({ code: 'storage_system_partition' });
    });
    it.each(['empty', 'restore'] as const)('%s receipts do not read Activity history and replay once across a crash window', async operation => {
        const f = await fixture(`receipt-cost-${operation}`);
        const prepared = [await f.prepare()];
        for (let index = 1; index < 3; index++) {
            const source = join(f.base, `cache-${index}`);
            await mkdir(source); await writeFile(join(source, 'bytes'), Buffer.alloc(8192, index));
            prepared.push(await f.store.prepare({ path: source, batchId: 'batch', title: 'Cache', size: emptySize,
                movedBy: { accountId: 'alice', kind: 'person' } }));
        }
        for (const item of prepared) await item.commit();
        const replayed = prepared[0]!;
        const manifestPath = join(replayed.payloadPath, '..', 'entry.json');
        const manifest: Record<string, unknown> = JSON.parse(await readFile(manifestPath, 'utf8'));
        let historyReads = 0;
        const realOpen = filesystem.open;
        // Observe the OS boundary, retaining the real protected journal, Trash and Activity logic.
        const observed = vi.spyOn(filesystem, 'open').mockImplementation(async (...args) => {
            const [path, flags] = args;
            if (String(path).startsWith(join(f.home, 'machine-guard', 'activity-'))
                && (flags === 'r' || typeof flags === 'number' && (flags & (constants.O_WRONLY | constants.O_RDWR)) === 0)) historyReads++;
            return realOpen(...args);
        });
        try {
            const result = operation === 'empty'
                ? await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' })
                : await f.store.restore({}, { actorAccountId: 'alice' });
            expect(result.outcomes.map(outcome => outcome.status)).toEqual(Array(3).fill(operation === 'empty' ? 'deleted' : 'restored'));
            expect(historyReads).toBe(0);
            // Recreate the durable pre-flag/pre-cleanup state: the receipt and filesystem effect committed.
            manifest.phase = operation === 'empty' ? 'emptying' : 'restoring';
            if (operation === 'empty') manifest.emptyAttribution = f.deps.attributionFor('alice');
            else { manifest.restorePath = f.source; manifest.restoreAttribution = f.deps.attributionFor('alice'); }
            await ensureProtectedLocalStateDirectory(join(replayed.payloadPath, '..'), { authority: 'owned' });
            await writeProtectedLocalStateFileAtomic(manifestPath, JSON.stringify(manifest));
            await createTrashStore(f.deps).reconcile();
            expect(historyReads).toBe(0);
            const restarted = await createActivityLog({ activeServerDir: f.home, resourceSummary: { reportAutomaticAction() {} } });
            const rows = (await restarted.list({ range: 'today' })).entries;
            expect(rows.filter(row => row.kind === 'trash_moved')).toHaveLength(3);
            if (operation === 'empty') expect(rows.filter(row => row.kind === 'trash_emptied')).toHaveLength(3);
            else expect(rows.every(row => row.undoneAt !== undefined && row.wayBack === undefined)).toBe(true);
            expect(await f.store.list()).toEqual([]);
        } finally { observed.mockRestore(); }
    });
    it('publishes only real Trash changes across empty, refused and successful operations', async () => {
        const f = await fixture('publication');
        let publications = 0;
        const off = f.store.subscribe(() => { publications++; });
        try {
            for (let index = 0; index < 3; index++) {
                await f.store.restore({}, { actorAccountId: 'alice' });
                await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' });
            }
            expect(publications).toBe(0);
            const prepared = await f.prepare(); const entry = await prepared.commit();
            expect(publications).toBe(1);
            expect((await f.store.list()).map(row => row.entryId)).toEqual([entry.entryId]);
            publications = 0;
            await f.store.restore({}, { actorAccountId: 'bob', custodianAccountId: 'owner' });
            await f.store.empty({}, { actorAccountId: 'bob', custodianAccountId: 'owner' });
            await f.store.restore({ entryIds: ['missing'] }, { actorAccountId: 'alice' });
            await f.store.empty({ entryIds: ['missing'] }, { actorAccountId: 'alice', custodianAccountId: 'owner' });
            expect(publications).toBe(0);
            expect(await f.store.restore({ entryIds: [entry.entryId] }, { actorAccountId: 'alice' }))
                .toMatchObject({ outcomes: [{ status: 'restored' }] });
            expect(publications).toBe(1);
            expect(await f.store.list()).toEqual([]);
            expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        } finally { off(); }
    });
    it('moves an item without freeing it and emits its actual measured bytes', async () => {
        const home = join(scratch, 'first', 'home');
        const source = join(scratch, 'first', 'cache');
        await mkdir(home, { recursive: true });
        await mkdir(source);
        await writeFile(join(source, 'bytes'), Buffer.alloc(8192, 7));
        const size = { allocatedBytes: 0, freesBytes: 0, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false };
        const activityLog = await createActivityLog({ activeServerDir: home, resourceSummary: { reportAutomaticAction() {} } });
        const store = createTrashStore({ happyHomeDir: home, osUserId: await resolveTrashOsUserId(), target: { machineId: 'machine', serverId: 'home' },
            readVolumes: () => [{ id: 'fixture', mount: scratch }], activityLog,
            attributionFor: (accountId: string) => ({ serverId: 'home', machineId: 'machine', installationId: 'install', accountId }),
            classifyRestorePath: async () => null, readEmptyAfterDays: () => 7,
        });
        const prepared = await store.prepare({ path: source, batchId: 'batch', title: 'Cache', size,
            movedBy: { accountId: 'alice', kind: 'person' } });
        const entry = await prepared.commit();
        const actual = await measureNativeDisk({ paths: [prepared.payloadPath] });
        expect(entry.size.allocatedBytes).toBe(actual.totalAllocatedBytes);
        expect(entry.size.allocatedBytes).toBeGreaterThan(0);
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 7));
        const receipt = (await activityLog.list({ range: 'today' })).entries[0];
        expect(receipt).toMatchObject({ kind: 'trash_moved', inTrashBytes: actual.totalAllocatedBytes, freedBytes: 0 });
    });
    it('projects changed retention onto existing protected manifests in both Never directions', async () => {
        const f = await fixture('policy-change'); let days: number | null = 7;
        const store = createTrashStore({ ...f.deps, readEmptyAfterDays: () => days });
        const prepared = await store.prepare({ path: f.source, batchId: 'policy', title: 'Cache', size: emptySize, movedBy: { accountId: 'alice', kind: 'person' } });
        const entry = await prepared.commit();
        days = 1; await store.refreshRetention(days);
        expect((await store.list())[0].emptiesAt).toBe(entry.movedAt + 86_400_000);
        days = null; await store.refreshRetention(days);
        expect((await store.read(entry.entryId))?.emptiesAt).toBeNull();
        const raw = JSON.parse(await readFile(join(prepared.payloadPath, '..', 'entry.json'), 'utf8'));
        expect(raw.entry.emptiesAt).toBeNull();
        days = 30; await store.refreshRetention(days);
        const restarted = createTrashStore({ ...f.deps, readEmptyAfterDays: () => days });
        expect((await restarted.list())[0].emptiesAt).toBe(entry.movedAt + 30 * 86_400_000);
    });
    it('finds entries after restart, drops stored unknown fields, and restores byte-identical data', async () => {
        const f = await fixture('restart'); const prepared = await f.prepare(); const entry = await prepared.commit();
        const manifestPath = join(prepared.payloadPath, '..', 'entry.json');
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        manifest.futureAuthority = { canDeleteAnything: true }; manifest.entry.future = true;
        await writeProtectedLocalStateFileAtomic(manifestPath, JSON.stringify(manifest));
        const restarted = createTrashStore(f.deps);
        expect(await restarted.list()).toEqual([entry]);
        expect(await restarted.restore({ batchId: 'restart' }, { actorAccountId: 'alice' })).toMatchObject({ outcomes: [{ status: 'restored', path: f.source }] });
        expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        expect(await restarted.list()).toEqual([]);
    });
    it.each(['missing', 'malformed', 'mismatched'] as const)('retains a %s manifest without blocking healthy Trash reads or recovery', async kind => {
        const f = await fixture(`unreadable-${kind}`);
        const prepared = await f.prepare();
        const entry = await prepared.commit();
        const incompleteId = 'unfinished-entry';
        const incomplete = join(f.home, 'trash', incompleteId);
        await mkdir(incomplete, { mode: 0o700 });
        await writeFile(join(incomplete, 'payload'), 'unknown retained bytes');
        if (kind !== 'missing') {
            const manifest = JSON.parse(await readFile(join(prepared.payloadPath, '..', 'entry.json'), 'utf8'));
            await writeProtectedLocalStateFileAtomic(join(incomplete, 'entry.json'), kind === 'malformed' ? '{' : JSON.stringify(manifest));
        }
        const recoveringSource = join(f.base, 'recovering');
        await mkdir(recoveringSource); await writeFile(join(recoveringSource, 'bytes'), 'recover these bytes');
        const recovering = await f.store.prepare({ path: recoveringSource, batchId: 'recovery', title: 'Recovering', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } });
        await rename(recoveringSource, recovering.payloadPath);
        const restarted = createTrashStore(f.deps);
        expect(await restarted.list()).toEqual([entry]);
        expect(await restarted.list({ entryIds: [entry.entryId] })).toEqual([entry]);
        await restarted.reconcile();
        expect((await restarted.list()).map(row => row.entryId)).toEqual(expect.arrayContaining([entry.entryId, recovering.entry.entryId]));
        expect(await f.activityLog.read(`${recovering.entry.entryId}-trash_moved`)).not.toBeNull();
        const result = await restarted.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' });
        expect(result.outcomes).toEqual(expect.arrayContaining([
            { entryId: entry.entryId, status: 'deleted' },
            { entryId: recovering.entry.entryId, status: 'deleted' },
        ]));
        expect(await readFile(join(incomplete, 'payload'), 'utf8')).toBe('unknown retained bytes');
    });
    it.skipIf(process.platform === 'win32')('roundtrips an invalid UTF-8 POSIX name without touching its replacement-character twin', async context => {
        const f = await fixture('byte-name');
        const path = Buffer.concat([Buffer.from(`${f.base}/invalid-`), Buffer.from([0xff]), Buffer.from('.bin')]);
        const twin = join(f.base, 'invalid-\ufffd.bin');
        try { await writeFile(path, 'exact byte payload'); } catch (error) {
            if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'EILSEQ') {
                context.skip('Filesystem rejects non-UTF8 names'); return;
            }
            throw error;
        }
        await writeFile(twin, 'untouched twin');
        const encoded = `bytes:${path.toString('base64')}`;
        const prepared = await f.store.prepare({ path: encoded, batchId: 'byte-name', title: 'Invalid name', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } });
        const entry = await prepared.commit();
        await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(twin, 'utf8')).toBe('untouched twin');
        const restarted = createTrashStore(f.deps);
        expect((await restarted.list())[0].originalPath).toBe(encoded);
        expect(await restarted.restore({ entryIds: [entry.entryId] }, { actorAccountId: 'alice' }))
            .toMatchObject({ outcomes: [{ status: 'restored', path: encoded }] });
        expect(await readFile(path, 'utf8')).toBe('exact byte payload');
        expect(await readFile(twin, 'utf8')).toBe('untouched twin');
        const second = await restarted.prepare({ path: encoded, batchId: 'byte-empty', title: 'Invalid name', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } });
        const again = await second.commit();
        await writeFile(path, 'occupied exact bytes');
        const beside = Buffer.concat([path, Buffer.from(' (restored)')]); const encodedBeside = `bytes:${beside.toString('base64')}`;
        expect(await restarted.restore({ entryIds: [again.entryId] }, { actorAccountId: 'alice', beside: true }))
            .toMatchObject({ outcomes: [{ status: 'restored', path: encodedBeside }] });
        expect(await readFile(path, 'utf8')).toBe('occupied exact bytes');
        expect(await readFile(beside, 'utf8')).toBe('exact byte payload');
        const final = await restarted.prepare({ path: encodedBeside, batchId: 'byte-empty', title: 'Invalid beside name', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } });
        const discarded = await final.commit();
        expect(await restarted.empty({ entryIds: [discarded.entryId] }, { actorAccountId: 'alice', custodianAccountId: 'owner' }))
            .toMatchObject({ outcomes: [{ status: 'deleted' }] });
        await expect(lstat(beside)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(path, 'utf8')).toBe('occupied exact bytes');
        expect(await readFile(twin, 'utf8')).toBe('untouched twin');
    });
    it.each(['restore', 'empty'] as const)('consumes admitted Manage entry authority for %s across Accounts', async operation => {
        const f = await fixture(`manage-${operation}`); const prepared = await f.prepare(); await prepared.commit();
        const input = { actorAccountId: 'manager', custodianAccountId: 'owner', assertEntryAuthority: async () => {} };
        const result = operation === 'restore' ? await f.store.restore({}, input) : await f.store.empty({}, input);
        expect(result.outcomes).toMatchObject([{ status: operation === 'restore' ? 'restored' : 'deleted' }]);
        if (operation === 'restore') expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        else await expect(lstat(prepared.payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('refuses another Account before restore or early empty; the custodian may empty', async () => {
        const f = await fixture('shared'); const prepared = await f.prepare(); await prepared.commit();
        expect(await f.store.restore({}, { actorAccountId: 'bob', custodianAccountId: 'owner' })).toMatchObject({ outcomes: [{ status: 'refused' }] });
        expect(await f.store.empty({}, { actorAccountId: 'bob', custodianAccountId: 'owner' })).toMatchObject({ freedBytes: 0, outcomes: [{ status: 'refused' }] });
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        const result = await f.store.empty({}, { actorAccountId: 'owner', custodianAccountId: 'owner' });
        expect(result.outcomes).toMatchObject([{ status: 'deleted' }]); expect(result.freedBytes).toBeGreaterThan(0);
        expect((await f.activityLog.list({ range: 'today' })).entries.find(row => row.kind === 'trash_emptied'))
            .toMatchObject({ attribution: { accountId: 'owner' }, freedBytes: result.freedBytes });
        const moved = await f.activityLog.read(`${prepared.entry.entryId}-trash_moved`);
        expect(moved?.wayBack ?? []).toEqual([]);
        expect(moved?.inTrashBytes).toBe(0);
    });
    it('never overwrites, permits the one beside destination, and refuses a missing parent', async () => {
        const f = await fixture('beside'); const prepared = await f.prepare(); await prepared.commit();
        await mkdir(f.source); await writeFile(join(f.source, 'new'), 'keep');
        let publications = 0;
        const off = f.store.subscribe(() => { publications++; });
        expect(await f.store.restore({}, { actorAccountId: 'alice' })).toMatchObject({ outcomes: [{ status: 'refused' }] });
        expect(publications).toBe(0);
        expect(await f.store.restore({}, { actorAccountId: 'alice', beside: true })).toMatchObject({ outcomes: [{ status: 'restored', path: `${f.source} (restored)` }] });
        expect(publications).toBe(1); off();
        expect(await readFile(join(f.source, 'new'), 'utf8')).toBe('keep');
        const second = await fixture('missing-parent'); const moved = await second.prepare(); await moved.commit();
        await rename(second.base, `${second.base}-gone`);
        const restarted = createTrashStore({ ...second.deps, happyHomeDir: join(`${second.base}-gone`, 'home') });
        expect(await restarted.restore({}, { actorAccountId: 'alice' })).toMatchObject({ outcomes: [{ status: 'refused' }] });
    });
    it.each(['restore', 'empty'] as const)('publishes a real %s effect even when later cleanup fails', async operation => {
        const f = await fixture(`publication-partial-${operation}`);
        const prepared = await f.prepare(); await prepared.commit();
        // An unexpected retained file makes rmdir fail after the payload effect
        // and manifest unlink. This exercises a real partial filesystem outcome.
        await writeFile(join(prepared.payloadPath, '..', 'retained'), 'retain');
        let publications = 0;
        const off = f.store.subscribe(() => { publications++; });
        try {
            const result = operation === 'restore'
                ? await f.store.restore({}, { actorAccountId: 'alice' })
                : await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' });
            expect(result.outcomes).toMatchObject([{ status: operation === 'restore' ? 'restored' : 'deleted', reason: { code: 'operation_failed' } }]);
            expect(publications).toBe(1);
            await expect(lstat(prepared.payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(await f.store.list()).toEqual([]);
            if (operation === 'restore') expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        } finally { off(); }
    });
    it('does not follow a symlink leaf and can empty read-only nested directories', async () => {
        const f = await fixture('permissions'); const outside = join(f.home, 'retained'); await writeFile(outside, 'retained');
        await mkdir(join(f.source, 'nested')); await writeFile(join(f.source, 'nested', 'readonly'), 'bytes');
        await chmod(join(f.source, 'nested'), 0o555);
        await symlink(outside, join(f.source, 'link'));
        const prepared = await f.prepare(); await prepared.commit();
        expect(await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' })).toMatchObject({ outcomes: [{ status: 'deleted' }] });
        expect(await readFile(outside, 'utf8')).toBe('retained');
        const leaf = join(f.base, 'leaf'); await symlink(outside, leaf);
        const moved = await f.store.prepare({ path: leaf, batchId: 'leaf', title: 'Link', size: emptySize, movedBy: { accountId: 'alice', kind: 'person' } });
        await moved.commit(); expect((await lstat(moved.payloadPath)).isSymbolicLink()).toBe(true);
        await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' });
        expect(await readFile(outside, 'utf8')).toBe('retained');
    });
    it('reconciles a prepared payload and a crash after the empty commit point without inventing freed bytes', async () => {
        const f = await fixture('crash'); const prepared = await f.prepare();
        const restarted = createTrashStore(f.deps);
        let changes = 0;
        const release = restarted.subscribe(() => { changes++; });
        await rename(f.source, prepared.payloadPath); await restarted.reconcile();
        expect((await restarted.list())[0]?.size.allocatedBytes).toBeGreaterThan(0);
        expect(changes).toBe(1);
        await restarted.reconcile();
        expect(changes, 'reconciled retained bytes must not invalidate their observers again').toBe(1);
        const path = join(prepared.payloadPath, '..', 'entry.json'); const manifest = JSON.parse(await readFile(path, 'utf8'));
        manifest.phase = 'emptying'; await writeProtectedLocalStateFileAtomic(path, JSON.stringify(manifest));
        await rm(prepared.payloadPath, { recursive: true }); await restarted.reconcile();
        expect(await restarted.list()).toEqual([]);
        expect((await f.activityLog.list({ range: 'today' })).entries.filter(row => row.kind === 'trash_emptied')).toHaveLength(1);
        expect(changes).toBe(2);
        await restarted.reconcile();
        expect(changes, 'an empty Trash reconciliation must also remain silent').toBe(2);
        release();
    });

    it('recovers a moved linked worktree after a manifest save failure and empties an unrelated due entry', async () => {
        const f = await fixture('worktree-recovery');
        const repositoryRoot = join(f.base, 'repository');
        const worktreePath = join(f.base, 'checkout');
        await mkdir(repositoryRoot);
        const run = promisify(childProcesses.execFile);
        const git = (...args: string[]) => run('git', args, { cwd: repositoryRoot });
        await git('init', '-b', 'main');
        await git('config', 'user.name', 'Storage fixture');
        await git('config', 'user.email', 'storage@example.invalid');
        await writeFile(join(repositoryRoot, 'file'), 'keep me');
        await git('add', '.');
        await git('commit', '-m', 'initial');
        await git('worktree', 'add', '-b', 'topic', worktreePath);
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
            executableDefinition: registration.runtime!, registration,
            hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({ contributes: {}, scmHostingProvidersById: new Map() }),
        })]);
        const ownerData = { v: 1, repositoryRoot, worktreePath, retentionSupported: true };
        const adapterFor = (worktreeOperations: ReturnType<typeof createStorageWorktreeOperations>) =>
            worktrees.adapterForEntry!(ownerData, { happyHomeDir: f.home, activeServerDir: f.home, worktreeOperations });
        const now = Date.now();
        const original = createTrashStore({ ...f.deps, nowMs: () => now - 8 * 86_400_000 });
        const expired = await (await original.prepare({ path: f.source, title: 'Cache', batchId: 'expiry', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } })).commit();
        const prepared = await original.prepare({ path: worktreePath, title: 'Worktree', batchId: 'checkout', size: emptySize,
            categoryId: 'worktrees', ownerData, movedBy: { accountId: 'alice', kind: 'person' } });
        const adapter = await adapterFor(createStorageWorktreeOperations({ happyHomeDir: f.home, registry }));
        const manifestPath = join(prepared.payloadPath, '..', 'entry.json');
        const renameFile = filesystem.rename;
        const save = vi.spyOn(filesystem, 'rename').mockImplementation(async (source, destination) => {
            if (destination === manifestPath) throw Object.assign(new Error('Failed to publish moved manifest'), { code: 'EIO' });
            return renameFile(source, destination);
        });
        try {
            expect(await prepared.commit(adapter.retire)).toHaveProperty('reason');
        } finally { save.mockRestore(); }
        expect(JSON.parse(await readFile(manifestPath, 'utf8'))).toMatchObject({ phase: 'prepared' });
        expect(await readFile(join(prepared.payloadPath, 'file'), 'utf8')).toBe('keep me');
        await expect(lstat(worktreePath)).rejects.toMatchObject({ code: 'ENOENT' });

        const restarted = createTrashStore({ ...f.deps, nowMs: () => now, resolveOwnerAdapter: () =>
            adapterFor(createStorageWorktreeOperations({ happyHomeDir: f.home, registry, resolveProjectRuntime: async () => null })) });
        await restarted.reconcile({ canRunOwnerOperation: () => true });
        expect((await restarted.list()).map(entry => entry.entryId)).toContain(prepared.entry.entryId);
        expect(await restarted.empty({ entryIds: [expired.entryId] }, { scheduled: true, actorAccountId: 'alice', custodianAccountId: 'alice' }))
            .toMatchObject({ outcomes: [{ entryId: expired.entryId, status: 'deleted' }] });
        expect(await restarted.restore({ entryIds: [prepared.entry.entryId] }, { actorAccountId: 'alice' }))
            .toMatchObject({ outcomes: [{ entryId: prepared.entry.entryId, status: 'restored' }] });
        expect(await readFile(join(worktreePath, 'file'), 'utf8')).toBe('keep me');
        expect(await restarted.list()).toEqual([]);
    });
    it('rejects an identity swap, but a growing item moves with the grown receipt size', async () => {
        const f = await fixture('identity'); const prepared = await f.prepare();
        await rename(f.source, `${f.source}-original`); await mkdir(f.source);
        await expect(prepared.commit()).rejects.toMatchObject({ code: 'changed_since_review' });
        const growing = await fixture('growing'); const move = await growing.prepare();
        await writeFile(join(growing.source, 'bytes'), Buffer.alloc(32768, 8));
        const entry = await move.commit();
        expect(entry.size.allocatedBytes).toBeGreaterThanOrEqual(32768);
        expect(await readFile(join(move.payloadPath, 'bytes'))).toEqual(Buffer.alloc(32768, 8));
    });
    it('rechecks authority immediately before effects and leaves payloads untouched when admission expires', async () => {
        const f = await fixture('expired'); const prepared = await f.prepare(); await prepared.commit();
        const denied = async () => { throw Object.assign(new Error('Admission expired'), { code: 'unauthorized' }); };
        expect(await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner', assertCurrentAuthority: denied }))
            .toMatchObject({ outcomes: [{ status: 'refused' }], freedBytes: 0 });
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        expect(await f.store.restore({}, { actorAccountId: 'alice', assertCurrentAuthority: denied }))
            .toMatchObject({ outcomes: [{ status: 'refused' }] });
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
    });
    it('derives both root kinds afresh from current mounted volumes without a roots file', async () => {
        const f = await fixture('volumes'); const other = join(f.base, 'other-volume'); await mkdir(other);
        const source = join(other, 'bytes'); await writeFile(source, Buffer.alloc(8192, 4));
        const deps = { ...f.deps, readVolumes: () => [{ id: 'fixture', mount: scratch }, { id: 'second', mount: other }] };
        const store = createTrashStore(deps);
        const moved = await store.prepare({ path: source, batchId: 'second-volume', title: 'Bytes', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' } });
        await moved.commit();
        const restarted = createTrashStore(deps);
        expect((await restarted.list({ volumeId: 'second' })).map(entry => entry.volumeId)).toEqual(['second']);
        expect((await restarted.roots()).find(root => root.volumeId === 'second')?.path)
            .toBe(process.platform === 'win32' ? join(other, '.happier-trash', deps.osUserId) : join(other, `.happier-trash-${deps.osUserId}`));
        expect(await restarted.restore({ volumeId: 'second' }, { actorAccountId: 'alice' })).toMatchObject({ outcomes: [{ status: 'restored' }] });
        expect(await readFile(source)).toEqual(Buffer.alloc(8192, 4));
    });
    it('exposes an Activity write failure and recovers its receipt from the protected manifest', async () => {
        const f = await fixture('receipt-failure'); const prepared = await f.prepare();
        let publications = 0;
        const off = f.store.subscribe(() => { publications++; });
        const log = join(f.home, 'machine-guard'); const retained = `${log}-retained`;
        const wrong = join(f.base, 'wrong-log'); await mkdir(wrong);
        await rename(log, retained); await symlink(wrong, log, process.platform === 'win32' ? 'junction' : 'dir');
        await expect(prepared.commit()).resolves.toMatchObject({ entryId: prepared.entry.entryId, reason: { code: 'operation_failed' } });
        expect(publications).toBe(1);
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        await unlink(log); await rename(retained, log);
        await f.store.reconcile(); await f.store.reconcile();
        expect(publications).toBe(2); off();
        expect((await f.activityLog.list({ range: 'today' })).entries.filter(row => row.kind === 'trash_moved')).toHaveLength(1);
    });
    it.each(['measurement', 'manifest'] as const)('returns the moved entry and preserves Undo after a post-move %s failure', async boundary => {
        const f = await fixture(`move-${boundary}-failure`);
        const prepared = await f.prepare();
        const cause = Object.assign(new Error('Boundary unavailable'), { code: 'EACCES' });
        let release: (() => void) | undefined;
        try {
            await expect(prepared.commit(async ({ sourcePath, payloadPath, beforeEffect }) => {
                await beforeEffect?.(); await rename(sourcePath, payloadPath);
                // Fail only after the real filesystem move has completed.
                if (boundary === 'measurement') {
                    const spawnMock = vi.mocked(childProcesses.spawn);
                    const prev = spawnMock.getMockImplementation();
                    spawnMock.mockImplementation(() => { throw cause; });
                    release = () => { if (prev) spawnMock.mockImplementation(prev); else spawnMock.mockReset(); };
                } else {
                    const actual = filesystem.open;
                    const observed = vi.spyOn(filesystem, 'open').mockImplementation((...args) => {
                        if (String(args[0]).includes('entry.json')) throw cause;
                        return actual(...args);
                    });
                    release = () => observed.mockRestore();
                }
            })).resolves.toMatchObject({ entryId: prepared.entry.entryId,
                reason: { code: 'operation_failed', detail: { cause: 'EACCES' } } });
        } finally { release?.(); }
        await expect(lstat(f.source)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        const reopened = createTrashStore(f.deps);
        await reopened.reconcile();
        expect((await reopened.list()).map(entry => entry.entryId)).toEqual([prepared.entry.entryId]);
        expect(await reopened.restore({ entryIds: [prepared.entry.entryId] }, { actorAccountId: 'alice' }))
            .toMatchObject({ outcomes: [{ status: 'restored', path: f.source }] });
        expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
    });
    it.each(['restore', 'empty'] as const)('preserves the completed %s result and receipt recovery after Activity becomes unavailable', async operation => {
        const f = await fixture(`${operation}-activity-failure`);
        const prepared = await f.prepare(); await prepared.commit();
        const bytes = (await measureNativeDisk({ paths: [prepared.payloadPath] })).totalExclusiveBytes;
        const log = join(f.home, 'machine-guard'); const retained = `${log}-retained`;
        await rename(log, retained); await writeFile(log, 'blocked');
        try {
            if (operation === 'restore') {
                expect(await f.store.restore({}, { actorAccountId: 'alice' }))
                    .toMatchObject({ outcomes: [{ status: 'restored', path: f.source, reason: { code: 'operation_failed' } }] });
                expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
            } else {
                expect(await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' }))
                    .toMatchObject({ freedBytes: bytes, outcomes: [{ status: 'deleted', reason: { code: 'operation_failed' } }] });
                await expect(lstat(prepared.payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
            }
            expect(await createTrashStore(f.deps).list()).toEqual([]);
        } finally { await unlink(log); await rename(retained, log); }
        await createTrashStore(f.deps).reconcile();
        const rows = (await f.activityLog.list({ range: 'today' })).entries;
        if (operation === 'restore') expect(rows.find(row => row.kind === 'trash_moved')).toHaveProperty('undoneAt');
        else expect(rows.find(row => row.kind === 'trash_emptied')).toMatchObject({ freedBytes: bytes });
        expect(await f.store.list()).toEqual([]);
    });
    it.each(['restore', 'empty'] as const)('reports a cleanup failure beside the completed %s filesystem result', async operation => {
        const f = await fixture(`${operation}-cleanup-failure`);
        const prepared = await f.prepare(); await prepared.commit();
        const bytes = (await measureNativeDisk({ paths: [prepared.payloadPath] })).totalExclusiveBytes;
        await writeFile(join(prepared.payloadPath, '..', 'retain-directory'), 'forces ENOTEMPTY');
        if (operation === 'restore') {
            expect(await f.store.restore({}, { actorAccountId: 'alice' }))
                .toMatchObject({ outcomes: [{ status: 'restored', path: f.source,
                    reason: { code: 'operation_failed', detail: { cause: 'ENOTEMPTY' } } }] });
            expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        } else {
            expect(await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' }))
                .toMatchObject({ freedBytes: bytes, outcomes: [{ status: 'deleted',
                    reason: { code: 'operation_failed', detail: { cause: 'ENOTEMPTY' } } }] });
            await expect(lstat(prepared.payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
        }
    });
    it('does not reconcile away a preparation still owned by the current store', async () => {
        const f = await fixture('live-preparation'); const prepared = await f.prepare();
        await f.store.reconcile(); await prepared.commit();
        expect((await f.store.list()).map(entry => entry.entryId)).toEqual([prepared.entry.entryId]);
    });
    it('refuses a payload identity replacement without restoring or deleting its replacement', async () => {
        const f = await fixture('payload-identity'); const prepared = await f.prepare(); await prepared.commit();
        await rename(prepared.payloadPath, `${prepared.payloadPath}-retained`);
        await mkdir(prepared.payloadPath); await writeFile(join(prepared.payloadPath, 'replacement'), 'keep');
        expect(await f.store.restore({}, { actorAccountId: 'alice' }))
            .toMatchObject({ outcomes: [{ status: 'refused', reason: { code: 'changed_since_review' } }] });
        expect(await f.store.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner' }))
            .toMatchObject({ outcomes: [{ status: 'refused', reason: { code: 'changed_since_review' } }], freedBytes: 0 });
        expect(await readFile(join(prepared.payloadPath, 'replacement'), 'utf8')).toBe('keep');
    });
    it('rechecks trusted entry scope after restart before restore or empty effects', async () => {
        const f = await fixture('entry-scope');
        const ownerData = { sessionId: 'trusted-session' };
        const deps = { ...f.deps, resolveOwnerAdapter: () => createStorageFilesystemAdapter({ sourcePath: f.source, allowedRoot: f.base, ownerData }) };
        const store = createTrashStore(deps);
        const prepared = await store.prepare({ path: f.source, batchId: 'scope', title: 'Cache', size: emptySize,
            categoryId: 'sessionFolders', movedBy: { accountId: 'alice', kind: 'person' }, ownerData });
        await prepared.commit(); const restarted = createTrashStore(deps);
        const assertEntryAuthority = async (_entry: unknown, data?: unknown) => {
            expect(data).toEqual(ownerData);
            throw Object.assign(new Error('Scope no longer admitted'), { code: 'unauthorized' });
        };
        expect(await restarted.restore({}, { actorAccountId: 'alice', assertEntryAuthority }))
            .toMatchObject({ outcomes: [{ status: 'refused', reason: { code: 'unauthorized' } }] });
        expect(await restarted.empty({}, { actorAccountId: 'alice', custodianAccountId: 'owner', assertEntryAuthority }))
            .toMatchObject({ outcomes: [{ status: 'refused', reason: { code: 'unauthorized' } }], freedBytes: 0 });
        expect(await readFile(join(prepared.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
    });
    it('scheduled empty waits for the configured age and leaves Never entries intact', async () => {
        const f = await fixture('scheduled'); let at = Date.now();
        const store = createTrashStore({ ...f.deps, nowMs: () => at });
        const input = { path: f.source, batchId: 'scheduled', title: 'Cache', size: emptySize,
            movedBy: { accountId: 'alice', kind: 'person' as const } };
        const prepared = await store.prepare(input); const entry = await prepared.commit();
        expect(await store.empty({}, { actorAccountId: 'owner', custodianAccountId: 'owner', scheduled: true }))
            .toMatchObject({ outcomes: [{ status: 'refused' }], freedBytes: 0 });
        at = entry.emptiesAt!;
        expect(await store.empty({}, { actorAccountId: 'owner', custodianAccountId: 'owner', scheduled: true }))
            .toMatchObject({ outcomes: [{ status: 'deleted' }] });
        const never = await fixture('never');
        const neverStore = createTrashStore({ ...never.deps, nowMs: () => at, readEmptyAfterDays: () => null });
        const retained = await neverStore.prepare({ ...input, path: never.source }); await retained.commit();
        at += 100 * 86_400_000;
        expect(await neverStore.empty({}, { actorAccountId: 'owner', custodianAccountId: 'owner', scheduled: true }))
            .toMatchObject({ outcomes: [{ status: 'refused' }], freedBytes: 0 });
        expect(await readFile(join(retained.payloadPath, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
    });
    it('holds Agent history already in Trash for explicit review even past its old expiry', async () => {
        const f = await fixture('native-history-auto-expiry');
        const primary = join(f.source, 'agent.jsonl');
        await writeFile(primary, 'native transcript');
        let at = Date.now();
        const store = createTrashStore({ ...f.deps, nowMs: () => at, readEmptyAfterDays: () => 1 });
        const prepared = await store.prepare({ path: primary, batchId: 'native', title: 'Agent session',
            size: emptySize, categoryId: 'agentSessions', movedBy: { accountId: 'alice', kind: 'person' } });
        const entry = await prepared.commit();
        // Recreate a deadline saved by the old Native History implementation.
        const manifestPath = join(prepared.payloadPath, '..', 'entry.json');
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        at = entry.movedAt + 86_400_000;
        manifest.entry.emptiesAt = at;
        await writeProtectedLocalStateFileAtomic(manifestPath, JSON.stringify(manifest));

        await expect(store.empty({ entryIds: [entry.entryId] },
            { actorAccountId: 'owner', custodianAccountId: 'owner', scheduled: true }))
            .resolves.toMatchObject({ outcomes: [{ status: 'refused', reason: { code: 'facts_unavailable' } }], freedBytes: 0 });
        await store.refreshRetention(1);
        expect((await store.read(entry.entryId))?.emptiesAt).toBeNull();
        await expect(store.restore({ entryIds: [entry.entryId] }, { actorAccountId: 'alice' }))
            .resolves.toMatchObject({ outcomes: [{ status: 'restored' }] });
        expect(await readFile(primary, 'utf8')).toBe('native transcript');
    });

    it('reconciles restored session bytes through the canonical owner before marking the move undone', async () => {
        const f = await fixture('managed-restore-crash');
        const owner = createManagedSessionDirectories({ activeServerDir: f.home });
        const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'crash-tag' });
        await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
        await writeFile(join(allocation.directory, 'bytes'), 'session bytes');
        const ownerData = { kind: 'allocation', allocationId: allocation.allocationId };
        const categoryDeps = { happyHomeDir: f.home, activeServerDir: f.home, managedSessionDirectories: owner };
        const deps = { ...f.deps, resolveOwnerAdapter: (_category: unknown, data: Parameters<NonNullable<typeof sessionFolders.adapterForEntry>>[0]) => sessionFolders.adapterForEntry!(data, categoryDeps) };
        const store = createTrashStore(deps);
        const prepared = await store.prepare({ path: allocation.directory, batchId: 'managed', title: 'Session folder', size: emptySize,
            categoryId: 'sessionFolders', ownerData, movedBy: { accountId: 'alice', kind: 'person' } });
        const adapter = await sessionFolders.adapterForEntry!(ownerData, categoryDeps);
        await prepared.commit(adapter.retire);
        const manifestPath = join(prepared.payloadPath, '..', 'entry.json');
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        manifest.phase = 'restoring'; manifest.restorePath = allocation.directory;
        await writeProtectedLocalStateFileAtomic(manifestPath, JSON.stringify(manifest));
        await rename(prepared.payloadPath, allocation.directory);
        expect((await owner.listRecords({ includeTrashed: true }))[0]?.inTrash).toBeDefined();
        const restarted = createTrashStore(deps); await restarted.reconcile();
        expect((await owner.listRecords({ includeTrashed: true }))[0]?.inTrash).toBeUndefined();
        expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: true });
        expect(await readFile(join(allocation.directory, 'bytes'), 'utf8')).toBe('session bytes');
        expect(await restarted.list()).toEqual([]);
        expect((await f.activityLog.read(`${prepared.entry.entryId}-trash_moved`))?.undoneAt).toBeDefined();
    });
    it('empties a retired Session folder and settles its canonical owner after payload removal', async () => {
        const f = await fixture('managed-empty');
        const owner = createManagedSessionDirectories({ activeServerDir: f.home });
        const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'empty-tag' });
        await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
        await writeFile(join(allocation.directory, 'bytes'), 'session bytes');
        const ownerData = { kind: 'allocation', allocationId: allocation.allocationId };
        const categoryDeps = { happyHomeDir: f.home, activeServerDir: f.home, managedSessionDirectories: owner };
        const store = createTrashStore({ ...f.deps,
            resolveOwnerAdapter: (_category, data) => sessionFolders.adapterForEntry!(data, categoryDeps) });
        const prepared = await store.prepare({ path: allocation.directory, batchId: 'managed', title: 'Session folder', size: emptySize,
            categoryId: 'sessionFolders', ownerData, movedBy: { accountId: 'alice', kind: 'person' } });
        const adapter = await sessionFolders.adapterForEntry!(ownerData, categoryDeps);
        await prepared.commit(adapter.retire);
        const result = await store.empty({ entryIds: [prepared.entry.entryId] }, { actorAccountId: 'alice', custodianAccountId: 'owner' });
        expect(result, JSON.stringify(result)).toMatchObject({ outcomes: [{ entryId: prepared.entry.entryId, status: 'deleted' }] });
        expect(await owner.listRecords({ includeTrashed: true })).toEqual([]);
        expect(await store.list()).toEqual([]);
        expect(await f.activityLog.read(`${prepared.entry.entryId}-trash_emptied`)).toMatchObject({ outcome: 'done' });
    });
    it('finishes the canonical session owner after an empty crash at the payload deletion commit point', async () => {
        const f = await fixture('managed-empty-crash');
        const owner = createManagedSessionDirectories({ activeServerDir: f.home });
        const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'empty-crash-tag' });
        await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
        await writeFile(join(allocation.directory, 'bytes'), 'session bytes');
        const ownerData = { kind: 'allocation', allocationId: allocation.allocationId };
        const categoryDeps = { happyHomeDir: f.home, activeServerDir: f.home, managedSessionDirectories: owner };
        const deps = { ...f.deps, resolveOwnerAdapter: (_category: unknown, data: Parameters<NonNullable<typeof sessionFolders.adapterForEntry>>[0]) => sessionFolders.adapterForEntry!(data, categoryDeps) };
        const store = createTrashStore(deps);
        const prepared = await store.prepare({ path: allocation.directory, batchId: 'managed', title: 'Session folder', size: emptySize,
            categoryId: 'sessionFolders', ownerData, movedBy: { accountId: 'alice', kind: 'person' } });
        const adapter = await sessionFolders.adapterForEntry!(ownerData, categoryDeps); await prepared.commit(adapter.retire);
        const manifestPath = join(prepared.payloadPath, '..', 'entry.json');
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        manifest.phase = 'emptying'; await writeProtectedLocalStateFileAtomic(manifestPath, JSON.stringify(manifest));
        await rm(prepared.payloadPath, { recursive: true });
        const log = join(f.home, 'machine-guard'); const retainedLog = `${log}-retained`;
        const wrongLog = join(f.base, 'wrong-log'); await mkdir(wrongLog);
        await rename(log, retainedLog); await symlink(wrongLog, log, process.platform === 'win32' ? 'junction' : 'dir');
        const restarted = createTrashStore(deps);
        await expect(restarted.reconcile()).rejects.toThrow();
        expect(await owner.listRecords({ includeTrashed: true })).toEqual([]);
        await unlink(log); await rename(retainedLog, log);
        await restarted.reconcile(); await restarted.reconcile();
        expect(await restarted.list()).toEqual([]);
        expect((await f.activityLog.list({ range: 'today' })).entries.filter(entry => entry.kind === 'trash_emptied')).toHaveLength(1);
    });
    it('rolls back an interrupted Agent history move without retiring its remaining files', async () => {
        const f = await fixture('native-history-partial-retire');
        const primary = join(f.source, 'agent.jsonl');
        const sidecar = join(f.source, 'agent');
        await mkdir(sidecar);
        await writeFile(primary, 'native transcript');
        await writeFile(join(sidecar, 'companion'), 'native sidecar');
        const ownerData = { members: await Promise.all([primary, sidecar].map(async path => {
            const { dev, ino, kind } = await readStoragePathIdentity(path);
            return { path, identity: { dev, ino, kind } };
        })) };
        const categoryDeps = { happyHomeDir: f.home, activeServerDir: f.home };
        const deps = { ...f.deps, resolveOwnerAdapter: (_category: unknown, data: Parameters<NonNullable<typeof agentSessions.adapterForEntry>>[0]) =>
            agentSessions.adapterForEntry!(data, categoryDeps) };
        const prepared = await createTrashStore(deps).prepare({
            path: primary, batchId: 'native', title: 'Agent session', size: emptySize, categoryId: 'agentSessions',
            ownerData, payloadIdentityLeaf: 'primary', movedBy: { accountId: 'alice', kind: 'person' },
        });
        await mkdir(prepared.payloadPath);
        await rename(primary, join(prepared.payloadPath, 'primary'));

        const restarted = createTrashStore(deps);
        await restarted.reconcile();
        expect(await readFile(primary, 'utf8')).toBe('native transcript');
        expect(await readFile(join(sidecar, 'companion'), 'utf8')).toBe('native sidecar');
        expect(await restarted.list()).toEqual([]);
        expect(await restarted.read(prepared.entry.entryId)).toBeNull();
    });

    it('preserves remaining Agent history in Trash after an old expiry removed only the primary', async () => {
        const f = await fixture('native-history-partial-expiry');
        const primary = join(f.source, 'agent.jsonl');
        const sidecar = join(f.source, 'agent');
        await mkdir(sidecar);
        await writeFile(primary, 'native transcript');
        await writeFile(join(sidecar, 'companion'), 'native sidecar');
        const ownerData = { members: await Promise.all([primary, sidecar].map(async path => {
            const { dev, ino, kind } = await readStoragePathIdentity(path);
            return { path, identity: { dev, ino, kind } };
        })) };
        const categoryDeps = { happyHomeDir: f.home, activeServerDir: f.home };
        const deps = { ...f.deps, resolveOwnerAdapter: (_category: unknown, data: Parameters<NonNullable<typeof agentSessions.adapterForEntry>>[0]) =>
            agentSessions.adapterForEntry!(data, categoryDeps) };
        const store = createTrashStore(deps);
        const prepared = await store.prepare({ path: primary, batchId: 'native', title: 'Agent session',
            size: emptySize, categoryId: 'agentSessions', ownerData, payloadIdentityLeaf: 'primary',
            movedBy: { accountId: 'alice', kind: 'person' } });
        const entry = await prepared.commit(async ({ payloadPath }) => {
            await mkdir(payloadPath);
            await rename(primary, join(payloadPath, 'primary'));
            await rename(sidecar, join(payloadPath, '0'));
        });
        const manifestPath = join(prepared.payloadPath, '..', 'entry.json');
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        manifest.phase = 'emptying';
        await writeProtectedLocalStateFileAtomic(manifestPath, JSON.stringify(manifest));
        await rm(join(prepared.payloadPath, 'primary'));

        await createTrashStore(deps).reconcile();
        expect((await store.read(entry.entryId))?.entryId).toBe(entry.entryId);
        expect((await store.list({ entryIds: [entry.entryId] })).map(row => row.entryId)).toEqual([entry.entryId]);
        expect(await readFile(join(prepared.payloadPath, '0', 'companion'), 'utf8')).toBe('native sidecar');
    });

    it('finishes session retirement bookkeeping before publishing an interrupted prepared payload as moved', async () => {
        const f = await fixture('managed-retire-crash');
        const owner = createManagedSessionDirectories({ activeServerDir: f.home });
        const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'retire-crash-tag' });
        await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
        await writeFile(join(allocation.directory, 'bytes'), 'session bytes');
        const ownerData = { kind: 'allocation', allocationId: allocation.allocationId };
        const categoryDeps = { happyHomeDir: f.home, activeServerDir: f.home, managedSessionDirectories: owner };
        const deps = { ...f.deps, resolveOwnerAdapter: (_category: unknown, data: Parameters<NonNullable<typeof sessionFolders.adapterForEntry>>[0]) => sessionFolders.adapterForEntry!(data, categoryDeps) };
        const prepared = await createTrashStore(deps).prepare({ path: allocation.directory, batchId: 'managed', title: 'Session folder', size: emptySize,
            categoryId: 'sessionFolders', ownerData, movedBy: { accountId: 'alice', kind: 'person' } });
        await rename(allocation.directory, prepared.payloadPath);
        const restarted = createTrashStore(deps); await restarted.reconcile();
        expect((await owner.listRecords({ includeTrashed: true }))[0]?.inTrash).toEqual({ payloadPath: prepared.payloadPath });
        expect((await restarted.list()).map(entry => entry.entryId)).toEqual([prepared.entry.entryId]);
        expect(await f.activityLog.read(`${prepared.entry.entryId}-trash_moved`)).not.toBeNull();
    });
    it.skipIf(process.platform !== 'linux')('keeps a mounted second-filesystem payload and its Trash root on that same device', async (context) => {
        const mountedPath = await realpath('/dev/shm').catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
        });
        const mount = mountedPath ? await lstat(mountedPath) : null;
        if (!mount || mount.dev === (await lstat(scratch)).dev) { context.skip(); return; }
        const second = await realpath(await mkdtemp(join(mountedPath!, 'happier-trash-second-')));
        try {
            const f = await fixture('physical-volume'); const source = join(second, 'bytes');
            await writeFile(source, Buffer.alloc(8192, 5));
            const deps = { ...f.deps, readVolumes: () => [{ id: 'fixture', mount: scratch }, { id: 'second-physical', mount: second }] };
            const store = createTrashStore(deps);
            const prepared = await store.prepare({ path: source, batchId: 'physical-volume', title: 'Second filesystem', size: emptySize,
                movedBy: { accountId: 'alice', kind: 'person' } });
            await prepared.commit();
            expect((await lstat(prepared.payloadPath)).dev).toBe(mount.dev);
            expect((await lstat(prepared.payloadPath)).dev).not.toBe((await lstat(f.home)).dev);
            const restarted = createTrashStore(deps);
            expect((await restarted.list({ volumeId: 'second-physical' })).map(entry => entry.entryId)).toEqual([prepared.entry.entryId]);
            expect(await restarted.restore({ volumeId: 'second-physical' }, { actorAccountId: 'alice' })).toMatchObject({ outcomes: [{ status: 'restored' }] });
            expect(await readFile(source)).toEqual(Buffer.alloc(8192, 5));
        } finally { await rm(second, { recursive: true, force: true }); }
    });
    it.each([{ name: 'custodian', historical: false, expected: { accountId: 'owner' } },
        { name: 'historical', historical: true, expected: { kind: 'unknown' } }])('recovers $name restore receipt attribution without inventing a mover actor', async ({ name, historical, expected }) => {
        const f = await fixture(`restore-actor-${name}`); const prepared = await f.prepare(); await prepared.commit();
        const log = join(f.home, 'machine-guard'); const retained = `${log}-retained`;
        const wrong = join(f.base, 'wrong-log'); await mkdir(wrong);
        await rename(log, retained); await symlink(wrong, log, process.platform === 'win32' ? 'junction' : 'dir');
        expect(await f.store.restore({}, { actorAccountId: 'owner', custodianAccountId: 'owner' }))
            .toMatchObject({ outcomes: [{ status: 'restored', reason: { code: 'operation_failed' } }] });
        expect(await readFile(join(f.source, 'bytes'))).toEqual(Buffer.alloc(8192, 9));
        if (historical) {
            const path = join(prepared.payloadPath, '..', 'entry.json'); const manifest = JSON.parse(await readFile(path, 'utf8'));
            delete manifest.restoreAttribution; await writeProtectedLocalStateFileAtomic(path, JSON.stringify(manifest));
        }
        await unlink(log); await rename(retained, log);
        await createTrashStore(f.deps).reconcile();
        const rows = (await Promise.all((await readdir(log)).filter(path => path.endsWith('.jsonl'))
            .map(async path => (await readFile(join(log, path), 'utf8')).split('\n').filter(Boolean)
                .map(line => MachineGuardActivityStoredReadV1Schema.parse(JSON.parse(line) as unknown))))).flat();
        expect(rows.find(row => row.kind === 'undone' && row.ref === `${prepared.entry.entryId}-trash_moved`))
            .toMatchObject({ attribution: expected });
    });
});
