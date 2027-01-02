import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import fastify from 'fastify';
import { expect, it, onTestFinished } from 'vitest';

import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions/machineAccessActionFamily';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { openExternalActionInvocationTransportKeyV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { tokenizeShellWords } from '@happier-dev/protocol/tools/shellWords';

import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { SUPPORTED_SCHEMA_VERSION } from '@/persistence';
import { projectPath } from '@/projectPath';
import { observeAuthenticatedHomeConnection } from '@/server/profileObservation';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installationRecipientAnswerFixture, installationKeyPairFixture, installationXWingFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

const runFile = promisify(execFile);
const accountId = 'team-member';
const controllerAccountId = 'team-manager';
const homeId = 'srv_team_preset_retry';
const presetId = 'team-preset';
const serverId = 'team-home';
const controller = { machineId: 'team-controller', installationId: 'team-installation' };
const draft = {
  sessionPlacement: { kind: 'preset', homeId, presetId },
  directory: { kind: 'path', path: '/workspace' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
};

async function setupHome() {
  const app = fastify();
  const requests: string[] = [];
  app.addHook('onError', async (_request, _reply, error) => {
    requests.push(error.message);
  });
  app.addHook('onResponse', async (request, reply) => {
    requests.push(`${request.method} ${request.url} ${reply.statusCode}`);
  });
  const directory = await createTempDir('team-preset-cli-retry-');
  onTestFinished(async () => {
    await app.close();
    await removeTempDir(directory);
  });
  const token = ['e30', Buffer.from(JSON.stringify({
    sub: accountId, tokenEpoch: 1, provenance: { v: 1, kind: 'account', authority: 'present_user' },
  })).toString('base64url'), 'signature'].join('.');
  const secret = Buffer.alloc(32, 41);
  const credentials = { token, encryption: { type: 'legacy' as const, secret } };
  const features = registerAccountHomeHttp(app, {
    accountId, serverId: homeId, encryptionMode: 'e2ee',
    settingsContent: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings', material: credentials.encryption, payload: {}, randomBytes,
    }) },
    sealRecipient: await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret: secret }),
  });
  registerAccountArtifactRoutes(app, accountId, { encryptionMode: 'e2ee' });
  app.get('/v1/features', async () => features);
  app.get('/v1/features/authenticated', async () => features);
  const preset = {
    id: presetId, homeId, revision: 1, owner: { kind: 'team', teamId: 'team' },
    contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(40).toString('base64') },
    recipients: [], controller, teamAcquireDelegated: true, retention: { kind: 'until-delete' },
  };
  app.post('/v1/machines/presets/get', async () => ({ kind: 'found', preset }));
  const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
  app.post(MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1, async () => ({
    kind: 'resolved', controller, controllerAccess: {
      installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString('base64url'),
      custodian: { accountId: controllerAccountId },
    },
  }));
  const acquirePath = `/v1/actions/${MANAGED_ACQUIRE_ACTION_ID_V1}`;
  app.post(`${acquirePath}/execution-authorization`, async request => {
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
    const envelope = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body).envelope;
    return ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'home-root', installationRecipient: installationRecipientAnswerFixture(installation, controller.installationId),
      binding: {
        accountId, custodianAccountId: controllerAccountId, authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'e2ee', serverIdentityId: homeId, ...controller, actionId: MANAGED_ACQUIRE_ACTION_ID_V1,
        requestId: envelope.requestId, target: envelope.target, managedAcquireDelegation: true,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      },
    });
  });
  const creations = new Map<string, { managedId: string; machineId: string }>();
  app.post(acquirePath, async request => {
    const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
    const requestId = envelope.requestId;
    if (!requestId) throw new Error('Missing acquisition request ID');
    const creation = creations.get(requestId) ?? {
      managedId: `creation-${creations.size + 1}`, machineId: `guest-${creations.size + 1}`,
    };
    creations.set(requestId, creation);
    const execution = { ok: true, result: { managedId: creation.managedId } };
    if (envelope.v === 1) return { v: 1, actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requestId, execution };
    if (!executionAuthorization) throw new Error('Missing acquisition authorization');
    const recipient = { authorization: executionAuthorization, ...controller, serverIdentityId: homeId,
      installationXWing: installationXWingFixture(installation.secretKey) };
    const material = openManagedControllerActionCodecV1(recipient) ?? openExternalActionInvocationTransportKeyV1(recipient);
    if (!material) throw new Error('Could not open acquisition response key');
    return prepareExternalActionResponseV2({ request: envelope,
      binding: projectExternalActionEncryptionBindingV2(executionAuthorization.binding),
      material, executedMachineId: controller.machineId, randomBytes, execution }).response;
  });
  app.post(managedMachineActionEndpointPathV1('machines.managed.get'), async (request, reply) => {
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
    const selector = request.body as { managedId?: string; creationRequestId?: string };
    const entry = [...creations].find(([requestId, creation]) =>
      requestId === selector.creationRequestId || creation.managedId === selector.managedId);
    if (!entry) return reply.code(404).send({ code: 'managed_not_found' });
    const [creationRequestId, creation] = entry;
    return ManagedGetOutputV1Schema.parse({
      machine: {
        id: creation.managedId, enrolledMachineId: creation.machineId, creationRequestId, homeId,
        enrollmentAccountId: accountId, custodianAccountId: controllerAccountId,
        preset: { id: presetId, revision: 1, contentEncryptionMode: 'e2ee' },
        controller, allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now',
        intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      },
      presetContent: { content: preset.content, recipientEnvelope: null },
    });
  });
  app.get(bindMachineAccessActionHttpRequestV1('machines.access.grants.list', {
    serverId: homeId, machineId: ':machineId',
  }).path.replace('%3AmachineId', ':machineId'), async request => {
    expect(request.headers.authorization).toBe(`Bearer ${token}`);
    const machineId = (request.params as { machineId: string }).machineId;
    const custodian = { accountId: controllerAccountId, displayName: 'Team manager' };
    return { machineId, custodian, canManage: false, ownDirectGrant: false, ownAccessSources: [], grants: [],
      access: { custodian, role: 'use', resourceMode: 'e2ee', accessState: 'ready',
        effectiveAccessClass: 'restricted', sessionStart: 'scoped' } };
  });

  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  await mkdir(join(directory, 'servers', serverId), { recursive: true });
  await writeFile(join(directory, 'settings.json'), JSON.stringify({ schemaVersion: SUPPORTED_SCHEMA_VERSION, activeServerId: serverId, servers: {
    [serverId]: { id: serverId, name: 'Team Home', serverUrl: baseUrl, webappUrl: baseUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
  } }));
  await writeFile(join(directory, 'servers', serverId, 'access.key'), JSON.stringify({ token, secret: secret.toString('base64') }));
  const fromSource = ['--conditions=happier-source', '--import',
    join(projectPath(), '../../packages/cli-common/registerSourceRuntime.mjs'), join(projectPath(), 'src/index.ts')];
  async function cli(args: string[]) {
    const { stdout, stderr } = await runFile(process.execPath, [...fromSource, ...args, '--json'], {
      env: {
        ...process.env, HAPPIER_HOME_DIR: directory, HAPPIER_ACTIVE_SERVER_ID: serverId,
        HAPPIER_SERVER_URL: baseUrl, HAPPIER_LOCAL_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl,
        HAPPIER_PUBLIC_SERVER_URL: baseUrl, HAPPIER_DAEMON_STARTUP_SOURCE: 'self-restart', HAPPIER_SESSION_MCP_CONTEXT_FILE: '',
        HAPPIER_CLI_SUBPROCESS_DIST_ENTRYPOINT: '', HAPPIER_CLI_SUBPROCESS_STACK_RUNTIME_STATE_PATH: '',
        HAPPIER_ACTIONS_SETTINGS_V1: '',
      },
    }).catch((error: NodeJS.ErrnoException & { stdout?: string; stderr?: string }) => {
      if (!error.stdout) throw error;
      return { stdout: error.stdout, stderr: error.stderr };
    });
    try {
      return JSON.parse(stdout);
    } catch (error) {
      throw new Error(`Invalid CLI response: ${stdout}\n${stderr}`, { cause: error });
    }
  }
  const spawnedCreationKeys: string[] = [];
  return {
    creations, requests, spawnedCreationKeys,
    first: (requestId: string, input: unknown = draft) =>
      cli(['actions', 'invoke', SESSION_SPAWN_NEW_ACTION_ID_V1, '--server-id', serverId,
        '--request-id', requestId, '--input-json', JSON.stringify(input)]),
    follow: (command: string) => cli(tokenizeShellWords(command)!.slice(1)),
    decide: (artifactId: string, decision: 'approve' | 'reject') => runWithServerHttpBaseUrl(
      { serverId, serverApiUrl: baseUrl },
      async () => {
        const { approvalsGet, approvalsUpdate } = createCliApprovalsArtifactStore({
          credentials, serverId, serverIdentityId: homeId, serverHttpBaseUrl: baseUrl,
        });
        const executor = createActionExecutor({
          approvalsGet, approvalsUpdate,
          isApprovalExecutionOriginCurrent: async ({ origin }) =>
            (await observeAuthenticatedHomeConnection({ serverUrl: baseUrl, token }))?.serverIdentityId === origin.serverIdentityId,
          sessionSpawnNew: async ({ creationKey, executionTarget }) => {
            if (!creationKey) throw new Error('Missing Session creation key');
            spawnedCreationKeys.push(creationKey);
            return SessionSpawnNewResultV1Schema.parse({
              type: 'success', disposition: 'created', sessionId: 'approved-session', executionTarget,
              organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
            });
          },
        });
        return executor.execute(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision }, {
          surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId, serverIdentityId: homeId,
        });
      },
    ),
  };
}

