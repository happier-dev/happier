import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import type { DirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { disposeTransferPayloadSource, readTransferPayloadChunk } from '@/machines/transfer/transferPayloadSource';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { WorkspaceManifestSchema } from '@happier-dev/protocol/workspaces/manifestSchema';

import { MachineCarrierError } from '@/daemon/peer/iroh/machineCarrier';
import { createScheduledProjectWorkspaceCopy } from './copyScheduledProjectWorkspace';

import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { publishAdmittedScheduledProjectFiles } from './scheduledProjectFilesTransfer';

async function fixture(registry = createScmBackendRegistry([])) {
  const root = await mkdtemp(join(tmpdir(), 'scheduled-project-files-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const folder = join(root, 'project');
  await mkdir(folder);
  const manifestEntries: string[][] = [];
  const lifecycle: Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady'> = {
    async publishTransferWhenReady({ transferId, payloadSource }) {
      if (!payloadSource) throw new Error('A folder is published as a payload source');
      try {
        const bytes = await readTransferPayloadChunk({ source: payloadSource, offset: 0, length: payloadSource.sizeBytes! });
        const envelope: { workspaceExportArtifacts: { manifest: unknown } } = JSON.parse(bytes.toString('utf8'));
        const manifest = WorkspaceManifestSchema.parse(envelope.workspaceExportArtifacts.manifest);
        manifestEntries.push(manifest.entries.map(entry => entry.relativePath));
        return { transferId, transferToken: 'fixture', endpointCandidates: [], expiresAt: Date.now() };
      } finally {
        await disposeTransferPayloadSource(payloadSource);
      }
    },
  };
  const publish = (contentPolicy?: WorkspaceContentPolicyV1) => publishAdmittedScheduledProjectFiles({
    source: { serverId: 'home', machineId: 'source', source: { kind: 'folder', path: folder }, materialization: { kind: 'attach' } },
    contentPolicy, operationId: 'scheduled-copy', activeServerDir: root, lifecycle, registry,
  });
  return { root, folder, publish, manifestEntries };
}

function accessError(code: 'EACCES' | 'ENOENT') {
  return Object.assign(new Error('File system access failed'), { code });
}

it('publishes an empty folder that can be read', async () => {
  const { publish, manifestEntries } = await fixture();

  await expect(publish()).resolves.toMatchObject({ success: true });
  expect(manifestEntries).toEqual([[]]);
});

it.each(['missing', 'unreadable'] as const)('refuses a %s source folder before publication', async (failure) => {
  const { folder, publish, manifestEntries } = await fixture();
  if (failure === 'missing') await rm(folder, { recursive: true });
  const source = {
    ...localWorkspaceSource,
    readdir: (path: string) => path === folder && failure === 'unreadable'
      ? Promise.reject(accessError('EACCES'))
      : localWorkspaceSource.readdir(path),
  };

  await expect(runWithWorkspaceSource(source, publish)).rejects.toMatchObject({ rpcErrorCode: 'project_files_copy_source_unreadable' });
  expect(manifestEntries).toEqual([]);
});

it('refuses a replaced source directory even when the replacement is a readable folder', async () => {
  const { root, folder, publish, manifestEntries } = await fixture();
  const original = join(folder, 'original.txt');
  await writeFile(original, 'original');
  const source = {
    ...localWorkspaceSource,
    open: async (...args: Parameters<typeof localWorkspaceSource.open>) => {
      if (args[0] === original) {
        await rename(folder, join(root, 'moved'));
        await mkdir(folder);
        await writeFile(original, 'replacement');
      }
      return localWorkspaceSource.open(...args);
    },
  };

  await expect(runWithWorkspaceSource(source, publish)).rejects.toMatchObject({ rpcErrorCode: 'project_files_copy_source_unreadable' });
  expect(manifestEntries).toEqual([]);
});

it.each(['file', 'directory'] as const)('refuses to publish an empty manifest when the only %s could not be read', async (kind) => {
  const { folder, publish, manifestEntries } = await fixture();
  const unreadable = join(folder, 'unreadable');
  if (kind === 'directory') await mkdir(unreadable);
  else await writeFile(unreadable, 'unreadable');
  const source = {
    ...localWorkspaceSource,
    readdir: (path: string) => path === unreadable ? Promise.reject(accessError('EACCES')) : localWorkspaceSource.readdir(path),
    open: (...args: Parameters<typeof localWorkspaceSource.open>) => args[0] === unreadable
      ? Promise.reject(accessError('EACCES'))
      : localWorkspaceSource.open(...args),
  };

  await expect(runWithWorkspaceSource(source, publish)).rejects.toMatchObject({ rpcErrorCode: 'project_files_copy_source_unreadable' });
  expect(manifestEntries).toEqual([]);
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'refuses a real Git checkout when the only exportable artifact is its Git bundle',
  async () => {
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
      definition: { id: 'git', kind: 'git' },
      qualifiedId: 'happier.scm.git/git',
      executableDefinition: registration.runtime!,
      registration,
    })]);
    const { folder, publish, manifestEntries } = await fixture(registry);
    const tracked = join(folder, 'tracked.txt');
    runScmExecutable(folder, 'git', ['init']);
    await writeFile(tracked, 'project content');
    runScmExecutable(folder, 'git', ['add', 'tracked.txt']);
    runScmExecutable(folder, 'git', ['-c', 'user.name=Happier Test', '-c', 'user.email=happier@example.com', 'commit', '-m', 'Initial content']);
    await chmod(tracked, 0o000);

    await expect(publish()).rejects.toMatchObject({ rpcErrorCode: 'project_files_copy_source_unreadable' });
    expect(manifestEntries).toEqual([]);
  },
);

