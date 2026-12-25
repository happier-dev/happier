import axios from 'axios';
import fastify from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { WorkflowRepositoryDefinitionGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { readsProjectRequestRowsV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { createMachineInstallationIdentityFixture } from '../../../../../packages/tests/src/testkit/machineIdentity';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createEncryptedWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { bindHeldWorkflowRun } from '@/persistence';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountHomeHttp } from './widgetApproval.testkit';
import { executeConfiguredFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import { createCliWorkflowFamily, type CliWorkflowFamilyHost } from './workflowFamily';
import type { CliWorkflowRunStorage } from './workflowRunStorage';

const workflowPath = '.happier/workflows/review.yaml';
const workflowRef = `repo:${workflowPath}`;
const validYaml = [
  'kind: happier.workflow',
  'version: 1',
  'definition:',
  '  version: 1',
  '  blocks:',
  '    - kind: wait',
  '      id: review',
  '      document: { text: Review, references: [], attachments: [] }',
  '',
].join('\n');

const roots: string[] = [];

function makeJwt(accountId: string): string {
  const payload = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
  return `header.${payload}.signature`;
}

const unused = (name: string) => () => {
  throw new Error(`unexpected_call:${name}`);
};

/** The Home and the computer's other owners are outside this family; its Project, file and Workflow logic stays real. */
function createHost({ rootPath, serverId, token }: Readonly<{ rootPath: string; serverId: string; token: string }>): CliWorkflowFamilyHost {
  const enabledFeatures = {
    status: 'ready' as const,
    features: {
      features: {
        workflows: { enabled: true },
        automations: { enabled: true },
      },
      capabilities: {
        serverIdentity: { serverId },
      },
    },
  };

  return {
    readLocalActionSpec: unused('readLocalActionSpec'),
    deploymentAction: unused('deploymentAction'),
    executeFilesystem: ({ actionId, input, context }) =>
      executeConfiguredFilesystemEffect(
        { workingDirectory: rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } },
        { actionId, input },
        context.signal,
      ),
    roleArtifactStore: undefined,
    readRoleSources: unused('readRoleSources'),
    projectHomeId: serverId,
    actionHomeId: serverId,
    callMachineAction: unused('callMachineAction'),
    sessionList: unused('sessionList'),
    approvalsStore: null,
    readCurrentSessionMetadata: async () => null,
    resolveAgentStartContext: unused('resolveAgentStartContext'),
    isSameActionHomeId: (id: string) => id === serverId,
    resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
    resolveCurrentSessionValue: async () => null,
    resolveProjectHomeIdentity: async () => serverId,
    readServerFeaturesSnapshot: async () => enabledFeatures as never,
    resolveActionCallerSession: async () => null,
    resolveSessionAgentIdentity: async () => undefined,
    invokeSessionPullRequestBinding: unused('invokeSessionPullRequestBinding'),
    resolveTransportForSession: unused('resolveTransportForSession'),
    readTransportSessionOwnerMetadata: unused('readTransportSessionOwnerMetadata'),
    callSessionRpcForTransport: unused('callSessionRpcForTransport'),
    callDetachedExecutionRunRpc: unused('callDetachedExecutionRunRpc'),
    accountCallerContext: context => context,
    callerSessionResolution: unused('callerSessionResolution'),
    normalizeStringValue: value => (typeof value === 'string' && value.trim() ? value.trim() : null),
    readExecutionRunTransportMachineId: () => null,
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('workflowFamily addressed repository definitions', () => {
  it('admits an addressed repository workspace without an executionTargetKind and returns strict DTO or invalid_input refusal', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-wf-family-repo-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, '.happier/workflows'), { recursive: true });
    await writeFile(join(rootPath, workflowPath), validYaml);

    const accountId = 'acct-repo-wf';
    const token = makeJwt(accountId);
    const serverId = 'srv-repo-wf';
    const machineId = 'machine-repo-wf';
    const workspaceRefId = 'ws-ref-1';

    const workspaceRef = {
      id: workspaceRefId,
      serverId,
      machineId,
      rootPath,
      label: 'Repo',
      createdAtMs: 1,
      lastOpenedAtMs: 1,
      projectKey: 'project-repo-wf',
    };
    const rowKey = { kind: 'workspace-ref' as const, serverId, id: workspaceRefId };

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const target = String(url);
      if (target.includes('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (target.includes('/v1/account/encryption')) {
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      return { status: 404, data: {} };
    });

    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const target = String(url);
      if (target.includes('/v1/account/project-rows/read')) {
        return {
          status: 200,
          data: {
            status: 'present',
            row: {
              key: rowKey,
              revision: 1,
              content: { t: 'plain', v: { v: 1, key: rowKey, value: workspaceRef } },
            },
          },
        };
      }
      if (target.includes('/read')) {
        return { status: 200, data: { status: 'absent' } };
      }
      return { status: 404, data: { body } };
    });

    const host = createHost({ rootPath, serverId, token });

    const runStorage: CliWorkflowRunStorage = {
      workflowRunServerHttpBaseUrl: 'https://home.example',
      createWorkflowRunStorage: () => ({} as never),
      workflowRunStorage: { execute: unused('workflowRunStorage') },
    };

    const family = createCliWorkflowFamily(
      {
        token,
        credentials: { token, encryption: null },
        serverId,
        serverIdentityId: serverId,
        serverHttpBaseUrl: 'https://home.example',
        sessionId: 'cli-global',
        mode: 'plain',
        ctx: null,
      },
      host,
      runStorage,
    );

    const context = {
      surface: 'cli' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
      runtimeAccountId: accountId,
      externalActionTarget: {
        kind: 'machine' as const,
        machineId,
        project: { machineId, directory: rootPath, workspaceRefId },
      },
    };

    const validResult = await family.workflowActionPort({
      actionId: 'workflow.definition.get',
      input: { workflow: workflowRef },
      context,
    });
    expect(validResult, JSON.stringify(validResult)).not.toHaveProperty('ok', false);
    const parsed = WorkflowRepositoryDefinitionGetResultV1Schema.parse(validResult);
    expect(parsed.workflow).toBe(workflowRef);
    expect(parsed.yaml).toBe(validYaml);
    expect(parsed.consent).toBe('review_required');

    await writeFile(join(rootPath, workflowPath), 'not: [valid: yaml');
    const invalidResult = await family.workflowActionPort({
      actionId: 'workflow.definition.get',
      input: { workflow: workflowRef },
      context,
    });
    expect(invalidResult).toMatchObject({
      ok: false,
      errorCode: 'invalid_input',
    });
  });

  it('starts an encrypted guest\'s Workflow in their own Project folder on another person\'s computer', async () => {
    const lease = await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
    });
    await lease.release();
    onTestFinished(() => pluginReloadController.shutdown());
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-wf-family-guest-'));
    roots.push(rootPath);
    const serverId = 'srv_00000000-0000-4000-8000-000000000001';
    const serverHttpBaseUrl = 'http://guest-workflow-project.test';
    const machineId = 'owner-machine';
    const installation = createMachineInstallationIdentityFixture();
    const runId = randomUUID();
    const guestSecret = new Uint8Array(32).fill(20);
    const contentRoot = deriveAccountContentRootV2(guestSecret);
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: guestSecret, contentRoot } }).contentPublicKeyFingerprint);
    const sealRecipient = await createArtifactOwnerRecipientFixture({ homeId: serverId, accountId: 'guest', accountSecret: guestSecret });
    // The Home knows the guest's Project only as sealed rows.
    const app = fastify();
    // The computer's live connection to the Home brings the guest's signed recipient without asking for it.
    app.addHook('preHandler', async request => { request.query = { recipient: ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 }; });
    registerAccountHomeHttp(app, { accountId: 'guest', serverId, encryptionMode: 'e2ee', contentKeyFingerprint, sealRecipient });
    onTestFinished(installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl }));
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());

    const own = { id: 'guest-folder', serverId, machineId, rootPath, createdAtMs: 1, projectKey: 'guest-project' };
    const target = { kind: 'machine' as const, machineId, project: { machineId, directory: rootPath, workspaceRefId: own.id } };
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const input = { runId, source: { kind: 'inline' as const, definition: { version: 1 as const,
      blocks: [{ kind: 'wait' as const, id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } } };
    const runDataKey = new Uint8Array(32).fill(41);
    const credentials = bindHeldWorkflowRun({ token: makeJwt('guest'), encryption: null,
      accountXWingPublicKey: new Uint8Array(Buffer.from(sealRecipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url')) },
    { runId, birth: { runDataKey: encodeBase64(runDataKey),
      dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes })),
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } });
    const guest = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => admitRequesterAccountActionContext({
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: {
        accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: serverId, machineId, installationId: installation.installationId, actionId,
        accountEncryptionMode: 'e2ee', authentication: { kind: 'account', tokenEpoch: 0 }, requestId: 'guest-start',
        requestEnvelopeDigest: 'a'.repeat(43), target } }),
      invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, requesterPolicy: { actionId, requestId: 'guest-start',
        approvalRequired: false, ...(readsProjectRequestRowsV1(actionId, input)
          ? { projectRows: selectProjectRequestRowsV1({ workspaceRefs: [own], organizations: [] }, machineId) } : {}) } },
      credentials, serverId, serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true }));
    if (!guest) throw new Error('Expected the guest to be admitted');
    onTestFinished(() => guest.dispose());
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: guest.authorization, serverId,
      serverIdentityId: serverId, serverHttpBaseUrl, target, installationId: installation.installationId,
      privateKey: Buffer.from(installation.privateKeyBase64, 'base64url'), isCurrent: async () => true, rootAdmitted: true });
    if (!authorization) throw new Error('Expected the guest\'s signed requests');

    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, accountId: 'guest',
      keyCensus: await createEncryptedWorkflowRunKeyCensusFixture({ accountId: 'guest', runId, recoverySecret: guestSecret, randomBytes,
        witness: { mode: 'e2ee', version: 1, contentKeyFingerprint } }) });
    const owner = { token: makeJwt('owner'), encryption: null };
    const family = createCliWorkflowFamily(
      { token: owner.token, credentials: owner, serverId, serverIdentityId: serverId, serverHttpBaseUrl, sessionId: 'cli-global', mode: 'plain', ctx: null },
      createHost({ rootPath, serverId, token: owner.token }),
      { workflowRunServerHttpBaseUrl: serverHttpBaseUrl, createWorkflowRunStorage: () => storage, workflowRunStorage: storage });

    const started = await family.workflowActionPort({ actionId, input, context: { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, callerPermissionMode: 'default', externalActionTarget: target,
      externalActionExecutionAuthorization: authorization } });

    expect(started, JSON.stringify(started)).toMatchObject({ admission: 'created', run: { id: runId } });
    // The Home still gets the Run's content sealed.
    expect(storage.acceptedEnvelope()).not.toContain(rootPath);
  });
});
