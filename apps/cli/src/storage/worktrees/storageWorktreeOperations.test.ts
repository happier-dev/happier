import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { createScmBackendRegistry } from '@/scm/registry';
import { createStorageWorktreeOperations } from './storageWorktreeOperations';

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it.each(['remove', 'retire'] as const)('preserves a live checkout when %s lacks the admitted requester operation', async operation => {
    const root = await mkdtemp(join(tmpdir(), 'storage-removal-ingress-')); roots.push(root);
    const git = async (...args: string[]) => execute('git', args, { cwd: root });
    await git('init', '-b', 'main'); await git('config', 'user.name', 'Storage fixture');
    await git('config', 'user.email', 'storage@example.invalid');
    await writeFile(join(root, 'file'), 'keep me'); await git('add', '.'); await git('commit', '-m', 'initial');
    const checkout = join(root, 'checkout'); await git('worktree', 'add', '-b', 'topic', checkout);
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
        executableDefinition: registration.runtime!, registration,
        hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({ contributes: {}, scmHostingProvidersById: new Map() }),
    })]);
    const owner = createStorageWorktreeOperations({ happyHomeDir: join(root, 'home'), registry,
        resolveProjectRuntime: async () => null });
    const payload = join(root, 'trash', 'payload'); await mkdir(join(root, 'trash'));
    await expect(operation === 'remove'
        ? owner.remove({ repositoryRoot: root, worktreePath: checkout })
        : owner.retire({ repositoryRoot: root, worktreePath: checkout, targetPath: payload, entryId: 'entry' }))
        .rejects.toMatchObject({ code: 'project_setup_operation_unavailable' });
    expect(await readFile(join(checkout, 'file'), 'utf8')).toBe('keep me');
});
