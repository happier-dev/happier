import axios from 'axios';
import fastify from 'fastify';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { projectWorkflowRequesterConfirmationInputV1, WorkflowRepositoryDefinitionGetResultV1Schema, type WorkflowActionIdV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import type { ActionExecutorDeps, WorkflowActionExecuteArgs } from '@happier-dev/protocol/actions/executor/types';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createWorkflowRunBirthKeysV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { addWorkflowFileConsentV1, readReviewedWorkflowFilesV1, readProjectRequestRowsScopeV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { createMachineInstallationIdentityFixture } from '../../../../../packages/tests/src/testkit/machineIdentity';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { admitRequesterAccountActionContext, prepareRequesterAccountActionContext, readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import * as installationStore from '@/daemon/identity/store';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import { createWorkflowRequesterCustody } from '@/daemon/workflows/requesterCustody';
import { installationRecipientFixture, installationXWingSeedFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createEncryptedWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { bindHeldWorkflowRun } from '@/persistence';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { artifactKindListResponse } from '@/testkit/http/artifactHome';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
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

beforeAll(async () => {
  const lease = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
  });
  await lease.release();
});
afterAll(() => pluginReloadController.shutdown());

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const digestOf = (yaml: string) => createHash('sha256').update(yaml).digest('hex');
const workflowFile = (block: string) => `kind: happier.workflow\nversion: 1\ndefinition:\n  version: 1\n  blocks:\n    - { ${block} }\n`;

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
    const second = { ...workspaceRef, id: 'ws-ref-2', projectKey: 'second-project', rootPath: join(rootPath, 'second') };
    const empty = { ...workspaceRef, id: 'ws-ref-3', projectKey: 'empty-project', rootPath: join(rootPath, 'empty') };
    const secondYaml = validYaml.replace('text: Review', 'text: Review the second Project');
    await mkdir(join(second.rootPath, '.happier/workflows'), { recursive: true });
    await mkdir(empty.rootPath);
    await writeFile(join(second.rootPath, workflowPath), secondYaml);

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
        const row = [workspaceRef, second, empty].find(ref => ref.id === (body as { key?: { id?: string } }).key?.id);
        if (!row) return { status: 200, data: { status: 'absent' } };
        const rowKey = { kind: 'workspace-ref' as const, serverId, id: row.id };
        return {
          status: 200,
          data: {
            status: 'present',
            row: {
              key: rowKey,
              revision: 1,
              content: { t: 'plain', v: { v: 1, key: rowKey, value: row } },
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

    const contextFor = (ref: typeof workspaceRef) => ({ ...context, externalActionTarget: { ...context.externalActionTarget,
      project: { machineId, directory: ref.rootPath, workspaceRefId: ref.id } } });
    const sameName = await family.workflowActionPort({ actionId: 'workflow.definition.get', input: { workflow: workflowRef }, context: contextFor(second) });
    expect(WorkflowRepositoryDefinitionGetResultV1Schema.parse(sameName)).toMatchObject({ workflow: workflowRef, yaml: secondYaml });
    const emptyList = await family.workflowActionPort({ actionId: 'workflow.definition.list', input: { repositoryOnly: true }, context: contextFor(empty) });
    expect(emptyList).toEqual({ definitions: [], repoWorkflows: [] });

    // A folder without its Project, and a Project that is gone, are refused for the folder before any file is read.
    for (const [project, errorCode] of [[{ machineId, directory: rootPath }, 'workspace_unavailable'],
      [{ machineId, directory: rootPath, workspaceRefId: 'gone' }, 'workspace_conflict']] as const) {
      for (const request of [{ actionId: 'workflow.definition.get', input: { workflow: workflowRef } },
        { actionId: 'workflow.definition.list', input: { repositoryOnly: true } }] as const) {
        const refused = await family.workflowActionPort({ ...request,
          context: { ...context, externalActionTarget: { ...context.externalActionTarget, project } } });
        expect(refused).toMatchObject({ ok: false, errorCode: 'target_unavailable',
          details: { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode } });
        if (errorCode === 'workspace_unavailable') expect(refused).toMatchObject({ error: expect.stringMatching(/folder/i) });
      }
    }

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

  async function startAsEncryptedGuest(files?: Readonly<Record<string, string>>) {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-wf-family-guest-'));
    roots.push(rootPath);
    const serverId = 'srv_00000000-0000-4000-8000-000000000001';
    const serverHttpBaseUrl = 'http://guest-workflow-project.test';
    const machineId = 'owner-machine';
    const installation = createMachineInstallationIdentityFixture();
    const runId = randomUUID();
    if (files) await mkdir(join(rootPath, '.happier', 'workflows'), { recursive: true });
    for (const [path, yaml] of Object.entries(files ?? {})) await writeFile(join(rootPath, path), yaml);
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
    app.get('/v1/machines/:machineId/access', async () => createMachineAccessReadFixture({
      machineId, custodianAccountId: 'owner', effectiveAccessClass: 'full',
    }));
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(WORKFLOW_RUN_START_ACTION_ID_V1), async () => ({ ok: true }));
    app.get('/v1/artifacts', async () => artifactKindListResponse([{
      id: 'guest-saved-workflow', ownerAccountId: 'guest', access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
      header: 'opaque-encrypted-header', dataEncryptionKey: 'opaque-encrypted-key',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }]));
    onTestFinished(installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl }));
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());

    const own = { id: 'guest-folder', serverId, machineId, rootPath, createdAtMs: 1, projectKey: 'guest-project' };
    const target = { kind: 'machine' as const, machineId, project: { machineId, directory: rootPath, workspaceRefId: own.id } };
    const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
    const input = { runId, source: files ? { kind: 'repo' as const, workflow: `repo:${Object.keys(files)[0]}` } : { kind: 'inline' as const, definition: { version: 1 as const,
      blocks: [{ kind: 'wait' as const, id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } } };
    const runDataKey = new Uint8Array(32).fill(41);
    const guestPublicKey = Buffer.from(sealRecipient.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url');
    const credentials = bindHeldWorkflowRun({ token: makeJwt('guest'), encryption: null,
      accountXWingPublicKey: guestPublicKey },
    { runId, birth: { runDataKey: encodeBase64(runDataKey),
      dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes })),
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } });
    /** One request of the guest's device: what they saved before, and the files they agreed to for this start. */
    const requestFor = async (actionId: WorkflowActionIdV1, input: unknown,
      saved: Readonly<Record<string, string>> = {}, agreedWorkflowFiles?: Readonly<Record<string, string>>, selectedTarget = target, surface: 'ui' | 'cli' = 'ui') => {
      // The guest's device sends the yes to the file they start, and none of the others.
      const projectRows = readProjectRequestRowsScopeV1(actionId, input, machineId)?.kind === 'projects' ? await addWorkflowFileConsentV1({ actionId, input, workspaceRefId: selectedTarget.project.workspaceRefId,
        ...(agreedWorkflowFiles ? { agreedWorkflowFiles } : {}) }, selectProjectRequestRowsV1({ workspaceRefs: [own], organizations: [] }, machineId),
      async () => ({ ...saved, '.happier/workflows/other.yaml': 'c'.repeat(64) })) : undefined;
      expect(JSON.stringify(projectRows)).not.toContain('other.yaml');
      const guest = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => admitRequesterAccountActionContext({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: {
          accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: serverId, machineId, installationId: installation.installationId, actionId,
          accountEncryptionMode: 'e2ee', authentication: { kind: 'account', tokenEpoch: 0 }, requestId: 'guest-start',
          requestEnvelopeDigest: 'a'.repeat(43), target: selectedTarget } }),
        invocation: { surface, authority: 'present_user', caller: { kind: 'host' }, requesterPolicy: { actionId, requestId: 'guest-start',
          approvalRequired: false, ...(projectRows ? { projectRows } : {}) } },
        credentials, serverId, serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true }));
      if (!guest) throw new Error('Expected the guest to be admitted');
      onTestFinished(() => guest.dispose());
      const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: guest.authorization, serverId,
        serverIdentityId: serverId, serverHttpBaseUrl, target: selectedTarget, installationId: installation.installationId,
        privateKey: Buffer.from(installation.privateKeyBase64, 'base64url'), isCurrent: async () => true, rootAdmitted: true });
      if (!authorization) throw new Error('Expected the guest\'s signed requests');
      return authorization;
    };

    const request = (...consent: [saved?: Readonly<Record<string, string>>, agreed?: Readonly<Record<string, string>>]) =>
      requestFor(actionId, input, ...consent);
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, accountId: 'guest',
      keyCensus: await createEncryptedWorkflowRunKeyCensusFixture({ accountId: 'guest', runId, recoverySecret: guestSecret, randomBytes,
        witness: { mode: 'e2ee', version: 1, contentKeyFingerprint } }) });
    const owner = { token: makeJwt('owner'), encryption: null };
    const family = createCliWorkflowFamily(
      { token: owner.token, credentials: owner, serverId, serverIdentityId: serverId, serverHttpBaseUrl, sessionId: 'cli-global', mode: 'plain', ctx: null },
      createHost({ rootPath, serverId, token: owner.token }),
      { workflowRunServerHttpBaseUrl: serverHttpBaseUrl, createWorkflowRunStorage: () => storage, workflowRunStorage: storage });

    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, callerPermissionMode: 'default',
      externalActionTarget: target } as const;
    const start = async (...sent: Parameters<typeof request>) => family.workflowActionPort({ actionId, input,
      context: { ...context, externalActionExecutionAuthorization: await request(...sent) } });
    /** The guest's press as this computer's Action executor gets it, with the yes to their sign-in that their App asked for first. */
    const press = async (surface: 'ui' | 'cli', ...sent: Parameters<typeof request>) => {
      const executor = createActionExecutor({ actionAutomations: createEmptyActionAutomationPort('guest'),
        workflowAction: family.workflowActionPort, prepareHostReviewedChildren: family.prepareWorkflowRunStartApproval,
        approvalsCreate: async () => { throw new Error('A question on this computer could not start the guest\'s Run'); },
      } as unknown as ActionExecutorDeps);
      const pressed = bindPresentUserActionConfirmationV1(actionId, input, { ...context, surface, interactivePresentation: 'unavailable', actionRequestId: 'guest-start',
        serverId, serverIdentityId: serverId, runtimeAccountId: 'guest', actionsSettings: { v: 1, actions: {} } });
      return executor.execute(actionId, input, { ...pressed, externalActionExecutionAuthorization: await requestFor(actionId, input, sent[0], sent[1], target, surface) });
    };

    const read = async (args: Omit<WorkflowActionExecuteArgs<'workflow.definition.list'>, 'context'>
      | Omit<WorkflowActionExecuteArgs<'workflow.definition.get'>, 'context'>, workspaceRefId = own.id) => {
      const selectedTarget = { ...target, project: { ...target.project, workspaceRefId } };
      const authorization = await requestFor(args.actionId, args.input, {}, undefined, selectedTarget);
      const requesterFamily = createCliWorkflowFamily(
        { token: credentials.token, credentials, installedCredentials: owner, serverId, serverIdentityId: serverId,
          serverHttpBaseUrl, admittedAccountEncryptionMode: 'e2ee', sessionId: 'cli-global', mode: 'plain', ctx: null },
        { ...createHost({ rootPath, serverId, token: credentials.token }),
          roleArtifactStore: createCredentialedAccountArtifactStore(credentials, {
            serverIdentityId: serverId, getAccountEncryptionMode: async () => 'e2ee',
          }) },
        { workflowRunServerHttpBaseUrl: serverHttpBaseUrl, createWorkflowRunStorage: () => storage, workflowRunStorage: storage });
      return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => requesterFamily.workflowActionPort({
        ...args,
        context: { ...context, externalActionTarget: selectedTarget, externalActionExecutionAuthorization: authorization },
      }));
    };
    const pressWithSealedBirth = async (changedText?: string) => {
      const installationPublicKey = Buffer.from(installation.publicKeyBase64, 'base64url');
      const installationPrivateKey = Buffer.from(installation.privateKeyBase64, 'base64url');
      vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed')
        .mockImplementation(async () => installationXWingSeedFixture(installationPublicKey));
      const startInput = changedText ? { runId, source: { kind: 'inline' as const, definition: { version: 1 as const,
        blocks: [{ kind: 'wait' as const, id: 'review', document: { text: changedText, references: [], attachments: [] } }] } } } : input;
      const root = { actionId, accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: serverId,
        machineId, installationId: installation.installationId, accountEncryptionMode: 'e2ee' as const,
        authentication: { kind: 'account' as const, tokenEpoch: 0 }, requestId: 'guest-replay', requestEnvelopeDigest: 'a'.repeat(43),
        target, fullRequesterStart: true, admittedMachineRole: 'use' } as const;
      const confirmation = projectWorkflowRequesterConfirmationInputV1(root, startInput);
      if (!confirmation) throw new Error('Expected the signed Workflow start identity');
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-root', binding: {
        ...root, workflowRequesterConfirmation: { ...confirmation, requesterDisclosure: {
          custodianAccountId: 'owner', effectiveAccessClass: 'full',
        } },
      } });
      const purpose = { kind: 'external_action' } as const;
      const sealed = sealExternalActionRequesterAccountContextV1({ authorization, purpose,
        workflowRunBirth: {
          ...createWorkflowRunBirthKeysV1({ dataKey: randomBytes(32), contentRoot, homeId: serverId, runId, randomBytes }),
          launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
        },
        credentials: { token: credentials.token, accountXWingPublicKey: encodeBase64(guestPublicKey) },
        invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
          requesterPolicy: { actionId, requestId: root.requestId, approvalRequired: false,
            projectRows: selectProjectRequestRowsV1({ workspaceRefs: [own], organizations: [] }, machineId) } },
        transportMaterial: { type: 'dataKey', machineKey: randomBytes(32) },
        ...installationRecipientFixture({ publicKey: installationPublicKey, secretKey: installationPrivateKey }, installation.installationId),
        randomBytes,
      });
      return runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const admitted = await prepareRequesterAccountActionContext({ authorization: sealed, purpose, machineId,
          installationId: installation.installationId, installationPrivateKey, serverId, serverIdentityId: serverId, serverHttpBaseUrl,
          ownCredentials: owner, isCurrent: async () => true, createExecutor: () => ({ execute: unused('requester fallback executor') }),
        });
        if (!admitted) throw new Error('Expected the guest’s sealed birth to be admitted');
        onTestFinished(() => admitted.dispose());
        const requester = readRequesterAccountActionContext(admitted.authorization);
        if (!requester) throw new Error('Expected admitted requester context');
        const requesterFamily = createCliWorkflowFamily(
          { token: requester.credentials.token, credentials: requester.credentials, installedCredentials: owner,
            workflowRequesterCustody: createWorkflowRequesterCustody({ credentials: requester.credentials,
              happyHomeDir: rootPath, homeServerIdentityId: serverId, serverHttpBaseUrl,
              attribution: { serverId, accountId: root.accountId, machineId, installationId: installation.installationId } }),
            serverId, serverIdentityId: serverId, serverHttpBaseUrl, sessionId: 'cli-global', mode: 'plain', ctx: null },
          createHost({ rootPath, serverId, token: owner.token }),
          { workflowRunServerHttpBaseUrl: serverHttpBaseUrl, createWorkflowRunStorage: () => storage, workflowRunStorage: storage });
        return requesterFamily.workflowActionPort({ actionId, input: startInput,
          context: { ...context, externalActionExecutionAuthorization: admitted.authorization } });
      });
    };
    return { start, press, pressWithSealedBirth, read, runId, rootPath, storage };
  }

  it('reads an encrypted guest’s checkout and refuses another person’s workspace address', async () => {
    const child = '.happier/workflows/child.yaml';
    const parent = workflowFile(`kind: workflow, id: child, workflowRef: 'repo:${child}', input: {}`);
    const guest = await startAsEncryptedGuest({ [workflowPath]: parent, [child]: validYaml });

    const combined = await guest.read({ actionId: 'workflow.definition.list', input: { includeRepo: true } });
    expect(combined).toMatchObject({
      ok: false, failureCause: { errorCode: 'artifact_encryption_material_unavailable' },
    });
    const listed = await guest.read({ actionId: 'workflow.definition.list', input: { repositoryOnly: true } });
    expect(listed, JSON.stringify(listed)).toMatchObject({
      definitions: [],
      repoWorkflows: expect.arrayContaining([workflowPath, child].map(path =>
        expect.objectContaining({ workflow: `repo:${path}`, path, status: 'available', consent: 'review_required' }))),
    });
    const opened = await guest.read({ actionId: 'workflow.definition.get', input: { workflow: `repo:${child}` } });
    expect(WorkflowRepositoryDefinitionGetResultV1Schema.parse(opened)).toMatchObject({
      path: child, yaml: validYaml, consent: 'review_required',
    });
    const refused = await guest.read({ actionId: 'workflow.definition.get', input: { workflow: `repo:${child}` } }, 'owners-folder');
    expect(refused).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'workspace_unavailable' } });
    expect(refused).not.toHaveProperty('yaml');
  });

  it('starts an encrypted guest\'s Workflow in their own Project folder on another person\'s computer', async () => {
    const guest = await startAsEncryptedGuest();
    const started = await guest.start();
    expect(started, JSON.stringify(started)).toMatchObject({ admission: 'created', run: { id: guest.runId } });
    // The Home still gets the Run's content sealed.
    expect(guest.storage.acceptedEnvelope()).not.toContain(guest.rootPath);
  });

  it('reopens the accepted encrypted guest Run when the same press sends a fresh sealed birth', async () => {
    const guest = await startAsEncryptedGuest();
    const first = await guest.pressWithSealedBirth();
    expect(first).toMatchObject({ admission: 'created', run: { id: guest.runId, ownerAccountId: 'guest' } });
    const replay = await guest.pressWithSealedBirth();
    expect(replay).toMatchObject({ admission: 'existing', run: { id: guest.runId, ownerAccountId: 'guest' } });
    const refused = await guest.pressWithSealedBirth('Different Workflow');
    expect(refused).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(guest.storage.operations().filter(operation => operation === 'admit')).toHaveLength(1);
  });

  it('starts an encrypted guest\'s Workflow file there once they agreed to exactly that file', async () => {
    const path = '.happier/workflows/review.yaml';
    const yaml = workflowFile('kind: wait, id: review, document: { text: Review, references: [], attachments: [] }');
    const agreed = await startAsEncryptedGuest({ [path]: yaml });
    const started = await agreed.start({ [path]: digestOf(yaml) });
    expect(started, JSON.stringify(started)).toMatchObject({ admission: 'created', run: { id: agreed.runId } });

    // Not yet, or to another version of it: they are asked, and nothing runs.
    const savedVersions: Readonly<Record<string, string>>[] = [{}, { [path]: 'd'.repeat(64) }];
    for (const saved of savedVersions) {
      const asked = await startAsEncryptedGuest({ [path]: yaml });
      const outcome = await asked.start(saved);
      expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: false, errorCode: 'approval_required' });
      expect(asked.storage.acceptedEnvelope()).toBeNull();
    }
  });

  it.each([['ui', false], ['ui', true], ['cli', true]] as const)(
    'asks the encrypted guest on %s about the files (nested: %s), and starts with the yes it sends', async (surface, nested) => {
    const [path, child] = ['.happier/workflows/review.yaml', '.happier/workflows/child.yaml'];
    const wait = workflowFile('kind: wait, id: review, document: { text: Review, references: [], attachments: [] }');
    const files = nested ? { [path]: workflowFile(`kind: workflow, id: child, workflowRef: 'repo:${child}', input: {}`), [child]: wait } : { [path]: wait };
    const digests = Object.fromEntries(Object.entries(files).map(([name, yaml]) => [name, digestOf(yaml)]));
    const guest = await startAsEncryptedGuest(files);
    // Their saved yes covers only the file they named.
    for (const saved of nested ? [{}, { [path]: digests[path]! }] : [{}]) {
      const asked = await guest.press(surface, saved);
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
      const reviewed = readReviewedWorkflowFilesV1(asked);
      expect(reviewed).toEqual(digests);
      expect(guest.storage.acceptedEnvelope()).toBeNull();
    }
    // A yes to another version is asked again.
    expect(await guest.press(surface, {}, { ...digests, [nested ? child : path]: 'd'.repeat(64) })).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    const started = await guest.press(surface, {}, digests);
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { admission: 'created', run: { id: guest.runId } } });
  });
});
