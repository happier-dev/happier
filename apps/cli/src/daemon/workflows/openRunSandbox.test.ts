import { describe, expect, it, vi } from 'vitest';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/types';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { readScmRequesterCredentials, type ScmRequesterConnectedAccounts } from '@/scm/accountScope';
import type { ManagedSessionTarget } from '@/machines/managed/acquire';
import { openWorkflowRunSandbox, type RunSandboxRequest } from './openRunSandbox';

describe('the Run Sandbox handoff', () => {
  it.each(['requester', 'no account', 'custodian', 'App without proof'] as const)(
    'uses the expected credential scope for a named private repository with %s',
    async scope => {
      const repository = 'fixture/private-project';
      const requestedAccounts: string[] = [];
      const accountsFor = (accountId: string): ScmRequesterConnectedAccounts => ({
        getBinding: async () => { requestedAccounts.push(accountId); return null; },
        listAccounts: async () => ({ status: 'complete', accounts: [] }),
        materialize: async () => { throw new Error('unexpected account materialization'); },
      });
      const requesterAccounts = accountsFor('requester');
      const custodianAccounts = accountsFor('custodian');
      const signal = new AbortController().signal;
      const cloneReached = new Error('clone reached the target boundary');
      const target: ManagedSessionTarget = {
        id: 'sandbox', lifetime: signal, home: '/guest', platform: { os: 'linux', arch: 'x64', home: '/guest' },
        holderPath: '/guest/holder', helperPath: '/guest/helper', socketDirectory: '/guest/run',
        exec: async () => {
          if (scope === 'App without proof') return { status: 0, stdout: '', stderr: '' };
          const scoped = readScmRequesterCredentials();
          const accounts = scoped ? scoped.connectedAccounts : custodianAccounts;
          await accounts?.getBinding({
            ...resolveScmHostingConnectedAccountPurposeV1({ pluginId: 'happier.scm.forge.github', localId: 'github' }, 'github'),
            signal,
          });
          throw cloneReached;
        },
        putFile: async () => { throw new Error('unexpected target write'); },
        openChannel: () => { throw new Error('unexpected target channel'); },
        ensureWorkspaceRuntime: async () => { throw new Error('unexpected target runtime'); },
      };
      const host = {
        serverId: 'home', installationId: 'installation', machineId: 'machine', custodianAccountId: 'custodian',
        signal, activeServerDir: '/active-server', readMachineMetadata: () => undefined,
        holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder installation'); } },
        adapter: { acquireRunSandbox: async () => 'sandbox', openSessionTarget: async () => target },
        resolveRequesterScmAccounts: async () => scope === 'no account' ? null : requesterAccounts,
      } satisfies Parameters<typeof openWorkflowRunSandbox>[1];
      const clone = openWorkflowRunSandbox({
        runId: 'named-clone', requesterAccountId: scope === 'custodian' ? 'custodian' : 'requester',
        requesterCredentials: { token: 'fixture-token', encryption: null },
        selection: { kind: 'sandbox', configuredSandboxId: 'sandbox', lifecycle: 'fresh',
          presetId: 'preset', provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' } },
        project: { machineId: 'machine', directory: '/chosen/project' },
        projectFiles: { kind: 'git_clone', branch: 'main',
          ...(scope === 'App without proof' ? { gitHubApp: { installationId: 'app-installation', repositoryId: 42 } } : {}),
          source: {
            provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub',
              baseUrl: 'https://github.com' }, repository: { nameWithOwner: repository }, protocol: 'https',
          },
        },
        retainProjectFiles: async () => { throw new Error('named clone must use the authored recipe'); },
        signal,
      }, host);
      if (scope === 'App without proof') {
        // Home admits an App for the requester; a sign-in it can't read names nobody.
        expect(parseActionExecuteFailure(await clone.catch(error => error))).toMatchObject({ ok: false, errorCode: 'requester_unavailable' });
      } else {
        await expect(clone).rejects.toBe(cloneReached);
      }
      expect(requestedAccounts).toEqual(scope === 'requester' || scope === 'custodian' ? [scope] : []);
    },
  );

  it('refuses an implicit clone from a non-repository before provisioning', async () => {
    const invokeReviewedChild: HostReviewedChildPortV1['invoke'] = async () => ({
      ok: true, result: { kind: 'opened', directory: '/chosen/project', noRepository: true, setup: 'notRequired',
        workspace: { workspaceId: 'project', serverId: 'home', machineId: 'machine', rootPath: '/chosen/project' } },
    });
    const provision = vi.fn(() => 'sandbox');
    const request: RunSandboxRequest = {
      runId: 'run', requesterAccountId: 'requester', requesterCredentials: { token: 'requester-token', encryption: null },
      selection: { kind: 'sandbox', configuredSandboxId: 'sandbox', lifecycle: 'fresh',
        presetId: 'preset', provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' } },
      project: { machineId: 'machine', directory: '/chosen/project' },
      invokeProjectFilesSource: invokeReviewedChild, retainProjectFiles: async () => {},
      signal: new AbortController().signal,
    };
    const effect = openWorkflowRunSandbox(request, {
      serverId: 'home', installationId: 'installation', machineId: 'machine',
      signal: request.signal, activeServerDir: '/active-server', readMachineMetadata: () => undefined,
      holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder installation'); } },
      adapter: {
        acquireRunSandbox: async (input) => {
          await input.prepareProjectFiles?.({ kind: 'git_clone' });
          return provision();
        },
        openSessionTarget: async () => { throw new Error('the Sandbox was already provisioned'); },
      },
    });
    const failure = await effect.catch(error => parseActionExecuteFailure(error));
    expect(failure).toMatchObject({ ok: false, errorCode: 'project_files_clone_source_unavailable', error: 'project_files_clone_source_unavailable' });
    expect(provision).not.toHaveBeenCalled();
  });

  it('settles the chosen repository and branch before the provisioner runs', async () => {
    const source = { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub',
      baseUrl: 'https://github.com' }, repository: { nameWithOwner: 'fixture/chosen-project' }, protocol: 'https' };
    const branch = 'refs/heads/chosen-branch';
    const retainProjectFiles = vi.fn(async () => {});
    const invokeProjectFilesSource: HostReviewedChildPortV1['invoke'] = async child => {
      expect(child.input).toMatchObject({
        serverId: 'home', machineId: 'project-machine',
        source: { kind: 'folder', path: '/chosen/project' }, materialization: { kind: 'attach' }, cloneSource: true,
      });
      return { ok: true, result: { kind: 'opened', directory: '/chosen/project/subdir', setup: 'notRequired',
        workspace: { workspaceId: 'project', serverId: 'home', machineId: 'project-machine', rootPath: '/chosen/project' },
        cloneSource: { source, branch },
      } };
    };
    const signal = new AbortController().signal;
    const providerStopped = new Error('provisioning boundary');
    await expect(openWorkflowRunSandbox({
      runId: 'run', requesterAccountId: 'requester', requesterCredentials: { token: 'requester-token', encryption: null },
      selection: { kind: 'sandbox', configuredSandboxId: 'sandbox', lifecycle: 'fresh',
        presetId: 'preset', provisioner: { pluginId: 'example.sandbox', localId: 'sandbox' } },
      project: { machineId: 'project-machine', directory: '/chosen/project' },
      invokeProjectFilesSource, retainProjectFiles, signal,
    }, {
      serverId: 'home', installationId: 'installation', machineId: 'controller',
      signal, activeServerDir: '/active-server', readMachineMetadata: () => undefined,
      holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder installation'); } },
      adapter: {
        acquireRunSandbox: async ({ prepareProjectFiles }) => {
          await prepareProjectFiles?.({ kind: 'git_clone' });
          expect(retainProjectFiles).toHaveBeenCalledExactlyOnceWith({ kind: 'git_clone', source, branch });
          throw providerStopped;
        },
        openSessionTarget: async () => { throw new Error('unexpected Sandbox open'); },
      },
    })).rejects.toBe(providerStopped);
  });
});
