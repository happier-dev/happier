import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createProcessCustodyFixture } from '@/testkit/processCustodyFixture';
import { MACHINE_MEMBER_WORKSPACES_ROOT_V1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { createManagedSessionDirectories } from './managedSessionDirectories';
import { prepareManagedSessionDirectoryRemovalAsMember } from './memberSessionDirectoryRemoval';
import { readSessionCreationTerminalSpawnErrorDetail } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';

// The environment/configuration and file logger are OS boundaries. Every owner call
// below uses its actual temp-directory root. Only the locked-file case substitutes
// the OS rm boundary; protection, containment and ownership remain real.
vi.mock('@/configuration', () => ({ configuration: { activeServerDir: '/unused' } }));
vi.mock('@/ui/logger', () => ({ logger: { warn: vi.fn() } }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, rm: vi.fn(actual.rm), readdir: vi.fn(actual.readdir), lstat: vi.fn(actual.lstat), rename: vi.fn(actual.rename) };
});

const roots: string[] = [];
let disposeNative: (() => Promise<void>) | undefined;
beforeAll(async () => { disposeNative = await createProcessCustodyFixture(); });
afterAll(async () => { await disposeNative?.(); });
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(fs.rm).mockReset();
  vi.mocked(fs.readdir).mockReset();
  vi.mocked(fs.lstat).mockReset();
  vi.mocked(fs.rename).mockReset();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-managed-session-'));
  roots.push(activeServerDir);
  return { activeServerDir, owner: createManagedSessionDirectories({ activeServerDir }) };
}

