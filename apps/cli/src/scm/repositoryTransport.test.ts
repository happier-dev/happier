import { execFileSync } from 'node:child_process';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
import { runWithAdmittedScmRequesterCredentials } from './accountScope';
import { runAuthenticatedScmRepositoryCommand } from './repositoryTransport';
import { createHostScmCommandRunner, runScmCommand, runWithScmCommandRunner } from './runtime';

describe('host authenticated Git transport', () => {
  it('clones binary smart HTTP while no credential crosses the target process boundary', async () => {
    const authorizationHeader = 'Basic private-fixture-header';
    const forge = await startGitSmartHttpFixture({ authorization: authorizationHeader });
    const targetRequests: string[] = [];
    const source = { ...localWorkspaceSource, kind: 'target' as const, id: 'fixture-target',
      nativeHelperPath: resolveProcessCustodySupportExecutable(process.platform) ?? undefined,
      spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
        targetRequests.push(JSON.stringify(request));
        return localWorkspaceSource.spawn(request);
      } };
    try {
      const destination = join(forge.rootDirectory, 'clone');
      const result = await runWithWorkspaceSource(source, () => runAuthenticatedScmRepositoryCommand({
        repositories: [{ url: forge.url, authorizationHeader }],
        command: { bin: 'git', cwd: forge.rootDirectory,
          args: ['clone', '--branch', forge.branch, forge.url, destination] },
      }));
      expect(result.success, result.stderr).toBe(true);
      expect(await readFile(join(destination, 'sentinel.txt'), 'utf8')).toBe('selected branch\n');
      expect(await readFile(join(destination, 'binary.bin'))).toEqual(await readFile(join(forge.sourceRepositoryPath, 'binary.bin')));
      expect(targetRequests.join('\n')).not.toContain(authorizationHeader);
      expect(JSON.stringify(result)).not.toContain(authorizationHeader);
      expect(forge.requests.some(request => request.path.endsWith('/git-upload-pack') && request.status === 200)).toBe(true);
    } finally { await forge.close(); }
  });

  it.each(['sslCert', 'sslKey', 'proxySslCert', 'proxySslKey'])(
    'refuses a requester relay when the checkout config names the Machine owner’s %s', async key => {
      const forge = await startGitSmartHttpFixture({});
      try {
        await appendFile(join(forge.sourceRepositoryPath, '.git', 'config'), `\n[http]\n\t${key} = fixture-only.pem\n`);
        const result = await runWithAdmittedScmRequesterCredentials(null, () => runAuthenticatedScmRepositoryCommand({
          repositories: [{ url: forge.url }],
          command: { bin: 'git', cwd: forge.sourceRepositoryPath, args: ['ls-remote', forge.url] },
        }));
        expect(result).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED });
        expect(forge.requests).toHaveLength(0);
      } finally { await forge.close(); }
    },
  );

  it('refuses the relay when the executing Git still reads global settings', async () => {
    const forge = await startGitSmartHttpFixture({});
    try {
      const fixtureConfig = join(forge.rootDirectory, 'owner.gitconfig');
      await writeFile(fixtureConfig, '[http]\n\textraHeader = Authorization: Basic fixture-only\n');
      const run = createHostScmCommandRunner({ isCurrent: () => true });
      // Older Git ignores GIT_CONFIG_GLOBAL. Keep real Git and emulate just that process boundary.
      const result = await runWithScmCommandRunner(command => run({
        ...command, env: { ...command.env, GIT_CONFIG_GLOBAL: fixtureConfig },
      }), () => runWithAdmittedScmRequesterCredentials(null, () => runAuthenticatedScmRepositoryCommand({
        repositories: [{ url: forge.url }],
        command: { bin: 'git', cwd: forge.sourceRepositoryPath, args: ['ls-remote', forge.url] },
      })));
      expect(result).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED });
      expect(forge.requests).toHaveLength(0);
    } finally { await forge.close(); }
  });

  it('refuses relay credentials found in a checkout config include', async () => {
    const forge = await startGitSmartHttpFixture({});
    try {
      const gitDir = join(forge.sourceRepositoryPath, '.git');
      await writeFile(join(gitDir, 'local-owner.conf'), '[http]\n\textraHeader = Authorization: Basic fixture-only\n');
      await appendFile(join(gitDir, 'config'), '\n[include]\n\tpath = local-owner.conf\n');
      const result = await runWithAdmittedScmRequesterCredentials(null, () => runAuthenticatedScmRepositoryCommand({
        repositories: [{ url: forge.url }],
        command: { bin: 'git', cwd: forge.sourceRepositoryPath, args: ['ls-remote', forge.url] },
      }));
      expect(result).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED });
      expect(forge.requests).toHaveLength(0);
    } finally { await forge.close(); }
  });

  it('fetches a partial checkout’s missing file through the requester’s own relay', async () => {
    const authorizationHeader = 'Basic fixture-requester';
    const forge = await startGitSmartHttpFixture({ authorization: authorizationHeader });
    try {
      const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
      git(forge.bareRepositoryPath, ['config', 'uploadpack.allowFilter', 'true']);
      const checkout = join(forge.rootDirectory, 'partial');
      git(forge.rootDirectory, ['clone', '--quiet', '--filter=blob:none', '--no-checkout', pathToFileURL(forge.bareRepositoryPath).href, checkout]);
      git(checkout, ['remote', 'set-url', 'origin', forge.url]);
      const blob = git(forge.sourceRepositoryPath, ['rev-parse', 'HEAD:sentinel.txt']);
      const read = { bin: 'git', cwd: checkout, args: ['cat-file', 'blob', blob] };
      const withoutRelay = await runWithAdmittedScmRequesterCredentials(null, () => runScmCommand(read));
      expect(withoutRelay.success).toBe(false);
      expect(forge.requests).toHaveLength(0);
      const result = await runWithAdmittedScmRequesterCredentials(null, () => runAuthenticatedScmRepositoryCommand({
        repositories: [{ url: forge.url, authorizationHeader }], command: read,
      }));
      expect(result.success, result.stderr).toBe(true);
      expect(result.stdout).toBe('selected branch\n');
    } finally { await forge.close(); }
  });

  it('clones a public repository through the same relay without sending an Authorization header', async () => {
    const forge = await startGitSmartHttpFixture({});
    try {
      const destination = join(forge.rootDirectory, 'public-clone');
      const result = await runWithAdmittedScmRequesterCredentials(null, () => runAuthenticatedScmRepositoryCommand({
        repositories: [{ url: forge.url }],
        command: { bin: 'git', cwd: forge.rootDirectory,
          args: ['clone', '--branch', forge.branch, forge.url, destination] },
      }));
      expect(result.success, result.stderr).toBe(true);
      expect(await readFile(join(destination, 'sentinel.txt'), 'utf8')).toBe('selected branch\n');
      expect(forge.requests.some(request => request.path.endsWith('/git-upload-pack') && request.status === 200)).toBe(true);
      expect(forge.requests.every(request => !request.hadAuthorizationHeader)).toBe(true);
    } finally { await forge.close(); }
  });
});
