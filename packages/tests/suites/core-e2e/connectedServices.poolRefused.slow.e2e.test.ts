import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { renderSessionInputContextBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { offersUiProviderDeliverAndResume, showsUiProviderUsageLimitCard } from '@happier-tests/ui-provider-failure-presentation';

import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readEncryptedAccountWritePolicy, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createQualifiedConnectedAccountGroup, fetchQualifiedConnectedAccountGroup, readRuntimeAuthRecoveryIntent } from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import {
  SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
  SESSION_PENDING_SEND_NOW_ACTION_ID_V1,
  SESSION_STOP_ACTION_ID_V1,
  SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1,
} from '@happier-dev/protocol/actions/actionIds';
import type { PendingDeliveryStatusV1 } from '@happier-dev/protocol';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'pool-refused' });
const service = OPENAI_CONNECTED_ACCOUNT_SERVICE;

// Replace only Pi's native child process. An unsuccessful command response with
// zero events is Pi's definite refusal to accept the prompt.
async function installPiBoundary(dir: string, logPath: string, refusalGate: string): Promise<string> {
  const script = join(dir, 'pi.cjs');
  const appInputContextSuffix = `\n\n${renderSessionInputContextBlockV1({
    provenance: { v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: 'fixture-person' } },
  })}`;
  await writeFile(script, `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync, watch } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
if (process.argv.includes('--version')) { console.log('0.82.1'); process.exit(0); }
if (process.argv.includes('--help')) { console.log('Pi --mode rpc'); process.exit(0); }
const arg = flag => { const i = process.argv.indexOf(flag); return i < 0 ? undefined : process.argv[i + 1]; };
const model = { provider: arg('--provider') ?? 'openai', id: arg('--model') ?? 'default', name: 'Test model' };
const available = { provider: 'openai', id: 'fake-model', name: 'Test model' };
const send = event => process.stdout.write(JSON.stringify(event) + '\\n');
const sessionArg = process.argv.indexOf('--session');
const sessionId = sessionArg < 0 ? 'pool-fixture-native-session' : process.argv[sessionArg + 1];
function account() {
  try {
    return JSON.parse(readFileSync(join(process.env.PI_CODING_AGENT_DIR, 'auth.json'), 'utf8')).openai?.key;
  } catch { return undefined; }
}
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  const respond = (success, data, error) => send({ type: 'response', id: request.id, command: request.type,
    success, data, error });
  if (request.type === 'get_state') return respond(true, { sessionId, model, isStreaming: false, isCompacting: false });
  if (request.type === 'get_available_models') return respond(true, { models: [available] });
  if (request.type === 'get_commands') return respond(true, { commands: [] });
  if (request.type === 'set_model') {
    Object.assign(model, { provider: request.provider, id: request.modelId });
    return respond(true, model);
  }
  if (request.type !== 'prompt') return respond(true, {});
  const key = account();
  const prompt = request.message.replace(/^<happier_input_context[^>]*>[\\s\\S]*?<\\/happier_input_context>\\s*/, '');
  const contextSuffix = ${JSON.stringify(appInputContextSuffix)};
  const text = prompt.endsWith(contextSuffix) ? prompt.slice(0, -contextSuffix.length) : prompt;
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ account: key, text,
    model: model.provider + '/' + model.id, pid: process.pid, atMs: Date.now() }) + '\\n');
  if (key?.endsWith('-a') && text === 'move this input') {
    const readReset = () => Number(readFileSync(${JSON.stringify(refusalGate)}, 'utf8'));
    const resetAtMs = existsSync(${JSON.stringify(refusalGate)}) ? readReset() : 0;
    if (!resetAtMs || Date.now() < resetAtMs) {
      const refuse = () => {
        const resetAtMs = readReset();
        respond(false, undefined, '429 ' + JSON.stringify({
          error: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.' },
          ...(resetAtMs ? { resetAtMs } : {}),
        }));
      };
      if (existsSync(${JSON.stringify(refusalGate)})) return refuse();
      const waiting = watch(${JSON.stringify(dir)}, () => {
        if (!existsSync(${JSON.stringify(refusalGate)})) return;
        waiting.close();
        refuse();
      });
      if (existsSync(${JSON.stringify(refusalGate)})) { waiting.close(); refuse(); }
      return;
    }
  }
  respond(true, {});
  if (key === 'owner-a' && text === 'renew this sign-in') {
    const message = { role: 'assistant', content: [], api: 'openai-responses', provider: 'openai-codex',
      model: model.id, stopReason: 'error', errorMessage: 'OAuth refresh failed for openai-codex: 401 Unauthorized' };
    send({ type: 'agent_start' });
    send({ type: 'message_end', message });
    // Modern Pi keeps the turn open between an errored attempt and agent_settled.
    send({ type: 'agent_end', messages: [message] });
    return;
  }
  if (key === 'owner-a' && text === 'use this direct key') {
    const message = { role: 'assistant', content: [], api: 'openai-responses', provider: model.provider,
      model: model.id, stopReason: 'error', errorMessage: '401 Unauthorized', timestamp: Date.now() };
    send({ type: 'agent_start' });
    send({ type: 'message_end', message });
    send({ type: 'agent_end', messages: [message], willRetry: false });
    send({ type: 'agent_settled' });
    return;
  }
  if (text === 'stop this turn') {
    send({ type: 'agent_start' });
    return;
  }
  const message = { role: 'assistant', content: [{ type: 'text', text: 'Pi answered' }],
    api: 'openai-responses', provider: model.provider, model: model.id, stopReason: 'stop', timestamp: Date.now() };
  send({ type: 'agent_start' });
  send({ type: 'message_update', message,
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Pi answered' } });
  send({ type: 'message_end', message });
  send({ type: 'agent_end', messages: [message], willRetry: false });
});
`, { mode: 0o755 });
  return platformExecutable(dir, 'pi', script);
}