it('publishes the selected empty folder when the policy excludes the unreadable directory', async () => {
  const { folder, publish, manifestEntries } = await fixture();
  const excluded = join(folder, 'excluded');
  await mkdir(excluded);
  const source = {
    ...localWorkspaceSource,
    readdir: (path: string) => path === excluded ? Promise.reject(accessError('EACCES')) : localWorkspaceSource.readdir(path),
  };
  const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: ['excluded/'], extraIncludePatterns: [] };

  await expect(runWithWorkspaceSource(source, () => publish({ ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) })))
    .resolves.toMatchObject({ success: true });
  expect(manifestEntries).toEqual([[]]);
});

it('still publishes the readable contents when individual files become unreadable or vanish', async () => {
  const { folder, publish, manifestEntries } = await fixture();
  const unreadable = join(folder, 'unreadable.txt');
  const vanished = join(folder, 'vanished.txt');
  await Promise.all([
    writeFile(unreadable, 'unreadable'),
    writeFile(vanished, 'vanished'),
    writeFile(join(folder, 'readable.txt'), 'readable'),
  ]);
  const source = {
    ...localWorkspaceSource,
    open: async (...args: Parameters<typeof localWorkspaceSource.open>) => {
      if (args[0] === unreadable) throw accessError('EACCES');
      if (args[0] === vanished) await rm(vanished);
      return localWorkspaceSource.open(...args);
    },
  };

  await expect(runWithWorkspaceSource(source, publish)).resolves.toMatchObject({ success: true });
  expect(manifestEntries).toEqual([['readable.txt']]);
});

it.each([
  'machines_unreachable',
  'machines_unreachable_no_relay',
  'project_files_copy_source_offline',
  'project_files_copy_source_unreadable',
  'workspace_file_unsupported',
] as const)('keeps the scheduled Copy once failure %s', async (code) => {
  const executionTarget = { serverId: 'home', machineId: 'receiver' };
  const projectFiles = { kind: 'copy_once' } as const;
  const copy = createScheduledProjectWorkspaceCopy({
    homeId: executionTarget.serverId, accountId: 'owner', machineId: executionTarget.machineId,
    installation: { version: 1, installationId: 'receiver-installation', createdAt: 0, publicKey: '', privateKey: '' },
    runCredentials: { kind: 'installed', credentials: { token: 'fixture', encryption: null } },
    client: {
      callScheduledProjectFilesCopy: async () => { throw new RpcError(code === 'workspace_file_unsupported' ? 'inner is a separate Git repository inside this folder. Copy it separately.' : 'Source unavailable', code); },
      readOwnScheduledProjectFilesSource: async () => null,
    },
    openTunnel: async (request) => {
      if (request.flow !== 'file_transfer') throw new Error('Expected a finite transfer');
      if (code === 'machines_unreachable' || code === 'machines_unreachable_no_relay') {
        throw new MachineCarrierError(code, 'These Machines cannot reach each other');
      }
      await request.prepareAdmittedFiniteTransfer?.('fixture');
      throw new Error('Expected the Home to refuse the source copy');
    },
  });
  const result = await copy({
    runId: 'run', attempt: 1, expectedRevision: 0,
    accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
  }, {
    executionTarget, projectFiles,
    placement: { kind: 'machine', target: executionTarget, projectFiles,
      projectFilesSource: { target: { serverId: 'home', machineId: 'source' }, directory: '/source' } },
  });
  expect(result).toEqual({ ok: false, code, ...(code === 'workspace_file_unsupported'
    ? { message: expect.stringContaining('inner') } : {}) });
});
