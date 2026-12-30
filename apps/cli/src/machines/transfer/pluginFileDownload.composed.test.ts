import { bindTransferEnvelope } from '@happier-dev/transfers';
import { startAdmittedTransferTcpProxy } from './admittedTransferTcpProxy.testkit';
import { setup as setupApprovedTransfer } from './approvedTransferCustody.testkit';
import { createHash } from 'node:crypto';
import { executeGithubCiAction } from '../../../../../packages/plugins/scm-github/src/actions/operations';
import { executeGithubReleaseOperationV1 } from '../../../../../packages/plugins/scm-github/src/releases/operations';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { getHappierTempRoot, readHappierTempDirOwner } from '@happier-dev/cli-common/tempDirs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginApi } from '@happier-dev/plugin-sdk';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { createDatabaseActions } from '../../../../../packages/plugins/database-workbench/src/actions';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import { activate as activateGithub } from '../../../../../packages/plugins/scm-github/src/activate';
import { createStubGithubTransport } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { FilesystemDownloadOutputSchema, FilesystemUploadOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createFiniteUploadSender } from '@happier-dev/transfers/node';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createPluginInvocationServicesFactory, createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { createPreparedFilesystemTransferClient } from './preparedFilesystemTransferClient';
import { buildDirectTransferImportSessionEndpointPath, requestDirectPeerTransferToFile, startDirectPeerTransferServer } from './directPeerTransport';
import * as exports from './prepareWorkspaceFileExport';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('gives finalized finite bytes only to the same admitted mounted Action and records its final result', async () => {
  const id = 'external.action-upload-fixture';
  const localId = 'import';
  const bytes = Uint8Array.of(0, 255, 7, 9);
  const source = { sourceId: 'picked-file', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const plugin = definePlugin({ id, version: '1.0.0', actions: { [localId]: {
    title: 'Import', execution: { target: 'daemon' }, dangerLevel: 'writesLocal', scopes: ['global'], surfaces: ['ui'],
    confirmation: { title: 'Import?' }, confirmationWhen: { presentUserUi: false },
    operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
    inputSchema: { type: 'object', additionalProperties: false, required: ['source'], properties: { source: {
      type: 'object', additionalProperties: false, required: ['sourceId', 'sizeBytes', 'sha256'], properties: {
        sourceId: { type: 'string' }, sizeBytes: { type: 'integer' }, sha256: { type: 'string' },
      } } } },
    async run(value, context) {
      const { source: received } = value as { source: typeof source };
      if (!context.services.fs.receiveUpload) throw new Error('The admitted Action did not receive file custody.');
      const uploaded = await context.services.fs.receiveUpload(received);
      return { digest: createHash('sha256').update(uploaded).digest('hex') };
    },
  } } });
  const fixture = await setupApprovedTransfer(false, false, false, {
    manifest: createPluginManifestV2Fixture({ id, contributes: { actions: plugin.manifest.contributes.actions, ui: {
      renderers: [{ id: 'preview', kind: 'declarative', root: { kind: 'text', text: 'Upload' } }],
      views: [{ id: 'upload', container: 'appPage', target: { kind: 'app' }, renderer: 'preview' }],
    } } }),
    files: { 'daemon.mjs': 'export function activate() {}' },
    instantiateCommittedModule: () => plugin,
  });
  try {
    const response = await fixture.invokeMountedDownload(id, localId, 'upload', { source }, source.sourceId);
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
    if (!response.ok) throw new Error(response.code);
    const receipt = FilesystemUploadOutputSchema.parse(response.result);
    if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected Action upload receipt');
    expect(receipt.sourceId).toBe(source.sourceId);
    expect((await fixture.list()).items).toMatchObject([{ operationId: receipt.operationId, state: 'running' }]);
    expect((await fixture.list('alice')).items).toEqual([]);
    const path = buildDirectTransferImportSessionEndpointPath(receipt.prepared.uploadId);
    const admission = { homeId: 'srv_transfer_custody', accountId: 'bob', grantId: receipt.prepared.uploadId };
    const sender = createFiniteUploadSender(receipt.prepared, admission);
    const chunk = { path: `${path}/chunks/0`, t: 'prepared_machine_transfer_v1', httpMethod: 'PUT', body: await sender.prepareChunk(0, bytes) } as const;
    const refused = await fixture.lifecycle.requestPreparedTransfer(chunk, { ...admission, accountId: 'alice' });
    expect(JSON.parse(refused.body)).toMatchObject({ success: false });
    const accepted = await fixture.lifecycle.requestPreparedTransfer(chunk, admission);
    expect(JSON.parse(accepted.body)).toMatchObject({ success: true });
    const finalized = await fixture.lifecycle.requestPreparedTransfer({ path: `${path}/finalize`, t: 'prepared_machine_transfer_v1',
      httpMethod: 'POST', body: await sender.prepareFinalize() }, admission);
    expect(JSON.parse(finalized.body)).toMatchObject({ success: true, sha256: source.sha256 });
    expect(await fixture.read(receipt.operationId)).toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: { digest: source.sha256 } } });
    expect((await fixture.lifecycle.activity.read()).items).toEqual([]);
  } finally { await fixture.close(); }
});

