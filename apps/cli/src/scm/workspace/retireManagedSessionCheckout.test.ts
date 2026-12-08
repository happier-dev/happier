import { execFileSync, spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { managedSessionBranchName } from '@/scm/rpc/repositoryProvisioningDispatch';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { retireManagedSessionCheckout } from './retireManagedSessionCheckout';

const holderPath = resolveSessionHolderExecutablePath();
const helperPath = resolveProcessCustodySupportExecutable('linux');
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

describe.skipIf(process.platform !== 'linux' || !holderPath || !helperPath)('archived managed checkout target route', () => {
  it('reopens a holder after Session exit and retires only its exact clean linked checkout', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-archive-target-'));
    const repositoryRoot = join(home, 'managed-repository');
    const checkoutPath = join(home, 'session-checkout');
    const remote = join(home, 'remote.git');
    const branch = managedSessionBranchName(checkoutPath);
    try {
      await mkdir(repositoryRoot);
      git(home, 'init', '--bare', remote);
      git(repositoryRoot, 'init', '-b', 'main');
      git(repositoryRoot, 'config', 'user.name', 'Fixture');
      git(repositoryRoot, 'config', 'user.email', 'fixture@example.invalid');
      await writeFile(join(repositoryRoot, 'tracked'), 'original');
      git(repositoryRoot, 'add', '.');
      git(repositoryRoot, 'commit', '-m', 'initial');
      git(repositoryRoot, 'remote', 'add', 'origin', `file://${remote}`);
      git(repositoryRoot, 'push', '-u', 'origin', 'main');
      git(repositoryRoot, 'fetch', 'origin');
      git(repositoryRoot, 'worktree', 'add', '-b', branch, checkoutPath, 'main');
      git(repositoryRoot, 'remote', 'set-url', 'origin', 'https://github.com/acme/repo.git');
      let channels = 0;
      const target = { id: 'guest', home, holderPath: holderPath!, helperPath: helperPath!,
        openChannel: ([executable, ...args]: readonly string[]) => {
          channels += 1;
          const child = spawn(executable!, args, { stdio: ['pipe', 'pipe', 'ignore'] });
          const channel = Duplex.from({ readable: child.stdout!, writable: child.stdin! });
          child.once('close', () => channel.destroy());
          return channel;
        } };
      const registration = createGitScmBackendRuntimeRegistration();
      if (!registration.runtime) throw new Error('Git runtime unavailable');
      const request = { target, checkoutPath,
        repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/repo' },
        registry: createScmBackendRegistry([createRegisteredScmBackendAdapter({
          definition: { id: registration.id, kind: 'git' }, qualifiedId: 'happier.scm.backend.git/git',
          executableDefinition: registration.runtime, registration,
        })]), signal: new AbortController().signal };
      expect(await retireManagedSessionCheckout({ ...request,
        verifyArchivedAndCheckoutUnused: async () => false })).toEqual({ status: 'retained', reason: 'in_use' });
      await expect(access(checkoutPath)).resolves.toBeUndefined();
      expect(await retireManagedSessionCheckout({ ...request,
        verifyArchivedAndCheckoutUnused: async () => {
          expect(await currentWorkspaceSource().realpath(checkoutPath)).toBe(checkoutPath);
          return true;
        } })).toEqual({ status: 'removed' });
      await expect(access(checkoutPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(git(repositoryRoot, 'rev-parse', '--verify', `refs/heads/${branch}`)).toBeTruthy();
      expect(channels).toBe(2);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});