async function installCopilotBoundary(dir: string, logPath: string): Promise<string> {
  const script = join(dir, 'copilot.cjs');
  await writeFile(script, `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
if (process.argv.includes('--version')) { console.log('1.0.129'); process.exit(0); }
if (process.argv.includes('--help')) { console.log('Copilot --acp --stdio'); process.exit(0); }
const modelId = process.env.COPILOT_MODEL ?? 'default-model';
const sessionId = 'pool-fixture-native-session';
const configOptions = [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: modelId,
  options: [{ value: modelId, name: 'Test model' }] }];
const send = item => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...item }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const respond = result => send({ id: request.id, result });
  if (request.method === 'initialize') return respond({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (request.method === 'session/new') return respond({ sessionId, configOptions });
  if (request.method === 'session/load' || request.method === 'session/set_config_option') return respond({ configOptions });
  if (request.method !== 'session/prompt') return respond({});
  const account = process.env.COPILOT_PROVIDER_BEARER_TOKEN;
  const text = request.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('\\n')
    .replace(/^<happier_input_context[^>]*>[\\s\\S]*?<\\/happier_input_context>\\s*/, '');
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ account, text: text.replace(/<happier_coding_prompt[^>]*>[\\s\\S]*?<\\/happier_coding_prompt>\\s*/, ''), model: modelId, pid: process.pid }) + '\\n');
  // ACP request rejection with structured provider quota evidence and no updates.
  if (account?.endsWith('-a')) return send({ id: request.id, error: {
    code: -32602, message: 'The provider account cannot accept this prompt',
    data: { status: 429, error: { code: 'insufficient_quota' } },
  } });
  send({ method: 'session/update', params: { sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Copilot answered' } } } });
  respond({ stopReason: 'end_turn' });
});
`, { mode: 0o755 });
  return platformExecutable(dir, 'copilot', script);
}

