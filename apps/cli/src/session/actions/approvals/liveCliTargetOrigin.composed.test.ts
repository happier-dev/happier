import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { expect, it } from 'vitest';
import fastify from 'fastify';
import { Server, type Socket } from 'socket.io';
import { FeaturesResponseSchema, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ArtifactReadBatchInputV1Schema, type ArtifactHttpReadV1, type ArtifactReadBatchResponseV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliApprovalsArtifactStore } from './artifactStore';
import { createCredentialedTargetActionCurrentIntent } from './credentialedTargetActionCurrentIntent';

it.each(['unchanged', 'external-mcp', 'advanced-revision', 'account-mode-changed', 'bearer-revoked', 'decision-bearer-revoked',
  'changed-input', 'local-reject', 'presentation-failure', 'home-disconnected', 'daemon-home-restarted', 'daemon-answer-cut-off'] as const
)('resumes the original CLI target approval through its published origin (%s)', async mode => {
  // A standalone external MCP host waits in its own process, like a terminal.
  const surface = mode === 'external-mcp' ? 'mcp' : 'cli';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'alice', session: 'terminal', tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' } as const;
  const decisionToken = `${token}-decider`;
  const isDecisionBearer = (authorization: string | undefined) => authorization === `Bearer ${decisionToken}`;
  const app = fastify();
  const sockets = new Server(app.server, { path: '/v1/updates',
    ...(mode === 'home-disconnected' || mode === 'daemon-home-restarted' ? { pingInterval: 100 } : {}),
  });
  let readsToDrop = 0;
  const registrations = new Map<string, Socket>();
  const calls: string[] = [];
  const artifactTraffic: string[] = [];
  const decisionArtifactTraffic: string[] = [];
  const rows = new Map<string, ArtifactHttpReadV1>();
  let accountMode: 'plain' | 'e2ee' = 'plain';
  let decisionModeReadsUntilRevoked = 0;
  let decisionBearerRevoked = false;
  let revokeAfterModeRead = false;
  let bearerRevoked = false;
  let created!: (id: string) => void;
  const published = new Promise<string>(resolve => { created = resolve; });
  const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_tunnel' } } });
  app.get('/v1/features', async () => features);
  app.get('/v1/features/authenticated', async () => features);
  app.get('/v1/account/encryption', async (request, reply) => {
    const deciding = isDecisionBearer(request.headers.authorization);
    if (deciding ? decisionBearerRevoked : bearerRevoked) return reply.code(401).send({ error: 'Unauthorized' });
    if (revokeAfterModeRead) {
      // The receipt's mode read was authorized. Its write still needs Home
      // authorization, which can retire before the receipt reaches Home.
      revokeAfterModeRead = false;
      bearerRevoked = true;
    }
    if (deciding && decisionModeReadsUntilRevoked > 0) {
      decisionModeReadsUntilRevoked -= 1;
      if (decisionModeReadsUntilRevoked === 0) decisionBearerRevoked = true;
    }
    return { mode: accountMode, updatedAt: accountMode === 'plain' ? 1 : 2 };
  });
  app.get('/v1/account/profile', async () => ({ id: 'alice' }));
  app.get('/v1/machines/context-machine', async () => ({ machine: { id: 'context-machine', active: true,
    kind: 'persistent', storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null, replacedByMachineId: null } }));
  const admitArtifactRead = (authorization: string | undefined) => {
    const deciding = isDecisionBearer(authorization);
    const traffic = deciding ? decisionArtifactTraffic : artifactTraffic;
    traffic.push('read');
    if (deciding ? decisionBearerRevoked : bearerRevoked) return false;
    if (deciding && traffic.length === 1) {
      // Authorize opening the preview and checking mode for its decision CAS.
      // The Home then retires the bearer before the write arrives.
      decisionModeReadsUntilRevoked = 2;
    }
    return true;
  };
  app.get<{ Params: { id: string } }>('/v1/artifacts/:id', async (request, reply) => {
    if (readsToDrop > 0) { readsToDrop -= 1; request.raw.destroy(); return reply; }
    if (!admitArtifactRead(request.headers.authorization)) return reply.code(401).send({ error: 'Unauthorized' });
    return rows.get(request.params.id) ?? reply.code(404).send();
  });
  app.post('/v1/artifacts/read', async (request, reply) => {
    if (!admitArtifactRead(request.headers.authorization)) return reply.code(401).send({ error: 'Unauthorized' });
    const { artifactIds } = ArtifactReadBatchInputV1Schema.parse(request.body);
    const items: ArtifactReadBatchResponseV1['items'] = artifactIds.map(artifactId => {
      const artifact = rows.get(artifactId);
      return artifact
        ? { artifactId, ok: true, artifact, recipientCensus: null }
        : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
    });
    return { items };
  });
  type ArtifactCreateBody = Pick<ArtifactHttpReadV1, 'id' | 'header' | 'body' | 'dataEncryptionKey' | 'kind' | 'kindHint'>;
  app.post<{ Body: ArtifactCreateBody }>('/v1/artifacts', async request => {
    const { id, header, body, dataEncryptionKey, kind, kindHint } = request.body;
    const row: ArtifactHttpReadV1 = { id, header, body, dataEncryptionKey, kind, kindHint,
      ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    rows.set(row.id, row);
    created(row.id);
    return { ...row, created: true };
  });
  app.post<{ Params: { id: string }; Body: { header: string; body: string; expectedHeaderVersion: number;
    expectedBodyVersion: number } }>('/v1/artifacts/:id', async (request, reply) => {
    const previous = rows.get(request.params.id)!;
    const deciding = isDecisionBearer(request.headers.authorization);
    const traffic = deciding ? decisionArtifactTraffic : artifactTraffic;
    traffic.push(`write:${request.body.expectedBodyVersion}`);
    if (deciding ? decisionBearerRevoked : bearerRevoked || request.headers.authorization !== `Bearer ${token}`) {
      traffic.push('write:unauthorized');
      return reply.code(401).send({ error: 'Unauthorized' });
    }
    if (accountMode !== previous.encryptionMode) {
      return reply.code(409).send({ error: 'account_mode_mismatch' });
    }
    if (request.body.expectedHeaderVersion !== previous.headerVersion || request.body.expectedBodyVersion !== previous.bodyVersion) {
      return { success: false, error: 'version-mismatch', currentHeaderVersion: previous.headerVersion, currentBodyVersion: previous.bodyVersion };
    }
    const row = { ...previous, header: request.body.header, body: request.body.body,
      headerVersion: request.body.expectedHeaderVersion + 1, bodyVersion: request.body.expectedBodyVersion + 1 };
    rows.set(request.params.id, row);
    return { success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion };
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing Home fixture address');
  const serverUrl = `http://127.0.0.1:${address.port}`;
  const store = createCliApprovalsArtifactStore({ credentials, serverId: 'original-cli', serverHttpBaseUrl: serverUrl });
  // This Home boundary models a different daemon process: that daemon does not
  // possess the original CLI's live operands or authenticated decision waiter.
  const daemonDecision = createTargetActionApprovalDecision({
    read: artifactId => store.targetActionApprovalsGet({ artifactId }),
    update: args => store.targetActionApprovalsUpdate(args), hasLiveInvocation: () => false,
  });
  sockets.on('connection', socket => {
    expect(socket.handshake.auth.token).toBe(token);
    socket.on(SOCKET_RPC_EVENTS.REGISTER, (packet: { method: string }) => {
      registrations.set(packet.method, socket);
      socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet);
    });
    socket.on('disconnect', () => { for (const [method, owner] of registrations) if (owner === socket) registrations.delete(method); });
    socket.on(SOCKET_RPC_EVENTS.UNREGISTER, (packet: { method: string }) => registrations.delete(packet.method));
    socket.on(SOCKET_RPC_EVENTS.CALL, async (packet, ack) => {
      calls.push(packet.method);
      const owner = registrations.get(packet.method);
      if (owner?.connected) {
        const unavailable = () => ack({ ok: false, error: 'method_not_found' });
        owner.once('disconnect', unavailable);
        owner.emit(SOCKET_RPC_EVENTS.REQUEST, { ...packet, callerAuthority: 'present_user' }, (result: unknown) => {
          owner.off('disconnect', unavailable);
          ack({ ok: true, result });
        });
      }
      else if (packet.method !== 'context-machine:approval.request.decide') ack({ ok: false, error: 'method_not_found' });
      else ack({ ok: true, result: await runWithServerHttpBaseUrl(serverUrl, () => daemonDecision({
        artifactId: packet.params.artifactId, decision: 'approve', context: { surface: 'cli', authority: 'present_user', runtimeAccountId: 'alice' },
      })) });
    });
  });
  const lifetime = new AbortController();
  const pendingApprovals: string[] = [];
  let notificationSignal: AbortSignal | undefined;
  let notified!: () => void;
  const notification = new Promise<void>(resolve => { notified = resolve; });
  let observed!: () => void;
  let observationConnected = new Promise<void>(resolve => { observed = resolve; });
  if (mode === 'home-disconnected' || mode === 'daemon-home-restarted') {
    sockets.on('connection', socket => {
      if (socket.handshake.auth.clientPurpose === 'scoped-rpc') return;
      socket.conn.on('packet', packet => { if (packet.type === 'pong') observed(); });
    });
  }
  let effects = 0;
  const pending = runWithServerHttpBaseUrl(serverUrl, async () => {
    const admitted = await createCredentialedTargetActionCurrentIntent(credentials, {
      onApprovalRequested: async (artifactId, signal, decide) => {
        pendingApprovals.push(artifactId);
        notificationSignal = signal;
        notified();
        if (mode === 'local-reject') return await decide('reject');
        if (mode === 'presentation-failure') throw new Error('approval presentation failed');
      },
    })({
      action: { qualifiedId: 'acme.tunnel/actions/configure', pluginId: 'acme.tunnel', localId: 'configure', occurrenceId: 'tunnel',
        sourceCustody: { kind: 'development', registeredRootId: 'tunnel-root' }, dangerLevel: 'writesRemote', scopes: ['global'],
        surfaces: [surface], hostAccess: [], input: { hostname: 'qa.example.test', service: 'http://127.0.0.1:37597' },
        policyFingerprint: 'a'.repeat(64), confirmation: { title: 'Prepare this tunnel?' } },
      fingerprint: 'b'.repeat(64), surface, approvalInputCustody: 'live_only', signal: lifetime.signal,
      executionOriginV1: { v: 1, ...(surface === 'mcp' ? { authority: 'account_automation', accountId: 'alice' } : { authority: 'present_user' }),
        surface, caller: { kind: 'host' },
        serverId: 'original-cli', serverIdentityId: 'srv_tunnel', machineId: 'context-machine',
        target: { kind: 'machine', machineId: 'context-machine' }, actionId: 'action.invoke', requestId: 'original-tunnel-invocation' },
      // A daemon holds this wait and its own connection to the Home comes back.
      ...(mode === 'daemon-home-restarted' || mode === 'daemon-answer-cut-off' ? { replayPlacement: { serverId: 'original-cli', machineId: 'context-machine' } } : {}),
    });
    if (admitted.status === 'approved' && admitted.settleExecution) {
      effects++;
      const artifactId = admitted.artifactId!;
      const claimed = rows.get(artifactId)!;
      expect(claimed).toMatchObject({ headerVersion: 3, bodyVersion: 3 });
      if (mode === 'advanced-revision') rows.set(artifactId, { ...claimed, headerVersion: 4, bodyVersion: 4 });
      if (mode === 'account-mode-changed') accountMode = 'e2ee';
      if (mode === 'bearer-revoked') revokeAfterModeRead = true;
      const settlement = admitted.settleExecution({ artifactId, execution: { ok: true, effectAttempted: true } });
      if (mode === 'account-mode-changed' || mode === 'bearer-revoked') {
        await expect(settlement).rejects.toThrow('approval_execution_outcome_unknown');
        expect(rows.get(artifactId)).toBe(claimed);
      } else {
        await settlement;
      }
    }
    return admitted;
  });
  void pending.catch(() => undefined);
  try {
    const artifactId = await Promise.race([published, pending.then(result => { throw new Error(`Original invocation ended before publication: ${JSON.stringify(result)}`); })]);
    // A published live wait must be visible before another device decides it.
    if (surface === 'cli') {
      await notification;
      expect(pendingApprovals).toEqual([artifactId]);
    }
    if (mode === 'home-disconnected') {
      await observationConnected;
      sockets.engine.close();
      const observedAbort = AbortSignal.timeout(1_000);
      const result = await Promise.race([pending, new Promise(resolve => {
        observedAbort.addEventListener('abort', () => resolve('still_waiting'), { once: true });
      })]);
      expect(result).toMatchObject({ status: 'unavailable', code: 'approval_context_unavailable' });
      expect(effects).toBe(0);
      // Nobody waits any more, so no other device may still offer the question.
      expect(await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId })))
        .toMatchObject({ status: 'canceled' });
      return;
    }
    if (mode === 'daemon-home-restarted') {
      await observationConnected;
      // The Home goes away twice; the first read after it returns is cut off as well.
      readsToDrop = 1;
      for (let restart = 0; restart < 2; restart++) {
        observationConnected = new Promise<void>(resolve => { observed = resolve; });
        for (const socket of sockets.sockets.sockets.values()) socket.conn.close();
        const settled = await Promise.race([pending, observationConnected]);
        expect(settled).toBeUndefined();
      }
      expect(readsToDrop).toBe(0);
      expect(await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId })))
        .toMatchObject({ status: 'open' });
      const decideHere = createTargetActionApprovalDecision({
        read: id => store.targetActionApprovalsGet({ artifactId: id }), update: args => store.targetActionApprovalsUpdate(args) });
      expect(await runWithServerHttpBaseUrl(serverUrl, () => decideHere({ artifactId, decision: 'approve',
        context: { surface: 'cli', authority: 'present_user', runtimeAccountId: 'alice' } }))).toMatchObject({ ok: true });
      expect(await pending).toMatchObject({ status: 'approved' });
      expect(effects).toBe(1);
      return;
    }
    if (mode === 'daemon-answer-cut-off') {
      // The yes is saved, but the Home goes away before its reply, so the waiting change never hears of it.
      let homeAway = false;
      let saves = 0;
      const decide = createTargetActionApprovalDecision({
        read: async id => {
          if (homeAway) { homeAway = false; throw new Error('socket hang up'); }
          return await store.targetActionApprovalsGet({ artifactId: id });
        },
        update: async args => {
          const saved = await store.targetActionApprovalsUpdate(args);
          if (saves++ === 0) { homeAway = true; throw new Error('socket hang up'); }
          return saved;
        } });
      const approve = () => runWithServerHttpBaseUrl(serverUrl, () => decide({ artifactId, decision: 'approve',
        context: { surface: 'cli', authority: 'present_user', runtimeAccountId: 'alice' } }));
      expect(await approve()).toMatchObject({ ok: false });
      expect(await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId })))
        .toMatchObject({ status: 'approved' });
      expect(effects).toBe(0);
      // Retry hands the saved yes over; pressing it again only shows the result.
      expect(await approve()).toMatchObject({ ok: true });
      expect(await pending).toMatchObject({ status: 'approved' });
      expect(await approve()).toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(effects).toBe(1);
      return;
    }
    if (mode === 'local-reject' || mode === 'presentation-failure') {
      if (mode === 'local-reject') {
        expect(await pending).toMatchObject({ status: 'rejected', code: 'plugin_action_current_intent_rejected' });
        expect(await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId })))
          .toMatchObject({ status: 'rejected' });
      } else await expect(pending).rejects.toThrow('approval presentation failed');
      expect(notificationSignal?.aborted).toBe(true);
      expect(effects).toBe(0);
      return;
    }
    if (mode === 'decision-bearer-revoked') {
      const decidingCredentials = { ...credentials, token: decisionToken };
      const decisionStore = createCliApprovalsArtifactStore({ credentials: decidingCredentials, serverId: 'original-cli',
        serverHttpBaseUrl: serverUrl, retainTargetDecisionBasis: true });
      const decide = createDaemonExternalActionContributedApprovalReplay({ credentials: decidingCredentials,
        targetActionApprovals: decisionStore });
      const open = rows.get(artifactId)!;
      const decided = await runWithServerHttpBaseUrl(serverUrl, async () => {
        const request = await decisionStore.approvalsGet({ artifactId, serverId: null });
        expect(request).toMatchObject({ status: 'open' });
        return await decide({ artifactId, decision: 'approve', initialRead: { request },
          context: { surface: 'cli', authority: 'present_user', runtimeAccountId: 'alice' } });
      });
      expect(decided, JSON.stringify({ decided, decisionArtifactTraffic })).toMatchObject({ ok: false, errorCode: 'update_failed' });
      expect(decisionBearerRevoked).toBe(true);
      expect(decisionArtifactTraffic).toEqual(['read', 'write:1', 'write:unauthorized', 'read']);
      expect(open).toMatchObject({ headerVersion: 1, bodyVersion: 1 });
      expect(rows.get(artifactId)).toBe(open);
      expect(effects).toBe(0);
      return;
    }
    const standalone = createCliActionExecutorFromCredentials({ credentials, serverId: 'deciding-cli', serverApiUrl: serverUrl,
      actionsSettingsProvider: createActionSettingsProvider() });
    if (mode === 'changed-input') {
      const request = await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId }));
      if (!request) throw new Error('Missing original approval');
      // Keep the Home boundary's replacement body/header consistent through
      // the same producer codecs; only the live waiter's subject has changed.
      const changed = { ...request, input: { hostname: 'different.example.test', service: 'http://127.0.0.1:37597' } };
      const row = rows.get(artifactId)!;
      rows.set(artifactId, { ...row,
        header: encodePlainArtifactStoredContent(buildTargetActionApprovalArtifactHeaderV1(changed)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(changed) }) });
    }
    const decided = await runWithServerHttpBaseUrl(serverUrl, () => standalone.execute('approval.request.decide',
      { artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'alice' }));
    if (mode === 'changed-input') {
      expect(decided, JSON.stringify(decided)).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
      expect(await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId })))
        .toMatchObject({ status: 'open' });
      expect(effects).toBe(0);
    } else {
      expect(decided, JSON.stringify({ decided, calls })).toMatchObject({ ok: true });
      expect(await pending).toMatchObject({ status: 'approved' });
      if (surface === 'cli') expect(notificationSignal?.aborted).toBe(true);
      const executionClaim = artifactTraffic.indexOf('write:2');
      expect(executionClaim).toBeGreaterThanOrEqual(0);
      expect(effects).toBe(1);
      if (mode === 'account-mode-changed') {
        expect(artifactTraffic.slice(executionClaim + 1)).toEqual(['read']);
        return;
      }
      if (mode === 'bearer-revoked') {
        expect(artifactTraffic.slice(executionClaim + 1)).toEqual(['write:3', 'write:unauthorized', 'read']);
        return;
      }
      const terminalReceipt = artifactTraffic.indexOf(mode === 'advanced-revision' ? 'write:4' : 'write:3');
      expect(terminalReceipt).toBeGreaterThan(executionClaim);
      expect(artifactTraffic.slice(executionClaim + 1, terminalReceipt)).toEqual(
        mode === 'advanced-revision' ? ['write:3', 'read'] : []);
      expect(await runWithServerHttpBaseUrl(serverUrl, () => store.targetActionApprovalsGet({ artifactId }))).toMatchObject({ status: 'executed', execution: { ok: true } });
      expect(effects).toBe(1);
      expect(await runWithServerHttpBaseUrl(serverUrl, () => standalone.execute('approval.request.decide',
        { artifactId, decision: 'approve' }, { surface: 'cli', authority: 'present_user', runtimeAccountId: 'alice' })))
        .toMatchObject({ ok: true, result: { status: 'executed' } });
      expect(effects).toBe(1);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatch(/^approval-origin\..+:approval\.origin\.decide$/);
    }
  } finally {
    lifetime.abort();
    await pending.catch(() => undefined);
    getSharedBlockingApprovalCoordinator().dispose();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await app.close();
  }
});
