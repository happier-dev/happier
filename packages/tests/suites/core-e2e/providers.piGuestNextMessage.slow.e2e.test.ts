import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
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

it.each(['plain', 'e2ee'] as const)('uses the guest’s own Providers in a shared Pi Session (%s)', async mode => {
  const testDir = createRunDirs({ runLabel: 'pi-guest-next-message' }).testDir(mode);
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
    },
  });
  onTestFinished(() => fixture.stop());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const enrolledOwner = await fixture.createAccount('home-owner');
  const settle = async (result: ReturnType<typeof enrolledOwner.executeAsPerson>) => {
    const settled = await result;
    if (!settled.ok) throw new Error(JSON.stringify(settled));
    return settled.result;
  };

  await fixture.claimHomeOwner(enrolledOwner);
  if (mode === 'plain') {
    const home = HomeGovernanceProjectionV1Schema.parse(await settle(enrolledOwner.executeAsPerson('home.governance.get', {})));
    await settle(enrolledOwner.executeAsPerson('home.policy.set', {
      expectedRevision: home.policy.revision, confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
    }));
  }
  const owner = mode === 'e2ee' ? enrolledOwner : await fixture.createAccount('owner', { encryptionMode: mode });
  const guest = await fixture.createAccount('guest', mode === 'plain' ? { encryptionMode: mode } : undefined);
  const team = TeamCreationResultV1Schema.parse(await settle(enrolledOwner.executeAsPerson('teams.create', {
    v: 1, name: 'Shared computer', initialOwnerAccountId: await fetchAccountId(fixture.server.baseUrl, enrolledOwner.auth.token),
    requestKey: randomUUID(),
  })));
  const guestId = await fetchAccountId(fixture.server.baseUrl, guest.auth.token);
  for (const accountId of mode === 'plain'
    ? [guestId, await fetchAccountId(fixture.server.baseUrl, owner.auth.token)] : [guestId]) {
    await settle(enrolledOwner.executeAsPerson('teams.members.add', {
      v: 1, teamId: team.id, accountId, role: 'member', historyAccess: 'all_existing',
    }));
  }
  const machine = await fixture.enrollDaemon(owner, { workspaceDir: testDir, env: { PI_CODING_AGENT_DIR: machineHome } });
  expect(await settle(owner.executeAsPerson('machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: guestId },
  }))).toMatchObject({ kind: 'saved' });
  if (mode === 'e2ee') await settle(owner.executeAsPerson('machines.access.prepareKeys', machine.target));
  const cli = await guest.actionsFromAccountCli();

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
    async function startRuns() {
      const failures: unknown[] = [];
      for (const [surface, press] of [['App', execute], ['CLI', cli.execute]] as const) {
        for (const [selection, named] of [['Session selection', undefined], ['named Provider', replacement]] as const) {
          try {
            const marker = `${surface} ${selection} ${randomUUID()}`;
            const result = await press('execution.run.start', {
              sessionId, intent: 'delegate', backendTarget: agentTarget, instructions: marker,
              permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
              ...(named ? { modelSelection: { agentTargetKey, providerConnectionId: named.providerConnectionId, modelId: named.modelId } } : {}),
            }, { defaultSessionId: sessionId, executionRunTargetMachineId: machine.target.machineId });
            if (!result.ok) throw new Error(`${surface} ${selection}: ${result.errorCode}`);
            const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
            const observed = () => requests.find(({ messages }) => JSON.stringify(messages).includes(marker));
            await waitFor(() => Boolean(observed()), { timeoutMs: 45_000, context: `Pi receives the ${surface} ${selection} Run` })
              .catch(async (error: unknown) => {
                const read = await execute('execution.run.get', { sessionId, runId });
                const run = read.ok ? ExecutionRunGetResponseSchema.parse(read.result).run : undefined;
                throw new Error(`${surface} ${selection}: status=${run?.status ?? 'unavailable'} code=${run?.error?.code ?? (read.ok ? 'none' : read.errorCode)}`, { cause: error });
              });
            expect(observed()).toMatchObject({ model: named?.modelId ?? initial.modelId, credential: 'selected-guest' });
          } catch (error) {
            failures.push(error);
          }
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Pi guest Run starts');
    }
    if (mode === 'e2ee') return await startRuns();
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
