import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
  sealQualifiedConnectedAccountContentEnvelope,
} from '@happier-dev/protocol';
import { QualifiedConnectedAccountCredentialDeleteV4Schema, QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { Credentials } from '@/persistence';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { PreparedPluginDevelopmentActivationGraph } from '@/plugins/authoring/sourceModule';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { listQualifiedConnectedAccountsV4, QualifiedConnectedAccountCredentialConflictError, type deleteQualifiedConnectedAccountCredentialV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ConnectedServiceGroupHomeCleanupScheduler } from './homes/ConnectedServiceGroupHomeCleanupScheduler';
import { resolveConnectedServiceNativeHomeTargetRoot } from './materialize/resolveConnectedServiceNativeHomeTarget';
import { materializeConnectedServiceNativeHomeCredentials } from './stateSharing/materializeConnectedServiceNativeHomeCredentials';
import { ConnectedServiceRuntimeRegistry } from './runtimeRegistry/registry';

import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from './qualifiedConnectedAccountEstablishedRuntimeOwner';
import {
  decideQualifiedConnectedAccountRevocationSettlement,
  revokeQualifiedConnectedAccount,
} from './revokeQualifiedConnectedAccount';

const service = Object.freeze({
  pluginId: 'happier.voice.openai',
  localId: 'openai',
});
const account = Object.freeze({ service, accountId: 'work' });
const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
const createdDirectories: string[] = [];
const createdRegistries: Array<Readonly<{ dispose(): Promise<void> }>> = [];

afterEach(async () => {
  await Promise.all(createdRegistries.splice(0).map(async (registry) => {
    await registry.dispose();
  }));
  await Promise.all(createdDirectories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

async function createHarness(retireOnRelease = false, afterRelease?: () => void) {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-qualified-revoke-'));
  createdDirectories.push(happyHomeDir);
  const entryPath = await realpath(fileURLToPath(new URL('../../../../../packages/plugins/openai/src/manifest.ts', import.meta.url)));
  const rootPath = dirname(dirname(entryPath));
  const contributes = await resolveMergedContributionRegistry({ happyHomeDir });
  // Source tests have no packaged-runtime custody. Admit the real first-party
  // author graph through the same development-source seam as the daemon.
  const graph = {
    module: await import('@happier-dev/plugins-openai/manifest'), candidateScope: {}, rootPath, entryPath,
    sourceAuthority: { kind: 'development', registeredRootId: 'revoke-openai-source', canonicalRoot: rootPath, observedRevision: 0 },
  } satisfies PreparedPluginDevelopmentActivationGraph;
  const registry = await resolveExecutablePluginRuntimeRegistry({
    happyHomeDir,
    pluginIds: [service.pluginId],
    contributes: { ...contributes, activationTargets: contributes.activationTargets.map(target => target.pluginId === service.pluginId
      ? { ...target, devDaemonEntryPath: entryPath } : target) },
    preparedDevelopmentActivationGraphsByPluginId: new Map([[service.pluginId, graph]]),
  });
  createdRegistries.push(registry);
  let generationCurrent = true;
  const credentials: Credentials = {
    token: 'happier-token',
    encryption: {
      type: 'legacy',
      secret: new Uint8Array(32).fill(3),
    },
  };
  const readConfiguration = vi.fn(async () => null);
  const brokerMetadata: { secretLocation?: 'broker' } = {};
  const readCredential = vi.fn(async () => ({
    ref: account,
    authenticationModeId: 'api-key',
    revisionSemantics: 'revisioned' as const,
    credentialRevision,
    configurationRevision: null,
    content: sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential', accountMode: 'plain', payload: { v: 1, values: { token: 'sk-current' } },
      randomBytes: length => new Uint8Array(length),
    }),
    metadata: { scopes: [], ...brokerMetadata },
  }));
  const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: {
      async acquireRuntimeRegistry() {
        return {
          registry,
          source: 'active' as const,
          durableRevision: registry.durableRevision ?? -1,
          release: vi.fn(async () => { if (retireOnRelease) generationCurrent = false; afterRelease?.(); }),
        };
      },
      isRuntimeRegistryCurrent(candidate: typeof registry) {
        return generationCurrent && candidate === registry;
      },
    },
    credentials,
    getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
    readCredential,
    readConfiguration,
    configuration: {
      read: vi.fn(async () => null),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    },
  });
  const deleteCredential = vi.fn(async () => ({ success: true as const }));
  return {
    credentials,
    owner,
    deleteCredential,
    readConfiguration,
    readCredential,
    setGenerationCurrent(value: boolean) {
      generationCurrent = value;
    },
  };
}

