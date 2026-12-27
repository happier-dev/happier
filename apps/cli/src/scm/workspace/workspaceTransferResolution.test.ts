import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { materializeLocalWorkspaceSyncSeed } from '@/workspaces/sync/workspaceSyncSeedTransfer';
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