async function platformExecutable(dir: string, name: string, script: string): Promise<string> {
  if (process.platform !== 'win32') return script;
  const executable = join(dir, `${name}.cmd`);
  await writeFile(executable, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  return executable;
}

it.each([
  { backend: 'pi', role: 'owner', pool: 'direct', queueFollower: false, stop: 'without Stop' },
  { backend: 'pi', role: 'owner', pool: 'direct', queueFollower: true, stop: 'with Stop during sign-in refusal' },
  { backend: 'pi', role: 'owner', pool: 'replacement', queueFollower: true, stop: 'without Stop' },
  { backend: 'pi', role: 'owner', pool: 'replacement', queueFollower: true, stop: 'with Stop before refusal' },
  { backend: 'pi', role: 'guest', pool: 'replacement', queueFollower: false, stop: 'without Stop' },
  { backend: 'pi', role: 'owner', pool: 'exhausted', queueFollower: false, stop: 'without Stop' },
  { backend: 'copilot', role: 'owner', pool: 'replacement', queueFollower: false, stop: 'without Stop' },
  { backend: 'pi', role: 'owner', pool: 'direct', queueFollower: true, stop: 'with saved Ask and Deliver and resume', preference: 'ask', recovery: 'resume' },
  { backend: 'pi', role: 'owner', pool: 'direct', queueFollower: true, stop: 'with saved Ask and Send again', preference: 'ask', recovery: 'send_again' },
  { backend: 'pi', role: 'owner', pool: 'direct', queueFollower: true, stop: 'with saved Ask and Send again on another account', preference: 'ask', recovery: 'switch' },
  { backend: 'pi', role: 'guest', pool: 'direct', queueFollower: true, stop: 'with saved Ask', preference: 'ask' },
  { backend: 'pi', role: 'owner', pool: 'direct', queueFollower: true, stop: 'with saved Wait', preference: 'wait' },
] as const)('handles a refused $backend input for the $role with pool outcome $pool $stop', async (scenario) => {
  const { backend, role, pool, queueFollower, stop } = scenario;
  const preference = 'preference' in scenario ? scenario.preference : null;
  const recovery = 'recovery' in scenario ? scenario.recovery : null;
  const stopDuringRefusal = stop === 'with Stop during sign-in refusal';
  const plainAccount = role === 'guest' || preference !== null || stopDuringRefusal;
  const stopBeforeRefusal = stop === 'with Stop before refusal';
  const sharedSession = role === 'guest';
  const agent = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[backend];
  const modelId = backend === 'pi' ? 'openai/fake-model' : 'fake-model';
  const dir = run.testDir([backend, role, pool, ...(preference || stopDuringRefusal ? [stop.replaceAll(' ', '-')] : stopBeforeRefusal ? ['stop'] : [])].join('-'));
  const log = join(dir, 'native-prompts.jsonl');
  const refusalGate = join(dir, 'release-refusal');
  const env = backend === 'pi'
    ? { HAPPIER_PI_PATH: await installPiBoundary(dir, log, refusalGate) }
    : { HAPPIER_COPILOT_PATH: await installCopilotBoundary(dir, log) };
  if (!queueFollower) await writeFile(refusalGate, '');
  const fixture = await startProjectDaemonFixture({
    testDir: dir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(plainAccount ? { daemonAuthentication: 'existing-terminal' } : {}),
    serverEnv: { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      ...(recovery === 'resume' ? { HAPPIER_FEATURE_SESSIONS_USAGE_LIMIT_RECOVERY__ENABLED: '1' } : {}),
      ...(plainAccount ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
    },
  });
  onTestFinished(() => fixture.stop());
  const plain = plainAccount ? { encryptionMode: 'plain' as const } : undefined;
  const owner = await fixture.createAccount('owner', plain);
  const guest = sharedSession ? await fixture.createAccount('guest', plain) : null;
  const requester = guest ?? owner;
  if (preference) {
    await upsertPlainAccountSettingsV2({ baseUrl: fixture.server.baseUrl, token: owner.auth.token,
      settings: { usageLimitRecoveryPreference: preference } });
    if (guest) await upsertPlainAccountSettingsV2({ baseUrl: fixture.server.baseUrl, token: guest.auth.token,
      settings: { usageLimitRecoveryPreference: 'wait' } });
  }
  const accountId = (person: typeof requester) => fetchAccountId(fixture.server.baseUrl, person.auth.token);
  const settle = async (result: ReturnType<typeof requester.executeAsPerson>) => {
    const value = await result;
    if (!value.ok) throw new Error(JSON.stringify(value));
    return value.result;
  };
  const saveKey = async (profile: string, key: string) => {
    const token = owner.credentials.token;
    const payload = { v: 1 as const, values: { token: key } };
    const content = plainAccount
      ? sealQualifiedConnectedAccountContentEnvelope({ accountMode: 'plain', kind: 'credential', payload, randomBytes })
      : await (async () => {
          const material = resolveCliAccountScopedCryptoMaterial(owner.credentials);
          if (!material) throw new Error('Missing fixture Account material');
          const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: fixture.server.baseUrl, token });
          return sealQualifiedConnectedAccountContentEnvelope({
            writePolicy, kind: 'credential', accountMode: 'e2ee', material, randomBytes, payload,
          });
        })();
    const response = await fetchJson(`${fixture.server.baseUrl}/v4/connect/qualified/credential`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ref: { service, accountId: profile }, authenticationModeId: 'api-key', expectedCredentialRevision: null, metadata: {},
        content,
      }),
    });
    expect(response.status, JSON.stringify(response.data)).toBe(200);
  };
  await saveKey('a', 'owner-a');
  if (pool !== 'direct' || recovery === 'switch') await saveKey('b', 'owner-b');
  const group = {
    serverBaseUrl: fixture.server.baseUrl, authToken: owner.auth.token, legacyServiceId: 'openai', groupId: 'refused-input-pool',
  } as const;
  if (pool !== 'direct') await createQualifiedConnectedAccountGroup({
    ...group, activeConnectedAccountId: 'a', memberConnectedAccountIds: pool === 'exhausted' ? ['a'] : ['a', 'b'], preTurnProbeMode: 'never',
  });
  const machine = await fixture.enrollDaemon(owner, { env });
  const started = await owner.withPersonActionClient(async execute => SessionSpawnNewActionResultV1Schema.parse(await settle(joinSessionStart(
      { executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
        creationKey: randomUUID(), executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: agent }, terminal: { mode: 'plain' }, permissionMode: 'read-only',
        approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {
          [buildQualifiedPluginContributionKey(service)]: pool === 'direct'
            ? { source: 'connected', selection: 'profile', profileId: 'a' }
            : { source: 'connected', selection: 'group', groupId: group.groupId },
        } }, modelSelection: { v: 1, updatedAt: Date.now(), ref: { agentTargetKey: `agent:${buildQualifiedPluginContributionKey(agent)}`,
          providerConnectionId: null, modelId } },
      }),
  ))));
  if (started.type !== 'success') throw new Error(`Session start returned ${JSON.stringify(started)}`);
  if (guest) {
    const baseUrl = fixture.server.baseUrl;
    await setUsername(baseUrl, owner.auth.token, 'pool_owner');
    await setUsername(baseUrl, guest.auth.token, 'pool_guest');
    await addFriend(baseUrl, owner.auth.token, await accountId(guest));
    await addFriend(baseUrl, guest.auth.token, await accountId(owner));
    const grant = await fetchJson(`${fixture.server.baseUrl}/v2/sessions/access-grants/set`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId, subject: { kind: 'account', accountId: await accountId(guest) },
        accessLevel: 'edit', canApprovePermissions: false }),
    });
    expect(grant.status, JSON.stringify(grant.data)).toBe(200);
  }
  await requester.withPersonActionClient(async (execute, _compose, openSession) => {
    const query = { baseUrl: fixture.server.baseUrl, token: requester.auth.token, sessionId: started.sessionId };
    const prompts = async (): Promise<Array<{ account: string; text: string; model: string; pid: number; atMs?: number }>> => {
      const raw = await readFile(log, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    };
    if (stopBeforeRefusal) {
      expect(await settle(execute('session.message.send', { sessionId: started.sessionId, message: 'stop this turn',
        localId: randomUUID(), requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' }))).toMatchObject({ status: 'accepted' });
      await waitFor(async () => (await fetchSessionV2(query.baseUrl, query.token, query.sessionId)).latestTurnStatus === 'in_progress',
        { timeoutMs: 40_000, context: 'the first native turn is running on A' });
    }
    const localId = randomUUID();
    const text = stopDuringRefusal ? 'renew this sign-in' : pool === 'direct' && !preference ? 'use this direct key' : 'move this input';
    expect(await settle(execute('session.message.send', { sessionId: started.sessionId, message: text, localId,
      requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' }))).toMatchObject({ status: 'accepted' });
    if (stopBeforeRefusal) {
      expect((await prompts()).map(row => row.text)).toEqual(['stop this turn']);
      expect(await execute('session.turn.cancel', { sessionId: started.sessionId })).toMatchObject({ ok: true });
    }
    await waitFor(async () => (await prompts()).some(row => row.account === 'owner-a' && row.text === text),
      { timeoutMs: 40_000, context: 'the original queued input reaches the native Agent on A' });
    if (stopDuringRefusal) {
      const readSession = () => fetchSessionV2(query.baseUrl, query.token, query.sessionId);
      const pending = async () => (await fetchJson<{ pending: Array<{ localId: string; deliveryStatus: PendingDeliveryStatusV1 }> }>(
        `${query.baseUrl}/v2/sessions/${query.sessionId}/pending`, { headers: { authorization: `Bearer ${query.token}` } },
      )).data.pending;
      const send = async (message: string) => {
        const localId = randomUUID();
        expect(await settle(execute('session.message.send', { sessionId: started.sessionId, message, localId,
          requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' }))).toMatchObject({ status: 'accepted' });
        return localId;
      };
      await settle(execute('settings.set', { anchor: 'coordination.sessionMessageCollect', value: { afterMinutes: null } }));
      await waitFor(async () => (await readSession()).latestTurnStatus === 'in_progress',
        { timeoutMs: 40_000, context: 'Pi is still settling the refused native turn' });
      const first = await send('first Pi waiter');
      const second = await send('second Pi waiter');
      const queue = async () => (await pending()).map(row => [row.localId, row.deliveryStatus.status]);
      expect(await queue()).toEqual([[first, 'queued'], [second, 'queued']]);
      expect(await execute('session.turn.cancel', { sessionId: started.sessionId })).toMatchObject({ ok: true });
      await waitFor(async () => (await readSession()).latestTurnStatus === 'cancelled',
        { timeoutMs: 40_000, context: 'Home confirms the Stop' });
      expect(await queue()).toEqual([[first, 'blocked'], [second, 'blocked']]);
      expect((await prompts()).map(row => row.text)).toEqual([text]);

      await send('ordinary Pi send');
      await waitFor(async () => (await prompts()).length >= 4 && (await pending()).length === 0
        && (await readSession()).latestTurnStatus === 'completed',
      { timeoutMs: 75_000, context: 'Pi finishes the waiters and the next Send' }).catch(async error => {
        throw new Error(JSON.stringify({
          prompts: (await prompts()).map(row => row.text),
          pending: await queue(),
          latestTurnStatus: (await readSession()).latestTurnStatus,
        }), { cause: error });
      });
      expect((await prompts()).map(row => row.text)).toEqual([text, 'first Pi waiter', 'second Pi waiter', 'ordinary Pi send']);
      return;
    }
    if (pool === 'direct' && !preference) {
      const readSession = () => fetchSessionV2(query.baseUrl, query.token, query.sessionId);
      await waitFor(async () => (await readSession()).latestTurnStatus === 'failed',
        { timeoutMs: 40_000, context: 'the Pi sign-in refusal reached Home' });
      expect((await readSession()).lastRuntimeIssue).toMatchObject({
        failureCause: { phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401 },
        usageLimit: {
          limitCategory: 'auth_invalid',
          connectedService: { serviceId: buildQualifiedPluginContributionKey(service), profileId: 'a', groupId: null },
        },
      });
      return;
    }
    const follower = { localId: randomUUID(), text: 'queued after it' };
    const resetAtMs = preference ? Date.now() + (recovery === 'resume' || preference === 'wait' ? 30_000 : 120_000) : null;
    if (queueFollower) {
      expect(await settle(execute('session.message.send', { sessionId: started.sessionId, message: follower.text,
        localId: follower.localId, requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none' }))).toMatchObject({ status: 'accepted' });
      if (resetAtMs === null) {
        await writeFile(refusalGate, '');
      } else {
        const responseFile = `${refusalGate}.next`;
        await writeFile(responseFile, String(resetAtMs));
        await rename(responseFile, refusalGate);
      }
    }
    const requesterId = await accountId(requester);
    if (preference || pool === 'exhausted') {
      const pending = async () => (await fetchJson<{ pending: Array<{
        localId: string; accountActor: { accountId: string } | null; deliveryStatus: PendingDeliveryStatusV1;
      }> }>(`${query.baseUrl}/v2/sessions/${query.sessionId}/pending`, {
        headers: { authorization: `Bearer ${query.token}` },
      })).data.pending;
      await waitFor(async () => (await pending()).some(row => row.localId === localId && row.deliveryStatus.status === 'blocked'),
        { timeoutMs: 40_000, context: 'Home keeps the refused input and shows the quota failure' });
      expect(await pending()).toContainEqual(expect.objectContaining({
        localId, accountActor: expect.objectContaining({ accountId: requesterId }), deliveryStatus: expect.objectContaining({
          status: 'blocked', reason: 'provider_rejected_before_acceptance',
          runtimeIssueV1: expect.objectContaining({ source: 'usage_limit' }),
        }),
      }));
      expect(await prompts()).toMatchObject([{ account: 'owner-a', text, model: modelId }]);
      if (!preference) {
        expect((await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId).toBe('a');
        return;
      }
      expect((await pending()).map(row => row.localId)).toEqual([localId, follower.localId]);
      const readIntent = () => readRuntimeAuthRecoveryIntent({
        fixture: { daemonHomeDir: machine.homeDir, serverId: machine.cliServerId },
        sessionId: started.sessionId, serviceId: 'openai', profileId: 'a', groupId: null,
      });
      await waitFor(async () => {
        const settled = await readIntent();
        return settled?.status === 'cancelled' || (settled?.status === 'waiting' && Number(settled.attemptCount) > 0);
      }, { timeoutMs: 15_000, context: 'the daemon settles the actual refusal in the recovery scheduler' });
      const intent = await readIntent();
      expect(intent).toMatchObject({
        classification: { rejectedInput: { localId }, resetsAtMs: resetAtMs, usageLimitRecoveryPreference: preference },
      });
      if (preference === 'ask') {
        expect(intent).toMatchObject({ status: 'cancelled', nextRetryAtMs: null });
        if (!recovery) return;
      } else {
        expect(intent).toMatchObject({ status: 'waiting', nextRetryAtMs: expect.any(Number) });
        expect(intent?.nextRetryAtMs).toBeGreaterThanOrEqual(resetAtMs!);
      }

      if (recovery === 'resume') {
        if (resetAtMs === null) throw new Error('Expected the provider to report a reset time');
        const blocked = (await pending()).find(row => row.localId === localId)?.deliveryStatus;
        const issue = blocked?.status === 'blocked' ? blocked.runtimeIssueV1 : undefined;
        if (!issue) throw new Error('Expected a quota refusal on the original input');
        const issueFingerprint = buildUsageLimitIssueFingerprint(issue);
        const inspectQuotaCard = async (active: boolean) => {
          const { sessionBefore, metadata } = await readDecryptedSessionMetadataV2({ ...query, accountEncryptionMode: 'plain' });
          expect(sessionBefore.active).toBe(active);
          for (const nowMs of [resetAtMs - 1, resetAtMs + 1]) {
            expect(showsUiProviderUsageLimitCard({ session: sessionBefore, metadata, nowMs })).toBe(false);
          }
          // The queued input's fingerprint lets us probe the Action even though no card offers it.
          const probe = await execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeEnable, {
            sessionId: started.sessionId,
            issueFingerprint,
            resumePromptMode: 'standard',
          });
          expect(probe, JSON.stringify(probe)).toMatchObject({ ok: false });
        };

        await inspectQuotaCard(true);
        const stopped = await execute(SESSION_STOP_ACTION_ID_V1, {
          sessionId: started.sessionId, stopIntent: 'explicit_stop',
        });
        expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
        await waitFor(async () => !(await fetchSessionV2(query.baseUrl, query.token, query.sessionId)).active,
          { timeoutMs: 40_000, context: 'the Session is stopped with its original message still pending' });
        expect(Date.now()).toBeLessThan(resetAtMs);
        await inspectQuotaCard(false);
        await waitFor(() => Date.now() >= resetAtMs, { timeoutMs: 45_000, context: 'the provider limit has reset' });
        expect(await prompts()).toHaveLength(1);
        expect((await pending()).map(row => row.localId)).toEqual([localId, follower.localId]);

        const page = await openSession(started.sessionId);
        try {
          await page.readPending();
          expect(offersUiProviderDeliverAndResume(started.sessionId, localId)).toBe(true);
          const sent = await execute(SESSION_PENDING_SEND_NOW_ACTION_ID_V1, {
            sessionId: started.sessionId, localId, deliveryIntent: 'deliver_and_resume',
          });
          expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
        } finally {
          page.close();
        }
      } else if (recovery === 'send_again') {
        await writeFile(refusalGate, String(Date.now()));
      } else if (recovery === 'switch') {
        const serviceId = buildQualifiedPluginContributionKey(service);
        const result = await execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, {
          sessionId: started.sessionId, machineId: machine.target.machineId,
          routing: {
            agentId: backend, selectedServiceId: serviceId,
            bindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'b' } } },
          },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true } });
        expect((await pending()).map(row => row.localId)).toEqual([localId, follower.localId]);
      }
      if (recovery && recovery !== 'resume') {
        const sent = await execute(SESSION_PENDING_SEND_NOW_ACTION_ID_V1, {
          sessionId: started.sessionId, localId, deliveryIntent: 'interrupt_and_send',
        });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      }

      await waitFor(async () => (await prompts()).length >= 3 && (await pending()).length === 0
        && (await fetchSessionV2(query.baseUrl, query.token, query.sessionId)).latestTurnStatus === 'completed',
        { timeoutMs: 75_000, context: 'the runner sends the refused message once before the next one' });
      const deliveredAccount = recovery === 'switch' ? 'owner-b' : 'owner-a';
      const attempts = await prompts();
      if (preference === 'wait' || recovery === 'resume') {
        expect(attempts[1]?.atMs).toBeGreaterThanOrEqual(resetAtMs!);
      }
      expect(attempts.map(row => [row.account, row.text])).toEqual([
        ['owner-a', text], [deliveredAccount, text], [deliveredAccount, follower.text],
      ]);
    } else {
      await waitFor(async () => (await fetchQualifiedConnectedAccountGroup(group)).activeConnectedAccountId === 'b',
        { timeoutMs: 40_000, context: 'the real daemon moves the pool after the Agent refuses the prompt' });
      await waitFor(async () => (await prompts()).filter(row => row.account === 'owner-b').length >= (queueFollower ? 2 : 1)
        && (await fetchSessionV2(query.baseUrl, query.token, query.sessionId)).latestTurnStatus === 'completed',
      { timeoutMs: 50_000, context: 'the replacement completes the original durable input' });
      const attempts = await prompts();
      expect(attempts.map(({ account, text, model }) => ({ account, text, model }))).toEqual([
        ...(stopBeforeRefusal ? [{ account: 'owner-a', text: 'stop this turn', model: modelId }] : []),
        { account: 'owner-a', text, model: modelId },
        { account: 'owner-b', text, model: modelId },
        ...(queueFollower ? [{ account: 'owner-b', text: follower.text, model: modelId }] : []),
      ]);
      expect(attempts.find(row => row.account === 'owner-b')?.pid).not.toBe(attempts[0]?.pid);
    }
    const response = await fetchJson<{ messages: Array<{
      seq: number; localId: string | null; accountActor?: { accountId: string } | null;
    }> }>(`${query.baseUrl}/v1/sessions/${query.sessionId}/messages?afterSeq=0&limit=100`, {
      headers: { authorization: `Bearer ${query.token}` },
    });
    expect(response.status).toBe(200);
    const transcript = response.data.messages;
    const original = transcript.filter(row => row.localId === localId);
    expect(original).toMatchObject([{ accountActor: { accountId: requesterId } }]);
    if (queueFollower) {
      const queued = transcript.filter(row => row.localId === follower.localId);
      expect(queued).toHaveLength(1);
      expect(queued[0]?.seq).toBeGreaterThan(original[0]!.seq);
    }
    expect(transcript.filter(row => row.localId?.startsWith('connected-service-continuation:'))).toHaveLength(0);
  });
}, 420_000);
