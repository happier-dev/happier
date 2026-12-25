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
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionModelTransitionResultV1Schema } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { writeExecutableShimSync } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { callSessionScopedRpc, waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';

const run = createRunDirs({ runLabel: 'providers-ohmypi-model-switch' });

let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;

afterEach(async () => {
  try { await fixture?.stop(); } finally { await postgres?.stop(); }
});

it('changes the custom Responses model of a running Session and keeps it after a stop', async () => {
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
import { appendFileSync, readFileSync } from 'node:fs';
if (process.argv.includes('--version')) { console.log('omp 19.4.4'); process.exit(0); }
if (process.argv.includes('models')) { console.log(JSON.stringify({ models: [] })); process.exit(0); }
const flag = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const modelId = flag('--model');
let availableModels = [];
let providerConfiguration;
let beforeSwitch;
// The conversation's record. Like the real program, reopening restores the model named last in it.
const recordPath = sessionId => ${JSON.stringify(testDir)} + '/' + sessionId + '.jsonl';
const remember = (sessionId, model) => appendFileSync(recordPath(sessionId), JSON.stringify({ type: 'model_change', model, role: 'default' }) + '\\n');
let currentModelId = modelId;
const extension = flag('--extension');
if (extension) {
  const { default: activate } = await import(pathToFileURL(extension).href);
  const registerProvider = (provider, config) => {
    providerConfiguration = config;
    availableModels = config.models.map(model => ({ modelId: provider + '/' + model.id, name: model.name }));
  };
  activate({ registerProvider, on(name, handler) {
    if (name === 'session_before_switch') beforeSwitch = event => handler(event, { modelRegistry: { registerProvider } });
  } });
  if (!availableModels.some(model => model.modelId === modelId)) throw Error('Selected model missing from native configuration');
}
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  if (method === 'initialize') result = { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } };
  if (method === 'session/new') {
    const sessionId = randomUUID();
    if (modelId) remember(sessionId, modelId);
    result = { sessionId, ...(modelId ? { models: { currentModelId, availableModels } } : {}) };
  }
  if (method === 'session/load') {
    await beforeSwitch?.({ type: 'session_before_switch', reason: 'resume', targetSessionFile: recordPath(params.sessionId) });
    currentModelId = JSON.parse(readFileSync(recordPath(params.sessionId), 'utf8').trim().split('\\n').at(-1)).model;
    if (!availableModels.some(model => model.modelId === currentModelId)) {
      send({ id, error: { code: -32603, message: 'Internal error: Could not restore model ' + currentModelId } });
      continue;
    }
    result = { models: { currentModelId, availableModels } };
  }
  if (method === 'session/set_config_option' && params.configId === 'model') {
    currentModelId = params.value;
    remember(params.sessionId, currentModelId);
    result = { configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: currentModelId,
      options: availableModels.map(model => ({ value: model.modelId, name: model.name })) }] };
  }
  if (method === 'session/prompt') {
    const input = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\\n');
    const model = currentModelId.slice(currentModelId.indexOf('/') + 1);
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
    serverEnv: {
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
  async function open(modelId: string) {
    const result = await account.execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity }, terminal: { mode: 'plain' },
      modelSelection: { v: 2, updatedAt: Date.now(),
        ref: { source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId } },
      connectedServices: { v: 2, bindingsByServiceId: {} },
    });
    if (!result.ok) throw new Error(`Session start refused: ${JSON.stringify(result)}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(result.result);
    if (session.type !== 'success') throw new Error(`Session start did not succeed (${JSON.stringify(session)})`);
    return session.sessionId;
  }

  const baseUrl = fixture.server.baseUrl;
  async function answer(sessionId: string, modelId: string) {
    const text = `model-switch-prompt-${randomUUID()}`;
    expect(await account.execute('session.message.send', { sessionId, message: text, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    const crypto = await account.readSessionCrypto(sessionId);
    if (!crypto.selectedSecret) throw new Error('Missing fixture Session content key');
    const target = { baseUrl, token: account.auth.token, sessionId, secret: crypto.selectedSecret,
      encryptionVariant: crypto.selectedUsesDataKeyVariant ? 'dataKey' as const : 'legacy' as const };
    await waitForAssistantMessageContaining({ ...target,
      requiredSubstring: `Answer from ${modelId}: ${text}`, timeoutMs: 45_000 });
    return target;
  }

  const original = await open(oldModel);
  const target = await answer(original, oldModel);
  const changed = SessionModelTransitionResultV1Schema.parse(await callSessionScopedRpc({ ...target,
    method: SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION, payload: { v: 1, applyTiming: 'next_prompt',
      selection: { agentTargetKey, providerConnectionId: connectionId, modelId: nextModel } } }));
  expect(changed).toMatchObject({ ok: false, status: 'restart_required',
    activeSelection: { modelId: oldModel }, requestedSelection: { modelId: nextModel } });
  await answer(original, nextModel);
  expect(await account.execute('session.stop', { sessionId: original })).toMatchObject({ ok: true });
  await answer(original, nextModel);
  expect(upstreamRequests).toEqual([oldModel, nextModel, nextModel]);
});
