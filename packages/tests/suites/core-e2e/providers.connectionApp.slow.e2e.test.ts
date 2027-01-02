import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import * as appActionClient from '@happier-tests/ui-action-client';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { normalizeCustomProviderTemplateV1, ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { readProviderOutputRefusalV1, readProviderRefusalCodeV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';

const cases = [
  { route: 'direct', modelsPath: '/v1/models', modelId: 'gpt-4.1-mini', key: 'synthetic-direct-connection-key',
    prompt: 'Remember the direct connection reply', reply: 'This reply belongs to the direct connection.' },
  { route: 'gateway', modelsPath: '/gateway/v1/models', modelId: 'other-provider/gpt-4.1-mini', key: 'synthetic-gateway-connection-key',
    prompt: 'Remember the gateway connection reply', reply: 'This reply belongs to the compatible gateway.' },
] as const;

it('chooses discovered first-party and compatible gateway models, retains their replies, and refuses use after disconnect', async () => {
  const testDir = createRunDirs({ runLabel: 'provider-connection-app' }).testDir('model-catalog-send-disconnect');
  const requests: { method: string | undefined; path: string | undefined; modelId?: string; input?: string }[] = [];
  const vendor = createServer(async (request, response) => {
    let body: { model?: string; input?: string } = {};
    if (request.method === 'POST') {
      request.setEncoding('utf8');
      let raw = '';
      for await (const chunk of request) raw += chunk;
      try { body = JSON.parse(raw); } catch { response.writeHead(400).end(); return; }
    }
    requests.push({ method: request.method, path: request.url, modelId: body.model, input: body.input });
    const scenario = cases.find(item => (request.url === item.modelsPath && request.method === 'GET')
      || (request.url === '/scripted-responses' && request.method === 'POST' && body.model === item.modelId));
    if (!scenario || request.headers.authorization !== `Bearer ${scenario.key}`) {
      response.writeHead(401).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(request.method === 'GET'
      ? { object: 'list', data: [{ id: scenario.modelId, object: 'model', created: 1, owned_by: 'fixture' }] }
      : { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: scenario.reply }] }] }));
  }).listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>(resolve => { vendor.close(() => resolve()); vendor.closeAllConnections(); }));
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing local model provider address');
  const origin = `http://127.0.0.1:${address.port}`;

  // Fail closed on any fallback to the first-party default endpoint. The fake
  // native process gets a loopback-only transport and exposes its actual launch config.
  const vendorDefault = 'api.openai.com';
  const fallback = await startConnectedAccountTlsRecordingProxy({ additionalDnsNames: [vendorDefault], pinnedHttpsHost: vendorDefault });
  onTestFinished(() => fallback.stop());
  const preload = await writeConnectedAccountTlsProxyPreload(testDir, fallback, [vendorDefault]);
  const codexLog = join(testDir, 'codex-requests.jsonl');
  const codex = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: codexLog, persistThreadRollouts: true, distinctThreadStarts: true,
    answerFromConfiguredResponses: true, responsesFixtureUrl: `${origin}/scripted-responses`,
  });
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(() => postgres.stop());
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', personActionSurface: 'coreAction', personActionClient: appActionClient,
    advertiseRequestObservationEndpoint: true,
    requestObservation: {
      captureRequestBody: request => request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && request.method === 'POST',
      captureResponseBody: request => request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    },
    serverEnv: {
      DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    },
  });
  onTestFinished(() => fixture.stop());
  onTestFinished(appActionClient.installPersonFirstUseAnswerBoundary());
  const account = await fixture.createAccount('provider-owner');
  const machine = await fixture.enrollDaemon(account, { env: {
    HAPPIER_CODEX_PATH: codex, HAPPIER_CODEX_APP_SERVER_BIN: codex, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
    CODEX_HOME: join(testDir, 'codex-home'),
    NODE_OPTIONS: [fixture.sourceOptions, `--import=${preload}`].filter(Boolean).join(' '),
    NODE_EXTRA_CA_CERTS: fallback.caCertPath,
  } });
  const { machineId } = machine.target;
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  type Execute = Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0];
  const act = async (execute: Execute, ...args: Parameters<Execute>) => {
    const result = await execute(...args);
    if (!result.ok) throw new Error(`${args[0]} refused: ${JSON.stringify(result)}`);
    return result.result;
  };
  const assistantReply = async (execute: Execute, sessionId: string, text: string) => {
    const transcript = SessionTranscriptGetSemanticSuccessSchema.parse(
      await act(execute, 'session.transcript.get', { sessionId, roles: ['assistant'] }));
    return transcript.items.find(row => row.text === text);
  };

  const deleteFailures: string[] = [];
  for (const scenario of cases) {
    const { route, modelId, key, prompt, reply } = scenario;
    const connectionId = ProviderConnectionIdSchema.parse(`pc_app_connection_${route}`);
    const displayName = `Scripted ${route} connection`;
    const baseUrl = `${origin}${scenario.modelsPath.slice(0, -'/models'.length)}`;
    const journey = await account.withPersonActionClient(async execute => {
      const { secretRef: savedSecretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
        await act(execute, 'secrets.create', { name: `${displayName} key`, kind: 'apiKey', value: key }));
      const describe = async () => DaemonProviderConnectionsDescribeResponseV1Schema.parse(
        await act(execute, 'providers.connections.describe', { connectionId }));

      if (route === 'direct') {
        const contributionKey = 'happier.provider.openai/openai';
        const draft = DaemonProviderConnectionsDescribeResponseV1Schema.parse(await act(execute, 'providers.connections.describe', {
          authoringPreview: { connectionId, contributionKey, displayName, selectedCandidateId: null },
        }));
        if (draft.status !== 'success' || draft.authoringPreview?.status !== 'resolved') {
          throw new Error(`The first-party contribution was not available: ${JSON.stringify(draft)}`);
        }
        const { candidateId, fingerprint: reviewFingerprint, revision } = draft.authoringPreview;
        expect(await act(execute, 'providers.connections.create_contribution', {
          action: 'createContribution', connectionId, contributionKey, displayName, savedSecretId, enable: false,
          authoringReview: { candidateId, fingerprint: reviewFingerprint, revision },
        })).toMatchObject({ status: 'success' });
        for (const endpointTemplateId of ['openai-chat', 'openai-responses']) {
          const current = await describe();
          const row = current.status === 'success' && current.connections.find(item => item.connectionId === connectionId);
          if (!row) throw new Error('Missing first-party connection before editing its destination');
          expect(await act(execute, 'providers.connections.endpoint.set', {
            action: 'setEndpointOverride', connectionId, expectedRevision: row.revision, endpointTemplateId, scope: 'account', baseUrl,
          })).toMatchObject({ status: 'success' });
        }
      } else {
        expect(await act(execute, 'providers.connections.create_custom', {
          action: 'createCustom', connectionId, savedSecretId, enable: false,
          template: normalizeCustomProviderTemplateV1({
            name: displayName, protocol: 'openai-responses', baseUrl, credentialStyle: 'bearer', catalog: 'probe',
          }),
        })).toMatchObject({ status: 'success' });
      }
      expect(await act(execute, 'providers.connections.enabled.set', {
        action: 'setEnabled', scope: 'machine', connectionId, machineId, enabled: true,
      })).toMatchObject({ status: 'success' });

      const picker = { agentTargetKey, machineId, mode: 'picker', sourceConnectionId: connectionId } as const;
      expect(await act(execute, 'providers.models.refresh', { ...picker, forceRefresh: true })).toMatchObject({ status: 'success' });
      expect(requests, `${route} fetched its own catalog`).toContainEqual(
        expect.objectContaining({ method: 'GET', path: scenario.modelsPath }));
      const projected = DaemonProviderModelProjectionResponseV1Schema.parse(await act(execute, 'providers.models.projection', picker));
      const selected = projected.status === 'success' && projected.groups.flatMap(group => group.rows).find(({ ref }) =>
        'providerConnectionId' in ref && ref.providerConnectionId === connectionId && ref.modelId === modelId);
      if (!selected) throw new Error(`The picker did not offer ${route} model ${modelId}: ${JSON.stringify(projected)}`);
      const startInput = {
        agentTarget, executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        terminal: { mode: 'plain' }, modelSelection: createPersonalSessionModelSelection(selected.ref, Date.now()),
      };
      const start = () => execute('session.spawn_new', startInput).then(result =>
        joinSessionStart({ executeAsPerson: execute }, fixture.serverId, result));
      const admitted = await start();
      if (!admitted.ok) throw new Error(`Start refused for ${route}: ${JSON.stringify(admitted)}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(admitted.result);
      if (started.type !== 'success') throw new Error(`Start did not settle for ${route}: ${JSON.stringify(started)}`);
      const { sessionId } = started;
      expect(await act(execute, 'session.message.send', { sessionId, message: prompt, reply: 'wait' }))
        .toMatchObject({ status: 'replied' });
      expect(requests).toContainEqual({ method: 'POST', path: '/scripted-responses', modelId, input: expect.stringContaining(prompt) });
      const launches = (await readFakeCodexAppServerRequestLog(codexLog))
        .filter(row => row.method === 'thread/start' && row.params?.model === modelId);
      expect(launches.some(({ params }) => params?.config && typeof params.config === 'object'
        && Object.values(params.config).some(value => value && typeof value === 'object' && 'base_url' in value
          && typeof value.base_url === 'string' && value.base_url.replace(/\/$/, '') === baseUrl)),
      `Codex launch targeted the selected ${route} destination`).toBe(true);
      const savedReply = await assistantReply(execute, sessionId, reply);
      if (!savedReply) throw new Error(`No composed transcript reply for ${route}`);

      const deleted = await execute('providers.connections.delete', { action: 'delete', connectionId });
      if (!deleted.ok) {
        const readBody = (body: { complete: boolean; truncated: boolean; text: string } | null) => {
          if (!body?.complete || body.truncated || !body.text.trim().startsWith('{')) return {};
          try { return JSON.parse(body.text) as { status?: string; revision?: number; expectedRevision?: number | 'absent' }; }
          catch { return {}; }
        };
        const journal = fixture.requestProxy?.entries().filter(row => row.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)
          .map(({ method, statusCode, body, responseBody }) => {
            const { status, revision } = readBody(responseBody);
            return { method, statusCode, expectedRevision: readBody(body).expectedRevision, status, revision };
          });
        deleteFailures.push(`${route} Delete refused (${deleted.errorCode}): ${JSON.stringify(journal)}`);
        return { sessionId, savedReply: { id: savedReply.id, seq: savedReply.seq, text: savedReply.text } };
      }
      expect(deleted.result).toMatchObject({ status: 'success', action: 'delete', deletedConnectionId: connectionId });
      expect(await describe()).toMatchObject({
        status: 'success', connections: [], deletedConnection: { connectionId, lastDisplayName: displayName },
      });
      const before = requests.length;
      const listing = await execute('providers.models.list', { connectionId });
      expect(listing.ok ? readProviderOutputRefusalV1(listing.result)?.errorCode : readProviderRefusalCodeV1(listing), JSON.stringify(listing))
        .toBe('provider_connection_not_found');
      const refused = await start();
      if (refused.ok) {
        expect(SessionSpawnNewActionResultV1Schema.parse(refused.result)).toMatchObject({
          type: 'error', providerError: { code: 'provider_connection_not_found' },
        });
      } else {
        expect(readProviderRefusalCodeV1(refused), JSON.stringify(refused)).toBe('provider_connection_not_found');
      }
      expect(requests.slice(before), `No provider request after disconnect: ${route}`).toEqual([]);
      return { sessionId, savedReply: { id: savedReply.id, seq: savedReply.seq, text: savedReply.text } };
    });

    // Read through a freshly restored App client after disconnect. A transient
    // receipt or a reply still held by the original client cannot satisfy this.
    await account.withPersonActionClient(async execute => {
      expect(await assistantReply(execute, journey.sessionId, reply)).toMatchObject(journey.savedReply);
    });
  }
  expect(fallback.entries()).toEqual([]);
  expect(deleteFailures).toEqual([]);
});
