import { bindTransferEnvelope } from '@happier-dev/transfers';
import { startAdmittedTransferTcpProxy } from './admittedTransferTcpProxy.testkit';
import { setup, DOWNLOAD_PLUGIN_ID } from './approvedTransferCustody.testkit';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilesystemDownloadOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPreparedFilesystemTransferClient } from './preparedFilesystemTransferClient';
import { requestDirectPeerTransferToFile } from './directPeerTransport';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('installed filesystem Action operation custody', () => {
  it('downloads stored Session media through the installed physical custodian Account Action', async () => {
    const fixture = await setup(false);
    try {
      const bytes = Buffer.from([26, 69, 223, 163, 0, 255, 128, 1]);
      await writeFile(join(fixture.directory, 'recording.webm'), bytes);
      let admission: unknown;
      const client = createPreparedFilesystemTransferClient({
        executeAction: async (actionId, input) => {
          if (actionId !== 'daemon.filesystem.download') throw new Error(`Unexpected Action: ${actionId}`);
          const result = await fixture.invoke(actionId, input, 'stored-recording-download', 'alice', 'ui');
          admission = result;
          return result;
        },
        openMachineTunnel: async () => {
          const admission = { homeId: 'srv_transfer_custody', accountId: 'alice', grantId: 'receiver' };
          const proxy = await startAdmittedTransferTcpProxy(() => fixture.lifecycle.resolveFiniteTransferApplicationTarget(
            admission.grantId, new AbortController().signal, admission));
          return { ...proxy, finiteAdmission: admission };
        },
      });
      const downloaded = await client.download({ targetMachineId: 'machine', rootPath: fixture.directory, path: 'recording.webm', asZip: false,
        destinationId: 'stored-recording-viewer', destinationPath: join(fixture.directory, 'playback.webm') });
      expect(admission, JSON.stringify(admission)).toMatchObject({ ok: true, result: { success: true, status: 'accepted' } });
      expect(downloaded).toMatchObject({ success: true, status: 'completed', destinationId: 'stored-recording-viewer', sizeBytes: bytes.length });
      expect(await readFile(join(fixture.directory, 'playback.webm'))).toEqual(bytes);
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await fixture.close(); }
  });
  it.each(['agent deferred approval', 'present-person Account Action'] as const)('completes a physical provider download as its original requester through %s until receiver ACK', async ingress => {
    const fixture = await setup(false, true, true);
    let tunnel: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>> | undefined;
    let executionFailureCode: string | null = null;
    let downloadStatus: string | null = null;
    try {
      const destination = { destinationId: 'provider-reader' };
      const presentPerson = ingress === 'present-person Account Action';
      // The UI's no-mount provider entry uses the original Account Action;
      // raw structured RPC requires a real mounted or host-presented caller.
      const requested = await fixture.invoke('action.invoke', { action: { pluginId: DOWNLOAD_PLUGIN_ID, localId: 'download' },
        input: { destination } }, 'provider-download', 'bob', presentPerson ? 'ui' : 'agent');
      if (!requested.ok) executionFailureCode = requested.errorCode ?? null;
      if (presentPerson && requested.ok) {
        const native = FilesystemDownloadOutputSchema.safeParse(requested.result);
        if (native.success) {
          downloadStatus = native.data.status;
          if (!native.data.success) executionFailureCode = native.data.errorCode ?? null;
        } else if (ActionApprovalRequestCreatedResultSchema.safeParse(requested.result).success) downloadStatus = 'approval_request_created';
      }
      let download: unknown;
      if (presentPerson) {
        expect(requested, JSON.stringify({ downloadStatus, executionFailureCode }))
          .toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(fixture.approvalOwnerAccountId()).toBeUndefined();
        if (!requested.ok) throw new Error('Present-person provider download was refused');
        download = requested.result;
      } else {
        expect(requested, JSON.stringify({ executionFailureCode, diagnostics: fixture.readActionPhaseDiagnostics() }))
          .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        // The requester's approval writer owns the Artifact. The same Account's person can decide it.
        expect(fixture.approvalOwnerAccountId()).toBe('bob');
        expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
        const decided = await fixture.approve();
        expect(decided, decided.ok ? undefined : `${decided.errorCode}: ${decided.error}`)
          .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { status: 'accepted' } } } });
        if (!decided.ok || !decided.result || typeof decided.result !== 'object' || !('execution' in decided.result)
          || !decided.result.execution || typeof decided.result.execution !== 'object' || !('result' in decided.result.execution)) {
          throw new Error('Approved provider download did not return its transfer receipt');
        }
        download = decided.result.execution.result;
      }
      const receipt = FilesystemDownloadOutputSchema.parse(download);
      if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected provider transfer acceptance');
      const operationId = receipt.operationId;
      if (!operationId) throw new Error('Expected the real contributed operation identity');
      expect((await fixture.list()).items).toMatchObject([{ operationId,
        actionId: buildQualifiedPluginContributionKey({ pluginId: DOWNLOAD_PLUGIN_ID, localId: 'download' }), requestId: 'provider-download', state: 'running' }]);
      expect((await fixture.list('alice')).items).toEqual([]);
      expect(await fixture.read(operationId, false)).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      expect(fixture.postDownloadReadCredentials()).toEqual([]);
      const rootVerificationsAtAcceptance = fixture.originalRootVerifications();
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(1);
      const receivedPath = join(fixture.directory, 'provider.bin');
      // Substitute the admitted native carrier boundary; retain real HTTP, custody and ACK.
      const admission = { homeId: 'srv_transfer_custody', accountId: 'bob', grantId: receipt.prepared.transferId };
      tunnel = await startAdmittedTransferTcpProxy(() => fixture.lifecycle.resolveFiniteTransferApplicationTarget(
        admission.grantId, new AbortController().signal, admission));
      const { localPort } = tunnel;
      const endpointCandidates = receipt.prepared.endpointCandidates.map(candidate => {
        const url = new URL(candidate.url);
        url.hostname = '127.0.0.1';
        url.port = String(localPort);
        return { ...candidate, url: url.toString() };
      });
      const envelope = bindTransferEnvelope(admission);
      if (envelope.format === 'unavailable') throw new Error(envelope.errorCode);
      const received = await requestDirectPeerTransferToFile({ transferId: receipt.prepared.transferId,
        endpointCandidates, destinationPath: receivedPath, envelope,
        expectedSizeBytes: receipt.prepared.sizeBytes, expectedManifestHash: receipt.prepared.manifestHash,
        fetchFn: async (url, init) => {
          const response = await fetch(url, init);
          if (!response.ok) {
            const refusal = await response.clone().json().catch(() => undefined);
            throw new Error(JSON.stringify({ status: response.status, errorCode: refusal?.errorCode,
              published: fixture.lifecycle.getState().publishedTransferCount, diagnostics: fixture.readActionPhaseDiagnostics() }));
          }
          return response;
        } });
      expect(await readFile(receivedPath)).toEqual(Buffer.from([0, 255, 137, 80]));
      expect(await fixture.read(operationId, false)).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      const endpoint = endpointCandidates[0];
      if (!endpoint) throw new Error('Expected the admitted receiver endpoint');
      const acknowledgment = await fetch(`${endpoint.url}/complete`, { method: 'POST',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${endpoint.authorizationToken}` },
        body: JSON.stringify({ success: true, destinationId: receipt.destinationId, sizeBytes: received.sizeBytes, manifestHash: received.manifestHash }) });
      expect(acknowledgment.ok).toBe(true);
      const settled = await fixture.read(operationId);
      expect(settled, JSON.stringify({ error: settled.kind === 'found' ? settled.operation.error : settled.kind,
        continuationReads: fixture.postDownloadReadCredentials().length, transferActivity: (await fixture.lifecycle.activity.read()).items.length }))
        .toMatchObject({ kind: 'found', operation: { state: 'succeeded', result: { status: 'completed' } } });
      // Deferred work waits on Alice's Machine with the sign-in the Home made from Bob's for that Machine.
      const originalCredential = ingress === 'agent deferred approval' ? 'other-computer' : 'account';
      expect(fixture.postDownloadReadCredentials()).toEqual([originalCredential, originalCredential]);
      expect(fixture.originalRootVerifications()).toBe(rootVerificationsAtAcceptance);
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await tunnel?.close(); await fixture.close(); }
  });
  it('refuses revoked original provider custody instead of borrowing the approval decider credentials', async () => {
    const fixture = await setup(false, true);
    try {
      expect(await fixture.invoke('action.invoke', { action: { pluginId: DOWNLOAD_PLUGIN_ID, localId: 'download' },
        input: { destination: { destinationId: 'revoked-provider-reader' } } }, 'revoked-provider-download', 'bob', 'agent'))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      const before = fixture.originalRootVerifications();
      fixture.revokeRequester();
      expect(await fixture.approve('alice')).toMatchObject({ ok: false, errorCode: 'approval_stale' });
      expect(fixture.originalRootVerifications()).toBeGreaterThan(before);
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await fixture.close(); }
  });
  it.each(['caller-authored-account', 'bob', 'alice'])('refuses caller-authored Account label %s at the native acquired-byte publisher without admitted requester custody', async accountId => {
    const fixture = await setup(false);
    try {
      expect(await fixture.publishWithoutRequester(accountId)).toMatchObject({ success: false, status: 'failed', errorCode: 'filesystem_transfer_custody_required' });
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await fixture.close(); }
  });
  it.each([true, false])('refuses guest download over raw RPC without requester policy (Ask: %s)', async ask => {
    const fixture = await setup(ask);
    try {
      await writeFile(join(fixture.directory, 'annotation.png'), 'fixture');
      const request = { rootPath: fixture.directory, path: 'annotation.png', asZip: false,
        destination: { destinationId: 'annotation-reader' } };
      expect(await fixture.invokeRawDownloadRpc(request))
        .toMatchObject({ ok: false, errorCode: 'filesystem_requester_account_authority_unavailable' });
      expect((await fixture.list()).items).toEqual([]);
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await fixture.close(); }
  });
  it.each(['decision', 'direct'] as const)('retains requester download custody through %s', async route => {
    const nativeUiReview = route === 'decision';
    const fixture = await setup(nativeUiReview);
    try {
      const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);
      await writeFile(join(fixture.directory, 'annotation.png'), bytes);
      let operationId: string | undefined;
      let admission: unknown;
      const admissionFinished = Promise.withResolvers<void>();
      const client = createPreparedFilesystemTransferClient({
        executeAction: async (actionId, input) => {
          try {
            if (actionId !== 'daemon.filesystem.download') throw new Error(`Unexpected Action: ${actionId}`);
            const result = nativeUiReview
              ? await fixture.invokeUiConfirmed(actionId, input, 'annotation-download')
              : await fixture.invoke(actionId, input, 'annotation-download');
            admission = result;
            const receipt = FilesystemDownloadOutputSchema.safeParse(result.ok ? result.result : null);
            if (receipt.success && receipt.data.success && receipt.data.status === 'accepted') operationId = receipt.data.operationId;
            return result;
          } finally {
            admissionFinished.resolve();
          }
        },
        openMachineTunnel: async () => {
          // The client opens the tunnel and requests the operation concurrently.
          await admissionFinished.promise;
          expect((await fixture.list()).items).toMatchObject([{ operationId, actionId: 'daemon.filesystem.download',
            requestId: 'annotation-download', state: 'running' }]);
          expect((await fixture.list(false)).items).toEqual([]);
          const admission = { homeId: 'srv_transfer_custody', accountId: 'bob', grantId: 'annotation-download' };
          const proxy = await startAdmittedTransferTcpProxy(() => fixture.lifecycle.resolveFiniteTransferApplicationTarget(
            admission.grantId, new AbortController().signal, admission));
          return { ...proxy, finiteAdmission: admission };
        },
      });
      const downloading = client.download({ targetMachineId: 'machine', rootPath: fixture.directory, path: 'annotation.png', asZip: false,
        destinationId: 'annotation-reader', destinationPath: join(fixture.directory, 'read-back.png') });
      const downloaded = await downloading;
      expect(downloaded, JSON.stringify({ admission, downloaded, diagnostics: fixture.readActionPhaseDiagnostics() }))
        .toMatchObject({ success: true, status: 'completed', destinationId: 'annotation-reader', sizeBytes: bytes.length });
      expect(await readFile(join(fixture.directory, 'read-back.png'))).toEqual(bytes);
      if (nativeUiReview) {
        expect(fixture.readUiConfirmations()).toBe(1);
        expect(fixture.approvalOwnerAccountId()).toBeUndefined();
      }
      if (!operationId) throw new Error('Expected the admitted operation identity');
      expect(await fixture.read(operationId)).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
    } finally { await fixture.close(); }
  });
  it('stops the actual contributed download operation and retracts its accepted source before receiver ACK', async () => {
    const fixture = await setup(false, true);
    try {
      expect(await fixture.invoke('action.invoke', { action: { pluginId: DOWNLOAD_PLUGIN_ID, localId: 'download' },
        input: { destination: { destinationId: 'stopped-provider-reader' } } }, 'stopped-provider-download', 'bob', 'agent'))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      const accepted = await fixture.approve('alice');
      expect(accepted, accepted.ok ? undefined : `${accepted.errorCode}: ${accepted.error}`)
        .toMatchObject({ ok: true, result: { execution: { ok: true, result: { success: true, status: 'accepted' } } } });
      if (!accepted.ok || !accepted.result || typeof accepted.result !== 'object' || !('execution' in accepted.result)
        || !accepted.result.execution || typeof accepted.result.execution !== 'object' || !('result' in accepted.result.execution)) {
        throw new Error('Approved provider Stop fixture did not return its transfer receipt');
      }
      const receipt = FilesystemDownloadOutputSchema.parse(accepted.result.execution.result);
      if (!receipt.success || receipt.status !== 'accepted' || !receipt.operationId) throw new Error('Expected actual provider operation acceptance');
      expect(await fixture.read(receipt.operationId, false)).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      expect(await fixture.cancel(receipt.operationId)).toEqual({ kind: 'requested' });
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
      expect(await fixture.read(receipt.operationId)).toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
    } finally { await fixture.close(); }
  });
  it.each(['receiver_refused', 'owner_stopped'] as const)('projects actual native provider settlement %s without succeeding on failure JSON', async reason => {
    const fixture = await setup(false, true);
    let tunnel: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>> | undefined;
    try {
      expect(await fixture.invoke('action.invoke', { action: { pluginId: DOWNLOAD_PLUGIN_ID, localId: 'download' },
        input: { destination: { destinationId: 'failed-provider-reader' } } }, 'failed-provider-download', 'bob', 'agent'))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      const accepted = await fixture.approve('alice');
      expect(accepted).toMatchObject({ ok: true, result: { execution: { ok: true, result: { status: 'accepted' } } } });
      if (!accepted.ok || !accepted.result || typeof accepted.result !== 'object' || !('execution' in accepted.result)
        || !accepted.result.execution || typeof accepted.result.execution !== 'object' || !('result' in accepted.result.execution)) {
        throw new Error('Approved provider fixture did not return its transfer receipt');
      }
      const receipt = FilesystemDownloadOutputSchema.parse(accepted.result.execution.result);
      if (!receipt.success || receipt.status !== 'accepted' || !receipt.operationId) throw new Error('Expected actual provider operation acceptance');
      expect(await fixture.read(receipt.operationId, false)).toMatchObject({ kind: 'found', operation: { state: 'running' } });
      if (reason === 'receiver_refused') {
        const candidate = receipt.prepared.endpointCandidates[0];
        if (!candidate) throw new Error('Expected an admitted transfer endpoint');
        const url = new URL(candidate.url);
        url.hostname = '127.0.0.1';
        const admission = { homeId: 'srv_transfer_custody', accountId: 'bob', grantId: receipt.prepared.transferId };
        tunnel = await startAdmittedTransferTcpProxy(() => fixture.lifecycle.resolveFiniteTransferApplicationTarget(
          admission.grantId, new AbortController().signal, admission));
        url.port = String(tunnel.localPort);
        const refused = await fetch(`${url.toString()}/complete`, { method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${candidate.authorizationToken}` },
          body: JSON.stringify({ success: false, destinationId: receipt.destinationId,
            errorCode: 'receiver_refused', error: 'The receiver refused the destination' }) });
        expect(refused.ok).toBe(true);
      } else {
        // The real isolated native listener owner retires without any receiver ACK.
        await fixture.lifecycle.stop();
      }
      expect(await fixture.read(receipt.operationId)).toMatchObject({ kind: 'found', operation: reason === 'receiver_refused'
        ? { state: 'failed', error: { errorCode: 'receiver_refused' } }
        : { state: 'running', observation: { kind: 'outcome_uncertain', code: 'indeterminate' } } });
      expect(fixture.lifecycle.getState().publishedTransferCount).toBe(0);
    } finally { await tunnel?.close(); await fixture.close(); }
  });
});
