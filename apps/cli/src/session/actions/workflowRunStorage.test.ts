import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios from 'axios';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { invokeHostAdmittedSignedReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { deriveBackupReceiverSetupRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MachineSetupApplyInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { PluginInstallationManifestPublisherHeaderV1Schema, PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { projectExternalActionRequesterHttpAuthorization, resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as installations from '@/daemon/identity/currentMachineInstallation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import * as sockets from '@/api/session/sockets';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCliWorkflowRunStorage } from './workflowRunStorage';

const home = 'https://requester-home.test';
const machineId = 'host';
const keys = installationKeyPairFixture(new Uint8Array(32).fill(42));
const parent = { actionId: 'machines.setup.apply' as const, input: MachineSetupApplyInputV1Schema.parse({
  homeId: 'srv_home', machineId, targets: [{ homeId: 'srv_home', machineId,
    sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0, recipePlans: [] }],
}) };
const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-setup-proof', binding: {
  accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId: 'requester',
  serverIdentityId: 'srv_home', machineId, installationId: 'installation', actionId: parent.actionId,
  requestId: 'setup-request', requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
  target: { kind: 'machine', machineId },
  deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(parent.actionId, parent.input),
} });

let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>>;
beforeEach(async () => {
  channel = await createRequesterCurrentnessSocketHarness();
  // Home HTTP and installed identity files are the genuine boundaries. Keep
  // requester admission, credential selection, storage and publisher signing real.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (String(url).endsWith('/v1/account/profile')) return { status: 200, data: { id: 'requester' } };
    if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (String(url).endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    throw new Error('unexpected_requester_read');
  });
  vi.spyOn(installations, 'readCurrentMachineInstallation').mockResolvedValue({ machineId, identity: {
    version: 1, installationId: 'installation', createdAt: 1,
    publicKey: encodeBase64(keys.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url'),
  } });
});
afterEach(async () => { await requester?.dispose(); requester = null; await channel.close(); vi.restoreAllMocks(); });

function factory() {
  return createCliWorkflowRunStorage({ token: 'different-ambient-account', serverHttpBaseUrl: 'https://ambient-home.test' },
    async () => machineId,
    (context, effectActionId, request) => {
      const resolved = resolveExternalActionServerRequestHeaders({ context, effectActionId, ...request,
        daemonToken: 'different-ambient-account', serverIdentityId: 'srv_home', privateKey: keys.secretKey, installationId: 'installation' });
      return resolved.ok ? resolved.headers : null;
    }, value => typeof value === 'string' && value.trim() ? value.trim() : null);
}

it('uses the Home registration as the Workflow publisher before the Session Machine', async () => {
  await withTempDir('happier-workflow-publisher-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: home, HAPPIER_WEBAPP_URL: home, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      await mkdir(configuration.activeServerDir, { recursive: true });
      await writeFile(join(configuration.activeServerDir, 'machine-registration.json'), JSON.stringify({
        machineId, accountId: 'requester', machineIdByAccountId: { requester: machineId }, confirmedByServer: true,
      }));
      const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accepted: true } });
      const storage = createCliWorkflowRunStorage({ token: 'ambient', serverHttpBaseUrl: home },
        async () => 'session-machine', () => null, value => typeof value === 'string' && value.trim() ? value.trim() : null);
      await expect(storage.workflowRunStorage.execute({ operation: 'recovery.list' })).resolves.toEqual({ accepted: true });
      expect(post.mock.calls[0]?.[1]).toMatchObject({ operation: 'recovery.list', publisherMachineId: machineId });
    } finally {
      env.restore();
      reloadConfiguration();
    }
  });
});

async function admittedContext(isCurrent = async () => true, root = authorization): Promise<ActionExecutorContext> {
  requester = await admitRequesterAccountActionContext({ authorization: root, credentials: { token: 'requester-account', encryption: null },
    serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: home, isCurrent });
  if (!requester) throw new Error('requester_admission_required');
  return { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
    actionRequestId: authorization.binding.requestId, externalActionTarget: authorization.binding.target,
    externalActionExecutionAuthorization: requester.authorization };
}

