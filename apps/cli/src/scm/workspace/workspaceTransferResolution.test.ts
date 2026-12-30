import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { materializeLocalWorkspaceSyncSeed, resolveWorkspaceSyncSeedTransfer } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { isWorkspacePathSelectedForTransfer } from './workspaceTransferResolution';

it.skipIf(process.platform === 'win32')('omits literal backslash names while copying the distinct portable entries in a plain folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-portable-copy-'));
  const sourcePath = join(root, 'source');
  const targetPath = join(root, 'target');
  try {
    await mkdir(join(sourcePath, 'docs', 'drafts'), { recursive: true });
    await mkdir(join(sourcePath, 'docs\\drafts'));
    await writeFile(join(sourcePath, 'docs\\readme.txt'), 'literal file');
    await writeFile(join(sourcePath, 'docs\\drafts', 'notes.txt'), 'literal directory');
    await writeFile(join(sourcePath, 'docs', 'readme.txt'), 'nested file');
    await writeFile(join(sourcePath, 'docs', 'drafts', 'notes.txt'), 'nested directory');
    const copied = await materializeLocalWorkspaceSyncSeed({
      operationId: 'plain-folder-copy', sourcePath, targetPath, activeServerDir: root,
      workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [], contentOnly: true },
      registry: createScmBackendRegistry([]),
    });
    await copied.commit();
    expect(await readFile(join(targetPath, 'docs', 'readme.txt'), 'utf8')).toBe('nested file');
    expect(await readFile(join(targetPath, 'docs', 'drafts', 'notes.txt'), 'utf8')).toBe('nested directory');
    expect(copied.excludedPaths).toEqual(['docs\\drafts', 'docs\\readme.txt']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('isWorkspacePathSelectedForTransfer', () => {
  const roots: string[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
  const registration = createGitScmBackendRuntimeRegistration();
  const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
    definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
  })]);
  const createGitRoot = async () => {
    const { rootPath } = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'selected-path-' });
    await writeFile(join(rootPath, '.gitignore'), 'private/\n*.env\n');
    return rootPath;
  };
  const createPlainRoot = async () => {
    const root = await mkdtemp(join(tmpdir(), 'selected-path-plain-'));
    await writeFile(join(root, 'tracked.txt'), 'content');
    return root;
  };

  it.skipIf(process.platform !== 'linux')('reports a case-variant Git admin conflict before promoting a copy', async () => {
    const sourcePath = await createGitRoot();
    const root = await mkdtemp(join(tmpdir(), 'workspace-copy-admin-case-'));
    roots.push(sourcePath, root);
    const targetPath = join(root, 'target');
    await mkdir(join(sourcePath, '.github'));
    await writeFile(join(sourcePath, '.github', 'config'), 'ordinary file');
    await mkdir(join(sourcePath, '.GIT'));
    await writeFile(join(sourcePath, '.GIT', 'config'), 'case-variant file');

    const copy = () => materializeLocalWorkspaceSyncSeed({
      operationId: 'git-admin-case', sourcePath, targetPath, activeServerDir: root,
      workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] }, registry,
    });
    try {
      await expect(copy()).rejects.toThrow('.GIT/config');
      await expect(readFile(join(targetPath, '.github', 'config'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(join(sourcePath, '.GIT'), { recursive: true, force: true });
    }
    const copied = await copy();
    await copied.commit();
    await expect(readFile(join(targetPath, '.github', 'config'), 'utf8')).resolves.toBe('ordinary file');
  });

  it('copies explicit re-includes and selects them even after they are deleted in a plain folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workspace-copy-includes-'));
    roots.push(root);
    const sourcePath = join(root, 'source');
    const targetPath = join(root, 'target');
    await mkdir(sourcePath);
    await writeFile(join(sourcePath, 'keep.log'), 'keep');
    await writeFile(join(sourcePath, 'drop.log'), 'drop');
    const workspaceTransfer = resolveWorkspaceSyncSeedTransfer({
      selection: 'all_files', extraIncludePatterns: ['keep.log'], extraIgnorePatterns: ['*.log'], contentOnly: true,
    });
    const copied = await materializeLocalWorkspaceSyncSeed({
      operationId: 'plain-folder-copy-includes', sourcePath, targetPath, activeServerDir: root, workspaceTransfer, registry,
    });
    await copied.commit();

    expect.soft(copied.excludedPaths).toEqual(['drop.log']);
    await expect.soft(readFile(join(targetPath, 'keep.log'), 'utf8')).resolves.toBe('keep');
    await expect(readFile(join(targetPath, 'drop.log'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const selected = () => isWorkspacePathSelectedForTransfer({ sourcePath, path: 'keep.log', workspaceTransfer, registry });
    expect.soft(await selected()).toBe(true);
    await rm(join(sourcePath, 'keep.log'));
    expect(await selected()).toBe(true);
    await expect(isWorkspacePathSelectedForTransfer({ sourcePath, path: 'keep.log', registry,
      workspaceTransfer: { ...workspaceTransfer, includeIgnoredMode: 'exclude' } })).resolves.toBe(false);
  });

  it.each([
    { folder: 'Git', createRoot: createGitRoot },
    { folder: 'plain', createRoot: createPlainRoot },
  ])('answers for a file that exists and for one that does not in a $folder folder', async ({ createRoot }) => {
    const root = await createRoot();
    roots.push(root);
    await mkdir(join(root, 'build'), { recursive: true });
    await writeFile(join(root, 'build', 'made.txt'), 'made');
    const workspaceTransfer = { includeIgnoredMode: 'exclude' as const, ignoredIncludeGlobs: [], extraIgnorePatterns: ['build/', '*.log'] };
    const selected = (path: string) => isWorkspacePathSelectedForTransfer({ sourcePath: root, path, workspaceTransfer, registry });

    expect(await selected('tracked.txt')).toBe(true);
    expect(await selected('deleted.txt')).toBe(true);
    expect(await selected('build/made.txt')).toBe(false);
    expect(await selected('build/deleted.txt')).toBe(false);
    expect(await selected('deleted.log')).toBe(false);
    expect(await selected('.git/hooks/deleted')).toBe(false);
  });

  it('answers for a missing file from the ignore rules of the Git folder, and from what the link takes in although ignored', async () => {
    const root = await createGitRoot();
    roots.push(root);
    const selected = (path: string, ignoredIncludeGlobs: readonly string[] = []) => isWorkspacePathSelectedForTransfer({
      sourcePath: root, path, registry,
      workspaceTransfer: { includeIgnoredMode: ignoredIncludeGlobs.length > 0 ? 'include_selected' : 'exclude', ignoredIncludeGlobs },
    });

    expect(await selected('private/deleted.txt')).toBe(false);
    expect(await selected('deleted.env')).toBe(false);
    expect(await selected('deleted.env', ['*.env'])).toBe(true);
    expect(await selected('private/deleted.txt', ['*.env'])).toBe(false);
  });
});
