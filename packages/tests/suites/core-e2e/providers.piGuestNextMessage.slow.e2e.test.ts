import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.pi', localId: 'pi' } } as const;
const agentTargetKey = 'agent:happier.agent.pi/pi';
const first = { id: 'guest_first', key: 'pi-fixture-guest-first', reply: 'Reply from the first guest Provider' };
const next = { id: 'guest_next', key: 'pi-fixture-guest-next', reply: 'Reply from the next guest Provider' };
const machineKey = 'pi-fixture-machine-sign-in';

it('keeps the guest Pi conversation when the next message uses their other Provider', async () => {
  const testDir = createRunDirs({ runLabel: 'pi-guest-next-message' }).testDir('switch');
  const machineHome = join(testDir, 'machine-pi');
  const machineAuth = JSON.stringify({ openai: { type: 'api_key', key: machineKey } });
  await mkdir(join(machineHome, 'sessions'), { recursive: true });
  await writeFile(join(machineHome, 'auth.json'), machineAuth);

  const requests: { model: string; credential: string; messages: unknown }[] = [];
  const vendor = createServer(async (request, response) => {
    if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { model, messages } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const selected = [first, next].find(candidate => candidate.id === model);
    const authorization = request.headers.authorization;
    const credential = authorization === `Bearer ${selected?.key}` ? 'selected-guest'
      : authorization === `Bearer ${machineKey}` ? 'machine' : 'unexpected';
    requests.push({ model, credential, messages });
    if (!selected || credential !== 'selected-guest') {
      response.writeHead(401).end();
      return;
    }
    const frames = [[{ role: 'assistant', content: selected.reply }, null], [{}, 'stop']];
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(frames.map(([delta, finish]) =>
      `data: ${JSON.stringify({ id: selected.id, created: 1, model,
        object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`).join('')
      + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(vendor, 'listening');
  onTestFinished(() => new Promise<void>(resolve => { vendor.close(() => resolve()); vendor.closeAllConnections(); }));
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing local Provider address');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;

  const fixture = await startTeamSetupFFixture({
    testDir, dbProvider: 'sqlite',
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => fixture.stop());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const guest = await fixture.createAccount('guest', { encryptionMode: 'plain' });
  const settle = async (result: ReturnType<typeof guest.executeAsPerson>) => {
    const settled = await result;
    if (!settled.ok) throw new Error(JSON.stringify(settled));
    return settled.result;
  };

  await fixture.claimHomeOwner(owner);
  const team = TeamSummaryV1Schema.parse(await settle(owner.executeAsPerson('teams.create', {
    v: 1, name: 'Shared computer', initialOwnerAccountId: await fetchAccountId(fixture.server.baseUrl, owner.auth.token),
    requestKey: randomUUID(),
  })));
  const guestId = await fetchAccountId(fixture.server.baseUrl, guest.auth.token);
  await settle(owner.executeAsPerson('teams.members.add', {
    v: 1, teamId: team.id, accountId: guestId, role: 'member', historyAccess: 'all_existing',
  }));
  const machine = await fixture.enrollDaemon(owner, { workspaceDir: testDir, env: { PI_CODING_AGENT_DIR: machineHome } });
  await settle(owner.executeAsPerson('machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
  }));

  await guest.withPersonActionClient(async execute => {
    async function addProvider(provider: typeof first) {
      const connectionId = ProviderConnectionIdSchema.parse(`pc_${provider.id}`);
      const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
        await settle(execute('secrets.create', { name: provider.id, kind: 'apiKey', value: provider.key })));
      expect(await settle(execute('providers.connections.create_custom', {
        action: 'createCustom', connectionId, savedSecretId: secretRef, enable: false, manualModels: [{ id: provider.id }],
        template: normalizeCustomProviderTemplateV1({
          name: provider.id, protocol: 'openai-chat', baseUrl, credentialStyle: 'bearer', catalog: 'manual',
        }),
      }))).toMatchObject({ status: 'success' });
      expect(await settle(execute('providers.connections.enabled.set', {
        action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId: machine.target.machineId,
      }))).toMatchObject({ status: 'success' });
      return { source: 'account_provider_connection' as const, agentTargetKey, providerConnectionId: connectionId, modelId: provider.id };
    }

    const initial = await addProvider(first);
    const replacement = await addProvider(next);
    const started = SessionSpawnNewActionResultV1Schema.parse(await settle(joinSessionStart({ executeAsPerson: execute },
      machine.target.serverId, await execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget, permissionMode: 'read-only', approvalProfileId: null,
        modelSelection: { v: 2, updatedAt: Date.now(), ref: initial },
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
      }))));
    if (started.type !== 'success') throw new Error(`Pi launch failed: ${JSON.stringify(started)}`);
    const { sessionId } = started;
    async function runnerPid() {
      const listed = await daemonControlPostJson<{ children?: { happySessionId: string; pid: number }[] }>({
        port: machine.daemon.state.httpPort, controlToken: machine.daemon.state.controlToken, path: '/list',
      });
      const runner = listed.data?.children?.find(child => child.happySessionId === sessionId);
      if (!runner) throw new Error('Pi runner missing from the Machine');
      return runner.pid;
    }
    async function send(message: string) {
      expect(await settle(execute('session.message.send', { sessionId, message, reply: 'none' }))).toMatchObject({ status: 'accepted' });
    }
    const readSession = () => fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId);
    await send('First guest prompt');
    await waitFor(async () => requests.length > 0 && (await readSession()).latestTurnStatus === 'completed',
      { timeoutMs: 45_000, context: 'first Pi reply' });
    expect(requests.map(({ model, credential }) => ({ model, credential }))).toEqual([{ model: first.id, credential: 'selected-guest' }]);
    const originalPid = await runnerPid();

    const switched = await execute('session.message.send', {
      sessionId, message: 'Next guest prompt', reply: 'wait', timeoutSeconds: 45,
      modelSelection: { v: 2, updatedAt: Date.now(), ref: replacement },
    });
    expect(switched, JSON.stringify(switched)).toMatchObject({ ok: true, result: { status: 'replied' } });
    expect(requests.map(({ model, credential }) => ({ model, credential }))).toEqual([
      { model: first.id, credential: 'selected-guest' },
      { model: next.id, credential: 'selected-guest' },
    ]);
    expect(JSON.stringify(requests[1]?.messages)).toContain(first.reply);
    expect(JSON.stringify(requests[1]?.messages)).toContain('Next guest prompt');
    expect(await runnerPid()).toBe(originalPid);
    expect(await readdir(join(machineHome, 'sessions'))).toEqual([]);
    expect(await readFile(join(machineHome, 'auth.json'), 'utf8')).toBe(machineAuth);
  });
});