describe('combined parent Run storage authority', () => {
  it.each(['receiver', 'root', 'no child', 'wrong action', 'wrong role', 'wrong receiver', 'wrong installation',
    'wrong Environment', 'wrong input', 'third Machine', 'other Project', 'wrong publisher', 'different Run'] as const)(
    'uses exact admitted Backup Setup placement for the storage publisher (%s)', async scenario => {
      const setup = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
      const configuredHost = { machineId, installationId: 'installation', orchestrationDirectory: '/receiver-home' };
      const { deploymentPreparationAdmission: _setupPreparation, ...root } = authorization.binding;
      const backupAction = 'deployments.backups.configure';
      const backupInput = { serverId: 'srv_home', environmentId: 'production', expectedRevision: 1, intent: 'test',
        destinationSetup: { kind: 'anotherMachine', machineId, expectedInstallationId: 'installation', receiverInputs: {},
          senderIdentity: { publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
            sshPrivateKey: { kind: 'secret', ref: 'happier:shared-secret:v1:sender-key', resourceRevision: 1 } } },
        configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'sftp' },
          occurrenceId: 'reviewed', config: {}, credentialBindings: [],
          ownership: { environmentId: 'production', prefix: 'owned' },
          sources: [{ kind: 'dump', sourceId: 'data', service: 'database', consistency: 'logical' }] } };
      const binding = scenario === 'root' ? authorization.binding : ExternalActionExecutionAuthorizationV1Schema.parse({
        ...authorization, binding: { ...root, machineId: 'source', target: { kind: 'machine', machineId: 'source' },
          actionId: backupAction, environmentId: 'production', admittedMachineRole: 'manage',
          deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(backupAction, backupInput) },
      }).binding;
      // This publisher test receives the existing HTTP projection as a boundary fixture.
      // The receiving RPC and Home suites cover the production proof transport.
      const context: ActionExecutorContext = scenario === 'root' ? await admittedContext() : {
        surface: 'cli', externalActionExecutionAuthorization: { ...authorization, binding, requesterHttpProjection: {
          accountId: binding.accountId, serverId: 'home-profile', serverIdentityId: binding.serverIdentityId,
          serverHttpBaseUrl: home, isCurrent: async () => true,
          createRequestHeaders: async () => ({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token }),
        } },
      };
      const child = { actionId: scenario === 'wrong action' ? BACKUP_RECEIVER_SETUP_CHILDREN_V1.plan.action : setup.action,
        role: scenario === 'wrong role' ? BACKUP_RECEIVER_SETUP_CHILDREN_V1.plan.role : setup.role,
        input: scenario === 'wrong input' ? { ...parent.input, homeId: 'another-home' } : parent.input,
        environmentId: scenario === 'wrong Environment' ? 'preview' : binding.environmentId,
        inputDigest: computeActionInputApprovalDigestV1(setup.action, parent.input) };
      const runId = scenario === 'root' ? '11111111-1111-4111-8111-111111111111'
        : deriveBackupReceiverSetupRunIdV1(binding, { ...child, actionId: setup.action, role: setup.role, environmentId: 'production' });
      if (!runId) throw new Error('Missing Backup Setup Run identity in the fixture');
      const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accepted: true } });
      const execute = async (admitted: ActionExecutorContext) => {
        const requestedMachine = scenario === 'third Machine' ? 'third-machine' : machineId;
        const storage = factory().createWorkflowRunStorage({ parent, context: admitted,
          orchestrationTarget: { machineId: requestedMachine,
            directory: scenario === 'other Project' ? '/another-project' : configuredHost.orchestrationDirectory },
          start: WorkflowRunStartRequestV1Schema.parse({ runId, source: {
            kind: 'saved', definitionId: 'unused', revision: { headerVersion: 1, bodyVersion: 1 } } }),
        }, undefined, async () => configuredHost);
        if (scenario === 'receiver' || scenario === 'root') {
          const operations = ['get', 'admit', 'wait', 'invocations.list', 'run-key.census', 'run-key.commit'] as const;
          for (const operation of operations) {
            await expect(storage.execute({ operation, runId, ...(operation === 'admit' ? { machineId } : {}) }))
              .resolves.toEqual({ accepted: true });
          }
          for (const [index, [url, body, options]] of post.mock.calls.entries()) {
            expect(url).toBe(`${home}/v3/automations/runs/workflow-storage`);
            expect(body).toMatchObject({ operation: operations[index], runId, publisherMachineId: machineId });
            const publisher = PluginInstallationManifestPublisherHeaderV1Schema.parse(JSON.parse(Buffer.from(
              String(options?.headers?.[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]), 'base64url').toString('utf8')));
            expect(publisher.proof).toMatchObject({ machineId, installationId: configuredHost.installationId });
            if (scenario === 'root') expect(options?.headers).toHaveProperty('Authorization', 'Bearer requester-account');
            else expect(options?.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, authorization.token);
          }
          expect(post).toHaveBeenCalledTimes(operations.length);
          return;
        }
        await expect(storage.execute({ operation: 'admit', runId: scenario === 'different Run' ? 'another-run' : runId,
          machineId }, { publisherMachineId: scenario === 'wrong publisher' ? 'third-machine' : machineId }))
          .rejects.toMatchObject({ code: 'target_unavailable', details: { reason: 'target_binding_mismatch' } });
        expect(post).not.toHaveBeenCalled();
      };
      const originalContext = { ...context, externalActionTarget: binding.target };
      if (scenario === 'root' || scenario === 'no child') await execute(originalContext);
      else await invokeHostAdmittedSignedReviewedChildV1({
        context: originalContext, child: { ...child, input: StrictJsonValueSchema.parse(child.input) },
        receivingAdmission: { actorAccountId: binding.accountId, custodianAccountId: 'receiver-owner',
          machineId: scenario === 'wrong receiver' ? 'another-receiver' : machineId,
          installationId: scenario === 'wrong installation' ? 'other-installation' : configuredHost.installationId,
          role: 'manage', encryptionMode: 'plain' },
        execute: (_input, admitted) => execute(admitted),
      });
    });

  it('uses the verified signed combined parent for Run HTTP while retaining installed Account wake observation', async () => {
    const setupParent = { actionId: 'machines.setup.apply' as const, input: MachineSetupApplyInputV1Schema.parse({
      homeId: 'srv_home', machineId, targets: [{ homeId: 'srv_home', machineId,
        sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0, recipePlans: [] }],
    }) };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-setup-root', binding: {
      accountId: 'requester', principalId: 'requester-principal', credentialId: 'requester-pat',
      grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: 'requester', serverIdentityId: 'srv_home', machineId,
      installationId: 'installation', actionId: setupParent.actionId, requestId: 'setup-request',
      requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain', target: { kind: 'machine', machineId },
      deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(setupParent.actionId, setupParent.input),
    } });
    let live = true;
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const projected = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: home, target: root.binding.target,
      installationId: 'installation', privateKey: keys.secretKey, isCurrent: async () => live });
    if (!projected) throw new Error('verified_signed_root_required');
    post.mockClear();
    const context: ActionExecutorContext = { surface: 'cli', externalActionTarget: root.binding.target,
      externalActionExecutionAuthorization: projected };
    const unsignedStorage = factory().createWorkflowRunStorage({ parent: setupParent,
      context: { ...context, externalActionExecutionAuthorization: root } });
    await expect(unsignedStorage.execute({ operation: 'get', runId: 'setup-run' })).rejects.toMatchObject({ code: 'run_access_denied' });
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValue({ data: { accepted: true } });
    const storage = factory().createWorkflowRunStorage({ parent: setupParent, context });
    await expect(storage.execute({ operation: 'get', runId: 'setup-run' })).resolves.toEqual({ accepted: true });
    const [url, body, options] = post.mock.calls[0]!;
    expect(url).toBe(`${home}/v3/automations/runs/workflow-storage`);
    expect(options?.headers).not.toHaveProperty('Authorization');
    expect(options?.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, root.token);
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: setupParent.actionId,
      target: root.binding.target, installationId: 'installation', requestId: root.binding.requestId,
      method: 'POST', path: '/v3/automations/runs/workflow-storage', body, publicKey: keys.publicKey,
      signature: String(options?.headers?.['x-happier-action-machine-signature'] ?? '') })).toBe(true);
    let connected!: () => void;
    let connectionFailed!: (error: unknown) => void;
    const wake = new Promise<void>((resolve, reject) => { connected = resolve; connectionFailed = reject; });
    const observation = storage.observeChanges!('setup-run', connected, connectionFailed);
    try {
      await wake;
      expect(vi.mocked(sockets.createUserScopedSocketConnection).mock.calls.at(-1)?.[0]).toMatchObject({
        token: 'different-ambient-account', serverUrl: home,
      });
      expect(post).toHaveBeenCalledTimes(1);
    } finally { await observation.dispose(); }
    live = false;
    await expect(storage.execute({ operation: 'get', runId: 'setup-run' })).resolves.toEqual({ accepted: true });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('uses retained requester Run access and the unchanged installed publisher instead of the Publish proof or ambient Account', async () => {
    const context = await admittedContext();
    const original = context.externalActionExecutionAuthorization;
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { accepted: true } });
    const storage = factory().createWorkflowRunStorage({ parent, context });
    await expect(storage.execute({ operation: 'get', runId: 'reviewed-run' }, { publisherMachineId: machineId }))
      .resolves.toEqual({ accepted: true });
    const [url, body, options] = post.mock.calls[0]!;
    expect(url).toBe(`${home}/v3/automations/runs/workflow-storage`);
    expect(options?.headers).toMatchObject({ Authorization: 'Bearer requester-account' });
    expect(options?.headers).not.toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
    expect(body).toMatchObject({ operation: 'get', runId: 'reviewed-run', publisherMachineId: machineId });
    const header = PluginInstallationManifestPublisherHeaderV1Schema.parse(JSON.parse(Buffer.from(
      String(options?.headers?.[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]), 'base64url').toString('utf8')));
    expect(header.proof).toMatchObject({ machineId, installationId: 'installation', path: '/v3/automations/runs/workflow-storage' });
    expect(context.externalActionExecutionAuthorization).toBe(original);
    expect(original?.binding.actionId).toBe(parent.actionId);
  });

  it('requires the requester projection and lets Home authorize each read without repeating admission', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { private: 'run' } });
    const missing = factory().createWorkflowRunStorage({ parent, context: { surface: 'cli', externalActionExecutionAuthorization: authorization } });
    await expect(missing.execute({ operation: 'get', runId: 'reviewed-run' })).rejects.toMatchObject({ code: 'run_access_denied' });
    expect(post).not.toHaveBeenCalled();
    let live = true;
    const context = await admittedContext(async () => live);
    const storage = factory().createWorkflowRunStorage({ parent, context });
    live = false;
    await expect(storage.execute({ operation: 'get', runId: 'reviewed-run' })).resolves.toEqual({ private: 'run' });
    live = true;
    post.mockImplementation(async () => { live = false; return { data: { private: 'run' } }; });
    await expect(storage.execute({ operation: 'get', runId: 'reviewed-run' })).resolves.toEqual({ private: 'run' });
    expect(post).toHaveBeenCalledTimes(2);
    const refusal = Object.assign(new Error('run_access_denied'), { response: { status: 403 } });
    post.mockRejectedValue(refusal);
    await expect(storage.execute({ operation: 'get', runId: 'another-persons-run' })).rejects.toBe(refusal);
  });

  it('keeps ordinary signed Workflow Actions on their original exact-purpose headers', async () => {
    const context: ActionExecutorContext = { surface: 'cli', externalActionTarget: authorization.binding.target, externalActionExecutionAuthorization: {
      ...authorization, binding: { ...authorization.binding, actionId: 'workflow.run.get', deploymentPreparationAdmission: undefined },
    } };
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { observed: true } });
    await factory().createWorkflowRunStorage({ actionId: 'workflow.run.get', context })
      .execute({ operation: 'get', runId: 'existing-run' });
    expect(post.mock.calls[0]?.[2]?.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, authorization.token);
    expect(post.mock.calls[0]?.[2]?.headers).not.toHaveProperty('Authorization');
  });

  it('keeps content-free requester wakes independent of admission currentness and rejects missing custody', async () => {
    let live = true;
    const context = await admittedContext(async () => live);
    const changed = vi.fn();
    let connected!: () => void;
    const initialWake = new Promise<void>(resolve => { connected = resolve; });
    const failed = vi.fn();
    const observation = factory().createWorkflowRunStorage({ parent, context }).observeChanges!('reviewed-run',
      () => { changed(); connected(); }, failed);
    try {
      await initialWake;
      expect(vi.mocked(sockets.createUserScopedSocketConnection).mock.calls.at(-1)?.[0]).toMatchObject({
        token: 'requester-account', serverUrl: home,
      });
      const wakeCount = changed.mock.calls.length;
      live = false;
      await channel.hintAccountChange();
      expect(changed.mock.calls.length).toBeGreaterThan(wakeCount);
      expect(failed).not.toHaveBeenCalled();
    } finally { await observation.dispose(); }
    const clients = channel.clients.length;
    const missing = factory().createWorkflowRunStorage({ parent, context: { surface: 'cli', externalActionExecutionAuthorization: authorization } });
    const refused = new Promise<unknown>(resolve => {
      const stopped = missing.observeChanges!('reviewed-run', () => { throw new Error('missing_custody_must_not_observe'); },
        error => { void stopped.dispose(); resolve(error); });
    });
    await expect(refused).resolves.toMatchObject({ code: 'run_access_denied' });
    expect(channel.clients).toHaveLength(clients);
  });
});


