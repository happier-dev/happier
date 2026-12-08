import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonProviderModelProjectionResponseV1Schema, DaemonProviderModelsResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionModelTransitionResultV1Schema } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { writeExecutableShimSync } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { callSessionScopedRpc, waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';

const run = createRunDirs({ runLabel: 'providers-ohmypi-model-switch' });

let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;

afterEach(async () => {
  try { await fixture?.stop(); } finally { await postgres?.stop(); }
});

it('keeps the existing custom Responses model after a refused change and applies NEXT to a new Session', async () => {
  const testDir = run.testDir('ohmypi-model-switch');
  const oldModel = 'fixture-old';
  const nextModel = 'fixture-next';
  const providerKey = 'synthetic-only';
  const upstreamRequests: string[] = [];
  const upstream = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses'
      || request.headers.authorization !== `Bearer ${providerKey}`) {
      response.writeHead(401).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, input } = JSON.parse(body) as { model: string; input: string };
    const marker = /model-switch-prompt-[0-9a-f-]+/u.exec(input)?.[0];
    if (!marker) {
      response.writeHead(400).end();
      return;
    }
    upstreamRequests.push(model);
    response.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ output: [{ type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: `Answer from ${model}: ${marker}` }] }] }));
  });
  upstream.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => upstream.close(error => error ? reject(error) : resolve())));
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture upstream port');
  const nativePath = join(testDir, 'ohmypi-native.mjs');
  const native = `
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
if (process.argv.includes('--version')) { console.log('omp 19.4.4'); process.exit(0); }
if (process.argv.includes('models')) { console.log(JSON.stringify({ models: [] })); process.exit(0); }
const flag = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const modelId = flag('--model');
let availableModels = [];
let providerConfiguration;
const extension = flag('--extension');
if (extension) {
  const { default: activate } = await import(pathToFileURL(extension).href);
  activate({ registerProvider(provider, config) {
    providerConfiguration = config;
    availableModels = config.models.map(model => ({ modelId: provider + '/' + model.id, name: model.name }));
  } });
  if (!availableModels.some(model => model.modelId === modelId)) throw Error('Selected model missing from native configuration');
}
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: 1, authMethods: [] };
  if (method === 'session/new') {
    result = { sessionId: randomUUID(), ...(modelId ? { models: { currentModelId: modelId, availableModels } } : {}) };
  }
  if (method === 'session/prompt') {
    const input = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\\n');
    const model = providerConfiguration.models[0].id;
    const response = await fetch(providerConfiguration.baseUrl + '/responses', {
      method: 'POST', headers: { 'content-type': 'application/json',
        authorization: 'Bearer ' + process.env[providerConfiguration.apiKey] }, body: JSON.stringify({ model, input }),
    });
    if (!response.ok) throw Error('Fixture Responses request failed (' + response.status + ')');
    const { output } = await response.json();
    send({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: output[0].content[0].text } } } });
    result = { stopReason: 'end_turn' };
  }
  send({ id, result });
}
`;
  await writeFile(nativePath, native);
  const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeExecutableShimSync({ dir: testDir, fileName: process.platform === 'win32' ? 'omp.cmd' : 'omp',
    contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${nativePath}" %*\r\n`
      : `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(nativePath)} "$@"\n` });
  postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'postgres',
    daemonAuthentication: 'existing-terminal', serverEnv: {
      DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    } });
  const account = await fixture.createAccount('custom-provider-user');
  const machine = await fixture.enrollDaemon(account, { env: { PATH: testDir + delimiter + (process.env.PATH ?? '') } });
  const identity = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
  const agentTargetKey = `agent:${identity.pluginId}/${identity.localId}`;
  const connectionId = ProviderConnectionIdSchema.parse('pc_ohmypi_switch_fixture');
  async function setup(actionId: ActionId, input: unknown) {
    const result = await account.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    if (!result.ok) throw new Error(`Fixture ${actionId} refused: ${result.errorCode}`);
    return result.result;
  }
  const { secretId: savedSecretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await setup('secrets.create', { name: 'Synthetic Provider key', kind: 'apiKey', value: providerKey }));
  const created = await setup('providers.connections.create_custom', {
    action: 'createCustom', connectionId, savedSecretId, enable: true, machineId: machine.target.machineId,
    template: normalizeCustomProviderTemplateV1({ name: 'Oh My Pi model switch', protocol: 'openai-responses',
      baseUrl: `http://127.0.0.1:${address.port}/v1`, credentialStyle: 'bearer', catalog: 'manual' }),
    manualModels: [oldModel, nextModel].map(id => ({ id })),
  });
  expect(created).toMatchObject({ status: 'success', created: true });
  expect(await setup('providers.connections.enabled.set', {
    action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId: machine.target.machineId,
  })).toMatchObject({ status: 'success' });

  const projected = await account.execute('providers.models.projection', { agentTargetKey, machineId: machine.target.machineId });
  if (!projected.ok) throw new Error(`Model catalog refused: ${projected.errorCode}`);
  const projection = DaemonProviderModelProjectionResponseV1Schema.parse(projected.result);
  if (projection.status !== 'success') throw new Error(`Model catalog failed: ${projection.error.code}`);
  const models = projection.groups.flatMap(group => group.rows)
    .filter(row => 'providerConnectionId' in row.ref && row.ref.providerConnectionId === connectionId);
  expect(models.map(row => row.ref.modelId)).toEqual(expect.arrayContaining([oldModel, nextModel]));
  const checkedFingerprints = new Set<string>();
  for (const model of models) {
    const compatibility = model.compatibility;
    if (compatibility?.result.status !== 'experimental' || checkedFingerprints.has(compatibility.compatibilityFingerprint)) continue;
    const current = await account.execute('providers.models.list', { connectionId, machineId: machine.target.machineId });
    if (!current.ok) throw new Error(`Model list refused: ${current.errorCode}`);
    const listing = DaemonProviderModelsResponseV1Schema.parse(current.result);
    if (listing.status !== 'success') throw new Error(`Model list failed: ${listing.error.code}`);
    expect(await setup('providers.models.experimental.confirm', {
      action: 'confirmExperimental', connectionId, agentTargetKey, expectedConnectionRevision: listing.connectionRevision,
      modelId: compatibility.result.confirmationScope.kind === 'connection' ? null : model.ref.modelId,
      compatibilityFingerprint: compatibility.compatibilityFingerprint,
    })).toMatchObject({ status: 'success' });
    checkedFingerprints.add(compatibility.compatibilityFingerprint);
  }

  async function open(modelId: string) {
    const result = await account.execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity }, terminal: { mode: 'plain' },
      modelSelection: { v: 2, updatedAt: Date.now(),
        ref: { source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId } },
      connectedServices: { v: 2, bindingsByServiceId: {} },
    });
    if (!result.ok) throw new Error(`Session start refused: ${result.errorCode}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(result.result);
    if (session.type !== 'success') throw new Error(`Session start did not succeed (${JSON.stringify(session)})`);
    return session.sessionId;
  }

  const baseUrl = fixture.server.baseUrl;
  async function answer(sessionId: string, modelId: string) {
    const text = `model-switch-prompt-${randomUUID()}`;
    expect(await account.execute('session.message.send', { sessionId, message: text, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    const crypto = await readDecryptedSessionMetadataV2({ baseUrl, token: account.auth.token,
      sessionId, machineKeys: [account.auth.accountMachineKey] });
    if (!crypto.selectedSecret) throw new Error('Missing fixture Session content key');
    const target = { baseUrl, token: account.auth.token, sessionId, secret: crypto.selectedSecret,
      encryptionVariant: crypto.selectedUsesDataKeyVariant ? 'dataKey' as const : 'legacy' as const };
    await waitForAssistantMessageContaining({ ...target,
      requiredSubstring: `Answer from ${modelId}: ${text}`, timeoutMs: 45_000 });
    return target;
  }

  const original = await open(oldModel);
  const target = await answer(original, oldModel);
  const refused = SessionModelTransitionResultV1Schema.parse(await callSessionScopedRpc({ ...target,
    method: SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION, payload: { v: 1, applyTiming: 'next_prompt',
      selection: { agentTargetKey, providerConnectionId: connectionId, modelId: nextModel } } }));
  expect(refused).toMatchObject({ ok: false, status: 'unsupported',
    activeSelection: { modelId: oldModel }, requestedSelection: { modelId: nextModel } });
  await answer(original, oldModel);
  await answer(await open(nextModel), nextModel);
  expect(upstreamRequests).toEqual([oldModel, oldModel, nextModel]);
}, 0);