describe('revokeQualifiedConnectedAccount', () => {
  it('keeps the Home credential until Account erasure after a remote-only revoke', async () => {
    const harness = await createHarness();
    await expect(revokeQualifiedConnectedAccount({
      account, cleanupGroupReferences: true, token: harness.credentials.token,
      remoteOnlyForErasure: true,
      resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
      establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
    })).resolves.toEqual({ status: 'remote_only', remoteStatus: 'remoteUnsupported' });
    expect(harness.readCredential).toHaveBeenCalled();
    expect(harness.deleteCredential).not.toHaveBeenCalled();
  });

  describe('native-home cleanup', () => {
    let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
    beforeAll(async () => {
      fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
    });
    afterAll(async () => { await fixture?.dispose(); });

    it.each([false, true])('removes only revoked credentials after finite use ends (live=%s)', async live => {
      const harness = await createHarness();
      const root = await mkdtemp(join(tmpdir(), 'happier-revoke-native-home-'));
      createdDirectories.push(root);
      const serviceKey = `${account.service.pluginId}/${account.service.localId}`;
      const catalog = await fixture.registry.acquireAgentCatalogEntry!('codex');
      const descriptor = (await catalog!.getConnectedServiceStateSharingDescriptor!())!;
      const nativeHome = descriptor.nativeHome!;
      const home = resolveConnectedServiceNativeHomeTargetRoot({ activeServerDir: root, nativeHome, agentId: 'codex',
        target: { kind: 'account', account } })!;
      const otherHome = resolveConnectedServiceNativeHomeTargetRoot({ activeServerDir: root, nativeHome, agentId: 'codex',
        target: { kind: 'account', account: { ...account, accountId: 'personal' } } })!;
      const native = join(root, 'unmanaged');
      for (const directory of [home, otherHome, native]) {
        await mkdir(directory, { recursive: true });
        await materializeConnectedServiceNativeHomeCredentials({ targetRoot: directory,
          declaredSecretEntries: descriptor.authIsolation.secretEntries,
          files: { 'auth.json': new TextEncoder().encode(directory === home ? 'selected-B' : 'preserve-A') } });
        await writeFile(join(directory, 'settings.json'), 'deliberate-settings');
        await writeFile(join(directory, 'trust.json'), 'deliberate-trust');
      }
      await symlink(native, join(home, 'inherited-tool-config'), process.platform === 'win32' ? 'junction' : 'dir');
      const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
      if (live) runtimeRegistry.registerRunTarget({ runKey: 'execution_run:finite', pid: 4567, agentId: 'codex',
        materializationKey: 'execution_run:finite', connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [serviceKey]: { source: 'connected', selection: 'profile', profileId: account.accountId },
        } } });
      const cleanup = new ConnectedServiceGroupHomeCleanupScheduler({ activeServerDir: root, runtimeRegistry, hasLiveTarget: () => false });
      await expect(revokeQualifiedConnectedAccount({ account, cleanupGroupReferences: true, token: harness.credentials.token,
        resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
        establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
        cleanupAccountHomes: account => cleanup.scheduleDeletedAccountCleanup({ account }),
      })).resolves.toMatchObject({ status: 'deleted' });
      if (live) {
        expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe('selected-B');
        expect(await cleanup.cleanupPendingDeletedGroupHomes()).toEqual([]);
        runtimeRegistry.unregisterRunKey('execution_run:finite');
        await cleanup.cleanupPendingDeletedGroupHomes();
      }
      await expect(lstat(join(home, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readdir(dirname(dirname(home)))).not.toContain('.quarantine');
      expect((await lstat(join(home, 'inherited-tool-config'))).isSymbolicLink()).toBe(true);
      expect(await readFile(join(home, 'settings.json'), 'utf8')).toBe('deliberate-settings');
      expect(await readFile(join(home, 'trust.json'), 'utf8')).toBe('deliberate-trust');
      for (const directory of [otherHome, native]) {
        expect(await readFile(join(directory, 'auth.json'), 'utf8')).toBe('preserve-A');
        expect(await readFile(join(directory, 'settings.json'), 'utf8')).toBe('deliberate-settings');
        expect(await readFile(join(directory, 'trust.json'), 'utf8')).toBe('deliberate-trust');
      }
    });
  });

  it('revokes the credential in a qualified Agent home while preserving its history', async () => {
    const pluginId = 'acme.agent.native';
    const localId = 'native';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      plugins: [{
        manifest: createPluginManifestV2Fixture({
          id: pluginId,
          hostAccess: {
            required: [{
              id: 'native-home',
              capability: 'environment',
              reason: 'Read the declared native home.',
              scope: { keys: ['NATIVE_HOME'] },
            }],
            optional: [],
          },
          contributes: {
            agents: [{
              id: localId, title: 'Native', primary: 'sessions', runtime: { kind: 'custom' },
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            }],
          },
        }),
        files: {
          'runner.mjs': 'export async function createRuntime() { throw new Error("Unexpected Session open"); }',
          'daemon.mjs': `
            import { createRuntime } from './runner.mjs';
            export function activate(api) {
              api.agents.register('native', createRuntime, {
                sessionRunnerFactory: { module: './runner.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
                connectedAccountLaunch: { stateSharingDescriptor: {
                  nativeHome: { environmentKey: 'NATIVE_HOME', defaultRelativePath: '.native', materializedDirectoryName: 'native-home' },
                  providerSupportStatus: 'supported',
                  config: { supported: true, modes: ['isolated'], entries: [] },
                  state: { supported: true, modes: ['isolated'], entries: [] },
                  authIsolation: { mode: 'materialized_home', secretEntries: ['credential.json'] },
                } },
              });
            }
          `,
        },
      }],
      runtimeOptions: { pluginIds: [pluginId] },
    });
    try {
      const harness = await createHarness();
      const root = await mkdtemp(join(tmpdir(), 'happier-revoke-qualified-agent-home-'));
      createdDirectories.push(root);
      const agentId = `${pluginId}/${localId}`;
      const catalog = await fixture.registry.acquireAgentCatalogEntry!(agentId);
      const descriptor = await catalog?.getConnectedServiceStateSharingDescriptor?.();
      if (!descriptor?.nativeHome) throw new Error('The admitted Agent has no native home');
      const home = resolveConnectedServiceNativeHomeTargetRoot({ activeServerDir: root, agentId,
        nativeHome: descriptor.nativeHome, target: { kind: 'account', account } })!;
      await mkdir(home, { recursive: true });
      await materializeConnectedServiceNativeHomeCredentials({ targetRoot: home,
        declaredSecretEntries: descriptor.authIsolation.secretEntries, files: { 'credential.json': Buffer.from('selected') } });
      await writeFile(join(home, 'history.jsonl'), '{}');
      const cleanup = new ConnectedServiceGroupHomeCleanupScheduler({
        activeServerDir: root, runtimeRegistry: new ConnectedServiceRuntimeRegistry(), hasLiveTarget: () => false,
      });
      await expect(revokeQualifiedConnectedAccount({ account, cleanupGroupReferences: true, token: harness.credentials.token,
        resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
        establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
        cleanupAccountHomes: account => cleanup.scheduleDeletedAccountCleanup({ account }),
      })).resolves.toMatchObject({ status: 'deleted' });
      await expect(lstat(join(home, 'credential.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(home, 'history.jsonl'), 'utf8')).toBe('{}');
    } finally { await fixture.dispose(); }
  });

  it.each(['timeout', 'internal', 'rollback'] as const)('preserves the actual credential-delete disposition after %s at the Home HTTP boundary', async failure => {
    const harness = await createHarness();
    let localCredentialPresent = true;
    let reviewCount = 0;
    let deletionCount = 0;
    const boundaryErrors: unknown[] = [];
    const server = createServer(async (request, response) => {
      try {
        const url = new URL(request.url ?? '/', 'http://fixture');
        if (url.pathname === '/v4/connect/qualified/credential/health') {
          expect(request.method).toBe('PATCH');
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          expect(patch.ref).toEqual(account);
          expect(patch.expectedCredentialRevision).toBe(credentialRevision);
          expect(patch.expectedConfigurationRevision).toBeNull();
          expect(localCredentialPresent).toBe(true);
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify(QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse({
            success: true, credentialRevision, configurationRevision: null,
          })));
          return;
        }
        expect(request.method).toBe('DELETE');
        expect(url.pathname).toBe('/v4/connect/qualified/credential');
        expect(JSON.parse(url.searchParams.get('ref') ?? 'null')).toEqual(account);
        expect(url.searchParams.get('expectedCredentialRevision')).toBe(credentialRevision);
        request.resume();
        if (url.searchParams.get('reviewOnly') === 'true') {
          reviewCount++;
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ status: 'ready' }));
          return;
        }
        deletionCount++;
        if (failure !== 'rollback') localCredentialPresent = false;
        if (failure === 'timeout') return; // The Home commits, then its acknowledgement is lost.
        response.writeHead(failure === 'internal' ? 500 : 503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: failure === 'internal' ? 'internal' : 'database_transaction_conflict_exhausted' }));
      } catch (error) {
        boundaryErrors.push(error);
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'invalid-params' }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP fixture address');
    vi.stubEnv('HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS', '1000');
    try {
      const pending = runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => revokeQualifiedConnectedAccount({
        account, cleanupGroupReferences: true, token: harness.credentials.token,
        resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
        establishedRuntimeOwner: harness.owner,
      }));
      if (failure === 'rollback') await expect(pending).rejects.toMatchObject({ code: 'database_transaction_conflict_exhausted' });
      else await expect(pending).resolves.toEqual({ status: 'outcome_unknown' });
      expect(localCredentialPresent).toBe(failure === 'rollback');
      expect(reviewCount).toBe(1);
      expect(deletionCount).toBe(1);
      expect(boundaryErrors).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('refuses replacement of the presented credential revision while revocation waits for approval', async () => {
    const harness = await createHarness();
    // The public profile HTTP read is the boundary. Its production parser
    // supplies the same presented revision consumed by Settings/describeService.
    const profileTransport = vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { service, accounts: [{
      ref: account, status: 'connected', authenticationModeId: 'api-key', configurationReady: true,
      configurationRevision: null, scopes: [], revisionSemantics: 'revisioned', credentialRevision,
    }] } });
    let presented: Awaited<ReturnType<typeof listQualifiedConnectedAccountsV4>>['accounts'][number] | undefined;
    try {
      presented = (await listQualifiedConnectedAccountsV4({ token: harness.credentials.token, service })).accounts[0];
    } finally {
      profileTransport.mockRestore();
    }
    if (!presented || presented.revisionSemantics !== 'revisioned') throw new Error('Presented credential revision is unavailable');
    const previous = await harness.readCredential();
    harness.readCredential.mockResolvedValue({ ...previous, credentialRevision: 'csr_zyxwvutsrqponmlkjihgfe' });
    // Approval authorizes the presented K, not whichever replacement the daemon
    // finds when consent arrives. All established-runtime logic remains real.
    const reviewedRevoke = {
      account: presented.ref, expectedCredentialRevision: presented.credentialRevision,
      cleanupGroupReferences: false, token: harness.credentials.token,
      resolveV4Support: () => 'advertised' as const,
      resolveRemovalReviewSupport: () => 'advertised' as const,
      establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
    };
    await expect(revokeQualifiedConnectedAccount(reviewedRevoke)).rejects.toMatchObject({ code: 'connect_credential_mutation_superseded' });
    expect(harness.readConfiguration).not.toHaveBeenCalled();
    expect(harness.deleteCredential).not.toHaveBeenCalled();
  });
  it('reviews native custody before any ordinary provider revoke', async () => {
    const harness = await createHarness();
    const reviewError = Object.assign(new Error('Resource review required'), { code: 'managed_resources_review_required' });
    const deleteCredential = vi.fn(async () => { throw reviewError; });
    await expect(revokeQualifiedConnectedAccount({
      account, cleanupGroupReferences: true, token: harness.credentials.token,
      resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
      establishedRuntimeOwner: harness.owner, deleteCredential,
    })).rejects.toBe(reviewError);
    // Configuration is a real server read beneath the established-runtime owner.
    // Revision-only preflight never opens a provider invocation's configuration.
    expect(harness.readConfiguration).not.toHaveBeenCalled();
    expect(deleteCredential).toHaveBeenCalledWith(expect.objectContaining({ deletion: expect.objectContaining({
      expectedCredentialRevision: credentialRevision, reviewOnly: true,
    }) }));
  });
  it('revokes the exact local credential in an emergency without admitting a provider invocation', async () => {
    const harness = await createHarness();
    harness.readConfiguration.mockRejectedValueOnce(new Error('Provider runtime unavailable'));

    await expect(revokeQualifiedConnectedAccount({
      account, cleanupGroupReferences: false, token: harness.credentials.token,
      resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
      emergencyRevoke: true, establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
    })).resolves.toEqual({ status: 'deleted', remoteStatus: 'remoteNotAttempted' });

    expect(harness.readConfiguration).not.toHaveBeenCalled();
    expect(harness.deleteCredential).toHaveBeenCalledWith({
      token: harness.credentials.token,
      deletion: { ref: account, expectedCredentialRevision: credentialRevision, cleanupGroupReferences: false, emergencyRevoke: true },
    });
  });
  it('requires a Broker withdrawal before emergency deletion of its Home credential', async () => {
    const harness = await createHarness();
    const current = await harness.readCredential();
    harness.readCredential.mockResolvedValueOnce({ ...current,
      metadata: { ...current.metadata, secretLocation: 'broker' } });

    await expect(revokeQualifiedConnectedAccount({
      account, cleanupGroupReferences: false, token: harness.credentials.token,
      resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
      emergencyRevoke: true, establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
    })).rejects.toMatchObject({ code: 'connected_account_credential_secret_unavailable' });
    expect(harness.deleteCredential).not.toHaveBeenCalled();
  });
  it('retains newly reported native custody when exact credential CAS follows asynchronous preparation', async () => {
    const harness = await createHarness();
    let retainedResourceAppeared = false;
    let localCredentialPresent = true;
    const readCurrentCredential = harness.readCredential.getMockImplementation();
    if (!readCurrentCredential) throw new Error('Credential network boundary is unavailable');
    // The initial credential-only read precedes review. A real server read in
    // established-runtime preparation then observes unchanged K but new custody.
    harness.readCredential.mockImplementationOnce(readCurrentCredential).mockImplementationOnce(async () => {
      retainedResourceAppeared = true;
      return await readCurrentCredential();
    });
    const resources = [{ managedId: 'native-after-preparation', homeId: 'home-1', custodianAccountId: 'owner-1', intentRevision: 0,
      controller: { machineId: 'controller-1', installationId: 'installation-1' }, provider: { pluginId: 'acme.compute', localId: 'cloud' },
      allocation: 'may-exist' as const, recovery: { reference: 'new-native-resource', reason: 'manual_recovery' } }];
    const reviewError = new QualifiedConnectedAccountCredentialConflictError('managed_resources_review_required', resources);
    const deleteCredential = vi.fn(async (input: Parameters<typeof deleteQualifiedConnectedAccountCredentialV4>[0]) => {
      if (retainedResourceAppeared) throw reviewError;
      if (QualifiedConnectedAccountCredentialDeleteV4Schema.parse(input.deletion).reviewOnly) return { status: 'ready' as const };
      localCredentialPresent = false;
      return { success: true as const };
    });
    await expect(revokeQualifiedConnectedAccount({ account, cleanupGroupReferences: true, token: harness.credentials.token,
      resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'advertised',
      establishedRuntimeOwner: harness.owner, deleteCredential,
    })).rejects.toBe(reviewError);
    expect(reviewError.resources).toEqual(resources);
    expect(localCredentialPresent).toBe(true);
  });
  it('fails closed before the remote revoke leaf when atomic V4 support is absent', async () => {
    const harness = await createHarness();

    await expect(revokeQualifiedConnectedAccount({
      account,
      cleanupGroupReferences: true,
      token: harness.credentials.token,
      resolveV4Support: () => 'absent',
      resolveRemovalReviewSupport: () => 'absent',
      establishedRuntimeOwner: harness.owner,
      deleteCredential: harness.deleteCredential,
    })).rejects.toMatchObject({
      code: 'connected_account_legacy_operation_unsupported',
    });

    expect(harness.deleteCredential).not.toHaveBeenCalled();
  });

  it('runs the current plugin revoke leaf and settles local deletion through exact K credential CAS', async () => {
    const harness = await createHarness();

    await expect(revokeQualifiedConnectedAccount({
      account,
      cleanupGroupReferences: true,
      token: harness.credentials.token,
      resolveV4Support: () => 'advertised',
      resolveRemovalReviewSupport: () => 'absent',
      establishedRuntimeOwner: harness.owner,
      deleteCredential: harness.deleteCredential,
    })).resolves.toEqual({
      status: 'deleted',
      remoteStatus: 'remoteUnsupported',
    });

    expect(harness.deleteCredential).toHaveBeenCalledOnce();
    expect(harness.deleteCredential).toHaveBeenCalledWith({
      token: 'happier-token',
      deletion: {
        ref: account,
        expectedCredentialRevision: credentialRevision,
        cleanupGroupReferences: true,
      },
    });
  });

  it.each([false, true])('settles a retired runtime revoke while preserving local cancellation (%s)', async cancelled => {
    const cancellation = new AbortController();
    const harness = await createHarness(true, () => { if (cancelled) cancellation.abort(); });
    const result = revokeQualifiedConnectedAccount({
      account, cleanupGroupReferences: false, token: harness.credentials.token,
      resolveV4Support: () => 'advertised', resolveRemovalReviewSupport: () => 'absent',
      establishedRuntimeOwner: harness.owner, deleteCredential: harness.deleteCredential,
      signal: cancellation.signal,
    });
    if (cancelled) {
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      expect(harness.deleteCredential).not.toHaveBeenCalled();
      return;
    }
    await expect(result).resolves.toEqual({ status: 'deleted', remoteStatus: 'remoteUnsupported' });
    expect(harness.deleteCredential).toHaveBeenCalledWith({ token: harness.credentials.token,
      deletion: { ref: account, expectedCredentialRevision: credentialRevision, cleanupGroupReferences: false } });
  });

  it('does not delete after the plugin generation becomes stale', async () => {
    const harness = await createHarness();
    harness.setGenerationCurrent(false);

    await expect(revokeQualifiedConnectedAccount({
      account,
      cleanupGroupReferences: false,
      token: harness.credentials.token,
      resolveV4Support: () => 'advertised',
      resolveRemovalReviewSupport: () => 'absent',
      establishedRuntimeOwner: harness.owner,
      deleteCredential: harness.deleteCredential,
    })).rejects.toThrow();

    expect(harness.deleteCredential).not.toHaveBeenCalled();
  });

  it('keeps outcome-unknown revocation separate from guarded local deletion', () => {
    expect(decideQualifiedConnectedAccountRevocationSettlement({
      status: 'outcomeUnknown',
      diagnostic: {
        code: 'remote_outcome_unknown',
        severity: 'error',
        message: 'Remote revocation could not be settled.',
      },
    })).toEqual({ status: 'outcome_unknown' });
  });
});