describe('managed session directory ownership', () => {
  it.each([true, false])('distinguishes a missing managed allocation from a Session without one (managed=%s)', async managed => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'retained' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'retained' });
    await writeFile(join(allocation.directory, 'keep'), 'retained bytes');
    const otherRoot = activeServerDir + '-sibling';
    roots.push(otherRoot);
    const otherOwner = createManagedSessionDirectories({ activeServerDir: otherRoot });
    const unrelated = await otherOwner.materializeForFreshSpawn({ sessionCreationTag: 'unrelated' });
    await otherOwner.bind({ allocationId: unrelated.allocationId, sessionId: 'unrelated' });
    await writeFile(join(unrelated.directory, 'keep'), 'unrelated bytes');
    const signal = new AbortController().signal;
    const request = {
      sessionId: 'retained',
      sessionMetadata: managed ? { path: allocation.directory, sessionDirectoryV1: { v: 1, kind: 'managed' } } : null,
      removalContext: {
        ingress: { signal }, context: {},
        operation: { signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} },
          operationAcceptance: { operationId: 'delete', actionId: 'session.delete' as const, accept() {} } },
      },
      prepareMemberDirectory: async () => { throw new Error('No member removal expected'); },
    };
    if (managed) {
      await expect(otherOwner.prepareForSessionDeletion(request)).rejects.toMatchObject({ code: 'session_directory_unavailable' });
    } else {
      const prepared = await otherOwner.prepareForSessionDeletion({ ...request, sessionId: 'ordinary' });
      expect(await prepared.remove()).toEqual([]);
      await prepared.dispose();
    }
    expect(await readFile(join(allocation.directory, 'keep'), 'utf8')).toBe('retained bytes');
    expect(await readFile(join(unrelated.directory, 'keep'), 'utf8')).toBe('unrelated bytes');
  });

  it.skipIf(process.platform === 'win32')('preserves a legacy private allocation when isolated resume needs explicit replacement consent', async () => {
    const { activeServerDir, owner } = await fixture();
    const original = await owner.materializeForFreshSpawn({ sessionCreationTag: 'legacy-private' });
    await owner.bind({ allocationId: original.allocationId, sessionId: 'legacy-session' });
    await writeFile(join(original.directory, 'keep'), 'retained-private-bytes');
    const workspace = await mkdtemp(join(tmpdir(), 'happier-resume-workspace-'));
    roots.push(workspace);
    const isolated = createManagedSessionDirectories({ activeServerDir,
      payloadPlacement: { root: workspace, agentUid: process.getuid!() },
    });
    const request = { directory: original.directory, existingSessionId: 'legacy-session', sessionCreationTag: 'legacy-private' };
    expect(await isolated.prepareForSpawn(request)).toEqual({ ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' });
    const replacement = await isolated.prepareForSpawn({ ...request, approvedNewDirectoryCreation: true, resumeRequestId: 'accepted-replacement' });
    expect(replacement).toMatchObject({ ok: true });
    if (!replacement.ok) throw new Error('Explicit replacement refused');
    expect(replacement.directory).toBe(join(workspace, replacement.allocationId));
    expect(await readFile(join(original.directory, 'keep'), 'utf8')).toBe('retained-private-bytes');
    expect(await owner.resolveForSession({ sessionId: 'legacy-session', path: original.directory })).toMatchObject({ ok: true });
  });

  it.skipIf(process.platform === 'win32').each(['member', 'shared-Agent'])('retains accepted %s workspace placement through restart, Trash and removal', async identity => {
    const { activeServerDir } = await fixture();
    const workspace = await mkdtemp(join(tmpdir(), 'happier-accepted-workspace-'));
    roots.push(workspace);
    const owner = createManagedSessionDirectories({ activeServerDir,
      payloadPlacement: { root: workspace, agentUid: process.getuid!() },
    });
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: `isolated-${identity}` });
    expect(allocation.directory).toBe(join(workspace, allocation.allocationId));
    const recordPath = join(activeServerDir, 'session-directories', '.owners', `${allocation.allocationId}.json`);
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).toMatchObject({ payloadPlacement: { root: workspace } });
    if (process.platform !== 'win32') {
      expect((await stat(join(activeServerDir, 'session-directories'))).mode & 0o777).toBe(0o700);
      expect((await stat(recordPath)).mode & 0o777).toBe(0o600);
    }
    await owner.bind({ allocationId: allocation.allocationId, sessionId: `session-${identity}` });
    await writeFile(join(allocation.directory, 'keep'), 'retained-session');
    const restarted = createManagedSessionDirectories({ activeServerDir });
    expect(await restarted.listRecords()).toMatchObject([{ directory: allocation.directory }]);
    expect(await restarted.resolveForSession({ sessionId: `session-${identity}`, path: allocation.directory })).toMatchObject({ ok: true });
    const payloadPath = join(workspace, 'trash-payload');
    await restarted.retireToTrash({ allocationId: allocation.allocationId, payloadPath });
    await restarted.reinstateFromTrash({ allocationId: allocation.allocationId, payloadPath, restorePath: allocation.directory });
    expect(await readFile(join(allocation.directory, 'keep'), 'utf8')).toBe('retained-session');
    await restarted.removeForSession({ sessionId: `session-${identity}`, stopSession: async () => ({ status: 'not_found' }) });
    await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(recordPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('converges a restore interrupted after moving bytes but before committing active ownership', async () => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'restore-crash' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session-crash' });
    await writeFile(join(allocation.directory, 'bytes'), 'retained-session');
    const payloadPath = join(activeServerDir, 'crash-payload');
    await owner.retireToTrash({ allocationId: allocation.allocationId, payloadPath });
    // The actual filesystem move represents the crash point, not a fake owner.
    await rename(payloadPath, allocation.directory);
    const restarted = createManagedSessionDirectories({ activeServerDir });
    await restarted.reinstateFromTrash({ allocationId: allocation.allocationId, payloadPath, restorePath: allocation.directory });
    await restarted.reinstateFromTrash({ allocationId: allocation.allocationId, payloadPath, restorePath: allocation.directory });
    expect(await restarted.resolveForSession({ sessionId: 'session-crash', path: allocation.directory })).toMatchObject({ ok: true });
    expect((await restarted.listRecords())[0]?.inTrash).toBeUndefined();
    expect(await readFile(join(allocation.directory, 'bytes'), 'utf8')).toBe('retained-session');
  });

  it.skipIf(process.platform !== 'linux')('deletes a retained member Trash payload while a separate active member allocation still requires its binding', async () => {
    const { activeServerDir, owner } = await fixture();
    const memberRoot = join(MACHINE_MEMBER_WORKSPACES_ROOT_V1, 'a'.repeat(64));
    const memberPlacement = { root: memberRoot, agentUid: process.getuid!() };
    const bySession = async (sessionId: string) => {
      const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: sessionId });
      await owner.bind({ allocationId: allocation.allocationId, sessionId });
      await writeFile(join(allocation.directory, 'keep'), sessionId);
      return { allocation, ownerFile: join(activeServerDir, 'session-directories', '.owners', `${allocation.allocationId}.json`) };
    };
    const active = await bySession('active-member');
    const trashed = await bySession('trashed-member');
    const payloadPath = join(activeServerDir, 'trash-payload');
    await owner.retireToTrash({ allocationId: trashed.allocation.allocationId, payloadPath });
    // Represent retained member records without provisioning real system users or changing /srv.
    for (const { ownerFile } of [active, trashed]) {
      const record = JSON.parse(await readFile(ownerFile, 'utf8')) as Record<string, unknown>;
      await writeFile(ownerFile, JSON.stringify({ ...record, payloadPlacement: memberPlacement }));
    }
    const signal = new AbortController().signal;
    const ingress = { signal };
    const operation = { signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} },
      operationAcceptance: { operationId: 'delete', actionId: 'session.delete' as const, accept() {} } };
    const removalContext = { ingress, context: {}, operation };
    const prepareMemberDirectory: Parameters<typeof owner.prepareForSessionDeletion>[0]['prepareMemberDirectory']
      = (directory, prepareRemoval) => prepareManagedSessionDirectoryRemovalAsMember({ directory, ingress, operation, prepareRemoval });
    await expect(owner.prepareForSessionDeletion({ sessionId: 'active-member', removalContext, prepareMemberDirectory }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
    await expect(owner.removeAllocation(active.allocation.allocationId, { removalContext, throwOnFailure: true }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
    await expect(access(active.ownerFile)).resolves.toBeUndefined();
    const deletion = await owner.prepareForSessionDeletion({ sessionId: 'trashed-member', removalContext, prepareMemberDirectory });
    try {
      expect(deletion.directories).toEqual([]);
      expect(await readFile(join(payloadPath, 'keep'), 'utf8')).toBe('trashed-member');
      expect(await deletion.remove()).toEqual([]);
    } finally { await deletion.dispose(); }
    await expect(access(payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(trashed.ownerFile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(active.allocation.directory, 'keep'), 'utf8')).toBe('active-member');
    await expect(access(active.ownerFile)).resolves.toBeUndefined();
  });
  it('retains ownership through Trash, refuses recreation there, and resumes the byte-identical restored allocation', async () => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'trash-resume' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    await writeFile(join(allocation.directory, 'keep'), 'resume-data');
    const payloadPath = join(activeServerDir, 'trash-payload');
    await owner.retireToTrash({ allocationId: allocation.allocationId, payloadPath });
    expect(await owner.listRecords()).toEqual([]);
    const recordPath = join(activeServerDir, 'session-directories', '.owners', `${allocation.allocationId}.json`);
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).toMatchObject({ sessionId: 'session', inTrash: { payloadPath } });
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: false });
    await expect(owner.materializeForFreshSpawn({ sessionCreationTag: 'trash-resume' })).rejects.toThrow();
    await expect(owner.reinstateFromTrash({ allocationId: allocation.allocationId, payloadPath,
      restorePath: `${allocation.directory} (restored)` })).rejects.toMatchObject({ code: 'restore_path_unsupported' });
    await owner.reinstateFromTrash({ allocationId: allocation.allocationId, payloadPath, restorePath: allocation.directory });
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: true, allocationId: allocation.allocationId });
    expect(await readFile(join(allocation.directory, 'keep'), 'utf8')).toBe('resume-data');
    expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId: 'session' }]);
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).not.toHaveProperty('inTrash');
  });

  it('reads known ownership fields from retained records and rewrites only canonical fields', async () => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'additive-owner' });
    const recordPath = join(activeServerDir, 'session-directories', '.owners', `${allocation.allocationId}.json`);
    const stored = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>;
    await writeFile(recordPath, JSON.stringify({ ...stored, futureField: { retained: true } }), { mode: 0o600 });

    expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId: null }]);
    expect(await owner.resolveForSession({ sessionId: 'session', sessionCreationTag: 'additive-owner', path: allocation.directory })).toMatchObject({ ok: true });
    expect(JSON.parse(await readFile(recordPath, 'utf8'))).not.toHaveProperty('futureField');
    await owner.removeForSession({ sessionId: 'session', stopSession: async () => ({ status: 'not_found' }) });
    await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('repairs permission drift on proven directories without losing their files', async () => {
    if (process.platform === 'win32') return;
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'permissions' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    await writeFile(join(allocation.directory, 'keep'), 'retained');
    await chmod(allocation.directory, 0o755);
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: true });
    expect((await stat(allocation.directory)).mode & 0o777).toBe(0o700);
    expect(await readFile(join(allocation.directory, 'keep'), 'utf8')).toBe('retained');
    await chmod(join(activeServerDir, 'session-directories', '.owners'), 0o755);
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: true });
    expect((await stat(join(activeServerDir, 'session-directories', '.owners'))).mode & 0o777).toBe(0o700);
    await chmod(join(activeServerDir, 'session-directories'), 0o755);
    expect(await owner.listRecords()).toHaveLength(1);
    expect((await stat(join(activeServerDir, 'session-directories'))).mode & 0o777).toBe(0o700);
  });

  it.skipIf(process.platform !== 'linux')('says why it cannot open a folder its Agent has closed', async () => {
    const { activeServerDir } = await fixture();
    const workspace = join(activeServerDir, 'member');
    await mkdir(workspace);
    const owner = createManagedSessionDirectories({ activeServerDir,
      payloadPlacement: { root: workspace, agentUid: process.getuid!() } });
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'closed' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    await chmod(allocation.directory, 0);
    const resumed = owner.resolveForSession({ sessionId: 'session', path: allocation.directory });
    await expect(resumed).rejects.toMatchObject({ code: 'EACCES', message: expect.stringContaining(allocation.directory) });
    await expect(resumed).rejects.toThrow(/permissions/u);
    await chmod(allocation.directory, 0o700);
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: true });
  });

  it('reports protection failure on a proven existing folder instead of claiming it disappeared', async () => {
    const { activeServerDir } = await fixture();
    let refusedPath: string | null = null;
    const owner = createManagedSessionDirectories({ activeServerDir, protection: {
      platform: 'win32', windowsAclBoundary: {
        async applyAndVerify({ path }) { if (path === refusedPath) throw new Error('ACL refused'); },
        async verify() {},
      },
    } });
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'protection-failure' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    refusedPath = allocation.directory;
    await expect(owner.resolveForSession({ sessionId: 'session', path: allocation.directory,
      approvedNewDirectoryCreation: true })).rejects.toThrow('ACL refused');
    await expect(access(allocation.directory)).resolves.toBeUndefined();
  });

  it.each(['creation', 'handoff'] as const)('rolls back a new %s allocation when payload protection refuses it', async origin => {
    const { activeServerDir } = await fixture();
    const refusal = Object.assign(new Error('ACL refused'), { code: 'EACCES' });
    let refusedPath: string | undefined;
    let refuse = true;
    const owner = createManagedSessionDirectories({ activeServerDir, protection: {
      platform: 'win32', windowsAclBoundary: {
        async applyAndVerify({ path }) {
          if (refuse && /^[a-f0-9]{64}$/u.test(basename(path))) {
            refusedPath = path;
            throw refusal;
          }
        },
        async verify() {},
      },
    } });
    const creation = { sessionCreationTag: 'protection-refused' };
    const handoff = { operationId: 'protection-refused', sessionId: 'session' };
    const allocate = () => origin === 'creation' ? owner.materializeForFreshSpawn(creation) : owner.allocateForHandoff(handoff);
    await expect(allocate()).rejects.toBe(refusal);
    expect(await owner.listRecords()).toEqual([]);
    expect(refusedPath).toBeDefined();
    await expect(access(refusedPath!)).rejects.toMatchObject({ code: 'ENOENT' });
    refuse = false;
    await expect(allocate()).resolves.toMatchObject({ directory: refusedPath, created: true });
  });

  it('preserves bytes in a pre-existing directory when a new allocation record is refused', async () => {
    const { activeServerDir } = await fixture();
    const request = { sessionCreationTag: 'pre-existing-payload' };
    const refusal = Object.assign(new Error('ACL refused'), { code: 'EACCES' });
    const owner = createManagedSessionDirectories({ activeServerDir, protection: {
      platform: 'win32', windowsAclBoundary: {
        async applyAndVerify({ path }) { if (path === directory) throw refusal; },
        async verify() {},
      },
    } });
    const { directory } = owner.prepareForCreation(request);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'keep'), 'existing payload');
    await expect(owner.materializeForFreshSpawn(request)).rejects.toBe(refusal);
    await expect(readFile(join(directory, 'keep'), 'utf8')).resolves.toBe('existing payload');
    expect(await owner.listRecords()).toEqual([]);
  });

  it('repairs protection while reusing unbound creation and handoff allocations', async () => {
    if (process.platform === 'win32') return;
    const { owner } = await fixture();
    const creation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'retry-protection' });
    const handoff = await owner.allocateForHandoff({ operationId: 'retry-protection', sessionId: 'session' });
    await writeFile(join(creation.directory, 'keep'), 'creation-data');
    await writeFile(join(handoff.directory, 'keep'), 'handoff-data');
    await chmod(creation.directory, 0o755);
    await chmod(handoff.directory, 0o755);
    expect(await owner.materializeForFreshSpawn({ sessionCreationTag: 'retry-protection' })).toMatchObject({ ...creation, created: false });
    expect(await owner.allocateForHandoff({ operationId: 'retry-protection', sessionId: 'session' })).toMatchObject({ ...handoff, created: false });
    for (const directory of [creation.directory, handoff.directory]) expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect(await readFile(join(creation.directory, 'keep'), 'utf8')).toBe('creation-data');
    expect(await readFile(join(handoff.directory, 'keep'), 'utf8')).toBe('handoff-data');
  });

  it('retains crash-before-bind ownership when the filesystem rejects the post-spawn binding write', async () => {
    const { owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'post-spawn-bind' });
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error('binding write unavailable'));
    await expect(owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' })).rejects.toThrow('binding write unavailable');
    expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId: null }]);
    await expect(access(allocation.directory)).resolves.toBeUndefined();
    expect(await owner.resolveForSession({ sessionId: 'session', sessionCreationTag: 'post-spawn-bind', path: allocation.directory })).toMatchObject({ ok: true });
    expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId: 'session' }]);
  });

  it('preserves the pre-spawn resume bind failure when withdrawing the replacement also fails', async () => {
    const { activeServerDir } = await fixture();
    const bindFailure = Object.assign(new Error('Binding write refused'), { code: 'EACCES' });
    const cleanupFailure = Object.assign(new Error('Account allocation record unavailable'), { code: 'EIO' });
    let bindingRefused = false;
    vi.mocked(fs.rename).mockImplementationOnce(async () => {
      bindingRefused = true;
      throw bindFailure;
    });
    const owner = createManagedSessionDirectories({ activeServerDir, protection: {
      platform: 'win32', windowsAclBoundary: {
        async applyAndVerify() {},
        async verify({ path }) {
          if (bindingRefused && basename(path) === `${replacement.allocationId}.json`) throw cleanupFailure;
        },
      },
    } });
    const replacement = owner.prepareForCreation({ sessionCreationTag: 'resume:session:replacement' });
    await expect(owner.resolveForSession({ sessionId: 'session', path: join(activeServerDir, 'missing'),
      approvedNewDirectoryCreation: true, resumeRequestId: 'replacement' })).rejects.toBe(bindFailure);
  });

  it('deletes healthy ownership records even when a neighboring record is malformed', async () => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'healthy' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    const malformed = owner.prepareForCreation({ sessionCreationTag: 'malformed' });
    await writeFile(join(activeServerDir, 'session-directories', '.owners', `${malformed.allocationId}.json`), '{', { mode: 0o600 });
    expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId }]);
    await owner.removeForSession({ sessionId: 'session', stopSession: async () => ({ status: 'not_found' }) });
    await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(activeServerDir, 'session-directories', '.owners', `${malformed.allocationId}.json`), 'utf8')).toBe('{');
  });

  it('resolves the current allocation without enumerating unrelated ownership records', async () => {
    const { owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'direct-resume' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    vi.mocked(fs.readdir).mockRejectedValue(new Error('inventory unavailable'));
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toMatchObject({ ok: true });
  });

  it('does not recreate an allocation removed between ownership proof and protection repair', async () => {
    const { owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'removed-during-resume' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session' });
    const actual = await vi.importActual<typeof fs>('node:fs/promises');
    let allocationReads = 0;
    // OS boundary: an external filesystem operation removes the directory
    // after the existence probe used by the resume's ownership/protection path.
    vi.mocked(fs.lstat).mockImplementation(async (path, options) => {
      const result = await actual.lstat(path, options);
      if (path === allocation.directory && ++allocationReads === 2) await actual.rm(path, { recursive: true });
      return result;
    });
    expect(await owner.resolveForSession({ sessionId: 'session', path: allocation.directory })).toEqual({ ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' });
    await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('compensates a newly allocated consent resume after a definite pre-admission failure', async () => {
    const { owner } = await fixture();
    const original = await owner.materializeForFreshSpawn({ sessionCreationTag: 'original' });
    await owner.bind({ allocationId: original.allocationId, sessionId: 'session' });
    const replacement = await owner.prepareForSpawn({ directory: '/unproven', existingSessionId: 'session',
      approvedNewDirectoryCreation: true, resumeRequestId: 'consent-request' });
    expect(replacement).toMatchObject({ ok: true, created: true });
    if (!replacement.ok) throw new Error('Consent resume was refused');
    await owner.rollbackFreshSpawn({ allocationId: original.allocationId, created: true, sessionId: 'session' });
    await expect(access(original.directory)).resolves.toBeUndefined();
    await owner.rollbackFreshSpawn({ allocationId: replacement.allocationId, created: false, sessionId: 'session' });
    await expect(access(replacement.directory)).resolves.toBeUndefined();
    await owner.rollbackFreshSpawn({ allocationId: replacement.allocationId, created: replacement.created === true, sessionId: 'session' });
    await expect(access(replacement.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(original.directory)).resolves.toBeUndefined();
    expect(await owner.listRecords()).toMatchObject([{ allocationId: original.allocationId }]);
  });

  it('compensates a new consent allocation when its pre-admission binding write fails', async () => {
    const { owner } = await fixture();
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error('binding write unavailable'));
    const replacement = owner.prepareForCreation({ sessionCreationTag: 'resume:session:consent-request' });
    await expect(owner.prepareForSpawn({ directory: '/unproven', existingSessionId: 'session',
      approvedNewDirectoryCreation: true, resumeRequestId: 'consent-request' })).rejects.toThrow('binding write unavailable');
    expect(await owner.listRecords()).toEqual([]);
    await expect(access(replacement.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('admits fresh replay creation but cannot silently recreate a bound Session on retry', async () => {
    const { owner } = await fixture();
    const prepared = owner.prepareForCreation({ sessionCreationTag: 'replay-tag' });
    const request = { directory: prepared.directory, sessionCreationTag: 'replay-tag', existingSessionId: 'replay-session',
      existingSessionCreationTag: 'replay-tag' };
    const admitted = await owner.prepareForSpawn({ ...request, freshSessionCreation: true });
    expect(admitted).toMatchObject({ ok: true, directory: prepared.directory, created: true });
    if (!admitted.ok) throw new Error('Fresh replay creation was not admitted');
    // Home already committed this Session. A later pool refusal must retain
    // its workspace, just as it retains the committed Session itself.
    await owner.rollbackFreshSpawn({ allocationId: admitted.allocationId, created: true, sessionId: 'replay-session' });
    await expect(access(admitted.directory)).resolves.toBeUndefined();
    expect(await owner.listRecords()).toMatchObject([{ sessionId: 'replay-session' }]);
    await rm(admitted.directory, { recursive: true });
    expect(await owner.prepareForSpawn(request)).toEqual({ ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' });
    await expect(access(admitted.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('materializes a private allocation only after pure preparation, keyed by the namespaced tag', async () => {
    const { activeServerDir, owner } = await fixture();
    const prepared = owner.prepareForCreation({ sessionCreationTag: 'namespace-a:key' });
    expect(owner.prepareForCreation({ sessionCreationTag: 'namespace-a:key' })).toEqual(prepared);
    expect(owner.prepareForCreation({ sessionCreationTag: 'namespace-b:key' }).directory).not.toBe(prepared.directory);
    await expect(access(join(activeServerDir, 'session-directories'))).rejects.toMatchObject({ code: 'ENOENT' });
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'namespace-a:key' });
    expect(allocation).toEqual({ ...prepared, created: true });
    expect((await stat(allocation.directory)).isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect((await stat(allocation.directory)).mode & 0o777).toBe(0o700);
    expect(await owner.listRecords()).toMatchObject([{ allocationId: allocation.allocationId, sessionId: null }]);
  });

  it('never overwrites a bound allocation and never recreates it on a missing-folder resume without consent', async () => {
    const { owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'session-a' });
    await expect(owner.bind({ allocationId: allocation.allocationId, sessionId: 'session-b' })).rejects.toMatchObject({ code: 'creation_conflict' });
    await expect(owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' })).rejects.toMatchObject({ code: 'creation_conflict' });
    try {
      await owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' });
      throw new Error('Expected ownership conflict');
    } catch (error) {
      expect(readSessionCreationTerminalSpawnErrorDetail(error)).toEqual({
        kind: 'session_creation_correspondence_conflict', code: 'creation_conflict',
      });
    }
    await rm(allocation.directory, { recursive: true });
    const request = { sessionId: 'session-a', sessionCreationTag: 'tag', path: allocation.directory };
    expect(await owner.resolveForSession(request)).toEqual({ ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' });
    await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await owner.resolveForSession({ ...request, approvedNewDirectoryCreation: true })).toMatchObject({ ok: true, directory: allocation.directory });
    if (process.platform !== 'win32') expect((await stat(allocation.directory)).mode & 0o777).toBe(0o700);
  });

  it('adopts only a matching crash-before-bind tag and never adopts another session or a forged path', async () => {
    const { owner } = await fixture();
    const first = await owner.materializeForFreshSpawn({ sessionCreationTag: 'first' });
    expect(await owner.resolveForSession({ sessionId: 'a', sessionCreationTag: 'first', path: first.directory })).toMatchObject({ ok: true });
    const second = await owner.materializeForFreshSpawn({ sessionCreationTag: 'second' });
    await owner.bind({ allocationId: second.allocationId, sessionId: 'b' });
    expect(await owner.resolveForSession({ sessionId: 'a', path: second.directory })).toEqual({ ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' });
    const replacement = await owner.resolveForSession({ sessionId: 'a', path: '/unproven', approvedNewDirectoryCreation: true, resumeRequestId: 'request' });
    expect(replacement.ok).toBe(true);
    if (replacement.ok) expect(replacement.directory).not.toBe(first.directory);
    expect(await owner.resolveForSession({ sessionId: 'a', path: '/unproven' })).toEqual({ ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' });
  });

  it('stops the tracked process before removing every session allocation; repeat delivery is harmless', async () => {
    const { owner } = await fixture();
    const first = await owner.materializeForFreshSpawn({ sessionCreationTag: 'first' });
    await owner.bind({ allocationId: first.allocationId, sessionId: 'a' });
    const second = await owner.allocateForHandoff({ operationId: 'return-to-a', sessionId: 'a' });
    const other = await owner.materializeForFreshSpawn({ sessionCreationTag: 'other' });
    await owner.bind({ allocationId: other.allocationId, sessionId: 'b' });
    await writeFile(join(other.directory, 'keep.txt'), 'keep');
    let stopped = false;
    await owner.removeForSession({ sessionId: 'a', stopSession: async () => {
      await expect(access(first.directory)).resolves.toBeUndefined();
      await expect(access(second.directory)).resolves.toBeUndefined();
      stopped = true;
      return { status: 'stopped' };
    } });
    expect(stopped).toBe(true);
    await expect(access(first.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(second.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(other.directory, 'keep.txt'), 'utf8')).toBe('keep');
    await owner.removeForSession({ sessionId: 'a', stopSession: async () => { throw new Error('already removed'); } });
  });

  it('refuses symlink removal without touching files outside the root', async () => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'a' });
    const outside = join(activeServerDir, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'keep'), 'safe');
    await rm(allocation.directory, { recursive: true });
    await symlink(outside, allocation.directory, process.platform === 'win32' ? 'junction' : 'dir');
    await owner.removeForSession({ sessionId: 'a', stopSession: async () => ({ status: 'stopped' }) });
    expect(await readFile(join(outside, 'keep'), 'utf8')).toBe('safe');
    expect(await owner.listRecords()).toMatchObject([{ pendingRemoval: true }]);
  });

  it('takes the whole folder away before its files go, so a linked folder never repeats a half-done deletion', async () => {
    const { owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'linked-copy' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'a' });
    await writeFile(join(allocation.directory, 'shared-with-the-server'), 'both sides');
    const originalRm = (await vi.importActual<typeof fs>('node:fs/promises')).rm;
    const seen: boolean[] = [];
    vi.mocked(fs.rm).mockImplementation(async (path, options) => {
      if (String(path).startsWith(allocation.directory)) {
        seen.push(await access(allocation.directory).then(() => true, () => false));
      }
      return originalRm(path, options);
    });
    await owner.removeForSession({ sessionId: 'a', stopSession: async () => ({ status: 'stopped' }) });
    expect(seen).toEqual([false]);
    await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await owner.listRecords()).toEqual([]);
  });

  it('retains locked removals without a local retry policy', async () => {
    const { owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'a' });
    await writeFile(join(allocation.directory, 'keep'), 'locked-session-data');
    const originalRm = (await vi.importActual<typeof fs>('node:fs/promises')).rm;
    const removalOptions: Parameters<typeof fs.rm>[1][] = [];
    vi.mocked(fs.rm).mockImplementation(async (path, options) => {
      if (String(path).startsWith(allocation.directory)) {
        removalOptions.push(options);
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      }
      return originalRm(path, options);
    });
    await expect(owner.removeForSession({ sessionId: 'a', stopSession: async () => ({ status: 'stopped' }) })).resolves.toBeUndefined();
    expect(removalOptions).toEqual([{ recursive: true, force: true }]);
    expect(await owner.listRecords()).toMatchObject([{ pendingRemoval: true }]);
    expect(await readFile(join(allocation.directory, 'keep'), 'utf8')).toBe('locked-session-data');
  });

  it('does not settle removal when pending cleanup cannot be recorded', async () => {
    const { activeServerDir, owner } = await fixture();
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'unrecorded-cleanup' });
    await owner.bind({ allocationId: allocation.allocationId, sessionId: 'a' });
    await writeFile(join(allocation.directory, 'keep'), 'retained-session-data');
    const owners = join(activeServerDir, 'session-directories', '.owners');
    const unavailableOwners = `${owners}-unavailable`;
    await expect(owner.removeForSession({ sessionId: 'a', stopSession: async () => {
      // The ownership inventory was readable at admission; storage fails before
      // this removal can persist the work it still owes.
      await rename(owners, unavailableOwners);
      await writeFile(owners, 'temporarily unavailable');
      throw new Error('stop incomplete');
    } })).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(await readFile(join(allocation.directory, 'keep'), 'utf8')).toBe('retained-session-data');
    await rm(owners);
    await rename(unavailableOwners, owners);
    await owner.removeForSession({ sessionId: 'a', stopSession: async () => ({ status: 'not_found' }) });
    expect(await owner.listRecords()).toEqual([]);
  });

  it('aborts only its own uncommitted handoff and proves the current path after returning to a machine', async () => {
    const { owner } = await fixture();
    const original = await owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' });
    await owner.bind({ allocationId: original.allocationId, sessionId: 'a' });
    const returned = await owner.allocateForHandoff({ operationId: 'back', sessionId: 'a' });
    expect(await owner.resolveForSession({ sessionId: 'a', path: returned.directory })).toMatchObject({ ok: true, allocationId: returned.allocationId });
    await owner.commitHandoff({ operationId: 'back', sessionId: 'a' });
    await owner.abortHandoff({ operationId: 'back', sessionId: 'a' });
    await expect(access(returned.directory)).resolves.toBeUndefined();
    const aborted = await owner.allocateForHandoff({ operationId: 'aborted', sessionId: 'a' });
    await owner.abortHandoff({ operationId: 'aborted', sessionId: 'a' });
    await expect(access(aborted.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(original.directory)).resolves.toBeUndefined();
  });

  it('applies and verifies the existing Windows ACL boundary before admitting allocation state', async () => {
    const { activeServerDir } = await fixture();
    const protectedPaths = new Set<string>();
    const owner = createManagedSessionDirectories({ activeServerDir, protection: {
      platform: 'win32',
      windowsAclBoundary: {
        async applyAndVerify({ path }) { protectedPaths.add(path); },
        async verify({ path }) { if (!protectedPaths.has(path) && !path.endsWith('.json')) throw new Error('unprotected'); },
      },
    } });
    const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: 'tag' });
    expect(protectedPaths.has(allocation.directory)).toBe(true);
    const refused = createManagedSessionDirectories({ activeServerDir: join(activeServerDir, 'refused'), protection: {
      platform: 'win32', windowsAclBoundary: {
        async applyAndVerify() { throw new Error('ACL refused'); }, async verify() { throw new Error('ACL refused'); },
      },
    } });
    await expect(refused.materializeForFreshSpawn({ sessionCreationTag: 'tag' })).rejects.toThrow('ACL refused');
  });
});