it.each(['approve', 'reject'] as const)('reuses one computer and one %s decision across CLI processes', async decision => {
  const home = await setupHome();
  const first = await home.first('first-start');
  expect(first, `${JSON.stringify(first)}\n${home.requests.join('\n')}`).toMatchObject({ ok: true, data: { acquire: { managedId: 'creation-1' }, command: expect.any(String) } });
  const again = await home.first('first-start');
  expect(again, `${JSON.stringify(again)}\n${home.requests.join('\n')}`).toMatchObject({ ok: true, data: { acquire: { managedId: 'creation-1' }, command: expect.any(String) } });
  expect(home.creations.size).toBe(1);

  const firstApproval = await home.follow(first.data.command);
  expect(firstApproval, `${JSON.stringify(firstApproval)}\n${home.requests.join('\n')}`).toMatchObject({ ok: true, data: { kind: 'approval_request_created', artifactId: expect.any(String) } });
  const secondApproval = await home.follow(again.data.command);
  expect(secondApproval).toMatchObject(firstApproval);
  expect(again.data.command).toBe(first.data.command);
  expect(home.requests.filter(request => request === 'POST /v1/artifacts 200')).toHaveLength(1);

  const command = tokenizeShellWords(first.data.command)!;
  const childRequestId = command[command.indexOf('--request-id') + 1];
  expect(childRequestId).not.toBe('first-start');
  expect(JSON.parse(command[command.indexOf('--input-json') + 1]).creationKey).toBe(`manual:${childRequestId}`);

  const decided = await home.decide(firstApproval.data.artifactId, decision);
  expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
  const resumed = await Promise.all([home.follow(first.data.command), home.follow(again.data.command)]);
  for (const result of resumed) {
    expect(result).toMatchObject(decision === 'approve'
      ? { ok: true, data: { type: 'success', sessionId: 'approved-session' } }
      : { ok: false, error: { code: 'approval_rejected' } });
  }
  expect(home.spawnedCreationKeys).toEqual(decision === 'approve' ? [`manual:${childRequestId}`] : []);
  expect(home.creations.size).toBe(1);

  if (decision === 'approve') {
    const independent = await home.first('independent-start', { ...draft, creationKey: 'chosen-key' });
    expect(independent).toMatchObject({ ok: true, data: { acquire: { managedId: 'creation-2' }, command: expect.any(String) } });
    const independentCommand = tokenizeShellWords(independent.data.command)!;
    expect(independentCommand[independentCommand.indexOf('--request-id') + 1]).not.toBe(childRequestId);
    expect(JSON.parse(independentCommand[independentCommand.indexOf('--input-json') + 1]).creationKey).toBe('chosen-key');
  }
}, 240_000);

it('refuses incomplete or forbidden Team Preset Session drafts before creating a computer', async () => {
  const home = await setupHome();
  for (const [requestId, input] of Object.entries({
    'missing-agent': { ...draft, agentTarget: undefined },
    'missing-folder': { ...draft, directory: undefined },
    'forbidden-agent-args': { ...draft, agentArgs: ['--extra'] },
  })) {
    const result = await home.first(requestId, input);
    expect.soft(result, requestId).toMatchObject({ ok: false, error: {
      code: 'invalid_parameters', message: 'Use an exact computer, folder and Agent, with references for credentials.',
    } });
  }
  expect.soft(home.creations.size).toBe(0);
  expect(home.requests.some(request => request.startsWith(`POST /v1/actions/${MANAGED_ACQUIRE_ACTION_ID_V1}`))).toBe(false);
  const valid = await home.first('valid-draft');
  expect(valid, `${JSON.stringify(valid)}\n${home.requests.join('\n')}`).toMatchObject({ ok: true, data: { command: expect.any(String) } });
  expect(home.creations.size).toBe(1);
}, 240_000);
