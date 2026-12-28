import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceManifest } from '@happier-dev/protocol';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { WORKTREE_RELATIVE_PARENT_DIR } from '@happier-dev/protocol/scm/worktreeName';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createScmBackendRegistry } from '@/scm/registry';
import { materializeWorkspaceExportArtifactsWithScmWorkspace } from '@/scm/workspace/workspaceExportMaterialization';
import { readWorkspaceSyncRootObjectIdentity } from './workspaceSyncRootIdentity';
import { writeTransferPayloadSourceToFile } from '@/machines/transfer/transferPayloadFileSink';
import { resolveTransferPayloadManifestHash } from '@/machines/transfer/transferPayloadSource';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import {
  assertWorkspaceSyncResolutionExportSucceeded,
  createWorkspaceSyncSeedExport,
  materializeLocalWorkspaceSyncSeed,
  materializeWorkspaceSyncSeedExport,
  resolveWorkspaceSyncSeedTransfer,
} from './workspaceSyncSeedTransfer';
import { recoverDaemonWorkspaceSyncSeedStaging } from './workspaceSyncSeedStaging';

describe('workspace sync seed transfer', () => {
  it('reclaims interrupted receiver files on daemon startup without touching other storage', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'seed-daemon-restart-'));
    const targetPath = join(activeServerDir, 'project');
    const otherFile = join(activeServerDir, 'unrelated.part');
    const refused = new Error('transfer interrupted');
    let stagingDirectory = '';
    try {
      await writeFile(otherFile, 'keep');
      const daemonScope = { daemonLifecycleDir: activeServerDir };
      await expect(materializeWorkspaceSyncSeedExport({
        ...daemonScope,
        operationId: 'move-before-restart',
        targetPath,
        requestPayload: async request => {
          stagingDirectory = dirname(request.destinationPath);
          throw refused;
        },
        materializeWorkspaceExportArtifacts: materializeWorkspaceExportArtifactsWithScmWorkspace,
      })).rejects.toBe(refused);
      expect(dirname(stagingDirectory)).toBe(join(activeServerDir, 'workspace-sync-seed-staging'));

      // Re-create what a process exit leaves before the receiver's finally block can run.
      await mkdir(stagingDirectory);
      const partial = join(stagingDirectory, 'file.part');
      await writeFile(partial, 'unfinished');
      await recoverDaemonWorkspaceSyncSeedStaging(activeServerDir);
      await expect(readFile(partial)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(otherFile, 'utf8')).resolves.toBe('keep');
    } finally {
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each([
    { answer: { success: false, error: 'The file changed', code: 'conflict_changed' }, code: 'conflict_changed' },
    // It did answer, so its own "peer unavailable" must not read as this computer being offline.
    { answer: { success: false, error: 'The link has ended', code: 'peer_unavailable' }, code: undefined },
    { answer: { success: false, error: 'Export failed' }, code: undefined },
  ])('passes on why the computer with the chosen version refused it ($answer.code)', ({ answer, code }) => {
    let refusal: unknown;
    try { assertWorkspaceSyncResolutionExportSucceeded(answer); } catch (error) { refusal = error; }
    expect(refusal).toMatchObject({ message: expect.stringContaining(answer.error) });
    expect((refusal as { code?: unknown }).code).toBe(code);
  });

  it('keeps the real Git ownership refusal in an isolated member home instead of exporting raw normal-repository admin', async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'seed-member-ownership-' });
    const memberHome = await mkdtemp(join(tmpdir(), 'seed-member-home-'));
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
    })]);
    const request = { operationId: 'member-seed', activeServerDir: memberHome, sourcePath: repository.rootPath,
      workspaceTransfer: resolveWorkspaceSyncSeedTransfer({ selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [] }), registry };
    try {
      // Git's own test switch exercises its actual ownership refusal without requiring root/chown.
      // It is the same system-boundary discriminator used by repository.test.ts.
      await runAddedHostedSession({ environment: { ...process.env, HOME: memberHome, USERPROFILE: memberHome,
        GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }, workingDirectory: repository.rootPath, end() {} }, async () => {
        await expect(createWorkspaceSyncSeedExport(request)).rejects.toMatchObject({
          errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE, message: 'git_dubious_ownership',
        });
      });
      await runAddedHostedSession({ environment: { ...process.env, HOME: memberHome, USERPROFILE: memberHome },
        workingDirectory: repository.rootPath, end() {} }, async () => {
        const exported = await createWorkspaceSyncSeedExport(request);
        const envelope = JSON.parse(exported.payloadSource.payload.toString('utf8'));
        expect(envelope.workspaceExportArtifacts.workspaceIntegrationMetadata.headRevision).toBe(repository.headCommit);
        expect(envelope.workspaceExportArtifacts.manifest.entries.some((entry: { relativePath: string }) => entry.relativePath === '.git' || entry.relativePath.startsWith('.git/'))).toBe(false);
        await exported.payloadSource.dispose?.();
      });
    } finally { await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(memberHome, { recursive: true, force: true })]); }
  });

  it('refuses a real worktree whose common repository moved before publishing a seed', async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'seed-unavailable-worktree-' });
    const root = await mkdtemp(join(tmpdir(), 'seed-unavailable-target-'));
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
    })]);
    try {
      const sourcePath = join(root, 'linked');
      runScmExecutable(repository.rootPath, 'git', ['worktree', 'add', '-b', 'linked', sourcePath]);
      await rename(repository.rootPath, join(root, 'moved-common-repository'));
      await expect(createWorkspaceSyncSeedExport({ operationId: 'unavailable-seed', activeServerDir: root,
        sourcePath, workspaceTransfer: resolveWorkspaceSyncSeedTransfer({ selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [] }), registry }))
        .rejects.toMatchObject({ errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE });
    } finally { await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(root, { recursive: true, force: true })]); }
  });

  it('restores a Git checkout when the handoff manifest finishes before the blobs open', async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'handoff-seed-' });
    const root = await mkdtemp(join(tmpdir(), 'handoff-seed-target-'));
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
    })]);
    const operationId = 'handoff-seed';
    const manifestWritten = Promise.withResolvers<void>();
    try {
      await writeFile(join(repository.rootPath, 'tracked.txt'), 'local changes');
      const seed = await createWorkspaceSyncSeedExport({ operationId, activeServerDir: root, sourcePath: repository.rootPath,
        workspaceTransfer: resolveWorkspaceSyncSeedTransfer({ selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [] }),
        registry });
      let releaseStarted: Promise<void> | undefined;
      const { files } = await createSessionHandoffSourceExportStore({ activeServerDir: root }).writeWorkspaceSeedFiles({
        handoffId: operationId, transferId: operationId, seed: {
          ...seed,
          payloadSource: {
            ...seed.payloadSource,
            get manifestHash() {
              manifestWritten.resolve();
              return seed.payloadSource.manifestHash;
            },
            dispose: async () => { await (releaseStarted = Promise.resolve(seed.payloadSource.dispose?.())); },
          },
          onDemandScope: { ...seed.onDemandScope, resolvePayloadSourceOnOpen: async input => {
            await manifestWritten.promise;
            // Let the manifest writer finish. If it released the staging early, wait for the real deletion.
            await setImmediate();
            await releaseStarted;
            return await seed.onDemandScope.resolvePayloadSourceOnOpen(input);
          } },
        },
      });
      const targetPath = join(root, 'target');
      const custody = await materializeWorkspaceSyncSeedExport({ operationId, targetPath,
        requestPayload: async request => {
          const file = files[request.transferId];
          await writeFile(request.destinationPath, await readFile(file.filePath));
        },
        materializeWorkspaceExportArtifacts: input => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...input, registry }),
      });
      await custody.commit();
      expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(repository.headCommit);
      expect(await readFile(join(targetPath, 'tracked.txt'), 'utf8')).toBe('local changes');
    } finally { await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(root, { recursive: true, force: true })]); }
  });

  it.each(['normal', 'worktree', 'separate', 'submodule'] as const)('exports and imports a real %s checkout through the finite remote seed', async kind => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'seed-worktree-' });
    const root = await mkdtemp(join(tmpdir(), 'seed-worktree-target-'));
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    let sourcePath = repository.rootPath;
    try {
      if (kind === 'worktree') {
        sourcePath = join(root, 'linked');
        runScmExecutable(repository.rootPath, 'git', ['worktree', 'add', '-b', 'linked', sourcePath]);
      } else if (kind === 'separate') {
        runScmExecutable(sourcePath, 'git', ['init', '--separate-git-dir', join(root, 'admin')]);
      } else if (kind === 'submodule') {
        runScmExecutable(sourcePath, 'git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', sourcePath, 'child']);
        sourcePath = join(sourcePath, 'child');
      }
      await writeFile(join(sourcePath, 'tracked.txt'), 'local changes');
      const exported = await createWorkspaceSyncSeedExport({ operationId: 'worktree-seed', activeServerDir: root,
        sourcePath, workspaceTransfer: resolveWorkspaceSyncSeedTransfer({ selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [] }), registry });
      const targetPath = join(root, 'target');
      const custody = await materializeWorkspaceSyncSeedExport({ operationId: 'worktree-seed', targetPath,
        requestPayload: async request => {
          const payload = request.transferId === 'worktree-seed' ? exported.payloadSource
            : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: {} });
          try { await writeTransferPayloadSourceToFile({ source: payload, destinationPath: request.destinationPath }); }
          finally { if (payload !== exported.payloadSource) await payload.dispose?.(); }
        }, materializeWorkspaceExportArtifacts: input => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...input, registry }),
      });
      await exported.payloadSource.dispose?.();
      await custody.commit();
      expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(repository.headCommit);
      expect(await readFile(join(targetPath, 'tracked.txt'), 'utf8')).toBe('local changes');
      expect((await readFile(join(targetPath, '.git', 'HEAD'), 'utf8')).length).toBeGreaterThan(0);
    } finally { await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(root, { recursive: true, force: true })]); }
  });

  it.each(['local', 'remote'] as const)('keeps what a %s copy does not bring when it replaces a folder with files', async transport => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'seed-kept-files-' });
    const root = await mkdtemp(join(tmpdir(), 'seed-kept-files-target-'));
    const targetPath = join(root, 'target');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    const operationId = `seed-kept-files-${transport}`;
    const workspaceTransfer = resolveWorkspaceSyncSeedTransfer({ selection: 'git_worktree', extraIncludePatterns: [], extraIgnorePatterns: [] });
    try {
      runScmExecutable(root, 'git', ['clone', repository.rootPath, targetPath]);
      await writeFile(join(repository.rootPath, '.gitignore'), '.env\nnode_modules\n');
      await writeFile(join(repository.rootPath, 'newer.txt'), 'newer');
      runScmExecutable(repository.rootPath, 'git', ['add', 'newer.txt']);
      runScmExecutable(repository.rootPath, 'git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-m', 'newer']);
      const copiedHead = runScmExecutable(repository.rootPath, 'git', ['rev-parse', 'HEAD']);
      await writeFile(join(repository.rootPath, 'both.txt'), 'from the source');
      await mkdir(join(targetPath, 'node_modules', 'dep'), { recursive: true });
      await mkdir(join(targetPath, 'notes'));
      await writeFile(join(targetPath, 'committed-here.txt'), 'commit');
      runScmExecutable(targetPath, 'git', ['add', 'committed-here.txt']);
      runScmExecutable(targetPath, 'git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-m', 'only here']);
      const onlyHere = runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD']);
      await writeFile(join(targetPath, '.env'), 'SECRET=1');
      await writeFile(join(targetPath, 'node_modules', 'dep', 'index.js'), 'dep');
      await writeFile(join(targetPath, 'notes', 'mine.txt'), 'mine');
      await writeFile(join(targetPath, 'both.txt'), 'from the target');
      const targetFence = { state: 'nonempty' as const, identity: await readWorkspaceSyncRootObjectIdentity(targetPath), keepsUncopiedFiles: true as const };
      const copy = async () => {
        if (transport === 'local') {
          return await materializeLocalWorkspaceSyncSeed({ operationId, activeServerDir: root,
            sourcePath: repository.rootPath, targetPath, workspaceTransfer, registry, targetFence });
        }
        const exported = await createWorkspaceSyncSeedExport({ operationId, activeServerDir: root,
          sourcePath: repository.rootPath, workspaceTransfer, registry });
        const custody = await materializeWorkspaceSyncSeedExport({ operationId, targetPath, targetFence,
          requestPayload: async request => {
            const payload = request.transferId === operationId ? exported.payloadSource
              : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: {} });
            try { await writeTransferPayloadSourceToFile({ source: payload, destinationPath: request.destinationPath }); }
            finally { if (payload !== exported.payloadSource) await payload.dispose?.(); }
          }, materializeWorkspaceExportArtifacts: input => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...input, registry }),
        });
        await exported.payloadSource.dispose?.();
        return custody;
      };
      const read = (path: string) => readFile(join(targetPath, path), 'utf8').catch(() => 'GONE');
      const statusBefore = runScmExecutable(targetPath, 'git', ['status', '--porcelain']);

      await (await copy()).abort();
      expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(onlyHere);
      expect(runScmExecutable(targetPath, 'git', ['status', '--porcelain'])).toBe(statusBefore);

      await (await copy()).commit();
      expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(copiedHead);
      expect({ env: await read('.env'), dependency: await read('node_modules/dep/index.js'), notes: await read('notes/mine.txt'),
        both: await read('both.txt'), inHistory: await read('committed-here.txt') })
        .toEqual({ env: 'SECRET=1', dependency: 'dep', notes: 'mine', both: 'from the source', inHistory: 'GONE' });
      expect(runScmExecutable(targetPath, 'git', ['branch', '--contains', onlyHere])).toContain(`-before-copy-${onlyHere.slice(0, 7)}`);
      expect((await readdir(root)).filter(name => name.startsWith('.happier-sync-backup'))).toEqual([]);
    } finally {
      await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(root, { recursive: true, force: true })]);
    }
  });

  it.each([
    ['all_files', 'local'], ['all_files', 'remote'],
    ['git_worktree', 'local'], ['git_worktree', 'remote'],
  ] as const)('materializes %s policy through %s seed with ignored selections and explicit exclusions', async (selection, transport) => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'seed-content-policy-' });
    const root = await mkdtemp(join(tmpdir(), 'seed-content-policy-target-'));
    const targetPath = join(root, 'target');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    const operationId = `seed-policy-${selection}-${transport}`;
    const workspaceTransfer = resolveWorkspaceSyncSeedTransfer({ selection,
      extraIncludePatterns: ['include.env'], extraIgnorePatterns: ['excluded.txt'] });
    try {
      await writeFile(join(repository.rootPath, '.gitignore'), 'ignored.txt\ninclude.env\nsecret.env\n');
      for (const path of ['ignored.txt', 'include.env', 'secret.env', 'excluded.txt', 'user.txt']) {
        await writeFile(join(repository.rootPath, path), `content:${path}`);
      }
      if (transport === 'local') {
        const custody = await materializeLocalWorkspaceSyncSeed({ operationId, activeServerDir: root,
          sourcePath: repository.rootPath, targetPath, workspaceTransfer, registry });
        await custody.commit();
      } else {
        const exported = await createWorkspaceSyncSeedExport({ operationId, activeServerDir: root,
          sourcePath: repository.rootPath, workspaceTransfer, registry });
        const custody = await materializeWorkspaceSyncSeedExport({ operationId, targetPath,
          requestPayload: async request => {
            const payload = request.transferId === operationId ? exported.payloadSource
              : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: {} });
            try { await writeTransferPayloadSourceToFile({ source: payload, destinationPath: request.destinationPath }); }
            finally { if (payload !== exported.payloadSource) await payload.dispose?.(); }
          }, materializeWorkspaceExportArtifacts: input => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...input, registry }),
        });
        await exported.payloadSource.dispose?.();
        await custody.commit();
      }
      for (const path of ['user.txt', 'include.env']) {
        expect(await readFile(join(targetPath, path), 'utf8')).toBe(`content:${path}`);
      }
      for (const path of ['ignored.txt', 'secret.env']) {
        if (selection === 'all_files') expect(await readFile(join(targetPath, path), 'utf8')).toBe(`content:${path}`);
        else await expect(readFile(join(targetPath, path))).rejects.toMatchObject({ code: 'ENOENT' });
      }
      await expect(readFile(join(targetPath, 'excluded.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(root, { recursive: true, force: true })]);
    }
  });

  it('keeps an intentionally empty nested Git selection empty instead of exporting ignored content', async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'nested-empty-selection-' });
    const sourcePath = join(repository.rootPath, 'private'); await mkdir(sourcePath);
    await writeFile(join(repository.rootPath, '.gitignore'), 'private/\n');
    await writeFile(join(sourcePath, 'secret.env'), 'must not be exported\n');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    try {
      const exported = await createWorkspaceSyncSeedExport({ operationId: 'nested-empty-selection',
        activeServerDir: repository.rootPath, sourcePath, registry,
        workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [], contentOnly: true } });
      if (exported.payloadSource.kind !== 'buffer') throw new Error('Seed envelope is a finite manifest');
      const envelope = JSON.parse(exported.payloadSource.payload.toString('utf8'));
      expect(envelope.workspaceExportArtifacts.manifest.entries).toEqual([]);
      expect(envelope.workspaceExportArtifacts.excludedPaths).toEqual(['secret.env']);
      expect(envelope.blobTransferIds).toEqual({});
    } finally { await rm(repository.rootPath, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32')('copies distinct literal filenames through the finite workspace seed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'literal-seed-paths-'));
    const sourcePath = join(root, 'source');
    const targetPath = join(root, 'target');
    const operationId = 'literal-paths';
    const registry = createScmBackendRegistry([]);
    const files = {
      'notes': 'plain',
      'notes ': 'trailing space',
      'folder /nested': 'trailing space directory',
      ' leading/nested': 'leading space directory',
      'nbsp\u00a0': 'trailing non-breaking space',
      ' ': 'space-only filename',
    };
    try {
      for (const [path, content] of Object.entries(files)) {
        const file = join(sourcePath, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, content);
      }
      await symlink('notes ', join(sourcePath, 'link'));
      await symlink(' ', join(sourcePath, 'space-link'));
      const exported = await createWorkspaceSyncSeedExport({
        operationId, sourcePath, activeServerDir: root, registry,
        workspaceTransfer: resolveWorkspaceSyncSeedTransfer({ selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [] }),
      });
      try {
        const received = await materializeWorkspaceSyncSeedExport({
          operationId, targetPath,
          requestPayload: async request => {
            const payload = request.transferId === operationId ? exported.payloadSource
              : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: {} });
            try { await writeTransferPayloadSourceToFile({ source: payload, destinationPath: request.destinationPath }); }
            finally { if (payload !== exported.payloadSource) await payload.dispose?.(); }
          },
          materializeWorkspaceExportArtifacts: input => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...input, registry }),
        });
        await received.commit();
        expect((await readdir(targetPath)).sort()).toEqual([' ', ' leading', 'folder ', 'link', 'notes', 'notes ', 'nbsp\u00a0', 'space-link'].sort());
        expect(await readFile(join(targetPath, 'link'), 'utf8')).toBe(files['notes ']);
        expect(await readFile(join(targetPath, 'space-link'), 'utf8')).toBe(files[' ']);
        for (const [path, content] of Object.entries(files)) {
          expect(await readFile(join(targetPath, path), 'utf8')).toBe(content);
        }
        expect(received.excludedPaths ?? []).toEqual([]);
      } finally {
        await exported.payloadSource.dispose?.();
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('retains the original manifest when a received finite seed materializes for later three-way return', async () => {
    const root = await mkdtemp(join(tmpdir(), 'received-seed-baseline-'));
    const sourcePath = join(root, 'source'); await mkdir(sourcePath);
    await writeFile(join(sourcePath, 'base.bin'), Buffer.from([0, 255, 3]));
    const registry = createScmBackendRegistry([]);
    try {
      const exported = await createWorkspaceSyncSeedExport({ operationId: 'received-baseline', sourcePath, activeServerDir: root,
        workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] }, registry });
      const received = await materializeWorkspaceSyncSeedExport({ operationId: 'received-baseline', targetPath: join(root, 'target'),
        requestPayload: async request => {
          const payload = request.transferId === 'received-baseline' ? exported.payloadSource
            : await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: {} });
          try { await writeTransferPayloadSourceToFile({ source: payload, destinationPath: request.destinationPath }); }
          finally { await payload.dispose?.(); }
        },
        materializeWorkspaceExportArtifacts: input => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...input, registry }),
      });
      expect(received.manifest).toMatchObject({ entries: [expect.objectContaining({ relativePath: 'base.bin', sizeBytes: 3 })] });
      await received.commit();
      expect(await readFile(join(root, 'target', 'base.bin'))).toEqual(Buffer.from([0, 255, 3]));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('refuses a selected nested Git repository visibly instead of silently omitting its files', async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'nested-git-return-' });
    const nested = join(repository.rootPath, 'nested-repository'); await mkdir(nested);
    runScmExecutable(nested, 'git', ['init', '-q']);
    await writeFile(join(nested, 'work.txt'), 'nested work stays available\n');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    try {
      await expect(createWorkspaceSyncSeedExport({ operationId: 'nested-git-return', activeServerDir: repository.rootPath,
        sourcePath: repository.rootPath, registry,
        workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [], contentOnly: true } }))
        .rejects.toMatchObject({ code: 'workspace_file_unsupported', path: 'nested-repository' });
      expect(await readFile(join(nested, 'work.txt'), 'utf8')).toBe('nested work stays available\n');
    } finally { await rm(repository.rootPath, { recursive: true, force: true }); }
  });

  describe('full Git exports of nested repositories', () => {
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);

    async function withNestedRepository(run: (root: string, nested: string, state: string) => Promise<void>) {
      const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'full-nested-parent-' });
      const state = await mkdtemp(join(tmpdir(), 'full-nested-export-'));
      try {
        const nested = join(repository.rootPath, 'inner');
        runScmExecutable(repository.rootPath, 'git', ['clone', '.', nested]);
        await writeFile(join(nested, 'tracked.txt'), 'local changes');
        await writeFile(join(nested, 'new.txt'), 'new file');
        await run(repository.rootPath, nested, state);
      } finally {
        await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(state, { recursive: true, force: true })]);
      }
    }

    const workspaceTransfer = resolveWorkspaceSyncSeedTransfer({
      selection: 'all_files', extraIncludePatterns: [], extraIgnorePatterns: [],
    });


    async function withGitlinks(run: (fixture: Readonly<{
        root: string;
        child: string;
        manual: string;
        path: string;
        git: (cwd: string, ...args: string[]) => string;
        copy: (contentOnly?: boolean, extraIgnorePatterns?: string[], sourcePath?: string) => Promise<unknown>;
        activeServerDir: string;
    }>) => Promise<void>) {
        const activeServerDir = await mkdtemp(join(tmpdir(), 'gitlink-export-'));
        const root = join(activeServerDir, 'parent');
        const remote = join(activeServerDir, 'remote');
        const path = 'folder/sub module';
        const child = join(root, path);
        const manual = join(root, 'manual');
        const git = (cwd: string, ...args: string[]) => runScmExecutable(cwd, 'git', ['-c', 'user.name=Happier Test', '-c', 'user.email=test@example.com', '-c', 'protocol.file.allow=always', ...args]);
        try {
            for (const repo of [root, remote]) {
                await mkdir(repo);
                git(repo, 'init', '-q');
                await writeFile(join(repo, '.gitignore'), '*.ignored\n');
                await writeFile(join(repo, 'tracked.txt'), 'base\n');
                git(repo, 'add', '.');
                git(repo, 'commit', '-qm', 'initial');
            }
            git(root, 'submodule', 'add', '--name', 'child', '--', remote, path);
            git(child, 'submodule', 'add', '--name', 'nested', '--', remote, 'nested');
            git(child, 'commit', '-qm', 'add nested submodule');
            git(root, 'clone', '--', remote, manual);
            // Add an ordinary index gitlink without recording it in .gitmodules.
            git(root, 'update-index', '--add', '--cacheinfo', '160000', git(manual, 'rev-parse', 'HEAD'), 'manual');
            git(root, 'add', '.gitmodules', '--', path);
            git(root, 'commit', '-qm', 'record gitlinks');
            for (const repo of [root, child, join(child, 'nested'), manual]) {
                git(repo, 'config', 'diff.ignoreSubmodules', 'all');
                git(repo, 'config', 'status.showUntrackedFiles', 'no');
            }
            git(root, 'config', 'submodule.child.ignore', 'all');
            const copy = async (contentOnly = false, extraIgnorePatterns: string[] = [], sourcePath = root) => {
                const exported = await createWorkspaceSyncSeedExport({
                    operationId: 'gitlinks', sourcePath, activeServerDir, registry,
                    workspaceTransfer: { ...workspaceTransfer, ...(contentOnly ? { contentOnly: true } : {}), extraIgnorePatterns },
                });
                await exported.payloadSource.dispose?.();
                return exported.payloadSource.kind;
            };
            await run({ root, child, manual, path, git, copy, activeServerDir });
        } finally {
            await rm(activeServerDir, { recursive: true, force: true });
        }
    }

    it('keeps clean, ignored-only and uninitialized Git submodules eligible for copy', async () => {
        await withGitlinks(async ({ root, child, path, git, copy, activeServerDir }) => {
            await expect(copy()).resolves.toBeDefined();
            await expect(copy(true)).resolves.toBeDefined();
            await writeFile(join(child, 'local.ignored'), 'ignored');
            const targetPath = join(activeServerDir, 'target');
            const copied = await materializeLocalWorkspaceSyncSeed({
                operationId: 'clean-gitlinks', sourcePath: root, targetPath, activeServerDir, workspaceTransfer, registry,
            });
            await copied.commit();
            expect(git(targetPath, 'ls-tree', 'HEAD', '--', path)).toBe(git(root, 'ls-tree', 'HEAD', '--', path));
            git(root, 'submodule', 'deinit', '-f', '--', path);
            await expect(copy()).resolves.toBeDefined();
        });
    });

    it.each(['modified', 'staged', 'untracked', 'different commit', 'dirty nested', 'manual gitlink'] as const)(
        'refuses a selected Git submodule with %s work before publishing an export',
        async (change) => {
            await withGitlinks(async ({ root, child, manual, path, git, copy, activeServerDir }) => {
                if (change === 'modified' || change === 'staged' || change === 'different commit') {
                    await writeFile(join(child, 'tracked.txt'), 'local changes');
                    if (change !== 'modified') git(child, 'add', 'tracked.txt');
                    if (change === 'different commit') git(child, 'commit', '-qm', 'new local commit');
                } else {
                    const modifiedRepo = change === 'dirty nested' ? join(child, 'nested')
                        : change === 'manual gitlink' ? manual : child;
                    await writeFile(join(modifiedRepo, 'new.txt'), 'new file');
                }
                const refusedPath = change === 'manual gitlink' ? 'manual' : path;
                await expect(copy()).rejects.toMatchObject({
                    code: 'workspace_file_unsupported',
                    path: refusedPath,
                    message: expect.stringContaining(refusedPath),
                });
                if (change === 'dirty nested') {
                    await expect(copy(true, [], join(root, 'folder'))).rejects.toMatchObject({
                        code: 'workspace_file_unsupported', path: 'sub module',
                    });
                    await expect(copy(true, ['folder/sub module/'])).resolves.toBeDefined();
                    await expect(copy(false, ['folder/sub module/'])).resolves.toBeDefined();
                    await expect(copy(true, [], join(child, 'nested'))).resolves.toBeDefined();
                }
                expect((await readdir(activeServerDir)).some(name => name.startsWith('git-workspace-bundle-'))).toBe(false);
            });
        },
    );

    it('copies a checkout with worktrees of its own repository and refuses a separate clone', async () => {
      const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'full-own-worktrees-' });
      const activeServerDir = await mkdtemp(join(tmpdir(), 'full-own-worktrees-export-'));
      try {
        const root = repository.rootPath;
        const first = join(root, WORKTREE_RELATIVE_PARENT_DIR, 'first');
        const second = join(root, '.claude/worktrees/second');
        const nested = join(first, WORKTREE_RELATIVE_PARENT_DIR, 'nested');
        for (const [branch, path] of [['first', first], ['second', second], ['nested', nested]] as const) {
          runScmExecutable(root, 'git', ['worktree', 'add', '-b', branch, path]);
          await writeFile(join(path, `${branch}-only.txt`), branch);
        }
        await writeFile(join(first, 'tracked.txt'), 'linked checkout changes');
        for (const [operationId, sourcePath] of [['main', root], ['linked', first]] as const) {
          const targetPath = join(activeServerDir, operationId);
          const copied = await materializeLocalWorkspaceSyncSeed({
            operationId, sourcePath, targetPath, activeServerDir, workspaceTransfer, registry,
          });
          await copied.commit();
          expect(await readFile(join(targetPath, 'tracked.txt'), 'utf8')).toBe(operationId === 'linked' ? 'linked checkout changes' : await readFile(join(root, 'tracked.txt'), 'utf8'));
          expect(await readFile(join(targetPath, 'first-only.txt'), 'utf8').catch(() => null)).toBe(operationId === 'linked' ? 'first' : null);
          expect(await readdir(targetPath)).not.toContain('.dev');
          expect(await readdir(targetPath)).not.toContain('.claude');
        }
        runScmExecutable(root, 'git', ['clone', '.', join(root, 'separate')]);
        await expect(createWorkspaceSyncSeedExport({ operationId: 'separate', sourcePath: root, activeServerDir, workspaceTransfer, registry }))
          .rejects.toMatchObject({ code: 'workspace_file_unsupported', path: 'separate', message: expect.stringContaining('separate') });
      } finally {
        await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(activeServerDir, { recursive: true, force: true })]);
      }
    });

    it('refuses a worktree of a different repository inside the selected checkout', async () => {
      const parent = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'full-foreign-parent-' });
      const foreign = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'full-foreign-owner-' });
      const activeServerDir = await mkdtemp(join(tmpdir(), 'full-foreign-worktree-export-'));
      try {
        const path = `${WORKTREE_RELATIVE_PARENT_DIR}/foreign`;
        runScmExecutable(foreign.rootPath, 'git', ['worktree', 'add', '-b', 'foreign', join(parent.rootPath, path)]);
        await expect(createWorkspaceSyncSeedExport({ operationId: 'foreign', sourcePath: parent.rootPath, activeServerDir, workspaceTransfer, registry }))
          .rejects.toMatchObject({ code: 'workspace_file_unsupported', path, message: expect.stringContaining(path) });
      } finally {
        await Promise.all([parent.rootPath, foreign.rootPath, activeServerDir].map(path => rm(path, { recursive: true, force: true })));
      }
    });

    it.skipIf(process.platform === 'win32')('refuses a literal backslash filename before it can collide with a Git directory path', async () => {
      const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'full-git-backslash-' });
      const activeServerDir = await mkdtemp(join(tmpdir(), 'full-git-backslash-export-'));
      try {
        const sourcePath = repository.rootPath;
        const filename = String.raw`a\b`;
        await mkdir(join(sourcePath, 'a'));
        await writeFile(join(sourcePath, 'a', 'b'), 'directory entry');
        await writeFile(join(sourcePath, filename), 'literal backslash entry');
        const paths = runScmExecutable(sourcePath, 'git', ['ls-files', '-z', '--others', '--exclude-standard']).split('\0');
        expect(paths).toEqual(expect.arrayContaining([filename, 'a/b']));
        const result = await createWorkspaceSyncSeedExport({
          operationId: 'backslash', sourcePath, activeServerDir, workspaceTransfer, registry,
        }).then(async exported => {
          await exported.payloadSource.dispose?.();
          return 'exported';
        }, (error: unknown) => error);
        expect(result).toMatchObject({ code: 'workspace_file_unsupported', path: filename, message: expect.stringContaining(filename) });
        expect(await readdir(activeServerDir)).toEqual([]);

        // Ignoring the literal name must leave the distinct directory entry selected.
        await writeFile(join(sourcePath, '.gitignore'), String.raw`a\\b` + '\n');
        const targetPath = join(activeServerDir, 'ignored-backslash');
        const copied = await materializeLocalWorkspaceSyncSeed({
          operationId: 'ignored-backslash', sourcePath, targetPath, activeServerDir, registry,
          workspaceTransfer: resolveWorkspaceSyncSeedTransfer({ selection: 'git_worktree', extraIncludePatterns: [], extraIgnorePatterns: [] }),
        });
        await copied.commit();
        expect(await readFile(join(targetPath, 'a', 'b'), 'utf8')).toBe('directory entry');
        expect(await readdir(targetPath)).not.toContain(filename);
        expect(copied.excludedPaths ?? []).not.toContain('a/b');
      } finally {
        await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(activeServerDir, { recursive: true, force: true })]);
      }
    });

    it('refuses a full parent export that would omit a nested repository and releases the Git bundle', async () => {
      await withNestedRepository(async (sourcePath, nested, activeServerDir) => {
        expect(runScmExecutable(sourcePath, 'git', ['ls-files', '--others', '--exclude-standard', '--', 'inner'])).toBe('inner/');
        const result = await createWorkspaceSyncSeedExport({
          operationId: 'full-parent', sourcePath, activeServerDir, workspaceTransfer, registry,
        }).then(async exported => {
          try {
            if (exported.payloadSource.kind !== 'buffer') throw new Error('Expected a seed manifest');
            return JSON.parse(exported.payloadSource.payload.toString('utf8')).workspaceExportArtifacts.manifest;
          } finally {
            await exported.payloadSource.dispose?.();
          }
        }, (error: unknown) => error);
        expect(result).toMatchObject({ code: 'workspace_file_unsupported', path: 'inner', message: expect.stringContaining('inner') });
        expect(normalizeActionExecutorThrownError(result, 'session.target.prepare')).toMatchObject({
          errorCode: 'workspace_file_unsupported', error: expect.stringContaining('inner'),
        });
        expect(await readdir(activeServerDir)).toEqual([]);
        expect(await readFile(join(nested, 'new.txt'), 'utf8')).toBe('new file');
      });
    });

    it('copies changed and new files when the nested repository itself is selected for full export', async () => {
      await withNestedRepository(async (_root, sourcePath, activeServerDir) => {
        const targetPath = join(activeServerDir, 'copy');
        const copied = await materializeLocalWorkspaceSyncSeed({
          operationId: 'full-nested', sourcePath, targetPath, activeServerDir, workspaceTransfer, registry,
        });
        await copied.commit();
        expect(await readFile(join(targetPath, 'tracked.txt'), 'utf8')).toBe('local changes');
        expect(await readFile(join(targetPath, 'new.txt'), 'utf8')).toBe('new file');
        expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(
          runScmExecutable(sourcePath, 'git', ['rev-parse', 'HEAD']),
        );
      });
    });
  });

  it('refuses plain-folder export without nested repository ignore semantics instead of leaking ignored files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'content-return-nested-'));
    const nested = join(root, 'nested'); await mkdir(nested);
    runScmExecutable(nested, 'git', ['init', '-q']);
    await writeFile(join(nested, 'file.txt'), 'nested user file\n');
    await writeFile(join(nested, '.git', 'hooks', 'planted'), 'nested control bytes\n');
    await writeFile(join(nested, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(nested, 'ignored.txt'), 'nested ignored bytes\n');
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    try {
      await expect(createWorkspaceSyncSeedExport({ operationId: 'nested-return', activeServerDir: root,
        sourcePath: root, registry,
        workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [], contentOnly: true } }))
        .rejects.toMatchObject({ code: 'workspace_file_unsupported', path: 'nested' });
      expect(await readFile(join(nested, 'ignored.txt'), 'utf8')).toBe('nested ignored bytes\n');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('exports committed and dirty content for return without Git control files, history, or ignored files', async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'content-return-' });
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!, registration,
    })]);
    try {
      await writeFile(join(repository.rootPath, 'tracked.txt'), 'agent committed content\n');
      runScmExecutable(repository.rootPath, 'git', ['commit', '-am', 'Agent content']);
      await writeFile(join(repository.rootPath, 'dirty.txt'), 'uncommitted content\n');
      await writeFile(join(repository.rootPath, '.gitignore'), 'ignored.txt\nmissing.env\n');
      await writeFile(join(repository.rootPath, 'ignored.txt'), 'stay in sandbox\n');
      await writeFile(join(repository.rootPath, '.git', 'hooks', 'planted'), 'stay in sandbox\n');
      const exported = await createWorkspaceSyncSeedExport({ operationId: 'content-return', activeServerDir: repository.rootPath,
        sourcePath: repository.rootPath, registry,
        workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [], contentOnly: true,
          exclusionCandidates: ['missing.env', 'tracked.txt'] } });
      expect(exported.payloadSource.kind).toBe('buffer');
      if (exported.payloadSource.kind !== 'buffer') throw new Error('Seed envelope is a finite manifest');
      const envelope = JSON.parse(exported.payloadSource.payload.toString('utf8')) as {
        workspaceExportArtifacts: { manifest: { entries: { relativePath: string }[] }; workspaceIntegrationMetadata?: unknown; excludedPaths?: readonly string[] };
        blobTransferIds: Record<string, string>;
      };
      const paths = envelope.workspaceExportArtifacts.manifest.entries.map(entry => entry.relativePath);
      expect(paths).toEqual(expect.arrayContaining(['tracked.txt', 'dirty.txt']));
      expect(paths.some(path => path.split('/').includes('.git') || path.startsWith('.happier-scm/') || path === 'ignored.txt')).toBe(false);
      expect(envelope.workspaceExportArtifacts.workspaceIntegrationMetadata).toBeUndefined();
      expect(envelope.workspaceExportArtifacts.excludedPaths).toEqual(['ignored.txt', 'missing.env']);
      for (const transferId of Object.values(envelope.blobTransferIds)) {
        const payload = await exported.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: {} });
        await payload.dispose?.();
      }
    } finally { await rm(repository.rootPath, { recursive: true, force: true }); }
  });

  it('publishes SCM artifacts as a manifest plus digest-addressed finite transfers', async () => {
    const source = await mkdtemp(join(tmpdir(), 'happier-sync-seed-source-'));
    const file = join(source, 'hello.txt');
    await writeFile(file, 'hello seed', 'utf8');
    const prepared = await createWorkspaceSyncSeedExport({
      operationId: 'copy-1',
      activeServerDir: source,
      sourcePath: source,
      workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] },
      registry: createScmBackendRegistry([]),
    });

    const envelope = JSON.parse((prepared.payloadSource.kind === 'buffer'
      ? prepared.payloadSource.payload
      : Buffer.alloc(0)).toString('utf8')) as { blobTransferIds: Record<string, string> };
    const digest = Object.keys(envelope.blobTransferIds)[0]!;
    const blob = await prepared.onDemandScope.resolvePayloadSourceOnOpen({
      transferId: envelope.blobTransferIds[digest]!,
      requestBody: {},
    });
    const readStream = vi.spyOn(fs, 'createReadStream');
    try {
      expect(blob.kind).toBe('file');
      expect(await resolveTransferPayloadManifestHash(blob)).toBe(digest);
      expect(readStream).not.toHaveBeenCalled();
      expect(blob.kind === 'file' ? await readFile(blob.filePath, 'utf8') : null).toBe('hello seed');
      expect(prepared.onDemandScope.allowTransferId('copy-1:blob:not-authorized')).toBe(false);
    } finally {
      readStream.mockRestore();
      await blob.dispose?.();
      await prepared.payloadSource.dispose?.();
      await rm(source, { recursive: true, force: true });
    }
  });

  it('materializes the received SCM artifact envelope through the canonical target owner', async () => {
    const target = await mkdtemp(join(tmpdir(), 'happier-sync-seed-target-'));
    const digest = `sha256:${createHash('sha256').update('hello seed').digest('hex')}`;
    const envelope = Buffer.from(JSON.stringify({
      v: 1,
      workspaceExportArtifacts: {
        manifest: { entries: [{ relativePath: 'hello.txt', kind: 'file', digest, sizeBytes: 10, executable: false }] },
      },
      blobTransferIds: { [digest]: `copy-1:blob:${createHash('sha256').update(digest).digest('hex')}` },
    }), 'utf8');
    const materialize: Parameters<typeof materializeWorkspaceSyncSeedExport>[0]['materializeWorkspaceExportArtifacts'] = async (input) => {
      const blobPath = input.blobProvider.getBlobFilePath(digest)!;
      await writeFile(join(target, 'observed.txt'), await readFile(blobPath));
      return {
        targetPath: input.targetPath,
        custody: {
          receipt: {
            v: 1,
            previousTargetName: null,
            originalTargetIdentity: null,
            promotedTargetIdentity: null,
          },
          bindPromotedTarget: async () => undefined,
          commit: async () => undefined,
          abort: async () => undefined,
        },
      };
    };

    const custody = await materializeWorkspaceSyncSeedExport({
      operationId: 'copy-1',
      targetPath: target,
      requestPayload: async ({ transferId, destinationPath }) => {
        const payload = transferId === 'copy-1' ? envelope : Buffer.from('hello seed', 'utf8');
        await writeFile(destinationPath, payload);
      },
      materializeWorkspaceExportArtifacts: materialize,
    });
    expect(await readFile(join(target, 'observed.txt'), 'utf8')).toBe('hello seed');
    await custody.commit();
  });

  it.each(['success', 'wrong_hash', 'wrong_size', 'transfer_error', 'cancelled'] as const)(
    'pipelines verified unique blobs and joins all staging work (%s)', async mode => {
      const fixture = await mkdtemp(join(tmpdir(), 'happier-sync-seed-pipeline-'));
      const sourcePath = join(fixture, 'source');
      const targetPath = join(fixture, 'target');
      const operationId = 'copy-pipeline';
      const registry = createScmBackendRegistry([]);
      const expected = new Map([
        ['a.txt', 'first'], ['a-copy.txt', 'first'], ['b.txt', 'second'], ['c.txt', 'third'],
      ]);
      await mkdir(sourcePath);
      await Promise.all([...expected].map(([name, value]) => writeFile(join(sourcePath, name), value)));
      const exported = await createWorkspaceSyncSeedExport({
        operationId, activeServerDir: fixture, sourcePath, registry,
        workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] },
      });
      let envelope = exported.payloadSource.payload;
      if (mode === 'wrong_size') {
        const parsed = JSON.parse(envelope.toString('utf8')) as {
          workspaceExportArtifacts: { manifest: WorkspaceManifest };
          blobTransferIds: Record<string, string>;
        };
        const wrongSizeDigest = Object.keys(parsed.blobTransferIds)[1];
        const manifest = parsed.workspaceExportArtifacts.manifest;
        parsed.workspaceExportArtifacts.manifest = {
          ...manifest,
          entries: manifest.entries.map(entry => entry.kind === 'file' && entry.digest === wrongSizeDigest
            ? { ...entry, sizeBytes: entry.sizeBytes + 1 }
            : entry),
        };
        envelope = Buffer.from(JSON.stringify(parsed));
      }
      const firstDone = Promise.withResolvers<void>();
      const siblingCancellation = Promise.withResolvers<void>();
      const firstStarted = Promise.withResolvers<void>();
      const cancellation = new AbortController();
      const transferError = new Error('test carrier refused the payload');
      const requested = new Set<string>();
      let stagingDirectory = '';
      let inFlight = 0;
      let maxInFlight = 0;
      let siblingAborted = false;
      const settled = vi.fn();
      let transfer: ReturnType<typeof materializeWorkspaceSyncSeedExport> | undefined;
      try {
        transfer = materializeWorkspaceSyncSeedExport({
          operationId, targetPath, signal: cancellation.signal,
          requestPayload: async request => {
            stagingDirectory = dirname(request.destinationPath);
            if (request.transferId === operationId) {
              await writeFile(request.destinationPath, envelope);
              return;
            }
            const position = requested.size;
            expect(requested.has(request.transferId)).toBe(false);
            requested.add(request.transferId);
            const source = await exported.onDemandScope.resolvePayloadSourceOnOpen({
              transferId: request.transferId, requestBody: {},
            });
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
              if (position === 0) {
                request.signal.addEventListener('abort', () => siblingCancellation.resolve(), { once: true });
                firstStarted.resolve();
                // Model an in-flight receive that takes time to settle after cancellation.
                await firstDone.promise;
                siblingAborted = request.signal.aborted;
              }
              if (position === 1) {
                if (mode === 'cancelled') {
                  cancellation.abort(transferError);
                  throw transferError;
                }
                if (mode === 'transfer_error') throw transferError;
                if (mode === 'wrong_hash') {
                  await writeFile(request.destinationPath, Buffer.alloc(request.expectedSizeBytes!));
                  return;
                }
              }
              return await writeTransferPayloadSourceToFile({ source, destinationPath: request.destinationPath });
            } finally {
              inFlight--;
              await source.dispose?.();
            }
          },
          materializeWorkspaceExportArtifacts: request => materializeWorkspaceExportArtifactsWithScmWorkspace({ ...request, registry }),
        });
        void transfer.then(settled, settled);
        await firstStarted.promise;
        expect(maxInFlight).toBe(2);

        if (mode !== 'success') {
          await siblingCancellation.promise;
          await expect(readFile(join(targetPath, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
          expect(settled).not.toHaveBeenCalled();
          await expect(readFile(join(stagingDirectory, 'manifest.json'))).resolves.toBeDefined();
          firstDone.resolve();
          if (mode === 'transfer_error' || mode === 'cancelled') await expect(transfer).rejects.toBe(transferError);
          else await expect(transfer).rejects.toThrow(/workspace sync seed blob integrity mismatch/i);
          expect(siblingAborted).toBe(true);
          expect(requested.size).toBe(2);
          await expect(readFile(join(targetPath, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
        } else {
          firstDone.resolve();
          const custody = await transfer;
          await custody.commit();
          expect(requested.size).toBe(3);
          for (const [name, value] of expected) await expect(readFile(join(targetPath, name), 'utf8')).resolves.toBe(value);
        }
        await expect(readFile(join(stagingDirectory, 'manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        firstDone.resolve();
        await transfer?.catch(() => undefined);
        await exported.payloadSource.dispose?.();
        await rm(fixture, { recursive: true, force: true });
      }
    },
  );

  it('threads cancellation into the canonical materialization checkpoints', async () => {
    const target = await mkdtemp(join(tmpdir(), 'happier-sync-seed-materialize-cancelled-'));
    const digest = `sha256:${createHash('sha256').update('hello seed').digest('hex')}`;
    const envelope = Buffer.from(JSON.stringify({
      v: 1,
      workspaceExportArtifacts: {
        manifest: { entries: [{ relativePath: 'hello.txt', kind: 'file', digest, sizeBytes: 10, executable: false }] },
      },
      blobTransferIds: { [digest]: `copy-materialize-cancelled:blob:${createHash('sha256').update(digest).digest('hex')}` },
    }), 'utf8');
    const cancellation = new AbortController();

    try {
      await expect(materializeWorkspaceSyncSeedExport({
        operationId: 'copy-materialize-cancelled',
        targetPath: target,
        signal: cancellation.signal,
        requestPayload: async ({ transferId, destinationPath }) => {
          await writeFile(destinationPath, transferId === 'copy-materialize-cancelled' ? envelope : Buffer.from('hello seed'));
        },
        materializeWorkspaceExportArtifacts: async (input) => {
          cancellation.abort();
          const assertCanContinue = input.assertCanContinue;
          expect(assertCanContinue).toEqual(expect.any(Function));
          await assertCanContinue?.();
          throw new Error('cancelled materialization must not complete');
        },
      })).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  });

  it('materializes a same-machine all-files seed with rollback custody', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'happier-sync-local-seed-'));
    const source = join(fixture, 'source');
    const target = join(fixture, 'target');
    await Promise.all([mkdir(source), mkdir(target)]);
    await writeFile(join(source, 'new.txt'), 'new');
    await writeFile(join(target, 'old.txt'), 'old');
    try {
      const custody = await materializeLocalWorkspaceSyncSeed({
        operationId: 'relationship-local',
        activeServerDir: fixture,
        sourcePath: source,
        targetPath: target,
        workspaceTransfer: { includeIgnoredMode: 'include_selected', ignoredIncludeGlobs: [] },
        registry: createScmBackendRegistry([]),
      });
      await expect(readFile(join(target, 'new.txt'), 'utf8')).resolves.toBe('new');
      await custody.abort();
      await expect(readFile(join(target, 'old.txt'), 'utf8')).resolves.toBe('old');
      await expect(readFile(join(target, 'new.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });
});