describe('approved Account proposal HTTP custody', () => {
  it('spends the admitted requester for the witnessed effect while retaining the proposal root', async () => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
      ...authorization.binding, actionId: 'approval.request.create', deploymentPreparationAdmission: undefined,
    } });
    const context: ActionExecutorContext = { ...await admittedContext(async () => true, root),
      presentUserApproval: { artifactId: 'approval', actionId: 'workflow.run.start',
        requestId: root.binding.requestId, inputDigest: 'approved-input', decidingAccountId: 'approver' },
      approvedActionReplay: { artifactId: 'approval', origin: { authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, accountId: 'requester' } },
    };
    const request = { context, effectActionId: 'workflow.run.start', method: 'GET', path: '/v1/account/encryption/currentness',
      daemonToken: 'different-ambient-account', serverIdentityId: 'srv_home', privateKey: keys.secretKey, installationId: 'installation' };
    expect(resolveExternalActionServerRequestHeaders(request)).toMatchObject({ ok: true, headers: { Authorization: 'Bearer requester-account' } });
    expect(context.externalActionExecutionAuthorization?.binding.actionId).toBe('approval.request.create');
    for (const changed of [
      { ...context, presentUserApproval: undefined },
      { ...context, presentUserApproval: { ...context.presentUserApproval!, artifactId: 'another-approval' } },
      { ...context, externalActionExecutionAuthorization: root },
    ]) expect(resolveExternalActionServerRequestHeaders({ ...request, context: changed })).toEqual({
      ok: false, reason: 'approval_replay_mismatch', requestId: root.binding.requestId,
    });
    expect(resolveExternalActionServerRequestHeaders({ ...request, effectActionId: 'projects.sources.create' })).toEqual({
      ok: false, reason: 'approval_replay_mismatch', requestId: root.binding.requestId,
    });
  });
});