describe('admitted plugin file download', () => {
  it('delivers the exact CSV from a mounted Workbench Save confirmation to its requester', async () => {
    const id = 'happier.database';
    const localId = databaseActionLocalIdV1(DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1);
    const workbench = definePlugin({ id, version: '1.0.0', actions: { [localId]: createDatabaseActions({})[localId]! } });
    const fixture = await setupApprovedTransfer(false, false, false, {
      manifest: createPluginManifestV2Fixture({ id, contributes: {
        actions: workbench.manifest.contributes.actions,
        ui: {
          renderers: [{ id: 'database-page', kind: 'declarative', root: { kind: 'text', text: 'Database' } }],
          views: [{ id: 'workbench', container: 'appPage', target: { kind: 'app' }, renderer: 'database-page' }],
        },
      } }),
      files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => workbench,
    });
    try {
      const csv = 'name\r\n"Élodie,""東京"""';
      const receivedPath = join(fixture.directory, 'database-rows.csv');
      const response = await fixture.invokeMountedDownload(id, localId, 'workbench', {
        format: 'csv', destination: { destinationId: 'browser-receiver' },
        result: {
          columns: [{ name: 'name', nativeType: 'text', semanticType: 'text' }],
          rows: [{ cells: [{ type: 'text', value: 'Élodie,"東京"' }] }],
          completeness: { complete: false, reason: 'page' },
        },
      });
      if (!response.ok) throw new Error(response.code);
      const receipt = FilesystemDownloadOutputSchema.parse(response.result);
      expect(receipt.status, JSON.stringify(receipt)).toBe('accepted');
      if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected a browser transfer receipt');
      expect(receipt.destinationId).toBe('browser-receiver');
      expect((await fixture.list()).items).toMatchObject([{ operationId: receipt.operationId, state: 'running' }]);
      expect((await fixture.list('alice')).items).toEqual([]);
      const receiver = createPreparedFilesystemTransferClient({
        executeAction: async () => ({ ok: true, result: receipt }),
        openMachineTunnel: async () => {
          const admission = { homeId: 'srv_transfer_custody', accountId: 'bob', grantId: 'receiver' };
          const proxy = await startAdmittedTransferTcpProxy(() => fixture.lifecycle.resolveFiniteTransferApplicationTarget(
            admission.grantId, new AbortController().signal, admission));
          return { ...proxy, finiteAdmission: admission };
        },
      });
      expect(await receiver.download({ targetMachineId: 'machine', rootPath: fixture.directory, path: 'selected-rows', asZip: false,
        destinationId: 'browser-receiver', destinationPath: receivedPath })).toMatchObject({ success: true, status: 'completed' });
      expect(await readFile(receivedPath, 'utf8')).toBe(csv);
      expect(await fixture.read(receipt.operationId)).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await fixture.close(); }
  });

  it('runs the registered release download through native approval and operation acceptance until receiver ACK', async () => {
    const localId = 'github/releases/asset-download';
    const bytes = new Uint8Array([0, 255, 137, 80, 78, 71, 0]);
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;
    const github = createStubGithubTransport({
      respond: request => {
        expect(new Headers(request.headers).get('authorization')).toBe('Bearer fixture-bob-github');
        const path = new URL(request.url).pathname;
        if (path === '/repos/acme/widgets') return { status: 200, body: { id: 42, full_name: 'acme/widgets', private: true } };
        if (path === '/repos/acme/widgets/releases/7') return { status: 200, body: { id: 7, tag_name: 'v7', target_commitish: 'main',
          name: 'Release 7', body: 'Notes', draft: false, prerelease: false, created_at: '2026-10-24T00:00:00Z',
          updated_at: '2026-10-24T00:00:00Z', published_at: '2026-10-24T00:00:00Z',
          html_url: 'https://github.com/acme/widgets/releases/tag/v7', assets: [] } };
        if (path === '/repos/acme/widgets/releases/7/assets') return { status: 200, body: [{ id: 71, name: 'asset.bin',
          size: bytes.length, state: 'uploaded', content_type: 'application/octet-stream', download_count: 0 }] };
        if (path === '/repos/acme/widgets/releases/assets/71') return { status: 200, rawBody: bytes };
        return undefined;
      } });
    const account = { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: 'bob-release-account' };
    const credentialRevision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
    const readRequesterHome = (url: URL) => {
      if (url.pathname === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
          purpose: { consumer: { pluginId: GITHUB_MANIFEST.id, localId }, purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE },
          target: { kind: 'account', account },
        }] } } },
      } };
      if (url.pathname === '/v4/connect/qualified/configuration') return { status: 404, data: null };
      if (url.pathname === '/v4/connect/qualified/accounts') return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({
        service: account.service, accounts: [{ ref: account, status: 'connected', authenticationModeId: 'fine-grained-pat',
          revisionSemantics: 'revisioned', credentialRevision, configurationReady: true, configurationRevision: null, scopes: [] }],
      }) };
      if (url.pathname === '/v4/connect/qualified/credential') return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account, authenticationModeId: 'fine-grained-pat', revisionSemantics: 'revisioned', credentialRevision,
        configurationRevision: null, metadata: { scopes: [] }, content: { t: 'plain', v: { v: 1, values: { token: 'fixture-bob-github' } } },
      }) };
      return undefined;
    };
    // The full manifest's packaged Resources belong to the same physical source
    // inventory as its daemon entry. Preserve their real bytes, not dummy assets.
    const resourceFiles = Object.fromEntries(await Promise.all(GITHUB_MANIFEST.contributes.resources.flatMap(resource =>
      'path' in resource ? [(async () => [resource.path,
        await readFile(new URL(`../../../../../packages/plugins/scm-github/${resource.path}`, import.meta.url))] as const)()] : [])));
    const fixture = await setupApprovedTransfer(false, false, false, {
      manifest: GITHUB_MANIFEST,
      files: { ...resourceFiles, [GITHUB_MANIFEST.entrypoints.daemon]: 'export function activate() {}' },
      // Module loading and GitHub HTTP/credentials are the fixture boundaries. The actual registered
      // release handler, filesystem service, native publisher, approvals and operation runner stay real.
      instantiateCommittedModule: () => ({ activate(api: PluginApi) {
        return activateGithub({ ...api, actions: { ...api.actions, register(id, handler) {
          api.actions.register(id, (input, context) => handler(input, { ...context, services: { ...context.services,
            http: github.context.services.http } }));
        } } });
      } }),
    }, async happyHomeDir => {
      const installed = await loadInstalledPlugins({ happyHomeDir });
      expect(installed.loadedPlugins.map(plugin => plugin.pluginId)).toEqual([GITHUB_MANIFEST.id]);
      // This is the real bundled declaration's reference-universe classification,
      // not source authority: GitHub retains the installed loader's physical path,
      // source spec, committed generation and the normal startup invocation owner.
      const bundled = loadCurrentBundledPluginLocatorResult();
      return createResolvedContributionRegistry(projectLoadedPluginContributes({ provenance: 'first_party',
        loadResult: { ...installed, loadedPlugins: [
          ...bundled.loadedPlugins.filter(plugin => plugin.pluginId !== GITHUB_MANIFEST.id),
          ...installed.loadedPlugins,
        ] },
      }));
    }, readRequesterHome);
    let tunnel: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>> | undefined;
    const primaryFailures: unknown[] = [];
    try {
      const request = await fixture.invoke('action.invoke', { action: { pluginId: GITHUB_MANIFEST.id, localId },
        input: { repository, repositoryId: '42', releaseId: '7', assetId: '71', destination: { destinationId: 'release-receiver' } } },
      'release-download', 'bob', 'agent');
      expect(request, JSON.stringify({ request, diagnostics: fixture.readActionPhaseDiagnostics() }))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(github.requests).toHaveLength(0);
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
      const decided = await fixture.approve('alice');
      expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { execution: { ok: true, result: { success: true, status: 'accepted' } } } });
      if (!decided.ok || !decided.result || typeof decided.result !== 'object' || !('execution' in decided.result)
        || !decided.result.execution || typeof decided.result.execution !== 'object' || !('result' in decided.result.execution)) throw new Error('Expected admitted release receipt');
      const receipt = FilesystemDownloadOutputSchema.parse(decided.result.execution.result);
      if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected real release operation acceptance');
      expect((await fixture.list()).items).toMatchObject([{ operationId: receipt.operationId, state: 'running' }]);
      expect((await fixture.list('alice')).items).toEqual([]);
      const admission = { homeId: 'srv_transfer_custody', accountId: 'bob', grantId: receipt.prepared.transferId };
      tunnel = await startAdmittedTransferTcpProxy(() => fixture.lifecycle.resolveFiniteTransferApplicationTarget(
        admission.grantId, new AbortController().signal, admission));
      const { localPort } = tunnel;
      const endpointCandidates = receipt.prepared.endpointCandidates.map(candidate => {
        const url = new URL(candidate.url); url.hostname = '127.0.0.1'; url.port = String(localPort);
        return { ...candidate, url: url.toString() };
      });
      const destinationPath = join(fixture.directory, 'release.bin');
      const received = await requestDirectPeerTransferToFile({ transferId: receipt.prepared.transferId, endpointCandidates, destinationPath,
        envelope: bindTransferEnvelope(admission),
        expectedSizeBytes: receipt.prepared.sizeBytes, expectedManifestHash: receipt.prepared.manifestHash });
      expect(await readFile(destinationPath)).toEqual(Buffer.from(bytes));
      expect(await fixture.read(receipt.operationId, false)).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      const endpoint = endpointCandidates[0]!;
      expect((await fetch(`${endpoint.url}/complete`, { method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${endpoint.authorizationToken}` },
        body: JSON.stringify({ success: true, destinationId: receipt.destinationId, sizeBytes: received.sizeBytes, manifestHash: received.manifestHash }) })).ok).toBe(true);
      expect(await fixture.read(receipt.operationId)).toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: { status: 'completed' } } });
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } catch (error) {
      primaryFailures.push(error);
      throw error;
    } finally {
      const activationFacts = fixture.readProviderActivationFacts();
      const cleanupFailures: unknown[] = [];
      try { await tunnel?.close(); await fixture.close(); } catch (error) { cleanupFailures.push(error); }
      if (cleanupFailures.length) throw new AggregateError([...primaryFailures, ...cleanupFailures],
        `Registered release download cleanup failed; activation facts: ${JSON.stringify(activationFacts)}`);
    }
  });
  it.each([
    { kind: 'release', mode: 'direct', endpoint: 'releases/assets/71', name: 'asset.bin' },
    { kind: 'release', mode: 'redirected', endpoint: 'releases/assets/71', name: 'asset.bin' },
    { kind: 'artifact', mode: 'redirected', endpoint: 'actions/artifacts/51/zip', name: 'artifact-51.zip' },
    { kind: 'log', mode: 'direct', endpoint: 'actions/jobs/91/logs', name: 'job-91.log' },
    { kind: 'release', mode: 'wrong size', endpoint: 'releases/assets/71', name: 'asset.bin' },
    { kind: 'release', mode: 'stop', endpoint: 'releases/assets/71', name: 'asset.bin' },
  ] as const)('streams $kind acquisition into native staging ($mode)', async ({ kind, mode, endpoint, name }) => {
    const bytes = Buffer.alloc(33 * 1024 * 1024, 137);
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' } as const;
    const destination = { destinationId: 'file-receiver' };
    const repositoryPath = '/repos/acme/widgets';
    const mediaPath = repositoryPath + '/' + endpoint;
    const headSha = 'a'.repeat(40);
    const storageOrigin = 'https://storage.example.test';
    const authorization: Array<string | undefined> = [];
    const abort = new AbortController();
    const closed = Promise.withResolvers<void>();
    const server = createServer((request, response) => {
      authorization.push(request.headers.authorization);
      if (request.url === mediaPath && mode === 'redirected') {
        response.writeHead(302, { location: `${storageOrigin}/asset` }).end();
      } else if (mode === 'stop') {
        response.once('close', closed.resolve);
        response.writeHead(200).write(bytes.subarray(0, 1024));
      } else {
        response.writeHead(200, { 'content-length': bytes.length }).end(bytes);
      }
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTP test address');
    const media = createFetchPluginHttpRuntime((url, options) => fetch(
      `http://127.0.0.1:${address.port}${new URL(url).pathname}`, options));
    const isMedia = (url: string) => new URL(url).pathname === mediaPath || new URL(url).origin === storageOrigin;
    const github = createStubGithubTransport({ signal: abort.signal,
      nativeMaterialization: { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' } },
      respond: request => {
        const path = new URL(request.url).pathname;
        if (path === repositoryPath) return { status: 200, body: { id: 42, full_name: repository.repository, private: true } };
        if (path === repositoryPath + '/releases/7/assets') return { status: 200, body: [{ id: 71, name: 'asset.bin',
          size: bytes.length + (mode === 'wrong size' ? 1 : 0), state: 'uploaded', content_type: 'application/octet-stream' }] };
        if (path === repositoryPath + '/actions/runs/81') return { status: 200, body: { id: 81, run_attempt: 2,
          head_sha: headSha, repository: { full_name: repository.repository } } };
        if (path === repositoryPath + '/actions/artifacts/51') return { status: 200, body: { id: 51, expired: false, workflow_run: { id: 81 } } };
        if (path === repositoryPath + '/actions/jobs/91') return { status: 200, body: { id: 91, run_id: 81, run_attempt: 2,
          head_sha: headSha, name: 'build', status: 'completed', conclusion: 'success', steps: [] } };
        throw new Error('Unexpected provider request');
      } });
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const { services } = github.context;
    const entered = Promise.withResolvers<void>();
    let stagedPath: string | undefined;
    let disposals = 0;
    try {
      const context = { ...github.context, services: {
        ...services,
        http: {
          ...services.http,
          request: (request, options) => isMedia(request.url) ? media.request(request, options) : services.http.request(request, options),
          async requestStream(request, options) {
            const response = await media.requestStream!(request, options);
            if (mode === 'stop' || mode === 'wrong size') {
              const root = getHappierTempRoot();
              const staging = (await readdir(root)).map(name => join(root, name)).filter(directory => {
                const owner = readHappierTempDirOwner(directory);
                return owner?.pid === process.pid && owner.purpose === 'file-download-source';
              });
              expect(staging).toHaveLength(1);
              stagedPath = join(staging[0]!, 'payload');
              expect((await stat(stagedPath)).isFile()).toBe(true);
            }
            entered.resolve();
            return response;
          },
          async prepareRead(request, options) {
            if (!isMedia(request.url)) return services.http.prepareRead(request, options);
            return { async request(options) { entered.resolve(); return media.request(request, options); }, async dispose() {} };
          },
        },
        fs: { ...services.fs, prepareDownload: (input, options) => exports.prepareAcquiredFileDownload({
          lifecycle, input, signal: options?.signal, retirementSignal: new AbortController().signal,
          sourceId: 'release', operationId: 'operation', requesterAccountId: 'requester',
          assertCurrentAuthority: async () => {}, onDispose: async () => { disposals++; },
        }) },
      } } satisfies typeof github.context;
      const result = kind === 'release'
        ? executeGithubReleaseOperationV1('downloadAsset', { repository, repositoryId: '42', releaseId: '7', assetId: '71', destination }, context)
        : kind === 'artifact'
          ? executeGithubCiAction('downloadArtifact', { repository, runId: '81', artifactId: '51', destination }, context)
          : executeGithubCiAction('downloadJobLog', { repository, runId: '81', jobId: '91', destination }, context);
      if (mode === 'stop') {
        await Promise.race([entered.promise, result]);
        abort.abort();
        expect(await result).toMatchObject({ success: false, status: 'cancelled' });
        await closed.promise;
      } else if (mode === 'wrong size') {
        expect(await result).toMatchObject({ success: false, status: 'failed', errorCode: 'file_download_size_mismatch' });
      } else {
        expect(await result).toMatchObject({ success: true, status: 'accepted', prepared: {
          name, sizeBytes: bytes.length, manifestHash: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        } });
        expect(authorization).toEqual(mode === 'redirected' ? ['Bearer fixture', undefined] : ['Bearer fixture']);
      }
      if (mode === 'stop' || mode === 'wrong size') {
        expect(lifecycle.getState().publishedTransferCount).toBe(0);
        expect(disposals).toBe(1);
        expect(stagedPath).toBeDefined();
        await expect(stat(stagedPath!)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await lifecycle.stop();
    }
  });
  it('retracts a publication when caller cancellation wins while the native listener is opening', async () => {
    let listening!: () => void;
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { listening = resolve; });
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'],
      // Listener placement is the physical boundary; publication/cleanup remain real.
      startServer: async params => { enter(); await gate; return await startDirectPeerTransferServer(params); } });
    const caller = new AbortController();
    let released = 0;
    const publication = exports.prepareAcquiredFileDownload({ lifecycle,
      input: { name: 'asset.bin', bytes: new Uint8Array([0, 255]), destination: { destinationId: 'held' } },
      sourceId: 'request', operationId: 'admitted-operation', requesterAccountId: 'account', retirementSignal: new AbortController().signal,
      signal: caller.signal, assertCurrentAuthority: async () => {}, onDispose: async () => { released++; } });
    try {
      await entered;
      caller.abort();
      listening();
      expect(await publication).toMatchObject({ success: false, status: 'cancelled' });
      expect(lifecycle.getState().publishedTransferCount).toBe(0);
      expect(released).toBe(1);
    } finally { listening(); await publication; await lifecycle.stop(); }
  });
  it.each([
    { surface: 'plugin', dangerLevel: 'writesLocal', allowed: true },
    { surface: 'ui', dangerLevel: 'writesLocal', approvalContextOwnsOperation: true, allowed: true },
    { surface: 'agent', dangerLevel: 'writesLocal', allowed: true },
    { surface: 'mcp', dangerLevel: 'writesLocal', allowed: true },
    { surface: 'plugin', dangerLevel: 'safe', allowed: false },
    { surface: 'plugin', dangerLevel: 'writesLocal', readOnly: true, allowed: false },
    { surface: 'plugin', dangerLevel: 'writesLocal', wrongDestination: true, allowed: false },
    { surface: 'plugin', dangerLevel: 'writesLocal', retire: true, allowed: true },
    { surface: 'plugin', dangerLevel: 'writesLocal', revoke: true, allowed: true },
    { surface: 'plugin', dangerLevel: 'writesLocal', runnerCancelled: true, allowed: true },
  ] as const)('retains exact admitted publication (%j)', async scenario => {
    const { surface, dangerLevel, allowed } = scenario;
    const directory = await mkdtemp(join(tmpdir(), 'happier-plugin-download-'));
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const bytes = new Uint8Array([0, 255, 137, 80, 78, 71, 0]);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const destination = { destinationId: 'held-receiver' };
    const factory = createPluginInvocationServicesFactory({ loggerSink: { write() {} },
      filesystemRoots: { pluginData: directory, workspace: directory, projects: new Map() } });
    let approvals = 0;
    let publicationSignal: AbortSignal | undefined;
    let accountCurrent = true;
    const operationAcceptance = { operationId: 'approved-file-operation', accept: vi.fn() };
    const operationOwnerUpdate = { update: vi.fn() };
    const registry = createTargetActionInvocationRegistry({ readMachineLocalDatabaseAgentLevel: async () => undefined,
      actions: [{ pluginId: 'external.download-fixture', pluginVersion: '1.0.0', occurrenceId: 'download-generation' as PluginRuntimeOccurrenceId,
        sourceCustody: createManagedPluginSourceCustody('download-fixture'), localId: 'download',
        definition: { id: 'download', dangerLevel, ...('readOnly' in scenario ? { readOnly: scenario.readOnly } : {}), scopes: ['global'], surfaces: ['ui', 'plugin', 'agent', 'mcp'],
          confirmationWhen: { presentUserUi: false }, inputSchema: { type: 'object', additionalProperties: false,
            required: ['destination'], properties: { destination: { type: 'object', additionalProperties: false,
              required: ['destinationId'], properties: { destinationId: { type: 'string', minLength: 1 } } } } } },
        handler: async (_input, context) => {
          publicationSignal = context.signal;
          return await context.services.fs.prepareDownload({ name: 'asset.bin', bytes,
            destination: 'wrongDestination' in scenario ? { destinationId: 'not-admitted' } : destination }, { signal: context.signal });
        } }],
      resolveHostBinding: createTargetActionHostBindingResolver({ createServiceBinding: (occurrenceId, id, requests) =>
        createPluginInvocationServiceBinding(occurrenceId, id) }),
      resolveAuthorizationFacts: action => ({ generation: { targetGeneration: action.occurrenceId, desiredGeneration: action.occurrenceId,
        appliedGeneration: action.occurrenceId }, resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
      createServices: factory,
      readCurrentPluginOccurrenceId: () => 'download-generation',
    });
    try {
      const preparation = await registry.prepare({ pluginId: 'external.download-fixture', localId: 'download', input: { destination }, surface,
        invocationAuthority: surface === 'plugin' || surface === 'ui' ? 'present_user' : 'account_automation',
        approvalContext: { runtimeAccountId: 'account', actionRequestId: 'download-request',
          ...('approvalContextOwnsOperation' in scenario ? { operationAcceptance, operationOwnerUpdate } : {}),
          prepareFileDownload: async (input, options) => {
            if ('approvalContextOwnsOperation' in scenario && (!options.operationAcceptance || !options.operationOwnerUpdate)) {
              return { success: false, status: 'failed', errorCode: 'filesystem_transfer_custody_required', error: 'File download custody is unavailable.' };
            }
            return await exports.prepareAcquiredFileDownload({ lifecycle, input,
              sourceId: 'download-request', operationId: options.operationAcceptance?.operationId ?? 'admitted-operation',
              requesterAccountId: 'account', retirementSignal: options.retirementSignal,
              assertCurrentAuthority: async () => { if (!accountCurrent) throw new Error('Account authority retired'); } });
          } },
        requestCurrentIntent: async ({ fingerprint }) => { approvals++; return { status: 'approved', fingerprint }; },
      });
      const operation = new AbortController();
      if ('runnerCancelled' in scenario) operation.abort();
      const result = preparation.kind === 'settled' ? preparation.result : await preparation.run({ signal: operation.signal });
      if ('runnerCancelled' in scenario) {
        expect(result.status).not.toBe('executed');
        expect(lifecycle.getState().publishedTransferCount).toBe(0);
        return;
      }
      if (!allowed) {
        expect(result).toMatchObject({ status: 'executed', value: { success: false, status: 'failed', errorCode: 'filesystem_transfer_custody_required' } });
        expect(lifecycle.getState().publishedTransferCount).toBe(0);
        return;
      }
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'executed', value: { success: true, status: 'accepted', destinationId: destination.destinationId } });
      expect(approvals).toBe(surface === 'plugin' || surface === 'ui' ? 0 : 1);
      expect(publicationSignal?.aborted).toBe(true);
      expect(lifecycle.getState().publishedTransferCount).toBe(1);
      if (result.status !== 'executed') throw new Error('Expected accepted source');
      const receipt = FilesystemDownloadOutputSchema.parse(result.value);
      if ('approvalContextOwnsOperation' in scenario) {
        expect(receipt).toMatchObject({ operationId: operationAcceptance.operationId });
      }
      expect(JSON.stringify(receipt)).not.toContain('137,80');
      if ('retire' in scenario) registry.dispose();
      if ('revoke' in scenario) accountCurrent = false;
      const receiver = createPreparedFilesystemTransferClient({ executeAction: async () => ({ ok: true, result: receipt }),
        openMachineTunnel: async () => {
          const admission = { homeId: 'home', accountId: 'account', grantId: 'receiver' };
          const proxy = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(
            admission.grantId, new AbortController().signal, admission));
          return { ...proxy, finiteAdmission: admission };
        } });
      const downloaded = await receiver.download({ targetMachineId: 'machine', rootPath: directory, path: 'unused', asZip: false,
        destinationId: destination.destinationId, destinationPath: join(directory, 'received.bin') });
      if ('retire' in scenario || 'revoke' in scenario) expect(downloaded).toMatchObject({ success: false, status: 'failed' });
      else {
        expect(downloaded).toMatchObject({ success: true, status: 'completed', sha256 });
        expect(await readFile(join(directory, 'received.bin'))).toEqual(Buffer.from(bytes));
      }
      expect(lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { registry.dispose(); await lifecycle.stop(); await rm(directory, { recursive: true, force: true }); }
  });
});
