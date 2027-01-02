import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationKeysAnswerFixture, machineRowKeysFixture, installationRecipientAnswerFixture, installationRecipientFixture, installationXWingFixture, installationXWingSeedFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, API_TOKEN_FULL_GRANT_V1, projectDeploymentChildRoutingV1, DeploymentChildRpcV1Schema, MachineAdmissionVerifyResponseV1Schema } from '@happier-dev/protocol';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { prepareRequesterOperationMaterial } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createDeploymentChildRequesterHarness } from '@/testkit/backends/deploymentChildRequesterHarness';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema,
  projectDeploymentPreparationAdmissionV1, createDeploymentCandidatePublicationV1, deriveWorkspaceSyncRelationshipId,
  projectExternalActionDeploymentNativeEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { bindRequesterSessionCredentialScope, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import * as persistence from '@/persistence';
import { prepareRequesterSessionBootstrap, projectRequesterAccountActionAuthorization } from './requesterSessionCredentials';
import { createExternalActionMachineRpcExecution, createExternalActionAuthorizedRequestHeaders, dispatchOriginalAccountAction, projectExternalActionRequesterHttpAuthorization, isReviewedSessionActionCreationChild, createReviewedSecondOpinionSessionCreationAuthorization, isReviewedDeploymentChild } from '@/api/externalActionExecutionAuthorization';
import { buildDiscussionModelSessionCreationProofPayloadV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { DiscussionSecondOpinionStartInputV1Schema, readDiscussionSecondOpinionModelChildV1 } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import * as requesterAccountOwner from './requesterAccountActionProjection';
import { readRequesterWorkspaceSyncRows, readRestrictedProjectCopySourceRecipient } from './requesterAccountActionContext';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDeploymentTargetRoleAdmissionHost } from '@/deployments/targets/createDeploymentTargetRoleAdmissionHost';
import { createActionOperationRunner } from '../actionOperations/actionOperationRunner';
import { createActionOperationStore } from '../actionOperations/actionOperationStore';
import { createHostActionOperationRuntime } from '../actionOperations/createHostActionOperationRuntime';
import { deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { projectExternalActionRequesterInvocationV1, openExternalActionRequesterAccountContextV1, openRestrictedProjectCopyReceiverV1,
  openRestrictedProjectCopySourceV1, prepareInstallationSealer, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ACCOUNT_KEY_PROOF_REQUIRED } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import * as installationStore from '@/daemon/identity/store';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { inspect } from 'node:util';
import { join } from 'node:path';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { publishServerHttpRuntimeOrigin, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeRequesterCredentials } from '@/persistence';
import { createActionExecutor, computeExternalActionRequestEnvelopeDigestV1,
  sealExternalActionRequestV2, openExternalActionRequestV2, openExternalActionResponseV2 } from '@happier-dev/protocol/actions';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionRequestEnvelopeSchema, parseExternalActionDaemonDispatchResultV1,
  projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_API_SERVER_ORIGIN, SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import type { RpcHandler } from '@/api/rpc/types';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeDeploymentChildExecutionV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { resolveProjectSetupAcceptedWorkspace } from '@/workspaces/projectSetup/projectSetupAcceptedWorkspace';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createDeploymentEnvironmentV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDeployActionInputV1Schema } from '@happier-dev/protocol';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { createCliDeploymentActionDeps } from '@/deployments/createCliDeploymentActionDeps';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { captureRequesterCurrentnessRefusal, createDaemonBoundHomeIdentityReader } from '@/daemon/sessionEncryption/requesterCurrentness';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { buildAccountIdentitiesChangeV1, type ChangeEntry } from '@happier-dev/protocol/changes';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { DeploymentEnvironmentArtifactHeaderV1Schema, readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
it.each(['plain', 'e2ee'] as const)('carries exact native incumbent custody through the %s installed review HTTP projection', async encryptionMode => {
  const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'review', actionId: 'deployments.deploy',
    machineId: 'receiver', installationId: 'receiver-installation', input: { serverId: 'srv_archive_home',
      environmentId: 'environment', targetLinkId: 'link', expectedRevision: 1, expectedTargetLinkRevision: 1,
      requestKey: 'request', contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } });
  const f = await createDeploymentChildRequesterHarness({ encryptionMode, job });
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: f.settingsContent, version: 1 } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: f.currentness };
    throw new Error('Unexpected native review bootstrap read');
  });
  const prepared = await f.prepare();
  try {
    const projection = prepared.authorization.requesterHttpProjection;
    if (!projection) throw new Error('Missing installed review projection');
    const spec = getActionSpec('deployments.receipts.get');
    if (!spec.serverTransport) throw new Error('Missing receipt transport');
    const path = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport, inputSchema: spec.inputSchema,
      input: { serverId: f.homeIdentityId, environmentId: 'environment', deploymentId: 'mixed-incumbent' } }).path;
    const nativeIncumbentSource = { environmentId: 'environment', sourceDeploymentId: 'mixed-incumbent', rootFingerprint: 'a'.repeat(64) };
    const request = { effectActionId: job.actionId, method: 'GET', path, nativeIncumbentSource };
    const headers = await projection.createRequestHeaders(request);
    const proof = decodeDeploymentChildExecutionV1(headers?.[EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER] ?? '',
      headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
    expect(proof?.nativeIncumbentSource).toEqual(nativeIncumbentSource);
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: f.root.token, effectActionId: job.actionId,
      target: f.root.binding.target, installationId: f.installed.installationId, requestId: f.root.binding.requestId,
      method: 'GET', path, deploymentChildExecution: proof ?? undefined,
      signature: headers?.['x-happier-action-machine-signature'] ?? '', publicKey: f.receiver.publicKey })).toBe(true);
    // Incumbent custody rides only a bodyless review GET; any other request is a named local refusal.
    expect(await captureRequesterCurrentnessRefusal(() => projection.createRequestHeaders({ ...request, method: 'POST', body: {} })))
      .toEqual({ value: null, branch: 'native_incumbent_source' });
    f.setCurrent(false);
    const admittedHeaders = await projection.createRequestHeaders(request);
    expect(decodeDeploymentChildExecutionV1(admittedHeaders?.[EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER] ?? '',
      admittedHeaders?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER])?.nativeIncumbentSource)
      .toEqual(nativeIncumbentSource);
    await expect(f.prepare()).rejects.toThrow('Missing private requester receiver custody');
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await projection.createRequestHeaders({ ...request, signal: cancelled.signal })).toBeNull();
  } finally { await prepared.dispose(); }
});
beforeEach(async () => { channel = await createRequesterCurrentnessSocketHarness(); });
afterEach(async () => { requesterAccountOwner.resetVerifiedRequesterAccountSettingsCacheForTests(); await channel.close(); vi.restoreAllMocks(); });

const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-invocation', binding: {
  accountId: 'bob', principalId: 'bob', credentialId: 'pat', custodianAccountId: 'alice',
  serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
  actionId: 'projects.context.update', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
  target: { kind: 'machine', machineId: 'machine' },
  grant: ApiTokenGrantV1Schema.parse({ v: 1, actions: { families: [], ids: ['projects.context.update'] },
    targets: { sessions: [], machines: ['machine'] }, approve: false, origins: [], models: null,
    permissionModes: null, create: null }),
} });

function fixtureAccountToken(accountId: string, session?: string): string {
  return `fixture.${Buffer.from(JSON.stringify({ sub: accountId, session })).toString('base64url')}.signature`;
}

function bootstrap(credentials: StoredCredentials, isCurrent = async () => true) {
  return { credentials, serverHttpBaseUrl: 'https://requester-home.test', isCurrent,
    attribution: { serverId: 'home-profile', accountId: 'bob', machineId: 'machine', installationId: 'installation' } };
}

describe('admitted requester Action projection', () => {
  it.each([
    { name: 'before the Account upgrade', accountScopedWriteV2At: null },
    { name: 'after the Account upgrade', accountScopedWriteV2At: 1 },
    { name: 'with a proof from another key', accountScopedWriteV2At: 1, proofSecret: new Uint8Array(32).fill(42), refused: 'account_key_proof_required' },
  ] as ReadonlyArray<Readonly<{ name: string; accountScopedWriteV2At: number | null; proofSecret?: Uint8Array;
    refused?: string }>>)('runs the owner’s own terminal list on their computer only for a request of theirs ($name)', async ({
    accountScopedWriteV2At, proofSecret, refused }) => {
    await withConfiguredDaemonTestHome({ prefix: 'terminal-list-legacy-' }, async () => {
      const accountId = 'terminal-list-owner';
      const machineId = 'owned-machine';
      const serverId = 'terminal-list-profile';
      const serverIdentityId = 'srv_terminal_list';
      const serverHttpBaseUrl = 'https://terminal-list.test';
      const installation = await installationStore.readOrCreateInstallationIdentity();
      const secret = new Uint8Array(32).fill(41);
      const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, session: 'terminal-list-session', tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
      const terminal = persistence.decodeStoredCredentials({ token, secret: Buffer.from(secret).toString('base64') });
      if (terminal?.encryption?.type !== 'legacy') throw new Error('Expected legacy Terminal credentials');
      const currentness = {
        mode: 'e2ee' as const, version: 1, settingsVersion: 1, signingKeyFingerprint: 'fixture-signing-fingerprint',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(
          deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey),
        accountScopedWriteV2At, updatedAt: 1,
      };
      const writePolicy = admitAccountWritePolicy(currentness);
      const content = prepareAccountSettingsV2Content({ credentials: terminal, raw: { experiments: true },
        envelopeKind: 'encrypted', writePolicy, randomBytes: nacl.randomBytes });
      const accountMaterial = resolveCliAccountScopedCryptoMaterial(terminal);
      if (!accountMaterial) throw new Error('Missing terminal Account material');
      const material = projectExternalActionAccountMaterialV2(accountMaterial);
      const authentication = { kind: 'terminal', tokenEpoch: 0 } as const;
      const binding = { accountId, authentication, serverIdentityId, actionId: 'machines.terminal.list',
        requestId: 'terminal-list-request', target: { kind: 'machine', machineId } } as const;
      const envelope = sealExternalActionRequestV2({ writePolicy, binding, material, randomBytes: nacl.randomBytes,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, input: { serverId, machineId, machineShell: true } });
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-root', binding: {
        ...binding, custodianAccountId: accountId, accountEncryptionMode: 'e2ee', machineId,
        installationId: installation.installationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      const purpose = { kind: 'external_action' } as const;
      const invocation = projectExternalActionRequesterInvocationV1({ actionId: binding.actionId,
        context: { actionCaller: { kind: 'host' }, surface: 'cli', authority: 'present_user' },
        account: { accountId, serverId, serverIdentityId }, target: binding.target, authentication: { kind: 'terminal' },
      });
      if (!invocation) throw new Error('Missing terminal list invocation');
      const requesterCredentials = await encodeRequesterCredentials(terminal);
      const wire = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose, invocation,
        credentials: requesterCredentials, accountProofKeys: resolveAccountProofKeys(proofSecret
          ? { ...terminal, encryption: { type: 'legacy', secret: proofSecret } } : terminal),
        ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
      vi.spyOn(axios, 'get').mockImplementation(async (url: string, options) => {
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        if (url === serverHttpBaseUrl + '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (url === serverHttpBaseUrl + '/v2/account/settings') return { status: 200, data: { content, version: 1 } };
        throw new Error('Unexpected requester GET');
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
        expect(url).toBe(serverHttpBaseUrl + bindExternalActionExecutionAuthorizationVerifyHttpPathV1(binding.actionId));
        return { status: 200, data: { ok: true } };
      });
      let admittedSettings: unknown;
      let executions = 0;
      let refusal: unknown;
      const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: binding.actionId, envelope, surface: 'cli',
        principal: { accountId, authentication, authority: 'account_automation' },
        currentMachineId: machineId, currentAccountId: accountId, currentServerId: serverId,
        currentInstallationId: installation.installationId, executionAuthorization: wire,
        externalActionMachineRequestPrivateKey: installation.privateKey,
        verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
          installationId: installation.installationId, privateKey: installation.privateKey, serverHttpBaseUrl }),
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: terminal }),
        executor: createActionExecutor(createUnavailableActionTransportDeps()),
        prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
          authorization: request.authorization, purpose, machineId, serverId, serverHttpBaseUrl, ownCredentials: terminal,
          resolveAuthenticatedOwnAccountId: async () => accountId,
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
          createExecutor: admitted => {
            admittedSettings = admitted.accountSettingsContext;
            return createActionExecutor({
              ...createUnavailableActionTransportDeps(), actionAutomations: createEmptyActionAutomationPort(accountId),
              machineTerminalAction: async request => {
                executions++;
                expect(request).toMatchObject({ actionId: binding.actionId, input: { machineId, machineShell: true } });
                return { ok: true, terminals: [] };
              },
            });
          },
        }).catch((error: unknown) => { refusal = error; throw error; }),
      }).catch((error: unknown) => { if (error === refusal) return null; throw error; });
      if (refused) {
        expect({ executions, refusal }).toMatchObject({ executions: 0, refusal: { errorCode: refused, effectAttempted: false } });
        expect(admittedSettings).toBeUndefined();
        return;
      }
      expect(refusal).toBeUndefined();
      expect(executions).toBe(1);
      if (!result) throw new Error('Expected a terminal list result');
      expect(result).toMatchObject({ kind: 'response', response: { v: 2 } });
      if (result.kind !== 'response') throw new Error('Expected protected terminal list response');
      expect(admittedSettings).toMatchObject({ source: 'network', settingsVersion: 1, settings: { experiments: true } });
      expect(openExternalActionResponseV2({ envelope: result.response, request: envelope, binding, material }))
        .toMatchObject({ ok: true, result: { ok: true, terminals: [] } });
    });
  });

  it('uses the admitted requester Settings for the same fresh Session instead of reading Home again', async () => {
    const reads: string[] = [];
    const serverHttpBaseUrl = 'https://requester-home.test';
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      switch (path) {
        case '/v1/account/profile':
          reads.push(path);
          return { status: 200, data: { id: 'bob' } };
        case '/v2/account/settings':
          reads.push(path);
          return { status: 200, data: { content: { t: 'plain', v: {} }, version: 7 } };
        case '/v1/account/encryption/currentness':
          reads.push(path);
          return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        case '/v2/changes':
          return { status: 200, data: { changes: [], nextCursor: 0 } };
        default:
          throw new Error('Unexpected requester Home read');
      }
    });
    const credentials = { token: 'bob-session-launch', encryption: null };
    const attribution = bootstrap(credentials).attribution;
    const admittedAccount = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials, serverId: attribution.serverId, serverIdentityId: 'stable-home', serverHttpBaseUrl,
      isCurrent: async () => true,
    });
    expect(admittedAccount).not.toBeNull();
    if (!admittedAccount) throw new Error('Missing requester admission');
    const input = { credentials, attribution, homeServerIdentityId: 'stable-home', admittedAccount,
      boundary: { serverId: attribution.serverId, serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir },
      verifyMachineAdmissionCurrent: admittedAccount.isCurrent };
    reads.length = 0;
    let prepared: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> | undefined;
    try {
      prepared = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, ...input });
      expect(prepared?.admitted.accountSettingsContext!.settingsVersion).toBe(7);
      expect(reads).toEqual([]);
    } finally {
      await prepared?.cleanupOnFailure();
      await admittedAccount.dispose();
    }
  });

  it('prepares SOURCE projection with one source observation and no bracketing custody reads', async () => {
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected SOURCE projection read');
    });
    const observations: string[] = [];
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob-source-projection', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test',
      purpose: { kind: 'workspace_sync_prepare', controller: { machineId: 'controller', installationId: 'installation' },
        request: { sourceWorkspaceRefId: 'source', targetWorkspaceRefId: 'target' } },
      isCurrent: async () => { observations.push('source'); return true; },
      isCustodyCurrent: async () => { observations.push('custody'); return true; },
    });
    if (!admitted) throw new Error('Missing SOURCE projection');
    try {
      const sourceReads = observations.filter(value => value === 'source');
      // Admission and the completed SOURCE projection each observe the source once.
      expect(sourceReads).toHaveLength(2);
      const custodyReads = observations.filter(value => value === 'custody').length;
      expect(await admitted.isCurrent()).toBe(true);
      expect(observations.filter(value => value === 'source')).toHaveLength(sourceReads.length + 1);
      expect(observations.filter(value => value === 'custody'), 'no custody rereads around the SOURCE observation')
        .toHaveLength(custodyReads);
    } finally { await admitted.dispose(); }
  });

  it('retires retained Environment disclosure through the original requester push port without native-event reads', async () => {
    let cursor = 0;
    let requesterCurrent = true;
    let changes: Omit<ChangeEntry, 'cursor' | 'changedAt'>[] = [];
    let accessReads = 0;
    let feedReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.includes('/v2/changes?') && ++feedReads) return { status: 200, data: { changes: changes.map(change => ({ ...change,
        cursor, changedAt: cursor })), nextCursor: cursor } };
      throw new Error('Unexpected Environment observer HTTP read');
    });
    vi.spyOn(axios, 'request').mockImplementation(async request => {
      expect(request.url).toBe('https://requester-home.test/v1/deployments/environments/access');
      accessReads++;
      return { status: 200, data: { ok: true, items: [{ environmentId: 'environment', read: true, deploy: false }] } };
    });
    const context = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob-environment-observer', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => requesterCurrent,
    });
    if (!context) throw new Error('Missing original requester custody');
    const deps = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://requester-home.test',
      localAccount: { accountId: 'alice', token: 'alice-local-credential' },
      admitAccount: async () => null, resolveRequestHeaders: async () => ({}),
      async dispatchReceipt() { throw new Error('Observation must not dispatch native effects'); },
    });
    const observe = Reflect.get(deps, 'observeEnvironmentAccessChanges');
    let visible = true;
    const observed: unknown[] = [];
    let subscription: { dispose(): Promise<void> } | undefined;
    try {
      expect(typeof observe).toBe('function');
      if (typeof observe !== 'function') throw new Error('Missing Environment access observation port');
      const actionContext = { externalActionExecutionAuthorization: context.authorization };
      const stripped = { externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse(
        JSON.parse(JSON.stringify(context.authorization))) };
      expect(await observe({ serverId: 'stable-home' }, stripped, () => {})).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
      const otherHome = createCliDeploymentActionDeps({ serverHttpBaseUrl: 'https://other-home.test',
        admitAccount: async () => null, resolveRequestHeaders: async () => ({}),
        async dispatchReceipt() { throw new Error('Observation must not dispatch native effects'); },
      });
      const observeOtherHome = Reflect.get(otherHome, 'observeEnvironmentAccessChanges');
      if (typeof observeOtherHome !== 'function') throw new Error('Missing Environment access observation port');
      expect(await observeOtherHome({ serverId: 'stable-home' }, actionContext, () => {})).toMatchObject({ ok: false,
        errorCode: 'admission_unavailable' });
      expect(await deps.readEnvironmentAccess({ serverId: 'stable-home', environmentIds: ['environment'] }, actionContext,
        'machines.services.list')).toMatchObject({ ok: true, items: [{ environmentId: 'environment' }] });
      // The Account already has a history: the first reader of its feed receives it.
      cursor = 1;
      changes = [buildAccountIdentitiesChangeV1()];
      const observedSubscription = await observe({ serverId: 'stable-home' }, actionContext, (fact: unknown) => {
        observed.push(fact);
        visible = false;
      });
      if (!('dispose' in observedSubscription)) throw new Error('Expected an Environment access subscription');
      subscription = observedSubscription;
      const known = observed.length;
      await vi.waitFor(() => expect(feedReads).toBe(1));
      await channel.settleTransport();
      expect(observed.slice(known), 'history arrives before the opened disclosure reads access, never as a later change').toEqual([]);
      await context.dispose();
      observed.length = 0;
      visible = true;
      cursor++;
      changes = [buildDeploymentAccountChangeV1({ projectSourceId: 'source', environmentId: 'environment', revision: 2 })];
      await channel.hintAccountChange(cursor);
      await vi.waitFor(() => expect(observed).toContainEqual({ kind: 'changes', environmentIds: ['environment'] }));
      expect(visible).toBe(false);
      expect(accessReads).toBe(1);
      observed.length = 0;
      visible = true;
      cursor++;
      changes = [buildAccountIdentitiesChangeV1()];
      await channel.hintAccountChange(cursor);
      await vi.waitFor(() => expect(observed).toEqual([{ kind: 'reset' }]));
      expect(visible).toBe(false);
      expect(accessReads).toBe(1);
      requesterCurrent = false;
      expect(await observe({ serverId: 'stable-home' }, actionContext, () => {})).toMatchObject({ ok: false,
        errorCode: 'action_forbidden' });
      requesterCurrent = true;
      const abort = new AbortController();
      const abortedFacts: unknown[] = [];
      const abortSubscription = await observe({ serverId: 'stable-home' }, { ...actionContext, signal: abort.signal },
        (fact: unknown) => abortedFacts.push(fact));
      expect(abortSubscription).toHaveProperty('dispose');
      if (!('dispose' in abortSubscription)) throw new Error('Expected an Environment access subscription');
      abort.abort();
      expect(abortedFacts.at(-1)).toEqual({ kind: 'retired' });
      await abortSubscription.dispose();
      const publicationsAtAbort = abortedFacts.length;
      observed.length = 0;
      await channel.disconnect();
      await vi.waitFor(() => expect(observed).toContainEqual({ kind: 'retired' }));
      expect(abortedFacts).toHaveLength(publicationsAtAbort);
      expect(accessReads).toBe(1);
      expect(JSON.stringify(context.authorization)).not.toContain('subscribeEnvironmentAccess');
    } finally { await subscription?.dispose(); await context.dispose(); }
  });
  it('does not inspect installed credentials from the parallel Settings floor before requester identity admission', async () => {
    // Credential storage and Home HTTP are system boundaries. Keep the real
    // currentness helper so its legacy-recovery branch remains observable.
    const storedCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(null);
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'another-account' } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 400, data: {
        error: 'migration-required', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
      } };
      throw new Error('Rejected identity must not open Settings');
    });
    await expect(requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true,
    })).resolves.toBeNull();
    expect(storedCredentials).not.toHaveBeenCalled();
  });

  it('shares one in-flight requester mode read between parallel admitted requests and retains its Settings floor', async () => {
    let modeReads = 0;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: ++modeReads,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 3 } };
      throw new Error(`Unexpected parallel requester read ${url}`);
    });
    const admitted = await Promise.all(Array.from({ length: 3 }, () => requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob', encryption: null }, serverId: 'parallel-home', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://parallel-requester-home.test', isCurrent: async () => true,
    })));
    try {
      expect(admitted.every(context => context !== null)).toBe(true);
      expect(admitted.map(context => context?.accountEncryptionCurrentness.settingsVersion)).toEqual([1, 1, 1]);
      expect(modeReads).toBe(1);
      const settingsReadsBeforeCurrentChecks = get.mock.calls.filter(([url]) => String(url).endsWith('/v2/account/settings')).length;
      expect(settingsReadsBeforeCurrentChecks).toBeGreaterThanOrEqual(1);
      expect(settingsReadsBeforeCurrentChecks).toBeLessThanOrEqual(admitted.length);
      for (const context of admitted) for (let read = 0; read < 5; read++) expect(await context!.isCurrent()).toBe(true);
      expect(modeReads).toBe(1);
      expect(get.mock.calls.filter(([url]) => String(url).endsWith('/v2/account/settings'))).toHaveLength(settingsReadsBeforeCurrentChecks);
    } finally { await Promise.all(admitted.map(context => context?.dispose())); }
  });

  it('admits requester identity independently of unrelated pool data before opening its observation and Settings floor', async () => {
    let releaseProfile!: () => void;
    const profileHeld = new Promise<void>(resolve => { releaseProfile = resolve; });
    let profileStarted = false;
    let floorStarted = false;
    let settingsReads = 0;
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) {
        profileStarted = true;
        await profileHeld;
        return { status: 200, data: { id: 'bob', connectedAccountGroupsV4: [{ policy: { v: 2 } }] } };
      }
      if (url.endsWith('/v1/account/encryption/currentness')) {
        floorStarted = true;
        return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 2,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (url.endsWith('/v2/account/settings')) {
        settingsReads++;
        return { status: 200, data: { content: { t: 'plain', v: {} }, version: 2 } };
      }
      throw new Error(`Unexpected requester HTTP read ${url}`);
    });
    const input = { authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' as const } },
      credentials: { token: 'bob', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true };
    const pending = requesterAccountOwner.admitRequesterAccountActionContext(input);
    try {
      await vi.waitFor(() => expect(profileStarted).toBe(true));
      expect(floorStarted).toBe(false);
      expect(settingsReads).toBe(0);
    } finally {
      releaseProfile();
      const admitted = await pending;
      try { expect(admitted?.accountSettingsContext!.settingsVersion).toBe(2); }
      finally { await admitted?.dispose(); }
    }
    settingsReads = 0;
    reads.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'another-account' } };
      if (url.endsWith('/v1/account/encryption/currentness')) throw new Error('Unavailable Settings floor');
      settingsReads++;
      throw new Error('Identity must be admitted before opening Settings');
    });
    await expect(requesterAccountOwner.admitRequesterAccountActionContext(input)).resolves.toBeNull();
    expect(settingsReads).toBe(0);
    expect(floorStarted).toBe(true);
  });

  it('cancels the held Settings HTTP read when finite requester admission is aborted', async () => {
    let settingsStarted!: () => void;
    const requested = new Promise<void>(resolve => { settingsStarted = resolve; });
    let releaseSettings: (() => void) | undefined;
    let settingsClosed = false;
    const home = createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/v1/account/profile?projection=self') response.end(JSON.stringify({ id: 'bob' }));
      else if (request.url === '/v1/account/encryption/currentness') response.end(JSON.stringify({ mode: 'plain',
        version: 1, settingsVersion: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null }));
      else if (request.url === '/v2/account/settings') {
        // A real Axios request owns this TCP response; no private body is released before abort.
        response.once('close', () => { settingsClosed = true; });
        response.flushHeaders();
        releaseSettings = () => { response.end(JSON.stringify({ content: { t: 'plain', v: {} }, version: 1 })); };
        settingsStarted();
      } else { response.statusCode = 404; response.end('{}'); }
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing finite requester Home address');
    const caller = new AbortController();
    const custody: { cleanup?: () => Promise<void> } = {};
    const admission = requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, signal: caller.signal, isCurrent: async () => true,
    }).then(result => { custody.cleanup = result?.dispose; return { admitted: result !== null }; },
      () => ({ admitted: false }));
    try {
      await Promise.race([requested, admission.then(() => { throw new Error('Admission ended before the held Settings request'); })]);
      caller.abort();
      await vi.waitFor(() => expect(settingsClosed).toBe(true));
      await expect(admission).resolves.toEqual({ admitted: false });
    } finally {
      caller.abort();
      releaseSettings?.();
      await admission;
      await custody.cleanup?.();
      home.closeAllConnections();
      await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each(['model', 'preset'] as const)('starts an approved %s reviewer from its reserved slot on the selected machine', async choice => {
    const launch = { executionTarget: { serverId: 'home-profile', machineId: 'model-machine' },
      directory: { kind: 'path', path: '/reviewed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_work', modelId: 'review-model' }, updatedAt: 1 },
      ...(choice === 'preset' ? { profileId: 'review-preset' } : {}) } as const;
    const source = { kind: 'session', message: { kind: 'session', session: { serverId: 'home-profile', sessionId: 'source-session' }, messageId: 'answer' } } as const;
    const selection = choice === 'model' ? { kind: 'model', launch } as const
      : { kind: 'agent', choice: { kind: 'preset', presetId: 'review-preset', presetName: 'Review' },
        placement: { executionTarget: launch.executionTarget, directory: launch.directory } } as const;
    const reviewer = { selection, participantSlotId: 'reviewed-slot' } as const;
    const input = { intent: 'ask', source, title: 'Review', question: 'Check this', reviewers: [reviewer],
      retry: { creationLocalId: 'opinion-create', quoteLocalId: 'opinion-quote', questionLocalId: 'opinion-question' },
      confirmedPreview: { source, sourceAudienceAccountIds: ['bob'], sourceContentReady: true,
        discussionAudienceAccountIds: ['bob'], missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true,
        reviewers: [{ ...reviewer, sourceAccess: 'read', runtimeAccountId: 'bob', audienceAccountIds: ['bob'], missingSourceAccountIds: [],
          canGrantSource: true, disclosure: { ok: true } }] } };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'reviewed-opinion',
      target: { kind: 'machine', machineId: 'source-machine' }, input });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'opinion-root', binding: {
      accountId: 'bob', custodianAccountId: 'source-owner', authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: 'stable-home', machineId: 'source-machine', installationId: 'source-installation', accountEncryptionMode: 'plain',
      actionId: 'discussion.second_opinion.start', requestId: envelope.requestId, target: envelope.target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    let current = true, archivedAt: number | null = null, creationLocalId = input.retry.creationLocalId;
    let slotPath: string = launch.directory.path;
    const summary = () => ({ id: 'created-opinion', ownerAccountId: 'bob', encryptionMode: 'plain', anchor: null,
      access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId,
      titleContent: { t: 'plain', v: { v: 1, title: 'Review' } },
      latestMessage: { id: 'quote', localId: 'opinion-quote', seq: 1, authorAccountId: null, accountActor: null, producerV1: null, createdAt: 1 },
      messageSeq: 1, lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt,
      capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } });
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(51));
    const sourceKeys = installationKeyPairFixture(new Uint8Array(32).fill(52));
    const credentials = { token: 'bob-private', encryption: null };
    vi.spyOn(persistence, 'readSignedInHomeIdentityId').mockImplementation(id => id === 'home-profile' ? 'stable-home' : null);
    vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, activeServerId: 'home-profile',
      servers: { 'home-profile': { id: 'home-profile', name: 'Home', serverUrl: 'https://requester-home.test', webappUrl: 'https://requester-home.test', createdAt: 1, updatedAt: 1 } } });
    // Home supplies the reserved slot and the selected Machine's transport keys.
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/machines/model-machine')) return { status: 200, data: { machine: {
        id: 'model-machine', kind: 'persistent', installationId: 'model-installation',
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, ...machineRowKeysFixture(keys, 'model-installation'),
      } } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.endsWith('/v1/discussions?creationLocalId=opinion-create')) return { status: 200, data: { discussions: [summary()], nextCursor: null } };
      if (url.endsWith('/v1/discussions/created-opinion')) return { status: 200, data: { discussion: summary() } };
      if (url.endsWith('/v1/discussions/created-opinion/participants')) return { status: 200, data: {
        discussionId: 'created-opinion', ownerAccountId: 'bob', access: 'owner', grants: [], participants: [{
          participant: { kind: 'model', participantSlotId: 'reviewed-slot' }, sessionId: null, createdAt: 1,
          answerPolicy: 'when_addressed', launch: { ...launch, permissionMode: 'read-only', directory: { kind: 'path', path: slotPath } } }] } };
      throw new Error(`Unexpected opinion custody HTTP ${url}`);
    });
    let nativeAdmissionProofs = 0;
    let withdrawAfterNativeAdmission = false;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (String(url).endsWith(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)) {
        expect(body).toEqual({ machineId: 'model-machine' });
        return { status: 200, data: { token: 'bob-model-machine-sign-in' } };
      }
      if (String(url).endsWith('/v1/machines/model-machine/admission/verify')) {
        nativeAdmissionProofs += 1;
        const admitted = current;
        if (withdrawAfterNativeAdmission) current = false;
        return { status: 200, data: { v: 1, ok: admitted } };
      }
      throw new Error(`Unexpected native opinion admission ${url}`);
    });
    const admit = () => requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => current });
    const admitted = await admit();
    if (!admitted) throw new Error('Missing opinion requester custody');
    // A reviewer whose asker names no permission starts read-only.
    const spawn = { ...launch, permissionMode: 'read-only', creationKey: 'reviewed-slot', initialTriggers: [],
      discussionParticipant: { discussionId: 'created-opinion', participantSlotId: 'reviewed-slot' } };
    const verify = (params: unknown = spawn, method: string = RPC_METHODS.SESSION_SPAWN_NEW, original: unknown = envelope) =>
      isReviewedSessionActionCreationChild({ authorization: admitted.authorization, envelope: original,
        machineId: 'model-machine', actionId: 'session.spawn_new', params, method });
    try {
      const preparedTarget = { ok: true, directory: launch.directory.path, directoryKind: 'path', directoryCreationRequired: false, checkout: null } as const;
      const birth = { type: 'success', sessionId: 'reviewer-session', executionTarget: launch.executionTarget, disposition: 'created',
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } } as const;
      let spawnReply: unknown = birth;
      const requests: SocketRpcRequestPayload[] = [];
      const preflightMethod = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
      channel.server.on('connection', socket => {
        socket.on(SOCKET_RPC_EVENTS.CALL, (payload: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
          requests.push(payload);
          if (payload.method === `model-machine:${preflightMethod}`) ack({ ok: true, result: preparedTarget });
          else if (payload.method === `model-machine:${RPC_METHODS.SESSION_SPAWN_NEW}`) ack({ ok: true, result: spawnReply });
          else ack({ ok: false, error: 'Unexpected reviewer request' });
        });
      });
      const actionCaller = { kind: 'session', sessionId: 'source-session', starterDepth: 0, turnDepth: 0 } as const;
      const context = { surface: 'agent', authority: 'present_user', actionCaller, defaultSessionMachineId: 'source-machine',
        externalActionExecutionAuthorization: admitted.authorization, externalActionTarget: root.binding.target,
        originalActionEnvelope: envelope } as const;
      const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'source-session', mode: 'plain', ctx: null,
        serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
        externalActionMachineInstallationId: 'source-installation', externalActionMachineRequestPrivateKey: sourceKeys.secretKey });
      const diagnostics = vi.spyOn(logger, 'infoFile');
      const preflight = await deps.sessionSpawnNewDirectoryApprovalPreflight!({ input: SessionSpawnNewInputV2Schema.parse(launch), context });
      const refusal = diagnostics.mock.calls.find(([message]) => message === '[MachineRPC] exact target refused')?.[1];
      expect(preflight, JSON.stringify({ refusal, preflight, methods: requests.map(request => request.method) })).toMatchObject({ type: 'not_required', preparedTarget });
      if (preflight.type !== 'not_required') throw new Error('Expected the prepared reviewer folder');
      const preflightRequest = requests[0]?.params;
      expect(preflightRequest).toEqual({ directory: launch.directory, prepareAgentIsolationMember: true });
      const derivesPreflight = (machineId: string, value: unknown, rootInput: unknown = input) =>
        readDiscussionSecondOpinionModelChildV1(rootInput, machineId, value, preflightMethod);
      expect(derivesPreflight('model-machine', preflightRequest)).not.toBeNull();
      expect(derivesPreflight('another-machine', preflightRequest)).toBeNull();
      expect(derivesPreflight('model-machine', { directory: launch.directory })).toBeNull();
      expect(derivesPreflight('model-machine', { directory: { kind: 'path', path: '/unreviewed' }, prepareAgentIsolationMember: true })).toBeNull();
      const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: JSON.stringify(['discussion-participant', 'created-opinion']),
        creationKey: spawn.creationKey });
      expect(derivesPreflight('model-machine', { directory: launch.directory, prepareAgentIsolationMember: true, sessionCreationTag })).toBeNull();
      const checkoutReviewer = { ...reviewer, selection: { kind: 'model', launch: { ...launch,
        checkoutCreationDraft: { kind: 'git_worktree', displayName: 'review', baseRef: 'main' } } } };
      const checkoutInput = DiscussionSecondOpinionStartInputV1Schema.parse({ ...input, reviewers: [checkoutReviewer],
        confirmedPreview: { ...input.confirmedPreview, reviewers: [{ ...input.confirmedPreview.reviewers[0], ...checkoutReviewer }] } });
      expect(derivesPreflight('model-machine', preflightRequest, checkoutInput)).toBeNull();

      const admittedInput = SessionSpawnNewInputV2Schema.parse(spawn);
      await expect(deps.sessionSpawnNew!({ ...admittedInput, creationKey: SessionCreationKeyV1Schema.parse(spawn.creationKey), sessionCreationTag, admittedInput, actionCaller,
        context: { ...context, sessionCreationPreparedTarget: preflight.preparedTarget } })).resolves.toEqual(birth);
      expect(requests.map(request => request.method)).toEqual([
        `model-machine:${preflightMethod}`, `model-machine:${RPC_METHODS.SESSION_SPAWN_NEW}`,
      ]);
      // The other computer doesn't know this computer's name for the Home, so the Home's own identity is sent.
      expect(requests[1]?.params).toEqual({ ...spawn, executionTarget: { ...spawn.executionTarget, serverId: 'stable-home' } });

      const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null };
      spawnReply = { ok: false, errorCode: 'action_failed', error: 'action_failed', failureCause };
      await expect(deps.sessionSpawnNew!({ ...admittedInput, creationKey: SessionCreationKeyV1Schema.parse(spawn.creationKey), sessionCreationTag, admittedInput, actionCaller,
        context: { ...context, sessionCreationPreparedTarget: preflight.preparedTarget } })).resolves.toEqual(spawnReply);

      expect(await verify()).toBe(true);
      expect(await verify({ ...spawn, initialInput: { text: 'unreviewed work' } })).toBe(false);
      expect(await verify({ ...spawn, creationKey: 'another-slot' })).toBe(false);
      expect(await verify({ ...spawn, permissionMode: 'yolo' })).toBe(false);
      expect(await verify(spawn, RPC_METHODS.SPAWN_HAPPY_SESSION)).toBe(false);
      expect(await verify(spawn, RPC_METHODS.SESSION_SPAWN_NEW, { ...envelope, requestId: 'another-root' })).toBe(false);
      creationLocalId = 'unrelated-opinion'; expect(await verify()).toBe(false); creationLocalId = input.retry.creationLocalId;
      archivedAt = 1; expect(await verify()).toBe(false); archivedAt = null;
      slotPath = '/changed'; expect(await verify()).toBe(false); slotPath = launch.directory.path;
      current = false;
      expect(await verify()).toBe(true);
      expect(await admit()).toBeNull();
      current = true;
      const [{ RpcHandlerManager }, machineAdmission] = await Promise.all([
        import('@/api/rpc/RpcHandlerManager'), import('@/api/machine/machineRpcAuthorization'),
      ]);
      const installation = { version: 1 as const, installationId: 'model-installation', createdAt: 1,
        publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
      vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installation);
      const nativeDiagnostics: unknown[] = [];
      const rpc = new RpcHandlerManager({ scopePrefix: 'model-machine', localMachineId: 'model-machine',
        encryptionMode: 'plain', logger: (_message, detail) => { nativeDiagnostics.push(detail); }, authorizeRequest: request => machineAdmission.authorizeMachineRpcRequest(request, {
          machineId: 'model-machine', resolveCustodianAccountId: async () => 'model-owner', resolveInstallationId: () => installation.installationId,
          verifyMachineAdmission: request => machineAdmission.verifyMachineRpcAdmissionCurrent({ ...request,
            privateKey: keys.secretKey, daemonToken: 'model-owner-token', serverHttpBaseUrl: 'https://requester-home.test' }),
        }), prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
          ...request, purpose: request.purpose ?? { kind: 'external_action' }, machineId: 'model-machine',
          serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'model-machine', serverIdentityId: 'stable-home' }),
          createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
        }) });
      let effects = 0;
      rpc.registerHandler(RPC_METHODS.SESSION_SPAWN_NEW, async (_value, context) => {
        if (!context) throw new Error('Missing native custody');
        const creation = createReviewedSecondOpinionSessionCreationAuthorization({ context: {
          ...context, externalActionExecutionAuthorization: context.callerInputAuthorization,
          originalActionEnvelope: context.workspaceSyncSourceExecution?.originalActionEnvelope,
        }, publicInput: SessionSpawnNewInputV2Schema.parse(_value), installationId: installation.installationId, privateKey: keys.secretKey });
        expect(creation?.token).toBe(root.token);
        const body = { originKind: 'discussion', discussionParticipant: spawn.discussionParticipant,
          discussionParticipantLaunch: { ...launch, permissionMode: 'read-only' }, tag: deriveSessionCreationTagV1({
            callerCreationNamespace: JSON.stringify(['discussion-participant', spawn.discussionParticipant.discussionId]),
            creationKey: spawn.discussionParticipant.participantSlotId }) };
        const proof = await creation?.prepareRequestProof?.(body);
        expect(proof).toBeTruthy();
        if (!proof) throw new Error('Missing selected receiver proof');
        const payload = buildDiscussionModelSessionCreationProofPayloadV1({ ...proof, body });
        expect(verifyMachineInstallationProof({ publicKey: keys.publicKey, proof: proof.proof, payload })).toBe(true);
        expect(verifyMachineInstallationProof({ publicKey: keys.publicKey, proof: proof.proof,
          payload: buildDiscussionModelSessionCreationProofPayloadV1({ ...proof, body: { ...body, tag: 'another-session' } }) })).toBe(false);
        await expect(creation?.prepareRequestProof?.({ ...body, discussionParticipantLaunch: { ...body.discussionParticipantLaunch,
          directory: { kind: 'path', path: '/unreviewed' } } })).rejects.toThrow();
        effects += 1;
        return { accepted: true, rootAction: context?.callerInputAuthorization?.binding.actionId };
      });
      const native = async (value: unknown) => {
        const method = `model-machine:${RPC_METHODS.SESSION_SPAWN_NEW}`;
        const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root,
          purpose: { kind: 'machine_rpc', method: RPC_METHODS.SESSION_SPAWN_NEW, params: value,
            recipient: { machineId: 'model-machine', installationId: installation.installationId } },
          credentials: { token: 'bob-private' },
          ...installationRecipientFixture(keys), randomBytes: nacl.randomBytes });
        const execution = createExternalActionMachineRpcExecution({ context: { externalActionExecutionAuthorization: sealed,
          externalActionTarget: root.binding.target }, effectActionId: 'session.spawn_new', installationId: root.binding.installationId,
          method, requestId: 'native-opinion', params: value, privateKey: installationKeyPairFixture().secretKey });
        if (!execution) throw new Error('Missing installed source proof');
        return rpc.handleRequest({ method, params: value, requestId: 'native-opinion', originalActionEnvelope: envelope,
          callerAuthority: 'present_user', callerInputAuthorization: sealed,
          workspaceSyncSourceExecution: { method, params: StrictJsonValueSchema.parse(value), requestId: 'native-opinion', originalActionEnvelope: envelope,
            externalActionExecution: execution }, machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'model-owner',
            machineId: 'model-machine', installationId: installation.installationId, role: 'use', encryptionMode: 'plain' } });
      };
      expect(await native(spawn), JSON.stringify(nativeDiagnostics)).toEqual({ accepted: true, rootAction: 'discussion.second_opinion.start' });
      expect(nativeAdmissionProofs).toBe(1);
      expect(await native({ ...spawn, initialInput: { text: 'unreviewed work' } })).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
      expect(effects).toBe(1);
      withdrawAfterNativeAdmission = true;
      const beforeWithdrawal = nativeAdmissionProofs;
      expect(await native(spawn)).toEqual({ accepted: true, rootAction: 'discussion.second_opinion.start' });
      expect(nativeAdmissionProofs - beforeWithdrawal).toBe(1);
      expect(await native(spawn)).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
      expect(effects).toBe(2);
    } finally { await admitted.dispose(); }
  });
  it.each([
    { mode: 'plain', failure: 'network', expected: 'project_requester_home_unavailable' },
    { mode: 'e2ee', failure: 'network', expected: 'project_requester_home_unavailable' },
    { mode: 'plain', failure: 'authentication', expected: 'invalid_envelope' },
    { mode: 'e2ee', failure: 'authentication', expected: 'invalid_encrypted_envelope' },
    { mode: 'plain', failure: 'authorization', expected: 'invalid_token' },
    { mode: 'e2ee', failure: 'authorization', expected: 'invalid_token' },
  ] as const)('preserves unavailable Home admission without accepting refused custody ($mode/$failure)', async ({ mode, failure, expected }) => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(45));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 7,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token,
      encryption: mode === 'plain' ? null : { type: 'legacy', secret: new Uint8Array(32).fill(46) } };
    const target = { kind: 'session' as const, sessionId: 'c123456789012345678901234' };
    const executor = createActionExecutor(createUnavailableActionTransportDeps());
    const input = { sessionId: target.sessionId, message: 'Correction', localId: 'correction', modelOverride: 'claude-haiku-4-5' };
    const failures: string[] = [];
    // Only Home HTTP is substituted. The real CLI producer, strict envelope
    // consumer and private requester admission run together before any effect.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
      // The encrypted producer proves its content key against Home before it seals the request.
      if (mode === 'e2ee' && url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode, version: 1,
        signingKeyFingerprint: 'bob-signing', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
          nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(46))).publicKey), updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) {
        if (failure === 'authentication') return { status: 401, data: { error: 'invalid_token' } };
        throw new axios.AxiosError('Home read unavailable', 'ECONNRESET');
      }
      throw new Error('Unexpected Home read');
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      if (url.endsWith('/verify')) return failure === 'authorization'
        ? { status: 401, data: { error: 'invalid_token', authorizationRefusal: 'machine_admission_after_principal' } }
        : { status: 200, data: { ok: true } };
      const envelope = ExternalActionRequestEnvelopeSchema.parse(raw);
      expect(envelope.v).toBe(mode === 'plain' ? 1 : 2);
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'send-root', binding: {
        accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 },
        accountEncryptionMode: mode, serverIdentityId: 'srv_fx45_home', machineId: 'machine', installationId: 'installation',
        actionId: 'session.message.send', requestId: envelope.requestId, target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      if (envelope.v === 2) {
        if (credentials.encryption?.type !== 'legacy') throw new Error('Expected fixture encryption material');
        expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding: { serverIdentityId: 'srv_fx45_home', accountId: 'bob',
          authentication: { kind: 'account', tokenEpoch: 7 }, actionId: 'session.message.send', requestId: 'correction', target },
          material: { type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(credentials.encryption.secret) } }))
          .toEqual({ input });
      } else expect(envelope.input).toEqual(input);
      const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: root.binding.actionId, envelope,
        principal: { accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 7 }, authority: 'present_user' },
        currentMachineId: 'machine', currentServerId: 'home-profile', currentInstallationId: 'installation',
        executionAuthorization: root, externalActionMachineRequestPrivateKey: keys.secretKey,
        verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
          installationId: 'installation', privateKey: keys.secretKey, serverHttpBaseUrl: 'https://requester-home.test' }),
        prepareRequesterAccountContext: request => requesterAccountOwner.prepareRequesterAccountActionContext({
          authorization: request.authorization, purpose: { kind: 'external_action' }, machineId: 'machine',
          installationId: 'installation', installationPrivateKey: keys.secretKey, serverId: 'home-profile',
          serverIdentityId: 'srv_fx45_home', serverHttpBaseUrl: 'https://requester-home.test', ownCredentials: credentials,
          isCurrent: () => verifyExternalActionExecutionAuthorizationCurrent({ authorization: request.authorization,
            effectActionId: root.binding.actionId, target, installationId: 'installation',
            privateKey: keys.secretKey, serverHttpBaseUrl: 'https://requester-home.test' }), createExecutor: () => executor,
        }), executor,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      });
      if (result.kind !== 'invalid_request') throw new Error('Unavailable admission must refuse before the effect');
      failures.push(result.errorCode);
      const projected = projectExternalActionHttpError(result.errorCode, envelope.requestId);
      return { status: projected.statusCode, data: projected.payload };
    });
    expect(await dispatchOriginalAccountAction({ actionId: 'session.message.send', input, requestId: 'correction', target,
      credentials, serverIdentityId: 'srv_fx45_home', serverHttpBaseUrl: 'https://requester-home.test' }))
      .toEqual({ ok: false, errorCode: expected, error: expected,
        ...(failure === 'authorization' ? {} : { requestId: 'correction' }) });
    expect(failures).toEqual([expected]);
  });
  it.each(['projects.prepare', 'projects.script.run', 'projects.compute.exec', 'projects.inspect', 'projects.worktree.ports.reassign', 'projects.worker.status', 'localServices.launcher.start',
    'machines.terminal.open', 'machines.terminal.restart', 'execution.run.start', 'execution.run.ensure', 'execution.run.send', 'execution.run.ensure_or_start'] as const)('keeps private Project preparation reads separate from signed effects on %s', async actionId => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'finite-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
      actionId, requestId: 'finite-request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected requester read');
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials: { token: 'bob-preparation', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true });
    if (!admitted) throw new Error('Missing admitted requester custody');
    const input = { serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      target: root.binding.target, installationId: 'installation', privateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey };
    try {
      const carrier = await projectExternalActionRequesterHttpAuthorization({ ...input, authorization: admitted.authorization });
      if (!carrier?.requesterHttpProjection) throw new Error('Missing requester HTTP port');
      if (actionId === 'machines.terminal.open' || actionId === 'machines.terminal.restart') {
        const workspace = { id: 'bob-checkout', serverId: input.serverId, machineId: 'machine', rootPath: '/bob/repo',
          projectKey: 'bob-project', createdAtMs: 1 };
        const rows = [createPlainProjectAccountRefRow(workspace)];
        // A terminal effect proof does not grant private Account-row reads.
        vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
          if (String(url).includes('/v1/account/project-rows/')) {
            if (options?.headers?.Authorization !== 'Bearer bob-preparation') return { status: 403, data: { error: 'forbidden' } };
            return projectAccountRowsReadHttpResponse(rows, String(url), body);
          }
          return { status: 200, data: { ok: true } };
        });
        const accepted = { authorization: carrier, effectActionId: actionId, serverId: input.serverId,
          serverHttpBaseUrl: input.serverHttpBaseUrl, address: { serverId: input.serverId,
            workspaceId: workspace.id, machineId: workspace.machineId, rootPath: workspace.rootPath } };
        await expect(resolveProjectSetupAcceptedWorkspace(accepted)).resolves.toEqual({ workspace,
          project: { serverId: workspace.serverId, projectId: workspace.projectKey } });
        await expect(resolveProjectSetupAcceptedWorkspace({ ...accepted, address: { ...accepted.address, workspaceId: 'alice-checkout' } }))
          .rejects.toMatchObject({ code: 'project_workspace_unavailable' });
        await expect(resolveProjectSetupAcceptedWorkspace({ ...accepted, address: { ...accepted.address, machineId: 'foreign-machine' } }))
          .rejects.toMatchObject({ code: 'project_workspace_changed' });
      }
      const headers = (method: string, path: string) => carrier.requesterHttpProjection!.createRequestHeaders({ effectActionId: actionId, method, path });
      const machineRead = await headers('GET', '/v1/machines/source-machine');
      if (actionId === 'projects.prepare' || actionId === 'projects.inspect' || actionId === 'projects.worktree.ports.reassign'
        || actionId === 'machines.terminal.open' || actionId === 'machines.terminal.restart') {
        expect(machineRead).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
      } else expect(machineRead).toEqual({ Authorization: 'Bearer bob-preparation' });
      for (const path of ['/v1/account/project-rows/read', '/v1/account/project-rows/list']) {
        const rowHeaders = await headers('POST', path);
        // Every Project definition root pins to the requester's own accepted checkout, port reassignment included.
        expect(rowHeaders).toEqual({ Authorization: 'Bearer bob-preparation' });
        expect(await carrier.requesterHttpProjection.createRequestHeaders({ effectActionId: 'projects.open', method: 'POST', path }))
          .toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
        expect(await headers('GET', path)).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
      }
      for (const [method, path] of [['GET', '/v1/machines/machine'], ['POST', '/v1/machines/source-machine'],
        ['GET', '/v1/account/profile'], ['POST', '/v1/account/project-rows/mutate'],
        ['POST', '/v1/account/project-trust/read'], ['POST', '/v1/projects/execution/config/read']] as const) {
        const signed = await headers(method, path);
        if (actionId.startsWith('execution.run.') && (method === 'GET' && path === '/v1/machines/machine'
          || method === 'POST' && (path === '/v1/account/project-trust/read' || path === '/v1/projects/execution/config/read'))) {
          expect(signed).toEqual({ Authorization: 'Bearer bob-preparation' });
          continue;
        }
        expect(signed).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
        expect(signed).not.toHaveProperty('Authorization');
      }
      const wire = await projectExternalActionRequesterHttpAuthorization({ ...input, authorization: root });
      expect(await wire?.requesterHttpProjection?.createRequestHeaders({ effectActionId: actionId, method: 'GET', path: '/v1/machines/source-machine' }))
        .toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
      expect(await wire?.requesterHttpProjection?.createRequestHeaders({ effectActionId: actionId, method: 'POST', path: '/v1/account/project-rows/list' }))
        .toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
      const rpc = createExternalActionMachineRpcExecution({ context: { externalActionExecutionAuthorization: carrier, externalActionTarget: root.binding.target },
        installationId: input.installationId, privateKey: input.privateKey, effectActionId: actionId,
        method: 'machine:projects.worker.status', requestId: 'rpc-read', params: {} });
      expect(rpc).not.toBeNull();
      expect(JSON.stringify(rpc)).not.toContain('bob-preparation');
      expect(JSON.stringify(rpc)).not.toContain('requesterHttpProjection');
      await admitted.dispose();
      expect(await headers('GET', '/v1/machines/source-machine')).toBeNull();
      expect(await headers('POST', '/v1/account/project-rows/list')).toBeNull();
    } finally { await admitted.dispose(); }
  });
  it('publishes retained finite requester Settings over envelopes, hints and reconnect without per-Action reads', async () => {
    let version = 1;
    let settings = { experiments: false };
    let reads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) {
        reads++;
        return { status: 200, data: { content: { t: 'plain', v: settings }, version } };
      }
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected private requester read');
    });
    const context = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain', admittedMachineRole: 'use' } },
      credentials: { token: 'bob-settings', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true,
    });
    if (!context) throw new Error('Missing requester custody');
    // Native-source acquisition consumes the signed Machine grant (SEC-BATCH-1101 S1).
    expect(context.savedSecretOperationContext.machineAdmission)
      .toEqual({ actorAccountId: 'bob', custodianAccountId: 'alice', role: 'use' });
    const release = context.retain();
    try {
      expect(await context.refreshAccountSettings()).toBe(true);
      const initialReads = reads;
      expect(await context.refreshAccountSettings()).toBe(true);
      expect(reads).toBe(initialReads);
      await context.dispose();
      settings = { experiments: true };
      version++;
      await channel.pushSettings('bob', settings, version);
      expect(await context.refreshAccountSettings()).toBe(true);
      expect(context.savedSecretOperationContext.readSnapshot()).toMatchObject({ settingsVersion: version, settings });
      expect(reads).toBe(initialReads);
      await channel.pushSettings('other-account', {}, version + 100);
      expect(await context.refreshAccountSettings()).toBe(true);
      expect(reads).toBe(initialReads);
      version++;
      await channel.hintSettings(version);
      expect(await context.refreshAccountSettings()).toBe(true);
      expect(context.savedSecretOperationContext.readSnapshot()?.settingsVersion).toBe(version);
      expect(reads).toBe(initialReads + 1);
      const beforeInvalid = context.savedSecretOperationContext.readSnapshot();
      await channel.pushInvalidSettings('bob');
      expect(context.savedSecretOperationContext.readSnapshot()).toEqual(beforeInvalid);
      expect(await context.refreshAccountSettings()).toBe(true);
      expect(reads).toBe(initialReads + 2);
      expect(context.savedSecretOperationContext.readSnapshot()).toMatchObject({ settingsVersion: version, settings });
      await channel.pushSettings('bob', settings, ++version);
      expect(await context.refreshAccountSettings()).toBe(true);
      await channel.disconnect();
      await expect(context.refreshAccountSettings()).rejects.toMatchObject({ retryable: true });
      version++;
      await channel.reconnect();
      expect(await context.refreshAccountSettings()).toBe(true);
      expect(context.savedSecretOperationContext.readSnapshot()?.settingsVersion).toBe(version);
    } finally { await context.dispose(); await release(); }
    expect(await context.refreshAccountSettings()).toBe(false);
    expect(context.savedSecretOperationContext.readSnapshot()).toBeNull();
  });
  it.each([
    ['daemon', new URL('../startDaemon.ts', import.meta.url)],
    ['Machine Session handlers', new URL('../../api/apiMachine.ts', import.meta.url)],
  ])('admits installed E2EE custody through the %s runtime HTTP origin in a non-default home', async (_name, sourcePath) => {
    // Generated fixtures only: no installed user identity, Account or endpoint is read.
    const home = mkdtempSync(join(tmpdir(), 'happier-fx18-runtime-origin-'));
    const previous = { happyHomeDir: configuration.happyHomeDir,
      installationIdentityFile: configuration.installationIdentityFile,
      serverUrl: configuration.serverUrl, apiServerUrl: configuration.apiServerUrl };
    const secret = nacl.randomBytes(32);
    const credentials: StoredCredentials = { token: fixtureAccountToken('bob'), encryption: { type: 'legacy', secret } };
    const settings = { experiments: true };
    const settingsContent = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
      material: { type: 'legacy', secret }, payload: settings, randomBytes: nacl.randomBytes }) };
    const currentness = { mode: 'e2ee', version: 1, signingKeyFingerprint: 'test-signing',
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(
        deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey), updatedAt: 1 };
    const features = FeaturesResponseSchema.parse({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'srv_fx18_test_home' } } });
    const requestedPaths: string[] = [];
    const http = createServer((request, response) => {
      requestedPaths.push(request.url ?? '');
      response.setHeader('Content-Type', 'application/json');
      const data = request.url === '/v1/features' ? features
        : request.url === '/v1/account/profile?projection=self' ? { id: 'bob' }
        : request.url === '/v1/account/encryption/currentness' ? currentness
        : request.url === '/v2/account/settings' ? { content: settingsContent, version: 1 }
        : request.url?.endsWith('/verify') ? { ok: true } : null;
      response.statusCode = data ? 200 : 404;
      response.end(JSON.stringify(data));
    });
    let release: (() => void) | undefined;
    let prepared: Awaited<ReturnType<typeof requesterAccountOwner.prepareInstalledRequesterAccountActionContext>> = null;
    const phaseLog = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      // Close an ephemeral listener to obtain a genuinely unreachable canonical address.
      await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
      const canonicalAddress = http.address();
      if (!canonicalAddress || typeof canonicalAddress === 'string') throw new Error('Missing test listener');
      const canonical = `http://127.0.0.1:${canonicalAddress.port}`;
      await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
      const runtimeAddress = http.address();
      if (!runtimeAddress || typeof runtimeAddress === 'string') throw new Error('Missing test listener');
      const runtime = `http://127.0.0.1:${runtimeAddress.port}`;
      Object.assign(configuration, { happyHomeDir: home, installationIdentityFile: join(home, 'installation-identity.json'),
        serverUrl: canonical, apiServerUrl: canonical });
      const installation = await installationStore.readOrCreateInstallationIdentity();
      release = publishServerHttpRuntimeOrigin(runtime, 'iroh');
      const material = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
      const authentication = { kind: 'account', tokenEpoch: 0 } as const;
      const binding = { accountId: 'bob', authentication, actionId: 'browser.diagnostics.snapshot',
        requestId: 'fx18-test-request', serverIdentityId: 'srv_fx18_test_home', target: { kind: 'machine' as const, machineId: 'machine' } };
      const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, material, randomBytes: nacl.randomBytes,
        input: { browserSessionId: 'test-browser', viewId: 'test-view' } });
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
        ...binding, machineId: 'machine', custodianAccountId: 'bob', installationId: installation.installationId,
        accountEncryptionMode: 'e2ee', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
      const purpose = { kind: 'external_action' } as const;
      const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
        credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials), ...await readOwnInstallationRecipient(installation),
        randomBytes: nacl.randomBytes });
      // Exercise the exact production initializer without starting a daemon or its background services.
      // This remains sensitive to either call site being wired to the canonical identity address.
      const source = readFileSync(sourcePath, 'utf8');
      const initializer = source.match(/const resolveCurrentMachineExecutionOriginContext\s*=\s*(createCurrentMachineExecutionOriginContextResolver\(\{[\s\S]*?\}\));/u)?.[1];
      if (!initializer) throw new Error('Missing production origin composition');
      const homeTransportCancellation = new AbortController();
      const serverFeaturesSnapshotStore = createServerUrlServerFeaturesSnapshotStore({
        serverUrl: resolveServerHttpBaseUrl(), token: credentials.token,
      });
      await serverFeaturesSnapshotStore.refresh();
      const resolveBoundHomeServerIdentityId = createDaemonBoundHomeIdentityReader(homeTransportCancellation.signal, () => {
        const snapshot = serverFeaturesSnapshotStore.getSnapshot();
        return snapshot?.status === 'ready'
          ? snapshot.features.capabilities.serverIdentity.serverIdentityId ?? null
          : null;
      });
      const resolveOrigin = new Function('createCurrentMachineExecutionOriginContextResolver',
        'readManagedPolicyServerHttpBaseUrl', 'readMachineRuntimeServerHttpBaseUrl', 'machineId', 'resolveBoundHomeServerIdentityId',
        `return ${initializer};`).call({
          machine: { id: 'machine' }, lifecycleDependencies: { resolveCurrentServerIdentityId: resolveBoundHomeServerIdentityId },
        }, createCurrentMachineExecutionOriginContextResolver, resolveServerHttpBaseUrl, resolveServerHttpBaseUrl, 'machine',
        resolveBoundHomeServerIdentityId) as ReturnType<typeof createCurrentMachineExecutionOriginContextResolver>;
      const executor = createActionExecutor(createUnavailableActionTransportDeps());
      prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed, purpose,
        machineId: 'machine', serverId: 'fx18-test-profile', serverHttpBaseUrl: resolveServerHttpBaseUrl(),
        ownCredentials: credentials, resolveCurrentMachineExecutionOriginContext: resolveOrigin, createExecutor: () => executor });
      const phases = phaseLog.mock.calls.map(([, value]) => (value as { phase?: string }).phase);
      expect(phases).not.toContain('requester_origin_unavailable');
      expect(Boolean(prepared)).toBe(true);
      const custody = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
      expect(custody?.accountSettingsContext!.source).toBe('network');
      expect(custody?.accountSettingsContext!.settings.experiments).toBe(true);
      expect(prepared?.authorization.requesterAccountProjection?.accountEncryptionMode).toBe('e2ee');
      expect(await custody?.isCurrent()).toBe(true);
      const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: binding.actionId, envelope,
        principal: { accountId: 'bob', authentication, authority: 'present_user' },
        currentMachineId: 'machine', currentServerId: 'fx18-test-profile', currentInstallationId: installation.installationId,
        executionAuthorization: sealed, externalActionMachineRequestPrivateKey: installation.privateKey,
        verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
          installationId: installation.installationId, privateKey: installation.privateKey, serverHttpBaseUrl: resolveServerHttpBaseUrl() }),
        prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
          authorization: request.authorization, purpose, machineId: 'machine', serverId: 'fx18-test-profile',
          serverHttpBaseUrl: resolveServerHttpBaseUrl(), ownCredentials: credentials, resolveCurrentMachineExecutionOriginContext: resolveOrigin,
          createExecutor: () => executor }),
        resolveTarget: async () => binding.target, executor });
      expect(result.kind).toBe('response');
      if (result.kind !== 'response') throw new Error('Test diagnostics request failed before dispatch');
      // No Browser host is installed in this fixture: preserve the real, protected typed refusal.
      expect(openExternalActionResponseV2({ envelope: result.response, request: envelope, binding, material }))
        .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
      expect(requestedPaths).toContain('/v1/features');
      expect(requestedPaths).toContain('/v2/account/settings');
      expect(requestedPaths.some(path => path.endsWith('/verify'))).toBe(true);
      expect(await prepared?.authorization.requesterHttpProjection?.createRequestHeaders({
        effectActionId: root.binding.actionId, method: 'POST', path: '/v1/account/project-rows/list',
      })).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
    } finally {
      await prepared?.dispose();
      release?.();
      Object.assign(configuration, previous);
      http.closeAllConnections();
      await new Promise<void>(resolve => http.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('identifies a missing installation without obscuring it as an origin refusal', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-fx18-missing-installation-'));
    const previous = configuration.installationIdentityFile;
    Object.assign(configuration, { installationIdentityFile: join(home, 'installation-identity.json') });
    const phaseLog = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      expect(await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
        authorization, purpose: { kind: 'external_action' }, machineId: 'machine', serverId: 'home-profile',
        serverHttpBaseUrl: '', resolveCurrentMachineExecutionOriginContext: async () => null,
        createExecutor: () => { throw new Error('Missing installation cannot execute'); },
      })).toBeNull();
      expect(phaseLog).toHaveBeenCalledWith('[external-action-phase]', expect.objectContaining({
        machineId: 'machine', phase: 'requester_installation_missing',
      }));
    } finally {
      Object.assign(configuration, { installationIdentityFile: previous });
      rmSync(home, { recursive: true, force: true });
    }
  });
  it.each([
    'projects.service.relocate',
    'execution.run.start',
    'scm.diffSummary.generate',
    'scm.diffSummary.draftPullRequest',
    'scm.diffSummary.refine',
    'scm.diffSummary.addOutputs',
    'scm.diffSummary.discuss',
  ] as const)('uses local %s custody for private native preparation reads without spending its fresh SOURCE proof', async rootActionId => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'local-move-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'source', installationId: 'source-installation',
      actionId: rootActionId, requestId: 'move', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'source' },
    } });
    // Home HTTP and installed authority observations are the boundaries; custody stays real.
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected requester read');
    });
    let sourceCurrent = true;
    let custodyCurrent = true;
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials: { token: 'bob-local-private', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => sourceCurrent,
      isCustodyCurrent: async () => custodyCurrent });
    if (!admitted) throw new Error('Missing local Move custody');
    try {
      const carrier = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization,
        serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
        target: root.binding.target, installationId: 'source-installation', privateKey: installationKeyPairFixture().secretKey });
      const http = carrier?.requesterHttpProjection;
      if (!http) throw new Error('Missing local Move HTTP port');
      const read = () => http.createRequestHeaders({ effectActionId: root.binding.actionId,
        method: 'POST', path: '/v1/account/project-rows/list' });
      sourceCurrent = false;
      // Admission spent the root proof; this finite operation keeps local custody.
      expect(await admitted.isCurrent()).toBe(true);
      expect(await admitted.isCustodyCurrent?.()).toBe(true);
      const readHeaders = await read();
      expect(Object.keys(readHeaders ?? {})).toEqual(['Authorization']);
      expect(readHeaders?.Authorization === 'Bearer bob-local-private').toBe(true);
      custodyCurrent = false;
      expect(await read()).toBeNull();
    } finally { await admitted.dispose(); }
  });

  it('separates installed Move recipient custody from its fresh retained SOURCE proof', async () => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(30));
    const installed = { version: 1 as const, installationId: 'recipient-installation', createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    const installation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installed);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'move-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'source', installationId: 'source-installation',
      actionId: 'projects.service.relocate', requestId: 'move', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'source' },
    } });
    const purpose = { kind: 'machine_rpc', method: 'projects.worker.status', params: {},
      recipient: { machineId: 'recipient', installationId: installed.installationId } } as const;
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: 'bob-private' }, ...installationRecipientFixture(keys),
      randomBytes: nacl.randomBytes });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected requester read');
    });
    let sourceCurrent = true;
    const ingress = new AbortController();
    const prepare = () => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed, purpose,
      machineId: 'recipient', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      signal: ingress.signal,
      verifyServiceMoveChildCurrent: async () => sourceCurrent,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'recipient', serverIdentityId: 'stable-home' }),
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
    const prepared = await prepare();
    expect(prepared).not.toBeNull();
    try {
      const custody = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
      expect(await custody?.isCustodyCurrent?.()).toBe(true);
      expect(installation.mock.calls.length,
        'installation reads follow admitted requests, never retained custody uses').toBe(1);
      expect(await prepared?.authorization.requesterHttpProjection?.createRequestHeaders({ effectActionId: 'localServices.launcher.start',
        method: 'POST', path: '/v1/account/project-rows/list' })).toEqual({ Authorization: 'Bearer bob-private' });
      sourceCurrent = false;
      expect(await custody?.isCurrent()).toBe(false);
      expect(await custody?.isCustodyCurrent?.()).toBe(true);
      expect(await prepared?.authorization.requesterHttpProjection?.createRequestHeaders({ effectActionId: 'localServices.launcher.start',
        method: 'POST', path: '/v1/account/project-rows/list' })).toBeNull();
      sourceCurrent = true;
      installation.mockReturnValue({ ...installed, installationId: 'replaced' });
      expect(await custody?.isCustodyCurrent?.()).toBe(true);
      expect(await custody?.isCurrent()).toBe(true);
      expect(await prepared?.authorization.requesterHttpProjection?.createRequestHeaders({ effectActionId: 'localServices.launcher.start',
        method: 'POST', path: '/v1/account/project-rows/list' })).toEqual({ Authorization: 'Bearer bob-private' });
      expect(installation.mock.calls.length).toBe(1);
      // The next request admits the current installation and refuses this old recipient binding.
      expect(await prepare()).toBeNull();
      expect(installation.mock.calls.length).toBe(2);
      ingress.abort();
      expect(await custody?.isCustodyCurrent?.()).toBe(false);
      expect(installation.mock.calls.length).toBe(2);
    } finally { await prepared?.dispose(); }
  });

  it.each([
    { place: 'somebody else’s computer with Use', custodian: 'ann', role: 'use' as const, refused: true },
    // Manage lets a source run here, with the person's own sign-in and never the owner's.
    { place: 'somebody else’s computer with Manage', custodian: 'ann', role: 'manage' as const, refused: false },
    { place: 'their own computer', custodian: 'bob', role: 'manage' as const, refused: false },
  ])('reads a vault secret for a service moved from the own computer to $place as that computer admits the person', async ({ custodian, role, refused }) => {
    const [{ createSecretSourceHostFixture }, { createUnavailablePluginServices }, { definePlugin }, { resolveProjectRequesterSecretEnvironment }] = await Promise.all([
      import('@/plugins/testkit/secretSources'), import('@/plugins/runtime/invocation/services/unavailable'),
      import('@happier-dev/plugin-sdk'), import('@/workspaces/projectSetup/projectSetupRequesterInputs')]);
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(33));
    const installed = { version: 1 as const, installationId: 'recipient-installation', createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installed);
    let vaultReads = 0;
    const services = createUnavailablePluginServices();
    // The native vault and the plugin's stored sign-in are the boundaries.
    const vault = await createSecretSourceHostFixture({ services: { ...services, secrets: { ...services.secrets,
      async status() { return { state: 'configured' as const, revision: 'fixture' }; } } },
    plugin: definePlugin({ id: 'acme.vault', version: '1.0.0', displayName: 'Fixture vault', entrypoints: { daemon: './daemon.mjs' },
      secrets: [{ id: 'token', custody: 'account' }],
      secretSources: { vault: { declaration: { title: 'Fixture vault' },
        runtime: { async acquire() { vaultReads += 1; return { ok: true, value: 'vault-value' }; } } } } }) });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'own-move-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'laptop', installationId: 'laptop-installation',
      actionId: 'projects.service.relocate', requestId: 'move', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'laptop' },
    } });
    const purpose = { kind: 'machine_rpc', method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START, params: {},
      recipient: { machineId: 'recipient', installationId: installed.installationId } } as const;
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: 'bob-private' }, ...installationRecipientFixture(keys), randomBytes: nacl.randomBytes });
    const ref = 'happier:shared-secret:v1:linked';
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.endsWith('/v1/account/saved-secrets/resources/materials')) return { status: 200, data: { resources: [{
        resourceId: 'linked', encryptionMode: 'plain', recipientEnvelope: null,
        storedContent: { t: 'plain', v: { v: 2, name: 'Linked', kind: 'token',
          source: { kind: 'external', contribution: vault.contribution, account: 'work', reference: 'op://vault/item/field' } } },
        entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Linked', kind: 'token', ownerAccountId: 'bob',
          revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      }] } };
      throw new Error(`Unexpected requester read ${url}`);
    });
    const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed, purpose,
      machineId: 'recipient', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      receivingAdmission: { custodianAccountId: custodian, role },
      verifyServiceMoveChildCurrent: async () => true,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'recipient', serverIdentityId: 'stable-home' }),
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
    if (!prepared) throw new Error('Missing moved service custody');
    try {
      const read = resolveProjectRequesterSecretEnvironment({ accountAuthorization: prepared.authorization,
        plugins: { secretSources: vault.host } } as unknown as Parameters<typeof resolveProjectRequesterSecretEnvironment>[0],
      { v: 1, bindings: { TOKEN: { ref } } }).then(environment => environment?.savedSecretMaterializer?.resolve(ref), (error: unknown) => error);
      expect(await read).toMatchObject(refused ? { name: 'SavedSecretOperationAdmissionError', reason: 'reference_forbidden' }
        : { status: 'ready', value: 'vault-value' });
      expect(vaultReads).toBe(refused ? 0 : 1);
    } finally {
      await prepared.dispose();
      await vault.dispose();
    }
  });

  it.each([['account', false], ['terminal', false], ['environment-token', false], ['account', true]] as const)('keeps the %s deployment root on installed receiver HTTP without substituting backing Account authority (semantic=%s)', async (kind, semantic) => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(31));
    const installed = { version: 1 as const, installationId: 'receiver-installation', createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installed);
    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: 'deployments.deploy',
      machineId: 'receiver', installationId: installed.installationId, phase: 'activate', deploymentId: 'deployment',
      selectedDeploymentId: 'deployment', actionOperationId: 'operation', input: { serverId: 'stable-home', environmentId: 'environment',
        targetLinkId: 'link', expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'request',
        contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } });
    if (job.kind !== 'member') throw new Error('Expected member deployment fixture');
    const requestId = 'deployment-request';
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId,
      target: { kind: 'machine', machineId: 'controller' }, input: semantic ? {
        serverId: job.input.serverId, environmentId: job.input.environmentId, targetLinkId: job.input.targetLinkId,
      } : job.input });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'deployment-root', binding: {
      accountId: 'bob', custodianAccountId: 'controller-owner', accountEncryptionMode: 'plain', serverIdentityId: 'stable-home',
      machineId: 'controller', installationId: 'controller-installation', actionId: 'deployments.deploy', requestId: envelope.requestId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target,
      deploymentChildRoot: true,
      deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ accountId: 'bob', serverIdentityId: 'stable-home',
        actionId: 'deployments.deploy', requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        environmentId: job.input.environmentId, source: { id: 'source', revision: 1 } }),
      ...(kind === 'environment-token' ? { principalId: 'bob', credentialId: 'environment-token', grant: {
        ...API_TOKEN_FULL_GRANT_V1, actions: { ids: ['deployments.deploy'], families: [] },
        targets: { sessions: [], machines: [], environments: ['environment'] }, approve: false, create: null,
      } } : { authentication: { kind, tokenEpoch: 1 } }),
    } });
    const purpose = { kind: 'machine_rpc', method: RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, params: job,
      recipient: { machineId: 'receiver', installationId: installed.installationId } } as const;
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: 'bob-private' }, ...installationRecipientFixture(keys),
      randomBytes: nacl.randomBytes });
    const packet = { method: `receiver:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`, requestId: 'child-request', params: job,
      originalActionEnvelope: envelope, externalActionExecution: { v: 1 as const, authorization: sealed,
        effectActionId: root.binding.actionId, target: root.binding.target, installationId: root.binding.installationId,
        machineSignature: 'a'.repeat(4412), deploymentChildRouting: projectDeploymentChildRoutingV1(job) } };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected requester read');
    });
    let rootCurrent = true;
    const prepare = () => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed, purpose,
      deploymentChildExecution: packet, machineId: 'receiver', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      verifyServiceMoveChildCurrent: async () => rootCurrent,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'receiver', serverIdentityId: 'stable-home' }),
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
    const prepared = await prepare();
    expect(prepared).not.toBeNull();
    try {
      const review = (params: unknown) => isReviewedDeploymentChild({ authorization: prepared!.authorization,
        envelope, actionId: job.actionId, machineId: job.machineId, params });
      expect(await review(job)).toBe(true);
      expect(await review({ ...job, input: { ...job.input, environmentId: 'another-environment' } })).toBe(false);
      expect(await review({ ...job, input: { ...job.input, targetLinkId: 'another-link' } })).toBe(false);
      if (!semantic) expect(await review({ ...job, input: { ...job.input, contentArtifactId: 'another-candidate' } })).toBe(false);
      const path = '/v1/deployments/environments/environment/deployments/deployment/transitions';
      const body = { kind: 'stage', state: 'running', machineId: 'receiver', installationId: installed.installationId, actionOperationId: 'operation' };
      const read = () => prepared?.authorization.requesterHttpProjection?.createRequestHeaders({ effectActionId: 'deployments.deploy', method: 'POST', path, body });
      const headers = await read();
      expect(headers?.Authorization).toBeUndefined();
      expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
      const proof = decodeDeploymentChildExecutionV1(headers?.[EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER] ?? '',
        headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
      expect(proof?.externalActionExecution.authorization.binding).toEqual(root.binding);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: 'deployments.deploy',
        target: root.binding.target, installationId: installed.installationId, requestId: root.binding.requestId,
        method: 'POST', path, body, deploymentChildExecution: proof ?? undefined,
        signature: headers?.['x-happier-action-machine-signature'] ?? '', publicKey: keys.publicKey })).toBe(true);
      rootCurrent = false;
      expect((await read())?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
      expect(await prepare()).toBeNull();
    } finally { await prepared?.dispose(); }
  });

  it.each(['plain', 'e2ee'] as const)('admits a %s deploy steered from the own computer to a computer of somebody else, as a guest there', async encryptionMode => {
    const { createDeploymentChildRequesterHarness } = await import('@/testkit/backends/deploymentChildRequesterHarness');
    const fixture = await createDeploymentChildRequesterHarness({ encryptionMode, requesterOwnsController: true });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: fixture.settingsContent, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: fixture.currentness };
      throw new Error('Unexpected deployment admission read');
    });
    const prepared = await fixture.prepare();
    try {
      const requester = requesterAccountOwner.readRequesterAccountActionContext(prepared.authorization);
      expect(requester?.credentials.encryption).toBeNull();
      // Named as the owner here, the requester could use the native sign-ins of the computer's owner.
      expect(requester?.savedSecretOperationContext.machineAdmission).toMatchObject({ actorAccountId: 'bob', custodianAccountId: 'ann' });
      const retained = await requester?.retainForOperation?.();
      expect(requesterAccountOwner.readRequesterAccountActionContext(retained?.authorization)?.savedSecretOperationContext.machineAdmission)
        .toMatchObject({ actorAccountId: 'bob', custodianAccountId: 'ann' });
      await retained?.dispose();
    } finally { await prepared.dispose(); }
    // Once the custody is gone, the caller keeps its own refusal.
    const { createAdmittedWorkRequestHeaders } = await import('./requesterAccountActionContext');
    await expect(createAdmittedWorkRequestHeaders(prepared.authorization, {
      effectActionId: prepared.authorization.binding.actionId, method: 'GET', path: '/v1/artifacts/review',
    })).resolves.toBeNull();
  });

  it.each(['own', 'foreign', 'foreign, steered from the own computer,'] as const)('uses installed custody when opening an E2EE archive on an %s receiver', async placement => {
    const [{ callExactMachineRpc }, { socketRpcCodec }, { SOCKET_RPC_EVENTS }, { sealEncryptedDataKeyEnvelopeV1 },
      { openWorkspaceSyncTargetContent }, { createDeploymentChildRequesterHarness }, { admitDeploymentArchiveChildForHost }] = await Promise.all([
      import('@/session/transport/rpc/machineRpc'), import('@happier-dev/sync-client'),
      import('@happier-dev/protocol/socketRpc'), import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1'),
      import('@/api/rpc/workspaceSyncTargetContent'), import('@/testkit/backends/deploymentChildRequesterHarness'),
      import('@/api/deploymentChildExecutionAuthorization'),
    ]);
    const fixture = await createDeploymentChildRequesterHarness(placement === 'own' ? { requesterOwnsReceiver: true }
      : placement === 'foreign' ? { switchedRoot: true } : { requesterOwnsController: true });
    const { receiver, installed, secret, bob, receivingCredentials, machineKey, job, root, envelope } = fixture;
    const archiveOrigin = { environmentId: 'environment', deploymentId: 'deployment',
      holderMachineId: 'holder', holderInstallationId: 'holder-installation' };
    const holder = installationKeyPairFixture(new Uint8Array(32).fill(75));
    const holderInstallation = { version: 1 as const, createdAt: 1, installationId: 'holder-installation',
      publicKey: Buffer.from(holder.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(holder.secretKey).toString('base64url') };
    // The Home hands over the requester's key copy, which this computer doesn't use.
    const publishedKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: new Uint8Array(32).fill(77),
      recipientPublicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey, randomBytes: nacl.randomBytes })).toString('base64');
    let machineMode: 'e2ee' | undefined = 'e2ee';
    let machineReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string, options) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: fixture.settingsContent, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: fixture.currentness };
      if (url.endsWith('/v1/machines/holder')) {
        const headers = options?.headers;
        // The receiver's owner asks for the holder's key themself; the holder is hidden from them.
        if (headers?.Authorization === `Bearer ${receivingCredentials.token}`) {
          throw new axios.AxiosError('Machine not found', 'ERR_BAD_REQUEST', undefined, undefined, { status: 404,
            data: { error: 'Machine not found' }, statusText: 'Not Found', headers: {}, config: { headers: new axios.AxiosHeaders() } });
        }
        machineReads++;
        expect(headers?.Authorization).toBeUndefined();
        expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
        const proof = decodeDeploymentChildExecutionV1(String(headers?.[EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER] ?? ''),
          String(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] ?? ''));
        expect(proof?.externalActionExecution.authorization.binding).toEqual(root.binding);
        expect(proof?.archiveOrigin).toEqual(archiveOrigin);
        expect(verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: root.binding.actionId,
          target: root.binding.target, installationId: installed.installationId, requestId: root.binding.requestId,
          method: 'GET', path: '/v1/machines/holder', deploymentChildExecution: proof ?? undefined,
          signature: String(headers?.['x-happier-action-machine-signature'] ?? ''), publicKey: receiver.publicKey })).toBe(true);
        return { status: 200, data: { machine: { id: 'holder', kind: 'persistent', installationId: 'holder-installation',
          ...machineRowKeysFixture(holder, 'holder-installation'),
          storageMode: machineMode, dataEncryptionKey: publishedKey } } };
      }
      throw new Error(`Unexpected private archive read: ${new URL(url).pathname}`);
    });
    const prepared = await fixture.prepare();
    const boundaryErrors: unknown[] = [];
    let archiveCalls = 0;
    const request = { rootPath: '/release', path: '/release/image.tar', format: 'entry_tree', asZip: false };
    channel.server.on('connection', socket => {
      if (socket.handshake.auth.token !== receivingCredentials.token) return;
      socket.on(SOCKET_RPC_EVENTS.CALL, (payload: import('@happier-dev/protocol/socketRpc').SocketRpcRequestPayload, ack: (value: unknown) => void) => {
        void (async () => {
          expect(socket.handshake.auth.token).toBe(receivingCredentials.token);
          expect(payload.externalActionExecution?.installationId).toBe(installed.installationId);
          expect(payload.externalActionExecution?.authorization.binding).toEqual(root.binding);
          expect(payload.externalActionExecution?.deploymentChildExecution?.archiveOrigin).toEqual(archiveOrigin);
          const serialized = JSON.stringify(payload);
          expect(serialized).not.toContain(bob.token);
          expect(serialized).not.toContain(Buffer.from(secret).toString('base64'));
          // The unchanged controller signature retains its receiver-only sealed
          // box in the parent proof; the holder receives no new requester box.
          expect(payload.externalActionExecution?.authorization.requesterAccountContext).toBeUndefined();
          const routing = payload.externalActionExecution?.deploymentChildExecution;
          const content = routing && typeof payload.params === 'string' && await openWorkspaceSyncTargetContent({ ciphertext: payload.params,
            installation: holderInstallation, machineId: 'holder', method: payload.method, routing });
          if (!content) throw new Error('Expected a request sealed to the holder');
          const decoded = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
          expect(decoded.params).toEqual(request);
          archiveCalls++;
          ack({ ok: true, result: await socketRpcCodec.encodeResponse(content, { archiveDescriptor: 'verified-source' }, decoded.callId) });
        })().catch(error => { boundaryErrors.push(error); ack({ ok: false, error: 'archive boundary rejected' }); });
      });
    });
    const context = { externalActionExecutionAuthorization: prepared.authorization,
      externalActionTarget: root.binding.target, originalActionEnvelope: ExternalActionRequestEnvelopeSchema.parse(envelope) };
    try {
      const admittedReceiver = await admitDeploymentArchiveChildForHost({ context, machineId: job.machineId, installationId: installed.installationId });
      const call = (signal?: AbortSignal) => callExactMachineRpc({ credentials: receivingCredentials, machineId: 'holder',
        serverUrl: 'https://requester-home.test', method: RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD, request,
        externalAction: { context: { ...context, ...(signal ? { signal } : {}) },
          effectActionId: 'daemon.filesystem.download', installationId: installed.installationId, privateKey: receiver.secretKey,
          deploymentArchive: { origin: archiveOrigin, receiver: admittedReceiver } },
        ...(signal ? { signal } : {}) });
      expect(await call()).toEqual({ archiveDescriptor: 'verified-source' });
      expect(boundaryErrors).toEqual([]);
      expect(archiveCalls).toBe(1);
      machineMode = undefined;
      await expect(call()).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
      expect(machineReads).toBe(2);
      expect(archiveCalls).toBe(1);
      fixture.setCurrent(false);
      machineMode = 'e2ee';
      expect(await call()).toEqual({ archiveDescriptor: 'verified-source' });
      await expect(fixture.prepare()).rejects.toThrow('Missing private requester receiver custody');
      const cancelled = new AbortController();
      cancelled.abort();
      await expect(call(cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(machineReads).toBe(3);
      expect(archiveCalls).toBe(2);
    } finally { await prepared.dispose(); }
  });

  it.each(['prepared', 'compact'] as const)('permits only preparation-owned promotion review references under unchanged %s source and destination intent', async (form) => {
    const original = { serverId: 'stable-home', environmentId: 'destination', targetLinkId: 'runtime',
      expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'promote', contentArtifactId: 'source-candidate',
      contentHeaderVersion: 1, contentBodyVersion: 1, sourceEnvironmentId: 'source', sourceDeploymentId: 'selected',
      artifact: 'image',
      destinationContent: { contentArtifactId: 'old-destination', contentHeaderVersion: 1, contentBodyVersion: 1 } };
    const requestId = 'promotion-root';
    const rootInput = form === 'prepared' ? original : { serverId: original.serverId, environmentId: original.environmentId,
      sourceEnvironmentId: original.sourceEnvironmentId, sourceDeploymentId: original.sourceDeploymentId,
      artifact: original.artifact, requestKey: original.requestKey };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId,
      target: { kind: 'machine', machineId: 'controller' }, input: rootInput });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'promotion-root', binding: {
      accountId: 'bob', custodianAccountId: 'controller-owner', authentication: { kind: 'account', tokenEpoch: 1 },
      deploymentChildRoot: true,
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'controller', installationId: 'controller-install',
      actionId: 'deployments.promote', requestId: envelope.requestId, target: envelope.target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      environmentId: original.environmentId,
      deploymentNativeAdmission: projectExternalActionDeploymentNativeEnvelopeAdmissionV1({
        actionId: 'deployments.promote', envelope }),
    } });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected requester read');
    });
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization,
      credentials: { token: 'bob-private', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true });
    if (!admitted) throw new Error('Missing promotion requester custody');
    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'review', actionId: 'deployments.promote',
      machineId: 'receiver', installationId: 'receiver-install', input: { ...original, contentArtifactId: 'effective-receipt',
        contentHeaderVersion: 2, contentBodyVersion: 2, destinationContent: {
          contentArtifactId: 'prepared-destination', contentHeaderVersion: 1, contentBodyVersion: 1 } } });
    const review = (params: unknown) => isReviewedDeploymentChild({ authorization: admitted.authorization,
      envelope, actionId: job.actionId, machineId: job.machineId, params });
    try {
      expect(await review(job)).toBe(true);
      for (const patch of [{ environmentId: 'another-destination' }, { sourceDeploymentId: 'another-source' },
        { artifact: 'rebuild' }, { requestKey: 'another-request' }]) {
        expect(await review({ ...job, input: { ...job.input, ...patch } })).toBe(false);
      }
    } finally { await admitted.dispose(); }
  });

  it('admits finite SOURCE preparation once and keeps local custody while refusing the next withdrawn request', async () => {
    const [{ RpcHandlerManager }, machineAdmission, { createWorkspaceSyncTargetContent }, { socketRpcCodec },
      { PROJECT_ACTION_INPUT_SCHEMAS_V1 }, { WorkspaceSyncSourceRoutingV1Schema, WorkspaceSyncSourceExecutionV1Schema }] = await Promise.all([
      import('@/api/rpc/RpcHandlerManager'), import('@/api/machine/machineRpcAuthorization'),
      import('@/api/rpc/workspaceSyncTargetContent'), import('@happier-dev/sync-client'),
      import('@happier-dev/protocol/actions/projectActionFamily'), import('@happier-dev/protocol/socketRpc'),
    ]);
    const controller = installationKeyPairFixture(new Uint8Array(32).fill(61));
    const worker = installationKeyPairFixture(new Uint8Array(32).fill(62));
    const installation = { version: 1 as const, installationId: 'controller-installation', createdAt: 1,
      publicKey: Buffer.from(controller.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(controller.secretKey).toString('base64url') };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installation);
    const admission = { actorAccountId: 'bob', custodianAccountId: 'source-owner', machineId: 'source',
      installationId: 'source-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const requestId = 'source-preparation';
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId,
      input: PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({ workspace: {
        serverId: 'stable-home', workspaceId: 'source-ref', machineId: 'source', rootPath: '/source',
      }, selection: { kind: 'named', name: 'test' } }), target: { kind: 'machine', machineId: 'worker' } });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'source-root', binding: {
      accountId: 'bob', custodianAccountId: 'worker-owner', authentication: { kind: 'terminal', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'worker', installationId: 'worker-installation',
      actionId: 'projects.script.run', requestId: envelope.requestId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target,
      workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId),
        sourceWorkspaceRefId: 'source-ref', source: admission },
    } });
    const params = { sourceWorkspaceRefId: 'source-ref', targetWorkspaceRefId: 'worker-ref' };
    const purpose = { kind: 'workspace_sync_prepare', controller: { machineId: 'controller', installationId: installation.installationId },
      request: params } as const;
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: 'bob-private' }, ...installationRecipientFixture(controller),
      randomBytes: nacl.randomBytes });
    const routing = WorkspaceSyncSourceRoutingV1Schema.parse({ v: 1, phase: 'prepare', operationId: 'source-sync',
      accountServerId: 'stable-home', sourceMachineId: 'source', sourceRootPath: '/source', originalActionEnvelope: envelope,
      sourceContext: { machineAdmission: admission, callerAuthority: 'account_automation', workspaceWrites: 'allow' } });
    const method = `controller:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN}`;
    const content = createWorkspaceSyncTargetContent({ destination: { machineId: 'controller',
      installationId: installation.installationId }, recipient: installationRecipientFixture(controller), method, routing });
    const callId = '0123456789abcdef0123456789abcdef';
    const encoded = await socketRpcCodec.encodeParams(content, params, { method, callId });
    const packet = WorkspaceSyncSourceExecutionV1Schema.parse({ method, requestId: 'source-packet', params: encoded,
      externalActionExecution: createExternalActionMachineRpcExecution({ context: {
        externalActionExecutionAuthorization: sealed, externalActionTarget: root.binding.target },
        effectActionId: root.binding.actionId, installationId: root.binding.installationId,
        method, requestId: 'source-packet', params: encoded, privateKey: worker.secretKey, workspaceSyncSourceRouting: routing }) });
    let current = true;
    let afterSettings: (() => void) | undefined;
    let revokeAtOperation = false;
    let revokeAtSettingsRefresh = false;
    let proofs = 0;
    let effects = 0;
    let executors = 0;
    const preparationProofs: number[] = [];
    // Only Home HTTP and the installation file are substituted. The real
    // Manager verifies the exact SOURCE packet once at each request admission.
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/controller/admission/verify');
      const body = raw as { proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      expect(verifyMachineInstallationProof({ publicKey: controller.publicKey, proof: body.proof,
        payload: { version: 1, machineId: 'controller', installationId: installation.installationId,
          accountId: 'controller-owner', rpcAdmission: { context: admission, method, callerInputAuthorization: sealed,
            workspaceSyncSourceRouting: routing, workspaceSyncSourceExecution: packet } } })).toBe(true);
      proofs += 1;
      // Home returns the physical controller's grant independently of SOURCE custody.
      return { status: 200, data: current ? MachineAdmissionVerifyResponseV1Schema.parse({ v: 1, ok: true,
        receivingMachineAdmission: { actorAccountId: 'bob', custodianAccountId: 'controller-owner', machineId: 'controller',
          installationId: installation.installationId, role: 'manage', encryptionMode: 'plain' } }) : { v: 1, ok: false } };
    });
    let settingsVersion = 1;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.endsWith('/v2/account/settings')) {
        const change = afterSettings;
        afterSettings = undefined;
        change?.();
        return { status: 200, data: { content: { t: 'plain', v: {} }, version: settingsVersion } };
      }
      throw new Error(`Unexpected SOURCE preparation read: ${new URL(url).pathname}`);
    });
    const rpc = new RpcHandlerManager({ scopePrefix: 'controller', localMachineId: 'controller', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => machineAdmission.authorizeMachineRpcRequest(request, { machineId: 'controller',
        resolveCustodianAccountId: async () => 'controller-owner', resolveInstallationId: () => installation.installationId,
        verifyMachineAdmission: request => machineAdmission.readMachineRpcAdmissionCurrent({ ...request,
          privateKey: controller.secretKey, daemonToken: 'controller-token', serverHttpBaseUrl: 'https://requester-home.test',
          workspaceSyncSourceReceiver: { machineId: 'controller', installationId: installation.installationId, accountId: 'controller-owner' } }),
      }), prepareRequesterAccountContext: async request => {
        const before = proofs;
        try { return await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ ...request,
          purpose: request.purpose ?? { kind: 'external_action' }, machineId: 'controller', serverId: 'home-profile',
          serverHttpBaseUrl: 'https://requester-home.test',
          resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'controller', serverIdentityId: 'stable-home' }),
          createExecutor: () => { executors += 1; return { execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }; },
        }); } finally { preparationProofs.push(proofs - before); }
      },
    });
    rpc.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN, async (_body, context) => {
      const custody = requesterAccountOwner.readRequesterAccountActionContext(context?.callerInputAuthorization);
      if (!custody) throw new Error('Missing admitted SOURCE custody');
      if (revokeAtSettingsRefresh) {
        current = false;
        const before = proofs;
        await channel.pushSettings('bob', {}, settingsVersion + 1);
        expect(await custody.refreshAccountSettings()).toBe(true);
        expect(proofs).toBe(before);
        expect(custody.savedSecretOperationContext.readSnapshot()).not.toBeNull();
      }
      if (revokeAtOperation) current = false;
      const before = proofs;
      const allowed = await custody.isCurrent();
      expect(proofs - before).toBe(0);
      if (!allowed) return { prepared: false };
      effects += 1;
      return { prepared: true };
    });
    const invoke = async () => {
      const result = await rpc.handleRequest({ method, params: encoded, requestId: 'source-packet',
        machineAdmission: admission, callerAuthority: 'account_automation', callerInputAuthorization: sealed,
        workspaceSyncSourceRouting: routing, workspaceSyncSourceExecution: packet });
      if (result && typeof result === 'object' && 'errorCode' in result) return result;
      return await socketRpcCodec.decodeResult(content, { ok: true, result }, callId);
    };
    expect(await invoke()).toEqual({ prepared: true });
    expect(preparationProofs).toEqual([0]);
    expect(proofs).toBe(1);
    expect(await invoke()).toEqual({ prepared: true });
    expect(preparationProofs).toEqual([0, 0]);
    expect(proofs).toBe(2);
    expect(effects).toBe(2);

    settingsVersion = 2;
    afterSettings = () => { current = false; };
    expect(await invoke()).toEqual({ prepared: true });
    expect(proofs).toBe(3);
    expect(await invoke()).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(effects).toBe(3);
    expect(executors).toBe(3);
    expect(channel.clients.every(client => client.disconnected)).toBe(true);
    current = true;
    revokeAtOperation = true;
    expect(await invoke()).toEqual({ prepared: true });
    expect(await invoke()).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(effects).toBe(4);
    revokeAtOperation = false;
    current = true;
    revokeAtSettingsRefresh = true;
    expect(await invoke()).toEqual({ prepared: true });
    expect(await invoke()).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
    expect(effects).toBe(5);
    expect(channel.clients.every(client => client.disconnected)).toBe(true);
  });

  it('opens finite preparation custody at its controller, keeps the worker root, and retires its private Account reads', async () => {
    const controller = installationKeyPairFixture(new Uint8Array(32).fill(30));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId: 'controller-installation', createdAt: 1, publicKey: Buffer.from(controller.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(controller.secretKey).toString('base64url') });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'finite-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'terminal', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'worker', installationId: 'worker-installation',
      actionId: 'projects.compute.exec', requestId: 'run', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'worker' },
    } });
    const purpose = { kind: 'workspace_sync_prepare', controller: { machineId: 'controller', installationId: 'controller-installation' },
      request: { sourceWorkspaceRefId: 'source', targetWorkspaceRefId: 'target' } } as const;
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: 'bob-private' }, ...installationRecipientFixture(controller),
      randomBytes: nacl.randomBytes });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected requester read');
    });
    // The controller must never try spending the worker's effect as its own HTTP signature.
    const writes = vi.spyOn(axios, 'post').mockRejectedValue(new Error('unexpected controller effect proof'));
    let current = true;
    let installedCurrent = true;
    const input: Parameters<typeof requesterAccountOwner.prepareInstalledRequesterAccountActionContext>[0] = {
      authorization: sealed, purpose, machineId: 'controller', serverId: 'home-profile',
      serverHttpBaseUrl: 'https://requester-home.test', verifyWorkspaceSyncPrepareCurrent: async () => current,
      isRetainedCustodyCurrent: async () => installedCurrent,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'controller', serverIdentityId: 'stable-home' }),
      ownCredentials: { token: 'alice-own', encryption: null },
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
    };
    const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext(input);
    expect(prepared).not.toBeNull();
    let retained: ReturnType<NonNullable<import('./requesterAccountActionContext').RequesterAccountActionContext['retainCustody']>> | undefined;
    try {
      expect(prepared?.authorization.binding).toEqual(root.binding);
      expect(prepared?.authorization.requesterHttpProjection).toBeUndefined();
      const custody = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
      expect(custody?.credentials.token).toBe('bob-private');
      retained = custody?.retainCustody?.();
      expect(retained).toBeDefined();
      expect(await custody?.isCurrent()).toBe(true);
      current = false;
      expect(await custody?.isCurrent()).toBe(false);
      await prepared?.dispose();
      expect(await retained?.isCurrent()).toBe(true);
      installedCurrent = false;
      expect(await retained?.isCurrent()).toBe(false);
      expect(writes).not.toHaveBeenCalled();
    } finally { await retained?.release(); await prepared?.dispose(); }
    current = true;
    expect(await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ ...input, authorization: root })).toBeNull();
    expect(await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ ...input, authorization: {
      ...root, binding: { ...root.binding, custodianAccountId: 'bob' },
    }, ownCredentials: { token: 'bob-own', encryption: null } })).toBeNull();
    expect(await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ ...input,
      verifyWorkspaceSyncPrepareCurrent: undefined })).toBeNull();
  });

  it.each(['plain', 'e2ee'] as const)('opens a restricted %s Project Copy only under the guest’s installed SOURCE authority', async mode => {
    const guest = 'copy-guest';
    const home = 'stable-home';
    const controller = { machineId: 'copy-source', installationId: 'copy-source-installation' };
    const receiver = { machineId: 'copy-receiver', installationId: 'copy-receiver-installation' };
    const controllerKeys = installationKeyPairFixture(new Uint8Array(32).fill(63));
    const receiverKeys = installationKeyPairFixture(new Uint8Array(32).fill(64));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId: controller.installationId, createdAt: 1, publicKey: Buffer.from(controllerKeys.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(controllerKeys.secretKey).toString('base64url') });
    const receivingInstallation = { ...receiver, ...installationRecipientAnswerFixture(receiverKeys, receiver.installationId) };
    const sourceRow = { id: 'copy-source-ref', serverId: home, machineId: controller.machineId, rootPath: '/guest/source', createdAtMs: 1 };
    const targetRow = { id: 'copy-target-ref', serverId: home, machineId: receiver.machineId, rootPath: '/guest/target', createdAtMs: 1 };
    const rows = { workspaceRefs: [sourceRow, targetRow] };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const request = {
      serverId: home, machineId: receiver.machineId,
      source: { kind: 'workspace' as const, workspaceId: sourceRow.id,
        checkout: { serverId: home, workspaceId: sourceRow.id, machineId: sourceRow.machineId, rootPath: sourceRow.rootPath } },
      materialization: { kind: 'sync' as const, targetPath: targetRow.rootPath,
        workspaceAction: { kind: 'copy_once' as const, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } },
    };
    const requestId = 'restricted-project-copy';
    const target = { kind: 'machine', machineId: receiver.machineId } as const;
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, input: request, target });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-copy', binding: {
      ...receiver, accountId: guest, custodianAccountId: 'receiver-owner', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: mode, serverIdentityId: home, actionId: 'projects.open', requestId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), restrictedTarget: true, target,
      workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId), sourceWorkspaceRefId: sourceRow.id,
        source: { ...controller, actorAccountId: guest, custodianAccountId: guest, role: 'manage', encryptionMode: mode } },
    } });
    const encryptedCredentials: StoredCredentials = { token: fixtureAccountToken(guest), encryption: { type: 'legacy', secret: new Uint8Array(32).fill(65) } };
    const sourceRecipient = { ...controller, ...installationRecipientFixture(controllerKeys, controller.installationId) };
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
      ...installationRecipientFixture(receiverKeys, receiver.installationId), randomBytes: nacl.randomBytes,
      restrictedProjectCopy: { request, rows, receivingInstallation, source: sourceRecipient },
      ...(mode === 'e2ee' ? { accountProofKeys: resolveAccountProofKeys(encryptedCredentials),
        transportMaterial: { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) } } : {}),
    });
    const receiving = openRestrictedProjectCopyReceiverV1({ ...receiver, serverIdentityId: home, authorization: sealed,
      installationXWing: installationXWingFixture(receiverKeys.secretKey) });
    if (!receiving) throw new Error('Expected the receiver to recover the forwarded source box');
    const authorization = { ...sealed, requesterAccountContext: receiving.source };
    const purpose = { kind: 'workspace_sync_prepare', controller, request } as const;
    const input: Parameters<typeof requesterAccountOwner.prepareInstalledRequesterAccountActionContext>[0] = {
      authorization, purpose, machineId: controller.machineId, receivingAdmission: { custodianAccountId: guest, role: 'manage' },
      ownCredentials: mode === 'e2ee' ? encryptedCredentials : { token: fixtureAccountToken(guest), encryption: null },
      serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      // This callback represents the RPC Manager's already Home-verified admission.
      verifyWorkspaceSyncPrepareCurrent: async () => true,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: controller.machineId, serverIdentityId: home }),
      createExecutor: () => { throw new Error('A restricted source cannot acquire an Account executor'); },
    };
    const prepare = requesterAccountOwner.prepareInstalledRequesterAccountActionContext;
    const prepared = await prepare(input);
    try {
      expect(readRequesterWorkspaceSyncRows(prepared?.authorization)).toEqual(rows);
      expect(readRestrictedProjectCopySourceRecipient(prepared?.authorization)).toEqual(receivingInstallation);
      expect(requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization)).toBeNull();
    } finally { await prepared?.dispose(); }

    if (mode === 'plain') {
      await expect(prepare({ ...input, ownCredentials: encryptedCredentials })).rejects.toMatchObject({
        code: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, cause: { errorCode: ACCOUNT_MODE_DOWNGRADE_UNVERIFIED },
      });
      await expect(prepare({ ...input, ownCredentials: { token: fixtureAccountToken('another-account'), encryption: null } }))
        .rejects.toMatchObject({ errorCode: 'target_not_local', effectAttempted: false });
      await expect(prepare({ ...input, verifyWorkspaceSyncPrepareCurrent: async () => false })).resolves.toBeNull();
      return;
    }

    // The sender requires proof. Seal the raw SOURCE form to exercise how the CLI handles proof missing or made for a different key.
    const opened = openRestrictedProjectCopySourceV1({ ...controller, serverIdentityId: home, authorization, request,
      installationXWing: installationXWingFixture(controllerKeys.secretKey) });
    if (!opened?.provenRequest.proof) throw new Error('Expected proof from the real restricted sender');
    const context = new TextEncoder().encode(createCanonicalJsonSigningInput(root));
    const sealAtSource = prepareInstallationSealer({ ...sourceRecipient, randomBytes: nacl.randomBytes });
    const sourcePlaintext = { v: 1, authorization: root, purpose, restrictedCopySource: { rows, receivingInstallation } };
    const missingProof = sealAtSource(sourcePlaintext, context);
    const exchangedInstallation = { ...receiver,
      ...installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(66)), receiver.installationId) };
    const exchangedKey = sealAtSource({ ...sourcePlaintext, restrictedCopySource: { rows, receivingInstallation: exchangedInstallation,
      accountKeyProof: opened.provenRequest.proof } }, context);
    for (const requesterAccountContext of [missingProof, exchangedKey]) {
      await expect(prepare({ ...input, authorization: { ...authorization, requesterAccountContext } })).rejects.toMatchObject({
        errorCode: ACCOUNT_KEY_PROOF_REQUIRED, effectAttempted: false,
      });
    }
  });

  it.each([
    ['plain', 'observed_account_encryption_currentness'], ['plain', 'local_abort_signal'],
    ['e2ee', 'observed_account_encryption_currentness'], ['e2ee', 'local_abort_signal'],
    ['plain', 'ingress_abort'], ['e2ee', 'ingress_abort'],
  ] as const)('distinguishes daemon shutdown from a deployment access refusal (%s/%s)', async (mode, branch) => {
    const { createDaemonShutdownCancellationDomains } = await import('@/daemon/startup/shutdownCancellationDomains');
    const shutdown = createDaemonShutdownCancellationDomains();
    const refusals = vi.spyOn(logger, 'warnLocalFile');
    const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey;
    const installation = installationKeyPairFixture(privateKey.slice(0, 32));
    const identity = { version: 1 as const, installationId: 'installation', createdAt: 1,
      publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(privateKey).toString('base64url') };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'rollback-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: mode, serverIdentityId: 'srv_current_machine_fixture', machineId: 'machine', installationId: 'installation',
      actionId: 'deployments.rollback', requestId: 'r31-rollback', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const credentials: StoredCredentials = { token: fixtureAccountToken('bob'), encryption: mode === 'plain' ? null
      : { type: 'legacy', secret: new Uint8Array(32).fill(8) } };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: mode === 'plain'
        ? { content: { t: 'plain', v: {} }, version: 1 } : { content: null, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected requester bootstrap read');
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: root.binding.serverIdentityId } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const purpose = { kind: 'external_action' } as const;
    const ingress = new AbortController();
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
      ...installationRecipientFixture(installation), randomBytes: nacl.randomBytes });
    const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed,
      purpose, machineId: 'machine', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      signal: ingress.signal, ownCredentials: credentials,
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine' }),
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
    if (!prepared) throw new Error(`Missing real rollback custody: ${JSON.stringify(refusals.mock.calls.map(([, value]) =>
      value && typeof value === 'object' && 'phase' in value ? value.phase : null).filter(Boolean))}`);
    const carrier = await projectExternalActionRequesterHttpAuthorization({ authorization: prepared.authorization,
      serverId: 'home-profile', serverIdentityId: root.binding.serverIdentityId, serverHttpBaseUrl: 'https://requester-home.test',
      target: root.binding.target, installationId: 'installation', privateKey, signal: shutdown.daemonWorkSignal,
      isCurrent: requesterAccountOwner.readRequesterAccountActionContext(prepared.authorization)?.isCustodyCurrent });
    if (!carrier?.requesterHttpProjection) throw new Error('Missing real rollback HTTP projection');
    const request = { effectActionId: 'deployments.rollback', method: 'GET', path: '/v1/deployments/environments/r31-environment' };
    const deps = createDaemonDeploymentActionDeps({ credentials, machineId: 'machine',
      serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
      runtime: { async acquire() { throw new Error('refused header request must not acquire deployment runtime'); } } });
    const http = vi.spyOn(axios, 'request');
    const refused = () => deps.deploymentAction('deployments.environments.get',
      { serverId: 'home-profile', environmentId: 'r31-environment' },
      { surface: 'ui', externalActionExecutionAuthorization: carrier });
    try {
      expect(await carrier.requesterHttpProjection.createRequestHeaders(request)).not.toBeNull();
      if (branch === 'ingress_abort') ingress.abort();
      else if (branch === 'local_abort_signal') await channel.disconnect();
      else await channel.push('bob', null);
      // The first actual branch wins when a disconnected observation and abort coexist.
      if (branch === 'local_abort_signal') shutdown.beginShutdown();
      const result = await refused();
      if (branch === 'observed_account_encryption_currentness') {
        expect(result).toMatchObject({ ok: false, errorCode: 'action_forbidden',
          error: 'action_forbidden (home_request_headers_refused:observed_account_encryption_currentness)' });
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
      }
      expect(http).not.toHaveBeenCalled();
    } finally { await prepared.dispose(); }
  });

  it.each(['guest', 'later'] as const)('accepts repeated delivery of a keyless Workflow start when Home names the %s key', async named => {
    const { createArtifactOwnerRecipientFixture } = await import('@/api/artifacts/accountArtifactStore.testkit');
    const { createWorkflowRequesterCustody, acquireWorkflowRequesterCredentials } = await import('@/daemon/workflows/requesterCustody');
    const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const homeId = 'srv_current_machine_fixture';
    const runId = '11111111-1111-4111-8111-111111111111';
    const accountSecrets = { guest: new Uint8Array(32).fill(41), later: new Uint8Array(32).fill(42) };
    const proof = async (key: keyof typeof accountSecrets) =>
      await createArtifactOwnerRecipientFixture({ homeId, accountId: 'bob', accountSecret: accountSecrets[key] });
    const guestPublicKey = encodeBase64(Buffer.from((await proof('guest')).signedXWingRecipient.binding.xWingDraft11Pk, 'base64url'));
    const homeProof = await proof(named);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(43));
    const installed = { version: 1 as const, installationId: 'installation', createdAt: 1,
      publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(installation.secretKey).toString('base64url') };
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(installed);
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(async () => installationXWingSeedFixture(installation.publicKey));
    const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45));
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint, updatedAt: 1, settingsVersion: 1, ...homeProof } };
      if (new URL(url).pathname.endsWith('/access')) return { status: 200, data: createMachineAccessReadFixture({ machineId: 'machine',
        custodianAccountId: 'alice', effectiveAccessClass: 'full' }) };
      throw new Error(`Unexpected requester GET ${url}`);
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-start', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
      serverIdentityId: homeId, machineId: 'machine', installationId: 'installation', actionId: 'workflow.run.start',
      requestId: 'start', target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
      fullRequesterStart: true, admittedMachineRole: 'use', workflowRequesterConfirmation: { runId, inputDigest: 'b'.repeat(43),
        requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: 'full' } },
    } });
    const runDataKey = new Uint8Array(32).fill(46);
    const workflowRunBirth = { namedSessions: [{ sessionId: 'named-session', dataKey: encodeBase64(new Uint8Array(32).fill(50)) }], questionKey: encodeBase64(new Uint8Array(32).fill(49)), launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 }, runDataKey: encodeBase64(runDataKey), dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      suite: 'self', purpose: 'workflow-run', contentRoot: accountSecrets.guest, dataKey: runDataKey, randomBytes: nacl.randomBytes })) };
    const purpose = { kind: 'external_action' } as const;
    const token = fixtureAccountToken('bob', 'bob-guest');
    const workflowReplaySourceKey = { runId: '22222222-2222-4222-8222-222222222222', runDataKey: encodeBase64(new Uint8Array(32).fill(51)) };
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose, workflowRunBirth, workflowReplaySourceKey,
      credentials: { token, accountXWingPublicKey: guestPublicKey },
      invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
        requesterPolicy: { actionId: 'workflow.run.start', requestId: 'start', approvalRequired: false } },
      transportMaterial: { type: 'dataKey', machineKey: new Uint8Array(32).fill(47) }, ...installationRecipientFixture(installation),
      randomBytes: nacl.randomBytes });
    const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed,
      purpose, machineId: 'machine', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      // The computer's owner is signed in here and must never stand in for the guest.
      ownCredentials: { token: fixtureAccountToken('alice', 'alice-owner'), encryption: { type: 'legacy', secret: new Uint8Array(32).fill(48) } },
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine',
      }), createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) }).catch(() => null);
    const admitted = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
    if (named === 'later') { expect(admitted).toBeNull(); return; }
    if (!prepared || !admitted) throw new Error('Missing the admitted guest start');
    const happyHomeDir = mkdtempSync(join(tmpdir(), 'guest-run-key-'));
    try {
      expect(admitted.credentials).toMatchObject({ token, encryption: null });
      expect(admitted.credentials.heldWorkflowRun?.replaySourceKey).toEqual(workflowReplaySourceKey);
      const attribution = { serverId: 'home-profile', accountId: 'bob', machineId: 'machine', installationId: 'installation' };
      const custody = createWorkflowRequesterCustody({ happyHomeDir, attribution, credentials: admitted.credentials,
        serverHttpBaseUrl: 'https://requester-home.test', machineAdmission: admitted.savedSecretOperationContext.machineAdmission });
      const acquire = async (scopeId: string) => {
        const acquired = await acquireWorkflowRequesterCredentials({ ...attribution, happyHomeDir, scopeId,
          serverHttpBaseUrl: 'https://requester-home.test' });
        await acquired?.release();
        return acquired;
      };
      await custody.retain({ scopeId: runId, machineId: 'machine' });
      await custody.retain({ scopeId: runId, machineId: 'machine' });
      await custody.retain({ scopeId: 'saved-trigger', machineId: 'machine', automationId: 'automation' });
      expect((await acquire(runId))?.credentials.heldWorkflowRun).toEqual({ runId, birth: workflowRunBirth });
      expect((await acquire('saved-trigger'))?.credentials.token).toBe(token);
      expect((await acquire('saved-trigger'))?.credentials.heldWorkflowRun).toBeUndefined();
      // Whatever prints or forwards the sign-in never carries the Run's keys.
      for (const key of [workflowRunBirth.runDataKey, workflowRunBirth.questionKey, workflowRunBirth.namedSessions[0]!.dataKey,
        workflowReplaySourceKey.runDataKey]) {
        expect(JSON.stringify(admitted.credentials)).not.toContain(key);
        expect(inspect(admitted.credentials, { depth: null })).not.toContain(key);
      }
    } finally { rmSync(happyHomeDir, { recursive: true, force: true }); await prepared.dispose(); }
  });

  it.each([
    { name: 'a comparison for its own Discussion', actionId: 'review.tryIt.compare.start',
      input: { reviewId: 'discussion-x' }, refused: null },
    { name: 'a comparison for another Discussion', actionId: 'review.tryIt.compare.start',
      input: { reviewId: 'discussion-y' }, refused: 'review_key_mismatch' },
    { name: 'a start for its own Discussion', input: { intent: 'review', intentInput: { reviewRound: { reviewId: 'discussion-x', roundOrdinal: 1 } } }, refused: null },
    { name: 'a start for another Discussion', input: { intent: 'review', intentInput: { reviewRound: { reviewId: 'discussion-y', roundOrdinal: 1 } } }, refused: 'review_key_mismatch' },
    { name: 'other Run work', input: { intent: 'delegate' }, refused: 'review_key_mismatch' },
    { name: 'a start without its key', input: { intent: 'review', intentInput: { reviewRound: { reviewId: 'discussion-x', roundOrdinal: 1 } } }, keyless: true, refused: 'requester_account_material_unavailable' },
    { name: 'a new round of the recorded Discussion', actionId: 'review.new_round', input: { sessionId: 'session', runId: 'run-x' }, refused: null },
    { name: 'a new round without its key', actionId: 'review.new_round', input: { sessionId: 'session', runId: 'run-x' }, keyless: true, refused: 'requester_account_material_unavailable' },
    { name: 'a new round whose record names the guest’s other Discussion', actionId: 'review.new_round', input: { sessionId: 'session', runId: 'run-y' }, refused: 'review_key_mismatch' },
    { name: 'a new round of somebody else’s Run', actionId: 'review.new_round', input: { sessionId: 'session', runId: 'run-other' }, refused: 'review_record_unavailable' },
    { name: 'a new round without a record', actionId: 'review.new_round', input: { sessionId: 'session', runId: 'run-gone' }, refused: 'review_record_unavailable' },
    { name: 'a follow-up to its own finding', actionId: 'execution.run.action',
      input: { sessionId: 'session', runId: 'run-x', actionId: 'review.follow_up', input: { findingIds: ['finding'], messageMarkdown: 'Why?' } }, refused: null },
    { name: 'a follow-up carrying a key for another Discussion', actionId: 'execution.run.action',
      input: { sessionId: 'session', runId: 'run-y', actionId: 'review.follow_up', input: { findingIds: ['finding'], messageMarkdown: 'Why?' } }, refused: 'review_key_mismatch' },
    { name: 'a follow-up to somebody else’s finding', actionId: 'execution.run.action',
      input: { sessionId: 'session', runId: 'run-other', actionId: 'review.follow_up', input: { findingIds: ['finding'], messageMarkdown: 'Why?' } }, refused: 'review_record_unavailable' },
    { name: 'a general follow-up without a key', actionId: 'execution.run.action',
      input: { sessionId: 'session', runId: 'run-x', actionId: 'review.follow_up', input: { findingIds: [], messageMarkdown: 'Why?' } }, keyless: true, refused: null },
  ] satisfies { name: string; actionId?: 'review.new_round' | 'execution.run.action' | 'review.tryIt.compare.start'; input: unknown; keyless?: boolean; refused: string | null }[])('lets an encrypted guest’s Discussion key serve only the Review it was sent for ($name)', async ({ actionId = 'execution.run.start' as const, input, keyless, refused }) => {
    const { createArtifactOwnerRecipientFixture } = await import('@/api/artifacts/accountArtifactStore.testkit');
    const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { sealEncryptedDataKeyEnvelopeV1 } = await import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1');
    const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
    const { readGuestReviewRunAdmission } = await import('@/daemon/externalActions/reviewRunKeyRefusal');
    const { retainExecutionRunState } = await import('@/daemon/executionRunRegistry');
    const homeId = 'srv_current_machine_fixture';
    const accountSecret = new Uint8Array(32).fill(41);
    const homeProof = await createArtifactOwnerRecipientFixture({ homeId, accountId: 'bob', accountSecret });
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(43));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId: 'installation', createdAt: 1,
      publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(installation.secretKey).toString('base64url') });
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(async () => installationXWingSeedFixture(installation.publicKey));
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45)), updatedAt: 1, settingsVersion: 1, ...homeProof } };
      if (new URL(url).pathname.endsWith('/access')) return { status: 200, data: createMachineAccessReadFixture({ machineId: 'machine',
        custodianAccountId: 'alice', effectiveAccessClass: 'full' }) };
      throw new Error(`Unexpected requester GET ${url}`);
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-review', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
      serverIdentityId: homeId, machineId: 'machine', installationId: 'installation', actionId, requestId: 'review',
      target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43), admittedMachineRole: 'use',
      ...(actionId !== 'execution.run.action' ? { fullRequesterStart: true } : {}),
    } });
    const reviewDataKey = new Uint8Array(32).fill(46);
    const reviewRunKey = { discussionId: 'discussion-x', reviewDataKey: encodeBase64(reviewDataKey), dataEncryptionKey: encodeBase64(
      sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'artifact', contentRoot: accountSecret, dataKey: reviewDataKey, randomBytes: nacl.randomBytes })) };
    const purpose = { kind: 'external_action' } as const;
    const comparison = actionId === 'review.tryIt.compare.start';
    const { createWorkflowRunBirthKeysV1 } = await import('@happier-dev/protocol/workflows/workflowRunDataKeyV1');
    const { readWorkflowStartRunIdV1 } = await import('@happier-dev/protocol/workflows/workflowInvocationIdentityV1');
    const runId = comparison ? readWorkflowStartRunIdV1(root.binding) : undefined;
    if (comparison && !runId) throw new Error('Missing the comparison Run identity');
    const workflowRunBirth = runId ? {
      ...createWorkflowRunBirthKeysV1({ contentRoot: accountSecret, dataKey: nacl.randomBytes(32), homeId, runId, randomBytes: nacl.randomBytes }),
      runId,
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
      reviewKey: reviewRunKey,
    } : undefined;
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose, workflowRunBirth,
      ...(keyless || comparison ? {} : { reviewRunKey }),
      credentials: { token: fixtureAccountToken('bob', 'bob-guest'),
        accountXWingPublicKey: encodeBase64(Buffer.from(homeProof.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url')) },
      invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
        requesterPolicy: { actionId, requestId: 'review', approvalRequired: false } },
      transportMaterial: { type: 'dataKey', machineKey: new Uint8Array(32).fill(47) }, ...installationRecipientFixture(installation),
      randomBytes: nacl.randomBytes });
    await withConfiguredDaemonTestHome({ prefix: 'guest-review-key-' }, async () => {
      for (const run of [{ runId: 'run-x', reviewId: 'discussion-x', accountId: 'bob' }, { runId: 'run-y', reviewId: 'discussion-y', accountId: 'bob' },
        { runId: 'run-other', reviewId: 'discussion-x', accountId: 'carol' }]) {
        const requester = { serverId: 'home-profile', accountId: run.accountId, machineId: 'machine', installationId: 'installation' };
        await retainExecutionRunState({ runId: run.runId, callId: 'call', sidechainId: 'side', sessionId: 'session', depth: 0, intent: 'review',
          backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Review', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
          intentInput: { reviewRound: { reviewId: run.reviewId, roundOrdinal: 1 } }, requesterWorkAttributionV1: requester }, undefined, requester);
      }
      const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed,
        purpose, machineId: 'machine', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
        ownCredentials: { token: fixtureAccountToken('alice', 'alice-owner'), encryption: { type: 'legacy', secret: new Uint8Array(32).fill(48) } },
        resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
          serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine',
        }), createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
      if (!prepared) throw new Error('Missing the admitted guest Review');
      try {
        const admitted = requesterAccountOwner.readRequesterAccountActionContext(prepared.authorization);
        expect(admitted?.reviewRunKey).toEqual(keyless || comparison ? undefined : reviewRunKey);
        if (comparison) expect(admitted?.credentials.heldWorkflowRun?.runId).toBe(runId);
        // Whatever prints or forwards the sign-in never carries the Discussion's key.
        expect(inspect(admitted?.credentials, { depth: null })).not.toContain(reviewRunKey.reviewDataKey);
        const { refusal } = await readGuestReviewRunAdmission(actionId, input, prepared.authorization);
        if (refused === null) expect(refusal).toBeUndefined();
        else expect(refusal).toMatchObject({ ok: false, errorCode: refused, effectAttempted: false });
      } finally { await prepared.dispose(); }
    });
  });

  it.each([
    ['their App', 'older ones', 3], ['a terminal', 'older ones', 2], ['an Agent', 'older ones', 2], ['a Workflow', 'older ones', 2],
    ['their App', 'none', 3], ['a terminal', 'none', 3], ['an Agent', 'none', 3], ['a Workflow', 'none', 3],
  ] as const)(
    "takes an encrypted guest's Off and Ask choices from a request by %s while it knows %s: version %i counts", async (sender, known, counts) => {
      const { readRequesterActionChoices, rememberRequesterActionChoices } = await import('@/settings/accountSettings/withheldRequesterAccountSettings');
      const guest = `guest-of-${sender}-knowing-${known}`.replace(/ /g, '-');
      if (known !== 'none') rememberRequesterActionChoices(guest, { settings: { v: 1, actions: {} }, settingsVersion: 2 });
      const installation = installationKeyPairFixture(new Uint8Array(32).fill(43));
      vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId: 'installation', createdAt: 1,
        publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(installation.secretKey).toString('base64url') });
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: guest } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(32).fill(45)), updatedAt: 1, settingsVersion: 1 } };
        throw new Error(`Unexpected requester GET ${url}`);
      });
      vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_current_machine_fixture' } },
      })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-read', binding: {
        accountId: guest, custodianAccountId: 'alice', accountEncryptionMode: 'e2ee', admittedMachineRole: 'use',
        authentication: sender === 'a terminal' ? { kind: 'terminal', tokenEpoch: 1 } : { kind: 'account', tokenEpoch: 1 },
        serverIdentityId: 'srv_current_machine_fixture', machineId: 'machine', installationId: 'installation', actionId: 'agents.models.list',
        requestId: 'read', target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
        ...(sender === 'an Agent' ? { sessionActionOrigin: { v: 1, sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'read',
          caller: { kind: 'session', sessionId: 'elsewhere', starterDepth: 0, turnDepth: 0 } },
          sessionActionSource: { machineId: 'guest-machine', installationId: 'guest-installation' } } : {}),
        ...(sender === 'a Workflow' ? { workflowActionOrigin: { runId: 'guest-run', requestId: 'read' } } : {}),
      } });
      const purpose = { kind: 'external_action' } as const;
      const choices = { settings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.message.send': { enabled: false } } }), settingsVersion: 3 };
      const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
        credentials: { token: fixtureAccountToken(guest, 'guest-sign-in') },
        invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
          requesterPolicy: { actionId: 'agents.models.list', requestId: 'read', approvalRequired: false, actionChoices: choices } },
        transportMaterial: { type: 'dataKey', machineKey: new Uint8Array(32).fill(47) }, ...installationRecipientFixture(installation),
        randomBytes: nacl.randomBytes });
      const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed,
        purpose, machineId: 'machine', serverId: 'home-profile', requesterSessionCustodyServerId: 'home-profile',
        serverHttpBaseUrl: 'https://requester-home.test', ownCredentials: { token: fixtureAccountToken('alice', 'alice-owner'), encryption: null },
        resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
          serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine',
        }), createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
      // The request itself is admitted either way; only its sender decides whether the choices are kept.
      if (!prepared) throw new Error('The request was not admitted');
      await prepared.dispose();
      expect(readRequesterActionChoices(guest)?.settingsVersion).toBe(counts);
    });

  it('admits a foreign-requester finite wake once and keeps it on local custody and cancel afterwards', async () => {
    const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(37)).secretKey;
    const installation = installationKeyPairFixture(privateKey.slice(0, 32));
    const wakeTarget = { homeId: 'srv_current_machine_fixture', managedId: 'managed', enrolledMachineId: 'private-guest',
      expectedIntentRevision: 1, controller: { machineId: 'machine', installationId: 'installation' },
      origin: { kind: 'finite-command' as const, actionRequestId: 'private-finite' }, reason: 'admitted-work' as const };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'private-finite-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      serverIdentityId: 'srv_current_machine_fixture', machineId: 'private-guest', installationId: 'guest-installation',
      actionId: 'projects.prepare', requestId: 'private-finite', target: { kind: 'machine', machineId: 'private-guest' },
      requestEnvelopeDigest: 'a'.repeat(43),
    }, managedFiniteWake: { target: wakeTarget, ...installationKeysAnswerFixture(installation) } });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error(`Unexpected requester GET ${url}`);
    });
    // Genuine Home transport boundary: count every root verification.
    const posts = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const verifies = () => posts.mock.calls.filter(([url]) => String(url).endsWith('/verify')).length;
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId: 'installation', createdAt: 1, publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(privateKey).toString('base64url') });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_current_machine_fixture' } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const purpose = { kind: 'managed_finite_wake' as const, target: wakeTarget };
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: fixtureAccountToken('bob', 'bob-ordinary') }, ...installationRecipientFixture(installation),
      randomBytes: nacl.randomBytes });
    const cancel = new AbortController();
    const prepare = (wake = purpose) => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed,
      purpose: wake, machineId: 'machine', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine',
      }), createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
      signal: cancel.signal });
    const prepared = await prepare();
    const admitted = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
    if (!prepared || !admitted) throw new Error('Missing admitted finite-wake custody');
    try {
      expect(verifies()).toBe(1);
      // Home is now unavailable for the same root; the admitted wake still runs locally.
      posts.mockClear();
      posts.mockResolvedValue({ status: 403, data: { ok: false } });
      expect(await admitted.isCurrent()).toBe(true);
      expect(verifies()).toBe(0);
      // A changed wake target is a fresh admission and refuses.
      expect(await prepare({ ...purpose, target: { ...wakeTarget, expectedIntentRevision: 2 } })).toBeNull();
      cancel.abort();
      expect(await admitted.isCurrent()).toBe(false);
    } finally { await prepared.dispose(); }
  });

  it('uses observed custody for signed HTTP and spends one Home verification per admitted operation', async () => {
    const envelope = { v: 1 as const, requestId: authorization.binding.requestId,
      target: authorization.binding.target, input: {} };
    // Bob's own computer: its installed sign-in and the root name the same person.
    const root = { ...authorization, binding: { ...authorization.binding, custodianAccountId: 'bob', accountEncryptionMode: 'plain' as const,
      serverIdentityId: 'srv_current_machine_fixture', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } };
    const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey;
    const actionsSettingsV1 = { v: 1, actions: { 'machines.setup.plan': { enabled: false } } };
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error(`Unexpected requester GET ${url}`);
    });
    const posts = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const installation = installationKeyPairFixture(privateKey.slice(0, 32));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
      installationId: 'installation', createdAt: 1, publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(privateKey).toString('base64url') });
    const purpose = { kind: 'external_action' } as const;
    let homeIdentity = 'srv_current_machine_fixture';
    const homeReads = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeIdentity } },
    })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: fixtureAccountToken('bob', 'bob-ordinary') }, ...installationRecipientFixture(installation),
      randomBytes: nacl.randomBytes });
    // Use the installed owner; only HTTP and installation/origin OS boundaries
    // are substituted, including the real split of root and local custody.
    const prepared = await requesterAccountOwner.prepareInstalledRequesterAccountActionContext({ authorization: sealed,
      purpose, machineId: 'machine', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
      ownCredentials: { token: fixtureAccountToken('bob', 'bob-ordinary'), encryption: null }, resolveAuthenticatedOwnAccountId: async () => 'bob',
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine',
      }),
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
    const admitted = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
    if (!admitted) throw new Error('Missing real private custody');
    try {
      expect(prepared?.actionsSettings).toEqual(admitted.accountSettingsContext!.settings.actionsSettingsV1);
      expect(prepared?.actionsSettings).toMatchObject(actionsSettingsV1);
      expect(reads.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/profile'))).toHaveLength(0);
      // One admission decision opens this operation's custody. Constructing
      // its HTTP ports must reuse that decision; native effects reverify below.
      expect(posts.mock.calls.filter(([url]) => String(url).endsWith('/verify'))).toHaveLength(1);
      posts.mockClear();
      const carrier = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization,
        serverId: 'home-profile', serverIdentityId: root.binding.serverIdentityId, serverHttpBaseUrl: 'https://requester-home.test',
        target: root.binding.target, installationId: 'installation', privateKey, isCurrent: admitted.isCustodyCurrent });
      if (!carrier?.requesterHttpProjection) throw new Error('Missing real HTTP projection');
      expect(posts).not.toHaveBeenCalled();
      const substituted = Object.defineProperty({ ...admitted.authorization, token: 'different-operation-root' },
        'requesterAccountProjection', { value: admitted.authorization.requesterAccountProjection });
      expect(await projectExternalActionRequesterHttpAuthorization({ authorization: substituted,
        serverId: 'home-profile', serverIdentityId: root.binding.serverIdentityId, serverHttpBaseUrl: 'https://requester-home.test',
        target: root.binding.target, installationId: 'installation', privateKey, isCurrent: admitted.isCustodyCurrent })).toBeNull();
      expect(posts).not.toHaveBeenCalled();
      reads.mockClear(); posts.mockClear(); homeReads.mockClear();
      expect(await admitted.isCurrent()).toBe(true);
      expect(homeReads.mock.calls).toHaveLength(0);
      expect({ encryption: reads.mock.calls.filter(([url]) => String(url).endsWith('/currentness')).length,
        verify: posts.mock.calls.filter(([url]) => String(url).endsWith('/verify')).length }).toEqual({ encryption: 0, verify: 0 });
      posts.mockClear(); homeReads.mockClear();
      posts.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
        return { status: 200, data: { ok: true } };
      });
      const headerStarted = performance.now();
      const headers = await carrier.requesterHttpProjection.createRequestHeaders({ effectActionId: root.binding.actionId,
        method: 'POST', path: '/v1/account/project-rows/list' });
      const headerMeasurement = { elapsedMs: Math.round(performance.now() - headerStarted),
        verify: posts.mock.calls.filter(([url]) => String(url).endsWith('/verify')).length };
      expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
      // Home validates the signed effect at its destination; local signing
      // consumes this operation's admitted custody and pushed invalidation.
      expect(headerMeasurement.verify).toBe(0);
      expect(homeReads.mock.calls).toHaveLength(0);
      const handlers = new Map<string, RpcHandler>();
      const executor = createActionExecutor(createUnavailableActionTransportDeps());
      registerExternalActionRpcHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
        receivingCustody: testAccountActionCustody,
        machineId: 'machine', currentServerId: 'home-profile', currentServerHttpBaseUrl: 'https://requester-home.test',
        resolveAccountId: async () => 'bob', resolveInstallationId: () => 'installation',
        externalActionMachineRequestPrivateKey: privateKey, executor,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'unused-custodian', encryption: null } }),
        verifyExecutionAuthorization: input => verifyExternalActionExecutionAuthorizationCurrent({ ...input,
          installationId: 'installation', privateKey, serverHttpBaseUrl: 'https://requester-home.test' }),
        prepareRequesterAccountContext: input => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
          ...input, purpose, machineId: 'machine', serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
          resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
            serverUrl: 'https://requester-home.test', resolveCurrentMachineId: () => 'machine',
          }), createExecutor: () => executor }),
      });
      if (!('grant' in root.binding)) throw new Error('Fixture requires a scoped API principal');
      posts.mockClear();
      const dispatch = {
        actionId: root.binding.actionId, envelope, executionAuthorization: sealed,
        principal: { accountId: 'bob', principalId: 'bob', credentialId: 'pat', grant: root.binding.grant, authority: 'account_automation' },
        placement: { machineId: 'machine', target: root.binding.target },
      };
      const relay = () => handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)?.(dispatch,
        { authorization: ACTION_API_SERVER_ORIGIN, signal: new AbortController().signal });
      const relayed = parseExternalActionDaemonDispatchResultV1(await relay());
      expect(relayed?.kind).toBe('response');
      if (relayed?.kind !== 'response') throw new Error('Registered ingress did not reach the Action owner');
      expect(relayed.prepared.response).toMatchObject({ execution: { ok: false, errorCode: 'invalid_parameters' } });
      // Private custody admission owns the pre-open root proof. An unchanged
      // resolved target spends that proof; a changed one would verify separately.
      expect(posts.mock.calls.filter(([url]) => String(url).endsWith('/verify'))).toHaveLength(1);
      posts.mockResolvedValueOnce({ status: 403, data: { ok: false } });
      reads.mockClear();
      expect(await relay())
        .toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope' });
      // The canonical custody admission must refuse a retired root before
      // requester profile/settings reads, without a redundant outer verifier.
      expect(reads).not.toHaveBeenCalled();
      posts.mockClear();
      // A replaced Home reaches the next admission's origin read, not finite work.
      homeIdentity = 'srv_replaced_machine_fixture';
      expect(await admitted.isCurrent()).toBe(true);
      expect(posts).not.toHaveBeenCalled();
      homeIdentity = root.binding.serverIdentityId;
      // A different Machine/local guard is a separate fact, even with the same
      // Account facet. It must still veto headers before any Home request.
      let installedCurrent = true;
      const distinct = await projectExternalActionRequesterHttpAuthorization({ authorization: admitted.authorization,
        serverId: 'home-profile', serverIdentityId: root.binding.serverIdentityId, serverHttpBaseUrl: 'https://requester-home.test',
        target: root.binding.target, installationId: 'installation', privateKey, isCurrent: async () => installedCurrent });
      expect(distinct).not.toBeNull();
      installedCurrent = false;
      reads.mockClear(); posts.mockClear();
      expect(await distinct?.requesterHttpProjection?.createRequestHeaders({ effectActionId: root.binding.actionId,
        method: 'POST', path: '/v1/account/project-rows/list' })).toBeNull();
      expect(reads).not.toHaveBeenCalled();
      expect(posts).not.toHaveBeenCalled();
    } finally {
      await admitted.dispose();
      reads.mockClear(); posts.mockClear();
      expect(await admitted.isCurrent()).toBe(false);
      expect(reads).not.toHaveBeenCalled();
      expect(posts).not.toHaveBeenCalled();
    }
  });

  it.each(['mode', 'signing key', 'content key', 'retirement', 'only the write rule'] as const)('keeps headers and projection output only while the person and keys stay the same: %s changes during Home verification', async change => {
    const secret = new Uint8Array(32).fill(8);
    const mode = change === 'signing key' || change === 'content key' || change === 'only the write rule' ? 'e2ee' : 'plain';
    const signingKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(nacl.sign.keyPair.fromSeed(secret).publicKey);
    const contentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(
      deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey);
    const changedKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9)).publicKey);
    let currentness = { mode: mode as 'plain' | 'e2ee', version: 1, updatedAt: 1,
      signingKeyFingerprint: mode === 'e2ee' ? signingKeyFingerprint : null,
      contentKeyFingerprint: mode === 'e2ee' ? contentKeyFingerprint : null,
      ...(mode === 'e2ee' ? { accountScopedWriteV2At: null as number | null } : {}) };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: mode === 'e2ee'
        ? { content: null, version: 0 } : { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
      throw new Error(`Unexpected private requester read ${url}`);
    });
    let holdVerify = false;
    let entered!: () => void;
    let release!: () => void;
    const awaited = new Promise<void>(resolve => { entered = resolve; });
    const pendingVerify = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string) => {
      if (!url.endsWith('/verify')) throw new Error(`Unexpected private requester write ${url}`);
      if (holdVerify) { entered(); await pendingVerify; }
      return { status: 200, data: { ok: true } };
    });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization,
      binding: { ...authorization.binding, accountEncryptionMode: mode } });
    const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey;
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials: { token: 'bob-ordinary', encryption: mode === 'e2ee' ? { type: 'legacy', secret } : null },
      serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: () => change === 'retirement'
        ? verifyExternalActionExecutionAuthorizationCurrent({ authorization: root, effectActionId: root.binding.actionId,
          target: root.binding.target, installationId: 'installation', privateKey, serverHttpBaseUrl: 'https://requester-home.test' })
        : Promise.resolve(true) });
    if (!admitted) throw new Error('Missing real private custody');
    const input = { authorization: admitted.authorization, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', target: root.binding.target, installationId: 'installation',
      privateKey, isCurrent: admitted.isCurrent };
    const carrier = await projectExternalActionRequesterHttpAuthorization(input);
    if (!carrier?.requesterHttpProjection) throw new Error('Missing real HTTP projection');
    holdVerify = true;
    try {
      const headers = carrier.requesterHttpProjection.createRequestHeaders({ effectActionId: root.binding.actionId,
        method: 'POST', path: '/v1/account/project-rows/list', body: { keys: [] } });
      const projection = projectExternalActionRequesterHttpAuthorization(input);
      const local = change === 'retirement' ? admitted.isCurrent() : null;
      await awaited;
      if (change === 'retirement') await admitted.dispose();
      else {
        currentness = { ...currentness, ...(change === 'mode' ? { mode: 'e2ee' as const, signingKeyFingerprint, contentKeyFingerprint }
          : change === 'only the write rule' ? { version: 2, accountScopedWriteV2At: 5 }
          : change === 'signing key' ? { signingKeyFingerprint: changedKeyFingerprint } : { contentKeyFingerprint: changedKeyFingerprint }) };
        await channel.push('bob', currentness);
      }
      release();
      // Signing a request is no disclosure, and Home refuses a stale one. The
      // next request after the pushed change is the boundary that must stop.
      await headers;
      const next = await carrier.requesterHttpProjection.createRequestHeaders({ effectActionId: root.binding.actionId,
        method: 'POST', path: '/v1/account/project-rows/list', body: { keys: [] } });
      // A computer that confirmed its key switches the rule while a person's message is on its way.
      expect(next !== null).toBe(change === 'only the write rule');
      expect(await projection !== null).toBe(change === 'only the write rule');
      if (local) expect(await local).toBe(false);
    } finally { release(); await admitted.dispose(); }
  });

  it('opens a boxed signed Session spawn only with independently authenticated same-Account custody', async () => {
    const seed = new Uint8Array(32).fill(91);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(seed);
    const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = new Uint8Array(32).fill(92);
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(93));
    const purpose = { kind: 'external_action' as const };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const material = { type: 'contentRoot' as const, contentRoot };
    const encryptedSettings = sealAccountScopedBlobCiphertext({
      writePolicy, kind: 'account_settings', material, payload: { workDepthLimit: 3 }, randomBytes: nacl.randomBytes,
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200,
        data: { content: { t: 'encrypted', c: encryptedSettings }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, accountScopedWriteV2At: 1, updatedAt: 1,
        signingKeyFingerprint: 'bob-signing', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      } };
      throw new Error(`Unexpected requester read ${url}`);
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const encryption = { type: 'dataKey' as const, machineKey, publicKey };
    const binding = { accountId: 'bob', authentication: { kind: 'account' as const, tokenEpoch: 1 },
      actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: 'request', serverIdentityId: 'srv_stable-home',
      target: { kind: 'machine' as const, machineId: 'machine' } };
    const spawn = { executionTarget: { serverId: binding.serverIdentityId, machineId: binding.target.machineId },
      directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const envelope = sealExternalActionRequestV2({ writePolicy, material, binding, input: spawn,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
    const requester = { token: fixtureAccountToken('bob'), encryption };
    const prepare = async (custodianAccountId: string, authenticatedOwnAccountId: string) => {
      const signedRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'boxed-account-root', binding: {
        ...binding, custodianAccountId, accountEncryptionMode: 'e2ee', machineId: 'machine', installationId: 'installation',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      const sealed = sealExternalActionRequesterAccountContextV1({ authorization: signedRoot, purpose,
        credentials: await encodeRequesterCredentials(requester),
        ...(custodianAccountId === binding.accountId
          ? { accountProofKeys: resolveAccountProofKeys(requester) }
          : { transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) } }),
        ...installationRecipientFixture(installation), randomBytes: nacl.randomBytes });
      return requesterAccountOwner.prepareRequesterAccountActionContext({
        authorization: sealed, purpose, machineId: 'machine', installationId: 'installation',
        installationPrivateKey: installation.secretKey, serverId: 'home-profile', serverIdentityId: binding.serverIdentityId,
        serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true,
        ownCredentials: { token: fixtureAccountToken(authenticatedOwnAccountId, 'installed-terminal'), encryption: { ...encryption, contentRoot } },
        resolveAuthenticatedOwnAccountId: async () => authenticatedOwnAccountId,
        createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
      });
    };
    await expect(prepare('bob', 'alice')).rejects.toMatchObject({ errorCode: 'target_not_local', effectAttempted: false });
    await expect(prepare('alice', 'bob')).rejects.toMatchObject({ errorCode: 'target_not_local', effectAttempted: false });
    const prepared = await prepare('bob', 'bob');
    try {
      const admitted = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
      expect(admitted?.credentials.token).toBe(requester.token);
      expect(admitted?.accountSettingsContext?.settings.workDepthLimit).toBe(3);
      const receivingEncryption = await prepared?.resolveEncryption?.();
      expect(receivingEncryption && openExternalActionRequestV2({ envelope, binding, material: receivingEncryption.material,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).toMatchObject({ input: spawn });
    } finally { await prepared?.dispose(); }
  });

  it('opens Settings for a forwarded deployment child only on the requester’s installed Account', async () => {
    const seed = new Uint8Array(32).fill(94);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(seed);
    const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentRoot = new Uint8Array(32).fill(95);
    const peerInstallation = installationKeyPairFixture(new Uint8Array(32).fill(96));
    const job = DeploymentChildRpcV1Schema.parse({
      v: 1, kind: 'review', actionId: 'deployments.deploy',
      machineId: 'peer-machine', installationId: 'peer-installation',
      input: {
        serverId: 'stable-home', environmentId: 'env-1', targetLinkId: 'link-1',
        expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'req-key',
        contentArtifactId: 'candidate-1', contentHeaderVersion: 1, contentBodyVersion: 1,
      },
    });
    const purpose = {
      kind: 'machine_rpc' as const, method: RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, params: job,
      recipient: { machineId: 'peer-machine', installationId: 'peer-installation' },
    };
    const encryptedSettings = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), kind: 'account_settings',
      material: { type: 'contentRoot', contentRoot }, payload: { workDepthLimit: 5 }, randomBytes: nacl.randomBytes,
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200,
        data: { content: { t: 'encrypted', c: encryptedSettings }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, accountScopedWriteV2At: 1, updatedAt: 1,
        signingKeyFingerprint: 'bob-signing', contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      } };
      throw new Error(`Unexpected requester read ${url}`);
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const encryption = { type: 'dataKey' as const, machineKey, publicKey };
    const signedRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'boxed-deploy-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'e2ee', serverIdentityId: 'stable-home', machineId: 'controller-machine',
      installationId: 'controller-installation', actionId: 'deployments.deploy', requestId: 'request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'controller-machine' },
      environmentId: 'env-1', deploymentChildRoot: true,
    } });
    const requester = { token: fixtureAccountToken('bob'), encryption };
    const sealed = sealExternalActionRequesterAccountContextV1({ authorization: signedRoot, purpose,
      credentials: await encodeRequesterCredentials(requester), accountProofKeys: resolveAccountProofKeys(requester),
      ...installationRecipientFixture(peerInstallation), randomBytes: nacl.randomBytes });
    const prepare = (receivingCustodianAccountId: string | undefined, authenticatedOwnAccountId: string) =>
      requesterAccountOwner.prepareRequesterAccountActionContext({
        authorization: sealed, purpose, machineId: 'peer-machine', installationId: 'peer-installation',
        installationPrivateKey: peerInstallation.secretKey, serverId: 'home-profile', serverIdentityId: 'stable-home',
        serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true,
        ...(receivingCustodianAccountId ? { receivingAdmission: { custodianAccountId: receivingCustodianAccountId, role: 'use' as const } } : {}),
        ownCredentials: { token: fixtureAccountToken(authenticatedOwnAccountId, 'installed-peer-terminal'), encryption: { ...encryption, contentRoot } },
        resolveAuthenticatedOwnAccountId: async () => authenticatedOwnAccountId,
        createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
      });
    await expect(prepare('alice', 'bob')).rejects.toMatchObject({ errorCode: 'target_not_local', effectAttempted: false });
    await expect(prepare('bob', 'alice')).rejects.toMatchObject({ errorCode: 'target_not_local', effectAttempted: false });
    for (const reportedCustodian of ['bob', undefined]) {
      const prepared = await prepare(reportedCustodian, 'bob');
      try {
        const admitted = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
        expect(admitted?.credentials.token === requester.token).toBe(true);
        expect(admitted?.accountSettingsContext?.settings.workDepthLimit).toBe(5);
      } finally { await prepared?.dispose(); }
    }
  });

  it.each([
    { name: 'plain', mode: 'plain', keys: false },
    { name: 'e2ee', mode: 'e2ee', keys: true },
    // The person moved to Plain and confirmed keeping the old keys on this computer.
    { name: 'plain with kept historical keys', mode: 'plain', keys: true },
  ] as const)('scopes borrowed own-Account credentials without retiring installed custody ($name)', async ({ mode, keys }) => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'own-account-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: mode, serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
      actionId: 'projects.context.update', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const encryption = { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) };
    const credentials: StoredCredentials = { token: fixtureAccountToken('bob', 'own-account'), credentialProvenance: 'stored_session',
      ...(keys ? { encryption, ...(mode === 'plain' ? { accountE2eeCustody: 'historical' as const } : {}) } : { encryption: null }) };
    const installed = { ...credentials };
    // HTTP is the system boundary; admission, provenance, scoping and projection stay real.
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: mode === 'plain'
        ? { content: { t: 'plain', v: {} }, version: 0 } : { content: null, version: 0 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected own-Account read');
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const input: Parameters<typeof requesterAccountOwner.prepareRequesterAccountActionContext>[0] = {
      authorization: root, purpose: { kind: 'external_action' }, machineId: 'machine', installationId: 'installation',
      installationPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      ownCredentials: credentials, isCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
      createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
    };
    const prepared = await requesterAccountOwner.prepareRequesterAccountActionContext(input);
    expect(prepared).not.toBeNull();
    expect(sameStoredCredentials(credentials, installed)).toBe(true);
    expect(credentials.requesterSessionCredentialScope).toBeUndefined();
    const requester = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
    expect(requester?.credentials.encryption).toEqual(mode === 'plain' ? null : encryption);
    // A Home reporting Plain for an Account whose keys are still active stays refused.
    if (mode === 'plain') expect(await requesterAccountOwner.prepareRequesterAccountActionContext({ ...input,
      ownCredentials: { token: fixtureAccountToken('bob', 'own-account'), credentialProvenance: 'stored_session', encryption } })).toBeNull();
    expect(requester?.credentials).toMatchObject({ credentialProvenance: 'stored_session', requesterSessionCredentialScope: {
      serverId: 'home-profile', serverHttpBaseUrl: 'https://requester-home.test',
    } });
    expect(ExternalActionExecutionAuthorizationV1Schema.parse(prepared?.authorization)).toEqual(root);
    if (!requester?.retainForOperation) throw new Error('Missing retained own-Account operation ports');
    const retained = await requester.retainForOperation(new AbortController().signal);
    try {
      expect(requesterAccountOwner.readRequesterDeploymentArtifactStore(prepared?.authorization)).not.toBeNull();
      expect(requesterAccountOwner.readRequesterDeploymentArtifactStore(retained.authorization)).not.toBeNull();
      expect(requesterAccountOwner.readRequesterAccountEncryptionMaterialSnapshot(retained.authorization)).toEqual(
        mode === 'plain' ? null : requesterAccountOwner.readRequesterAccountEncryptionMaterialSnapshot(prepared?.authorization));
      if (mode === 'e2ee') expect(requesterAccountOwner.readRequesterAccountEncryptionMaterialSnapshot(retained.authorization))
        .toMatchObject({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: new Uint8Array(32).fill(8) } });
    } finally { await retained.dispose(); }
    await prepared?.dispose?.();
    expect(await requester?.isCurrent()).toBe(false);
    // Existing private scope remains binding; borrowing must not strip it.
    bindRequesterSessionCredentialScope(credentials, { serverId: 'other-home', serverHttpBaseUrl: 'https://other-home.test' });
    expect(await requesterAccountOwner.prepareRequesterAccountActionContext(input)).toBeNull();
    expect(credentials.requesterSessionCredentialScope?.serverId).toBe('other-home');
    expect(await requesterAccountOwner.prepareRequesterAccountActionContext({ ...input, isCurrent: async () => false })).toBeNull();
    await expect(requesterAccountOwner.prepareRequesterAccountActionContext({ ...input, authorization: {
      ...root, binding: { ...root.binding, custodianAccountId: 'alice' },
    } })).rejects.toMatchObject({ errorCode: 'target_not_local', effectAttempted: false });
  });

  it.each(['plain', 'e2ee'] as const)('binds scoped Project Open ports to the observed Home before private HTTP effects (%s)', async mode => {
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-open', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'terminal', tokenEpoch: 0 },
      serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation', accountEncryptionMode: mode,
      actionId: 'projects.open', requestId: 'open', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const credentials: StoredCredentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature`, encryption: mode === 'plain' ? null
      : { type: 'legacy', secret: new Uint8Array(32).fill(8) } };
    // Account mode and Home root verification are HTTP boundaries; both projection owners stay real.
    const reads = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data:
      String(url).endsWith('/v1/account/profile') ? { id: 'bob' }
        : String(url).endsWith('/v2/account/settings') ? { content: null, version: 0 }
          : { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
    }));
    const posts = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    let current = true;
    const accountInput = { authorization: root, serverIdentityId: 'stable-home', bootstrap: bootstrap(credentials, async () => current) };
    const account = await projectRequesterAccountActionAuthorization(accountInput);
    expect(account?.requesterAccountProjection).toMatchObject({ accountId: 'bob', accountEncryptionMode: mode });
    if (!account) throw new Error('Expected admitted Project Open Account custody');
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(31));
    const seal = account.requesterAccountProjection?.sealRequesterAccountContext;
    if (!seal) throw new Error('Expected admitted requester sealing port');
    const sealInput = { authorization: root, purpose: { kind: 'external_action' as const }, ...installationRecipientFixture(installation) };
    const sealed = await seal(sealInput);
    if (!sealed) throw new Error('Expected same-destination requester custody');
    const openInput = { authorization: sealed, purpose: sealInput.purpose, machineId: 'machine', installationId: 'installation',
      serverIdentityId: 'stable-home', installationXWing: installationXWingFixture(installation.secretKey) };
    expect(openExternalActionRequesterAccountContextV1(openInput)).toEqual({
      ...await encodeRequesterCredentials(credentials), token: credentials.token,
    });
    const runStartPurpose = { kind: 'machine_rpc' as const, method: SESSION_RPC_METHODS.EXECUTION_RUN_START };
    await expect(seal({ ...sealInput, purpose: { ...runStartPurpose, params: { approvalProfileId: null } } }))
      .resolves.toHaveProperty('requesterAccountContext');
    await expect(seal({ ...sealInput, purpose: {
      ...runStartPurpose, params: { approvalProfileId: undefined },
    } })).rejects.toMatchObject({
      ok: false, errorCode: 'requester_account_custody_seal_failed', effectAttempted: false,
      failureCause: { phase: 'requester.custody_seal', errorClass: 'Error', errorCode: 'requester_account_custody_seal_failed' },
    });
    expect(openExternalActionRequesterAccountContextV1({ ...openInput, installationId: 'another-installation' })).toBeNull();
    for (const binding of [{ ...root.binding, accountId: 'alice' }, { ...root.binding, serverIdentityId: 'another-home' }]) {
      expect(await seal({ ...sealInput, authorization: { ...root, binding } })).toBeNull();
    }
    const httpInput = { authorization: account, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', target: root.binding.target, installationId: 'installation',
      privateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey };
    const carrier = await projectExternalActionRequesterHttpAuthorization(httpInput);
    expect(carrier?.requesterHttpProjection).toMatchObject({ accountId: 'bob', serverIdentityId: 'stable-home',
      accountEncryptionMode: mode });
    const custody = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root, credentials,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      isCurrent: async () => current });
    if (!custody) throw new Error('Expected admitted installed Account custody');
    try {
      const installed = await projectExternalActionRequesterHttpAuthorization({ ...httpInput, authorization: custody.authorization });
      if (!installed) throw new Error('Expected installed HTTP projection');
      const deploymentHost = await createDeploymentTargetRoleAdmissionHost({ externalActionExecutionAuthorization: installed }, {
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        readCurrentMachineId: () => 'machine',
      });
      expect(deploymentHost).toMatchObject({ serverId: 'stable-home', credentialOwnerAccountId: 'bob' });
    } finally { await custody.dispose(); }
    expect(ExternalActionExecutionAuthorizationV1Schema.parse(carrier)).toEqual(root);
    expect(Object.isFrozen(carrier?.requesterHttpProjection)).toBe(true);
    reads.mockClear(); posts.mockClear();
    expect(await projectRequesterAccountActionAuthorization({ ...accountInput, serverIdentityId: 'another-home' })).toBeNull();
    expect(await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root, credentials,
      serverId: 'home-profile', serverIdentityId: 'another-home', serverHttpBaseUrl: 'https://requester-home.test',
      isCurrent: async () => true })).toBeNull();
    expect(await projectExternalActionRequesterHttpAuthorization({ ...httpInput, serverIdentityId: 'another-home' })).toBeNull();
    expect(reads).not.toHaveBeenCalled();
    expect(posts).not.toHaveBeenCalled();
    expect(ExternalActionExecutionAuthorizationV1Schema.safeParse({ ...root,
      requesterHttpProjection: { ...carrier?.requesterHttpProjection, serverIdentityId: 'another-home' } }).success).toBe(false);
    current = false;
    expect(await seal(sealInput)).toBeNull();
  });

  it('keeps private custody current across unrelated Account sequence updates but retires it on encryption transitions', async () => {
    let version = 1;
    let updatedAt = 1;
    // Home root verification is the network boundary; Account custody remains real.
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    vi.spyOn(axios, 'get').mockImplementation(async () => ({ status: 200, data: {
      mode: 'plain', version: version++, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt,
    } }));
    const projected = await projectRequesterAccountActionAuthorization({ authorization,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob', encryption: null }) });
    expect(projected?.requesterAccountProjection).toBeDefined();
    expect(await projected?.requesterAccountProjection?.isCurrent()).toBe(true);
    const http = projected && await projectExternalActionRequesterHttpAuthorization({ authorization: projected,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      target: authorization.binding.target, installationId: 'installation', privateKey: installationKeyPairFixture().secretKey,
      isCurrent: async () => true });
    expect(http).not.toBeNull();
    updatedAt = 2;
    expect(await projected?.requesterAccountProjection?.isCurrent()).toBe(false);
  });
  it.each(['retained', 'denied'] as const)('retires Session input source custody at its Account Action lifetime boundary (%s)', async outcome => {
    const sessionId = 'requester-input-session';
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-input-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
      actionId: 'session.message.send', requestId: 'session-input', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'session', sessionId },
    } });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected private requester read');
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    // Use another genuine Account context as source custody: its private ports
    // prove retirement without replacing the lifecycle owner with a spy.
    const source = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials: { token: 'bob-session-input', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true });
    if (!source) throw new Error('Missing real Session input source custody');
    let prepared: Awaited<ReturnType<typeof requesterAccountOwner.prepareRequesterAccountActionContext>> = null;
    let release: (() => Promise<void>) | undefined;
    try {
      prepared = await requesterAccountOwner.prepareRequesterAccountActionContext({
        authorization: outcome === 'denied' ? { ...root, binding: { ...root.binding, installationId: 'other-installation' } } : root,
        purpose: { kind: 'external_action' }, machineId: 'machine', installationId: 'installation',
        installationPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey,
        serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
        requesterSessionBootstrap: { ...bootstrap(source.credentials, source.isCurrent), getBoundSessionId: () => sessionId,
          release: source.dispose },
        isCurrent: source.isCurrent,
        createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }),
      });
      if (outcome === 'denied') {
        expect(prepared).toBeNull();
        expect(await source.isCurrent()).toBe(false);
        return;
      }
      const custody = requesterAccountOwner.readRequesterAccountActionContext(prepared?.authorization);
      if (!prepared || !custody) throw new Error('Missing real Account Action custody');
      release = custody.retain();
      await prepared.dispose();
      expect(await custody.isCurrent()).toBe(true);
      expect(await source.isCurrent()).toBe(true);
      await release();
      expect(await custody.isCurrent()).toBe(false);
      expect(await source.isCurrent()).toBe(false);
    } finally { await prepared?.dispose(); await release?.(); await source.dispose(); }
  });
  it('retains Sync Account custody beyond Open cancellation without replaying root admission', async () => {
    const ingress = new AbortController();
    let installedCurrent = true;
    let rootCurrent = true;
    const credentials = { token: 'bob-retained-sync', encryption: null } as const;
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected retained requester read');
    });
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials, serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      isCurrent: async () => rootCurrent, isRetainedCustodyCurrent: async () => installedCurrent, signal: ingress.signal,
    });
    if (!admitted) throw new Error('Missing admitted requester custody');
    const retained = admitted.retainCustody?.();
    let material: Awaited<ReturnType<typeof prepareRequesterOperationMaterial>> | undefined;
    try {
      expect(retained).toBeDefined();
      material = await prepareRequesterOperationMaterial({ requesterAccount: admitted, retainedCustody: retained,
        requesterIdentity: { kind: 'isolated', separationRequired: true, homeServerIdentityId: 'stable-home', requester: {
          serverId: 'home-profile', accountId: 'bob', machineId: 'machine', installationId: 'installation' } },
        reloadController: createPluginReloadController(), signal: new AbortController().signal });
      expect(retained?.savedSecretOperationContext).toBeDefined();
      expect(material.operationContext).toBe(retained?.savedSecretOperationContext);
      ingress.abort();
      rootCurrent = false;
      await admitted.dispose();
      expect(await admitted.isCurrent()).toBe(false);
      const before = reads.mock.calls.length;
      expect(await retained?.isCurrent()).toBe(true);
      expect(await retained?.isCurrent()).toBe(true);
      expect(await material.operationContext.isCurrent()).toBe(true);
      expect(material.credentials).toBe(credentials);
      expect(reads.mock.calls).toHaveLength(before);
      expect(admitted.credentials).toBe(credentials);
      expect(admitted.authorization.binding.accountId).toBe('bob');
      installedCurrent = false;
      expect(await retained?.isCurrent()).toBe(false);
      expect(await material.isCurrent()).toBe(false);
      installedCurrent = true;
      expect(await retained?.isCurrent()).toBe(true);
      await channel.push('bob', { mode: 'e2ee', version: 2, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 2 });
      expect(await retained?.isCurrent()).toBe(false);
    } finally { await material?.dispose(); await retained?.release(); await admitted.dispose(); }
    expect(await retained?.isCurrent()).toBe(false);
    expect(await retained?.savedSecretOperationContext.isCurrent()).toBe(false);
    await expect(prepareRequesterOperationMaterial({ requesterAccount: admitted, retainedCustody: retained,
      reloadController: createPluginReloadController() })).rejects.toMatchObject({
      data: { code: 'agent_isolation_unavailable', details: {
        phase: 'requester_material_admission', reason: 'requester_account_context_retired',
      } },
    });
  });

  it('dispatches a prepared Acquire with current receiver custody and refuses a retired receiver before the effect', async () => {
    const currentness = { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
      throw new Error(`Unexpected Acquire requester read: ${new URL(url).pathname}`);
    });
    const home = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'acquire-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
      actionId: MANAGED_ACQUIRE_ACTION_ID_V1, requestId: 'acquire-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const input = { selection: { kind: 'preset', homeId: 'stable-home', id: 'prepared-preset', revision: 3 },
      controller: { machineId: 'machine', installationId: 'installation' } };
    const prepare = (wire: typeof root, isRetainedCustodyCurrent: () => Promise<boolean>) =>
      requesterAccountOwner.prepareRequesterAccountActionContext({ authorization: wire,
        purpose: { kind: 'external_action' }, machineId: 'machine', installationId: 'installation',
        installationPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey,
        serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
        ownCredentials: { token: fixtureAccountToken('bob', 'bob-ordinary'), encryption: null }, isCurrent: async () => true,
        isRetainedCustodyCurrent, createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()),
      });
    let installed = true;
    const beforeReload = await prepare(root, async () => installed);
    if (!beforeReload) throw new Error('Missing admitted Acquire requester before reload');
    const parsedAfterReload = ExternalActionExecutionAuthorizationV1Schema.parse(JSON.parse(JSON.stringify(beforeReload.authorization)));
    expect(requesterAccountOwner.readRequesterAccountActionContext(parsedAfterReload)).toBeNull();
    const provider = vi.fn(async ({ externalActionExecutionAuthorization }: {
      externalActionExecutionAuthorization?: typeof root;
    }) => {
      expect(await requesterAccountOwner.readRequesterAccountActionContext(externalActionExecutionAuthorization)?.isCurrent()).toBe(true);
      return { ok: true as const, result: { managedId: 'acquired-guest' } };
    });
    const run = (authorization: typeof root) => createHostActionOperationRuntime({ machineId: 'machine',
      resolveAccountId: async () => 'bob', generateOperationId: () => 'prepared-acquire-operation' })
      .runActionOperation({ actionId: MANAGED_ACQUIRE_ACTION_ID_V1, input,
        context: { surface: 'cli', authority: 'present_user', actionRequestId: root.binding.requestId,
          externalActionExecutionAuthorization: authorization }, execute: provider });
    const unavailable = { errorCode: 'requester_account_context_unavailable',
      error: 'requester_account_context_retired', effectAttempted: false };
    let current: Awaited<ReturnType<typeof prepare>> = null;
    try {
      installed = false;
      reads.mockClear();
      const retired = await run(beforeReload.authorization).catch((error: unknown) => error);
      expect.soft(retired).toMatchObject(unavailable);
      expect(provider).not.toHaveBeenCalled();
      expect(reads.mock.calls).toHaveLength(0);
      await beforeReload.dispose();
      home.mockClear();
      current = await prepare(parsedAfterReload, async () => true);
      if (!current) throw new Error('Missing admitted Acquire requester after reload');
      const verifications = home.mock.calls.length;
      expect(verifications).toBe(1);
      await channel.pushInvalidCurrentness('bob');
      reads.mockClear();
      const result = await run(current.authorization).catch((error: unknown) => error);
      expect(result).toMatchObject({ ok: true, result: { managedId: 'acquired-guest' } });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(home.mock.calls).toHaveLength(verifications);
      expect(reads.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness'))).toHaveLength(1);
      // A published change in encryption identity is different from a missing witness.
      await channel.push('bob', { ...currentness, version: 2, updatedAt: 2 });
      const changedIdentity = await run(current.authorization).catch((error: unknown) => error);
      expect(changedIdentity).toMatchObject(unavailable);
      expect(provider).toHaveBeenCalledTimes(1);
    } finally { await current?.dispose(); await beforeReload.dispose(); }
  });

  it('keeps a disconnected Home distinct from retired custody when signing an admitted encrypted Review settlement', async () => {
    const { REVIEW_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { isHomeReconnectInterruption } = await import('@/api/client/retryHomeOperation');
    const { createAdmittedWorkRequestHeaders } = await import('./requesterAccountActionContext');
    const ingress = new AbortController();
    let installedCurrent = true;
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'review-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'e2ee', serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
      actionId: REVIEW_START_ACTION_ID_V1, requestId: 'review-request', requestEnvelopeDigest: 'a'.repeat(43), target,
    } });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      throw new Error('Unexpected requester Home read');
    });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const prepared = await requesterAccountOwner.prepareRequesterAccountActionContext({
      authorization: root, purpose: { kind: 'external_action' }, machineId: 'machine', installationId: 'installation',
      installationPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      ownCredentials: { token: fixtureAccountToken('bob', 'review-requester'), credentialProvenance: 'stored_session',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } },
      isCurrent: async () => true, isRetainedCustodyCurrent: async () => installedCurrent, signal: ingress.signal,
      createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()),
    });
    if (!prepared) throw new Error('Missing admitted encrypted Review requester');
    const sign = () => createAdmittedWorkRequestHeaders(prepared.authorization, {
      effectActionId: REVIEW_START_ACTION_ID_V1, method: 'POST', path: '/v1/artifacts/review',
    });
    try {
      await channel.settleTransport();
      expect(await sign()).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
      await Promise.all(channel.clients.map(client => new Promise<void>(resolve => {
        client.once('disconnect', () => resolve());
        client.io.engine.close();
      })));
      ingress.abort();
      await expect(sign()).rejects.toSatisfy(isHomeReconnectInterruption);

      await channel.reconnect();
      expect(await sign()).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });

      installedCurrent = false;
      await expect(sign()).resolves.toBeNull();
    } finally { await prepared.dispose(); }
  });

  it('keeps template operation requester ports usable after its transport is cancelled', async () => {
    const ingress = new AbortController();
    let installedCurrent = true;
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const header = { kind: 'prompt_doc.v2', title: 'Template private input' };
    const input = { mode: 'apply', serverId: 'stable-home', machineId: 'machine', projectSourceId: 'project',
      templateRef: { sourceId: 'builtin:apps', itemId: 'uptime-kuma', version: '1',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'Uptime Kuma', requestKey: 'create-app', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'machine' },
      target: { kind: 'new', installationId: 'installation' }, destination: { kind: 'stored' }, bindings: [] };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'template-root', binding: {
      accountId: 'bob', custodianAccountId: 'bob', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
      actionId: 'deployments.templates.instantiate', requestId: 'template-request', requestEnvelopeDigest: 'a'.repeat(43),
      deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1('deployments.templates.instantiate', input),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    // Only the Home HTTP boundary is replaced; admission, custody, private ports
    // and the operation runner all execute their real implementations.
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/access/grants')) return { status: 200, data: { artifactId, ownerAccountId: 'bob', access: 'owner', grants: [] } };
      if (url.endsWith(`/v1/artifacts/${artifactId}`)) return { status: 200, data: { id: artifactId,
        ownerAccountId: 'bob', access: 'owner', encryptionMode: 'plain', header: encodePlainArtifactStoredContent(header),
        body: encodePlainArtifactStoredContent({ body: 'private body' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      throw new Error(`Unexpected template custody read: ${new URL(url).pathname}`);
    });
    const verify = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
    const prepared = await requesterAccountOwner.prepareRequesterAccountActionContext({ authorization: root,
      purpose: { kind: 'external_action' }, machineId: 'machine', installationId: 'installation',
      installationPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(31)).secretKey,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      ownCredentials: { token: fixtureAccountToken('bob', 'bob-ordinary'), encryption: null }, isCurrent: async () => true,
      isRetainedCustodyCurrent: async () => installedCurrent, signal: ingress.signal,
      createExecutor: () => createActionExecutor(createUnavailableActionTransportDeps()),
    });
    if (!prepared) throw new Error('Missing admitted template requester');
    const runtime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'bob',
      generateOperationId: () => 'template-custody-operation' });
    let operationAuthorization: typeof prepared.authorization | undefined;
    try {
      const requester = requesterAccountOwner.readRequesterAccountActionContext(prepared.authorization);
      if (!requester?.retainForOperation) throw new Error('Missing installed operation retention');
      for (const retirement of ['owned_cancel', 'installation_retired'] as const) {
        const owned = new AbortController();
        const retained = await requester.retainForOperation(owned.signal);
        try {
          expect(await retained.authorization.requesterHttpProjection?.isCurrent()).toBe(true);
          if (retirement === 'owned_cancel') owned.abort(); else installedCurrent = false;
          expect(await retained.authorization.requesterHttpProjection?.createRequestHeaders({
            effectActionId: 'deployments.templates.instantiate', method: 'GET', path: '/v1/deployments/receipts/receipt' })).toBeNull();
          expect(await retained.authorization.requesterAccountProjection?.readArtifact({ kind: 'doc', serverId: 'home-profile', artifactId })).toBeNull();
          expect(await requesterAccountOwner.readRequesterAccountActionContext(retained.authorization)?.savedSecretOperationContext.isCurrent()).toBe(false);
        } finally { installedCurrent = true; await retained.dispose(); }
      }
      const invocation = runtime.runActionOperation({ actionId: 'deployments.templates.instantiate', input,
        context: { signal: ingress.signal, actionRequestId: root.binding.requestId,
          externalActionExecutionAuthorization: prepared.authorization }, execute: async context => {
          const retained = context.externalActionExecutionAuthorization;
          operationAuthorization = retained;
          if (!retained?.requesterHttpProjection || !retained.requesterAccountProjection) throw new Error('Missing operation requester ports');
          expect(context.signal).not.toBe(ingress.signal);
          const receiptRequest = { effectActionId: 'deployments.templates.instantiate', method: 'GET',
            path: '/v1/deployments/receipts/receipt', signal: context.signal };
          const artifactRef = { kind: 'doc' as const, serverId: 'home-profile', artifactId };
          expect(await retained.requesterHttpProjection.createRequestHeaders(receiptRequest)).not.toBeNull();
          expect(await retained.requesterAccountProjection.readArtifact(artifactRef)).toMatchObject({ artifactId, header });
          const admissionReads = reads.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness')).length;
          const homeVerifications = verify.mock.calls.length;
          ingress.abort(new Error('template_transport_closed'));
          await prepared.dispose();
          expect(context.signal?.aborted).toBe(false);
          const receiptHeaders = await retained.requesterHttpProjection.createRequestHeaders(receiptRequest);
          const settlementHeaders = await retained.requesterHttpProjection.createRequestHeaders({
            effectActionId: 'deployments.templates.instantiate', method: 'POST',
            path: '/v1/deployments/environments/environment/deployments/receipt/transitions',
            body: { state: 'Ready' }, signal: context.signal });
          const artifact = await retained.requesterAccountProjection.readArtifact(artifactRef);
          const artifactStore = requesterAccountOwner.readRequesterDeploymentArtifactStore(retained);
          if (!artifactStore) throw new Error('Missing retained deployment Artifact store');
          expect(await runWithServerHttpBaseUrl('https://requester-home.test', () => artifactStore.read(artifactId,
            { includeSharedAudience: false }))).toMatchObject({ artifactId, header });
          expect.soft(receiptHeaders, 'Receipt reread keeps admitted operation authority').not.toBeNull();
          expect.soft(settlementHeaders, 'Terminal settlement keeps admitted operation authority').not.toBeNull();
          expect.soft(artifact, 'Private content stays with the admitted operation').toMatchObject({ artifactId, header });
          // An already-retired ingress snapshot must not become the source for
          // a later child operation while its retained parent is still live.
          expect(await requester.savedSecretOperationContext.isCurrent()).toBe(false);
          const operationRequester = requesterAccountOwner.readRequesterAccountActionContext(retained);
          if (!operationRequester?.retainForOperation) throw new Error('Missing nested operation retention');
          const nested = await operationRequester.retainForOperation(new AbortController().signal);
          try {
            expect(await nested.authorization.requesterHttpProjection?.createRequestHeaders(receiptRequest)).not.toBeNull();
            expect(await nested.authorization.requesterAccountProjection?.readArtifact(artifactRef)).toMatchObject({ artifactId, header });
          } finally { await nested.dispose(); }
          expect(reads.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness'))).toHaveLength(admissionReads);
          expect(verify.mock.calls).toHaveLength(homeVerifications);
          return { ok: true, result: { settled: true } };
        } });
      // The RPC reply owner can stop delivering to the cancelled transport;
      // this admitted invocation must still settle its native effect.
      expect(await invocation).toMatchObject({ ok: true, result: { settled: true } });
      expect(await runtime.runner.waitForTerminal({ accountId: 'bob', machineId: 'machine' }, 'template-custody-operation'))
        .toMatchObject({ state: 'succeeded', result: { settled: true } });
      expect(await operationAuthorization?.requesterHttpProjection?.isCurrent()).toBe(false);
      expect(await operationAuthorization?.requesterAccountProjection?.readArtifact({ kind: 'doc', serverId: 'home-profile', artifactId })).toBeNull();
    } finally { await prepared.dispose(); }
  });

  it('keeps accepted private work current after the ingress releases custody and retires it on actual settlement', async () => {
    const admit = Reflect.get(requesterAccountOwner, 'admitRequesterAccountActionContext');
    expect(typeof admit).toBe('function');
    if (typeof admit !== 'function') throw new Error('Missing standalone requester Account admission');
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected private requester read');
    });
    const admitted = await admit({ authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob-ordinary', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true });
    expect(admitted).not.toBeNull();
    if (!admitted?.authorization.requesterAccountProjection) throw new Error('Missing admitted requester projection');
    expect(admitted.retainCustody).toBeUndefined();
    const scope = { accountId: 'bob', machineId: 'machine' };
    const runner = createActionOperationRunner({ store: createActionOperationStore(), generateOperationId: () => 'private-operation',
      resolveAction: actionId => ({ actionId, title: 'Script', operation: {
        version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' },
      } }) });
    let settle!: () => void;
    const nativeSettlement = new Promise<void>(resolve => { settle = resolve; });
    await runner.observe({ actionId: 'projects.script.run', scope, execute: async context => {
      const release = admitted.retain();
      try {
        context.publishOwnerUpdate({ domainRef: { kind: 'projectCommand', purpose: 'script', serverId: 'home-profile',
          machineId: 'machine', workspaceRefId: 'workspace', cwd: '/project' }, state: 'running' });
        await nativeSettlement;
        return { ok: true, result: { requesterCurrent: await admitted.isCurrent() } };
      } finally { await release(); }
    } });
    await admitted.dispose();
    expect(await admitted.isCurrent()).toBe(true);
    settle();
    expect(await runner.waitForTerminal(scope, 'private-operation')).toMatchObject({ state: 'succeeded', result: { requesterCurrent: true } });
    expect(await admitted.authorization.requesterAccountProjection.isCurrent()).toBe(false);
  });

  it('does not report a custody refusal after an admitted send retires orderly', async () => {
    const phaseLog = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error(`Unexpected orderly-retirement read: ${url}`);
    });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
      ...authorization.binding, custodianAccountId: 'bob', accountEncryptionMode: 'plain', actionId: 'session.message.send',
    } });
    let current = true;
    const admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials: { token: 'bob-ordinary', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => current });
    expect(admitted).not.toBeNull();
    current = false;
    expect(await admitted?.authorization.requesterAccountProjection?.isCurrent()).toBe(false);
    expect(phaseLog.mock.calls.some(([, value]) => value && typeof value === 'object' && 'phase' in value
      && value.phase === 'requester_projection_custody')).toBe(true);
    phaseLog.mockClear();
    await admitted?.dispose();
    expect(phaseLog.mock.calls.some(([, value]) => value && typeof value === 'object' && 'phase' in value
      && value.phase === 'requester_projection_custody')).toBe(false);
  });

  it('admits an arbitrary-Machine Account invocation without creating a Session or changing daemon settings', async () => {
    const admit = Reflect.get(requesterAccountOwner, 'admitRequesterAccountActionContext');
    expect(typeof admit).toBe('function');
    if (typeof admit !== 'function') throw new Error('Missing standalone requester Account admission');
    const before = getActiveAccountSettingsSnapshot();
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
      expect(config?.headers?.Authorization).toBe('Bearer bob-ordinary');
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      throw new Error('Unexpected private requester read');
    });
    let live = true;
    const context = await admit({ authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob-ordinary', encryption: null }, serverId: 'home-profile', serverIdentityId: 'stable-home',
      serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => live });
    try {
      expect(context?.authorization.requesterAccountProjection?.accountId).toBe('bob');
      expect(reads.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness'))).toHaveLength(1);
      expect(context?.accountSettingsContext!.source).toBe('network');
      if (!context?.authorization.requesterAccountProjection) throw new Error('Missing admitted requester projection');
      const readContext = Reflect.get(requesterAccountOwner, 'readRequesterAccountActionContext');
      expect(typeof readContext).toBe('function');
      if (typeof readContext !== 'function') throw new Error('Missing admitted private custody consumer port');
      expect(readContext(context.authorization)).toBe(context);
      expect(readContext(ExternalActionExecutionAuthorizationV1Schema.parse(context.authorization))).toBeNull();
      expect(JSON.stringify(context.authorization)).not.toContain('bob-ordinary');
      // The signed requester is plain while the Machine custodian is E2EE.
      // This must spend the admitted requester observation, never custodian mode.
      const writes = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => ({ status: 200,
        data: { id: readCarrierMutation(body).id, headerVersion: 1, bodyVersion: 1 } }));
      const artifacts = createAccountArtifactStore({ credentials: { token: 'alice-custodian', encryption: {
        type: 'legacy', secret: new Uint8Array(32).fill(42) } }, getAccountEncryptionMode: async () => 'e2ee' });
      const authorizationHeaders = async (request: { method: string; path: string; body?: unknown }) => ({
        ...createExternalActionAuthorizedRequestHeaders({ authorization: context.authorization,
          effectActionId: context.authorization.binding.actionId, target: context.authorization.binding.target,
          installationId: 'installation', privateKey: installationKeyPairFixture(new Uint8Array(32).fill(43)).secretKey,
          ...request }),
      });
      await runWithServerHttpBaseUrl('https://requester-home.test', () => artifacts.create({ artifactId: 'requester-receipt',
        header: { kind: 'example.v1' }, body: 'requester content', authorizationHeaders }));
      expect(readCarrierMutation(writes.mock.calls[0]![1]).dataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
      expect(reads.mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption/currentness'))).toHaveLength(1);
      expect(getActiveAccountSettingsSnapshot()).toBe(before);
      expect(reads.mock.calls.some(([url]) => String(url).includes('/sessions'))).toBe(false);
    } finally { await context?.dispose(); }
    expect(await context!.authorization.requesterAccountProjection!.isCurrent()).toBe(false);
    live = false;
    expect(await admit({ authorization, credentials: { token: 'bob-ordinary', encryption: null },
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      isCurrent: async () => live })).toBeNull();
  });
  it.each(['before', 'after'] as const)('checks the exact published Home content fingerprint %s recovery rotation', async rotation => {
    const secret = new Uint8Array(32).fill(12);
    const fingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(
      deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey);
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: fingerprint, updatedAt: 1,
      } };
      throw new Error('Unexpected private requester read');
    });
    const admit = requesterAccountOwner.admitRequesterAccountActionContext;
    const input = { authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'e2ee' as const } },
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test', isCurrent: async () => true };
    const admitted = await admit({ ...input, credentials: { token: 'bob-private', encryption: rotation === 'before'
      ? { type: 'legacy', secret }
      : { type: 'legacy', secret: new Uint8Array(32).fill(13), recoveryLocator: new Uint8Array(32).fill(14),
        legacyContentKey: deriveAccountMachineKeyFromRecoverySecret(secret) } } });
    expect(admitted).not.toBeNull();
    await admitted?.dispose();
    expect(await admit({ ...input, credentials: { token: 'bob-private', encryption: {
      type: 'legacy', secret: new Uint8Array(32).fill(13),
    } } })).toBeNull();
  });
  it('uses the exact admitted source Session for a Home-proved remote Project Action', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    const sourceAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...authorization, binding: { ...authorization.binding, machineId: 'destination', installationId: 'destination-installation',
        target: { kind: 'machine', machineId: 'destination' },
        sessionActionSource: { machineId: 'machine', installationId: 'installation' },
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'bob-session', starterDepth: 0, turnDepth: 0 },
          sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'request' } },
    });
    const admitted = { ...bootstrap({ token: 'bob-ordinary', encryption: null }), getBoundSessionId: () => 'bob-session' };
    expect((await projectRequesterAccountActionAuthorization({ authorization: sourceAuthorization,
      serverIdentityId: 'stable-home', bootstrap: admitted }))?.requesterAccountProjection?.accountId).toBe('bob');
    expect(await projectRequesterAccountActionAuthorization({ authorization: sourceAuthorization,
      serverIdentityId: 'stable-home', bootstrap: { ...admitted, getBoundSessionId: () => 'another-session' } })).toBeNull();
  });
  it.each(['continuation', 'preflight'] as const)('projects the verified handoff %s to its exact admitted target Session without replacing the original source', async phase => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    const child = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
      ...authorization.binding, actionId: phase === 'preflight' ? 'session.handoff' : 'session.handoff.prepare',
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'original-caller', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'request' },
      sessionActionSource: { machineId: 'source', installationId: 'source-installation' },
      handoffAdmission: { sessionId: 'transferred-session', sourceMachineId: 'source', targetMachineId: 'machine',
        sourceInstallationId: 'source-installation', targetInstallationId: 'installation' },
      ...(phase === 'preflight'
        ? { handoffPreflight: { rootRequestId: 'request', rootRequestEnvelopeDigest: 'b'.repeat(43) } }
        : { handoffContinuation: { handoffId: 'handoff', rootRequestId: 'request', rootRequestEnvelopeDigest: 'b'.repeat(43) } }),
    } });
    const admitted = { ...bootstrap({ token: 'bob-ordinary', encryption: null }), getBoundSessionId: () => 'transferred-session' };
    expect((await projectRequesterAccountActionAuthorization({ authorization: child,
      serverIdentityId: 'stable-home', bootstrap: admitted }))?.requesterAccountProjection?.accountId).toBe('bob');
    expect(await projectRequesterAccountActionAuthorization({ authorization: child,
      serverIdentityId: 'stable-home', bootstrap: { ...admitted, getBoundSessionId: () => 'other-session' } })).toBeNull();
  });

  // A person (no Session origin) with Manage on another Account's SOURCE hands off to their own TARGET:
  // the SOURCE's retained requester custody signs the TARGET-addressed child for that exact handoff.
  it.each(['continuation', 'preflight'] as const)('projects a person\'s handoff %s child at its exact admitted SOURCE custody', async phase => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    const childFor = (overrides: Readonly<Record<string, unknown>> = {}) => ExternalActionExecutionAuthorizationV1Schema.parse({
      ...authorization, binding: { ...authorization.binding, actionId: phase === 'preflight' ? 'session.handoff' : 'session.handoff.prepare',
        machineId: 'destination', installationId: 'destination-installation', target: { kind: 'machine', machineId: 'destination' },
        handoffAdmission: { sessionId: 'handed-off', sourceMachineId: 'machine', targetMachineId: 'destination',
          sourceInstallationId: 'installation', targetInstallationId: 'destination-installation' },
        ...(phase === 'preflight'
          ? { handoffPreflight: { rootRequestId: 'request', rootRequestEnvelopeDigest: 'b'.repeat(43) } }
          : { handoffContinuation: { handoffId: 'handoff', rootRequestId: 'request', rootRequestEnvelopeDigest: 'b'.repeat(43) } }),
        ...overrides } });
    const source = { ...bootstrap({ token: 'bob-ordinary', encryption: null }), getBoundSessionId: () => 'handed-off' };
    const project = (child: ReturnType<typeof childFor>, custody = source) => projectRequesterAccountActionAuthorization({
      authorization: child, serverIdentityId: 'stable-home', bootstrap: custody });
    expect((await project(childFor()))?.requesterAccountProjection?.accountId).toBe('bob');
    // Another Session's custody, another admitted SOURCE, or an ordinary child for the TARGET stays refused.
    expect(await project(childFor(), { ...source, getBoundSessionId: () => 'other-session' })).toBeNull();
    expect(await project(childFor({ handoffAdmission: { sessionId: 'handed-off', sourceMachineId: 'machine', targetMachineId: 'destination',
      sourceInstallationId: 'another-installation', targetInstallationId: 'destination-installation' } }))).toBeNull();
    expect(await project(ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: { ...authorization.binding,
      machineId: 'destination', installationId: 'destination-installation', target: { kind: 'machine', machineId: 'destination' } } }))).toBeNull();
  });

  it('retains the original requester HTTP proof while attaching private Account ports on the same carrier', async () => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(31));
    let live = true;
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    vi.spyOn(axios, 'post').mockImplementation(async () => ({ status: live ? 200 : 403,
      data: live ? { ok: true } : {} }));
    const original = await projectExternalActionRequesterHttpAuthorization({ authorization,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      target: authorization.binding.target, installationId: 'installation', privateKey: keys.secretKey });
    if (!original?.requesterHttpProjection) throw new Error('Expected the original Home HTTP proof');
    const carrier = await projectRequesterAccountActionAuthorization({ authorization: original,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob-ordinary', encryption: null }) });
    expect(carrier?.requesterAccountProjection?.accountId).toBe('bob');
    expect(await carrier?.requesterHttpProjection?.createRequestHeaders({ effectActionId: 'projects.context.update',
      method: 'POST', path: '/v1/projects/account-rows/list', body: {} })).toMatchObject({
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
    });
    expect(JSON.parse(JSON.stringify(carrier))).toEqual(authorization);
    // Withdrawal reaches the next admission: this operation signs on, Home decides
    // each signed call, and a new carrier spends a new proof.
    live = false;
    expect(await carrier?.requesterHttpProjection?.createRequestHeaders({ effectActionId: 'projects.context.update',
      method: 'POST', path: '/v1/projects/account-rows/list', body: {} })).toMatchObject({
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
    });
    expect(await projectExternalActionRequesterHttpAuthorization({ authorization,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      target: authorization.binding.target, installationId: 'installation', privateKey: keys.secretKey })).toBeNull();
  });

  it('finishes an admitted own-Session workspace read and refuses the next read after access loss', async () => {
    const { createSessionNotificationContextFixture } = await import('@/testkit/backends/sessionFixtures');
    const { createTestMetadata } = await import('@/testkit/backends/sessionMetadata');
    const sessionId = 'caaaaaaaaaaaaaaaaaaaaaaaa';
    const session = { ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain',
      metadata: JSON.stringify(createTestMetadata({ machineId: 'machine', path: '/workspace' })) };
    let live = true;
    let homeUnavailable = false;
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (new URL(url).pathname === `/v2/sessions/${sessionId}`) {
        if (homeUnavailable) throw new axios.AxiosError('Home unavailable', 'ECONNRESET');
        return { status: 200, data: { session } };
      }
      if (url.endsWith('/v1/account/encryption')) {
        live = false;
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      }
      throw new Error(`Unexpected workspace read: ${new URL(url).pathname}`);
    });
    const projected = await projectRequesterAccountActionAuthorization({ authorization,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob-ordinary', encryption: null }, async () => live) });
    const reader = projected?.requesterAccountProjection;
    if (!reader?.readOwnSessionWorkspace) throw new Error('Expected admitted workspace reader');
    const request = { sessionId, machineId: 'machine', currentMachineHost: 'test-host', currentMachineHomeDir: '/tmp' };
    const cancelled = new AbortController();
    cancelled.abort();
    const before = reads.mock.calls.length;
    expect(await reader.readOwnSessionWorkspace({ ...request, signal: cancelled.signal })).toBeNull();
    expect(reads.mock.calls).toHaveLength(before);
    homeUnavailable = true;
    await expect(reader.readOwnSessionWorkspace(request)).rejects.toMatchObject({ code: 'project_requester_home_unavailable' });
    homeUnavailable = false;
    expect(await reader.readOwnSessionWorkspace(request)).toEqual({ rootPath: '/workspace' });
    const sessionReads = () => reads.mock.calls.filter(([url]) => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`);
    const admittedReads = sessionReads().length;
    expect(await reader.readOwnSessionWorkspace(request)).toBeNull();
    expect(sessionReads()).toHaveLength(admittedReads);
  });

  it('finishes an admitted requester Artifact read at its original Home and refuses the next read after access loss', async () => {
    const artifactId = '11111111-1111-4111-8111-111111111111';
    let live = true;
    let loseAdmissionDuringRead = false;
    let homeUnavailable = false;
    const header = { kind: 'prompt_doc.v2', title: 'Bob private doc' };
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/access/grants')) return { status: 200, data: { artifactId, ownerAccountId: 'bob', access: 'owner', grants: [] } };
      if (homeUnavailable) throw new axios.AxiosError('Home unavailable', 'ECONNRESET');
      if (loseAdmissionDuringRead) live = false;
      return { status: 200, data: { id: artifactId, ownerAccountId: 'bob', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: 'private body' }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const projected = await projectRequesterAccountActionAuthorization({ authorization,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob-ordinary', encryption: null }, async () => live) });
    if (!projected?.requesterAccountProjection) throw new Error('Expected admitted reader');
    const ref = { kind: 'doc' as const, serverId: 'home-profile', artifactId };
    const opened = await projected.requesterAccountProjection.readArtifact(ref);
    expect(opened).toMatchObject({ artifactId, header,
      promptLibraryArtifact: { id: artifactId, header, body: 'private body', revision: { headerVersion: 1, bodyVersion: 1 } } });
    expect(opened).not.toHaveProperty('document');
    expect(reads.mock.calls.every(([url, config]) => String(url).startsWith('https://requester-home.test/')
      && config?.headers?.Authorization === 'Bearer bob-ordinary')).toBe(true);
    homeUnavailable = true;
    await expect(projected.requesterAccountProjection.readArtifact(ref))
      .rejects.toMatchObject({ code: 'project_requester_home_unavailable' });
    homeUnavailable = false;
    loseAdmissionDuringRead = true;
    expect(await projected.requesterAccountProjection.readArtifact(ref)).toMatchObject({ artifactId, header });
    const artifactReads = () => reads.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/v1/artifacts/'));
    const admittedReads = artifactReads().length;
    expect(await projected.requesterAccountProjection.readArtifact(ref)).toBeNull();
    expect(artifactReads()).toHaveLength(admittedReads);
  });

  function createPreparedDeploymentFixture(options: Readonly<{ serverId: string; artifactId: string }>) {
    const receipt = createDeploymentReceiptDetailV1();
    const input = DeploymentDeployActionInputV1Schema.parse({ serverId: options.serverId,
      environmentId: receipt.deployment.environmentId, targetLinkId: receipt.deployment.targetLinkId,
      expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: receipt.deployment.requestKey,
      contentArtifactId: options.artifactId, contentHeaderVersion: 1, contentBodyVersion: 1 });
    return { input, artifact: { artifactId: options.artifactId,
      header: createDeploymentReceiptArtifactHeaderV1('Deployment', receipt.content),
      body: JSON.stringify(receipt.content), revision: { headerVersion: 1, bodyVersion: 1 } } };
  }

  it.each(['registries.updates.check', 'projects.sources.update', 'projects.setup.set', ACTION_INVOKE_ACTION_ID_V1] as const)(
    'opens %s content through its unchanged signed requester proof without an ambient bearer', async actionId => {
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const candidate = createPreparedDeploymentFixture({ serverId: 'stable-home', artifactId });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
      ...authorization.binding, actionId,
      ...(actionId === 'registries.updates.check'
        ? { registryAppUpdateAdmission: { environments: [{ environmentId: 'staging', expectedRevision: 1 }] } } : {}),
      ...(actionId === ACTION_INVOKE_ACTION_ID_V1 ? {
        deploymentReadAdmission: {
          actionId,
          action: parseQualifiedPluginActionId(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1),
          telemetryCollector: { serverId: 'stable-home', environmentIds: [candidate.input.environmentId] },
        },
        deploymentTelemetryRead: [{ environmentId: candidate.input.environmentId, revision: 1, capabilities: { metrics: true } }],
      } : {}),
    } });
    const sourceScope = actionId === 'projects.sources.update'
      ? { projectSourceId: 'source', projectSourcePatch: { audience: [] } } : {};
    const artifactPath = `/v1/artifacts/${artifactId}${sourceScope.projectSourceId ? '?projectSourceId=source' : ''}`;
    let live = true;
    vi.spyOn(axios, 'post').mockImplementation(async url => {
      expect(String(url)).toBe(`https://requester-home.test/v1/actions/${actionId}/execution-authorization/verify`);
      return { status: live ? 200 : 403, data: live ? { ok: true } : {} };
    });
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url !== `https://requester-home.test${artifactPath}`) throw new Error('unexpected_app_content_read');
      return { status: 200, data: { id: artifactId, ownerAccountId: 'bob', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent(candidate.artifact.header),
        body: encodePlainArtifactStoredContent({ body: candidate.artifact.body }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const keys = installationKeyPairFixture();
    const signed = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      target: root.binding.target, installationId: 'installation', privateKey: keys.secretKey, isCurrent: async () => live });
    if (!signed) throw new Error('signed_registry_read_required');
    const projected = await projectRequesterAccountActionAuthorization({ authorization: signed,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob-ordinary', encryption: null }, async () => live) });
    if (!projected?.requesterAccountProjection) throw new Error('registry_account_projection_required');
    const ref = { kind: 'doc' as const, serverId: 'home-profile', artifactId };
    expect(await projected.requesterAccountProjection.readArtifact(ref, { ...sourceScope, authorization: projected })).toMatchObject({
      document: { artifactId, header: candidate.artifact.header, body: candidate.artifact.body },
    });
    const contentReads = () => reads.mock.calls.filter(([url]) => String(url).includes('/v1/artifacts/'));
    expect(contentReads()).toHaveLength(1);
    const headers = contentReads()[0]?.[1]?.headers;
    expect(headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
    expect(headers).not.toHaveProperty('Authorization');
    const count = contentReads().length;
    expect(await projected.requesterAccountProjection.readArtifact(ref, sourceScope)).toBeNull();
    live = false;
    expect(await projected.requesterAccountProjection.readArtifact(ref, { ...sourceScope, authorization: projected })).toBeNull();
    expect(contentReads()).toHaveLength(count);
  });

  it.each(['machines.setup.plan', 'machines.setup.apply'] as const)(
    'opens the admitted %s candidate and Environment documents only through the unchanged signed proof', async actionId => {
    const candidate = createPreparedDeploymentFixture({ serverId: 'stable-home',
      artifactId: '11111111-1111-4111-8111-111111111111' });
    const environmentContent = createDeploymentEnvironmentV1().content;
    if (environmentContent.t !== 'plain') throw new Error('plain_environment_fixture_required');
    const environmentArtifact = { artifactId: '22222222-2222-4222-8222-222222222222',
      header: DeploymentEnvironmentArtifactHeaderV1Schema.parse({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }),
      body: JSON.stringify(environmentContent.v), revision: { headerVersion: 1, bodyVersion: 1 } };
    const target = { homeId: 'stable-home', machineId: 'runtime', sources: [{ kind: 'direct', setup: {} }],
      ...(actionId === 'machines.setup.apply' ? { desiredRevision: 0, recipePlans: [] } : {}),
      appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: 'deployments.deploy', input: candidate.input }] };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization, binding: {
      ...authorization.binding, actionId,
      deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId,
        { homeId: 'stable-home', machineId: 'machine', targets: [target] }),
    } });
    expect(root.binding.deploymentPreparationAdmission).toMatchObject({ operation: 'setup', deployments: [{
      candidate: { contentArtifactId: candidate.artifact.artifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
    }] });
    const keys = installationKeyPairFixture();
    let live = true;
    vi.spyOn(axios, 'post').mockImplementation(async url => {
      expect(String(url)).toBe(`https://requester-home.test/v1/actions/${actionId}/execution-authorization/verify`);
      return { status: live ? 200 : 403, data: live ? { ok: true } : {} };
    });
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      const artifact = [candidate.artifact, environmentArtifact].find(value => url === `https://requester-home.test/v1/artifacts/${value.artifactId}`);
      const headers = config?.headers;
      // Preserve Home's ordinary Account read as well: the regression must
      // expose the projector dropping an available document, not fixture denial.
      const ordinary = headers?.Authorization === 'Bearer bob-ordinary';
      if (!artifact || !live || !ordinary && (headers?.Authorization !== undefined
        || headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] !== root.token
        || !verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: actionId,
          target: root.binding.target, installationId: 'installation', requestId: root.binding.requestId,
          method: 'GET', path: `/v1/artifacts/${artifact.artifactId}`,
          signature: String(headers?.['x-happier-action-machine-signature'] ?? ''), publicKey: keys.publicKey })))
        return { status: 403, data: {} };
      return { status: 200, data: { id: artifact.artifactId, ownerAccountId: 'bob', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent(artifact.header), body: encodePlainArtifactStoredContent({ body: artifact.body }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ...artifact.revision, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const signed = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      target: root.binding.target, installationId: 'installation', privateKey: keys.secretKey, isCurrent: async () => live });
    if (!signed) throw new Error('signed_setup_required');
    const projected = await projectRequesterAccountActionAuthorization({ authorization: signed,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob-ordinary', encryption: null }, async () => live) });
    if (!projected?.requesterAccountProjection) throw new Error('setup_account_projection_required');
    const reader = projected.requesterAccountProjection;
    const ref = { kind: 'doc' as const, serverId: 'home-profile', artifactId: candidate.artifact.artifactId };
    const openedCandidate = await reader.readArtifact(ref, { authorization: projected });
    expect(openedCandidate).toMatchObject({ artifactId: candidate.artifact.artifactId });
    expect(readDeploymentReceiptArtifactV1({ contentArtifactId: candidate.artifact.artifactId,
      contentHeaderVersion: candidate.artifact.revision.headerVersion, contentBodyVersion: candidate.artifact.revision.bodyVersion },
    openedCandidate?.document ?? null))
      .toMatchObject({ ok: true });
    const openedEnvironment = await reader.readArtifact({ ...ref, artifactId: environmentArtifact.artifactId }, { authorization: projected });
    expect(readDeploymentEnvironmentArtifactV1({ contentArtifactId: environmentArtifact.artifactId,
      contentHeaderVersion: 1, contentBodyVersion: 1 }, openedEnvironment?.document ?? null)).toMatchObject({ ok: true });
    const artifactReads = () => reads.mock.calls.filter(([url]) => String(url).includes('/v1/artifacts/'));
    expect(artifactReads()).toHaveLength(2);
    for (const [, config] of artifactReads()) {
      expect(config?.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
      expect(config?.headers).not.toHaveProperty('Authorization');
    }
    expect(await reader.readArtifact({ ...ref, artifactId: '33333333-3333-4333-8333-333333333333' }, { authorization: projected })).toBeNull();
    const count = artifactReads().length;
    expect(await reader.readArtifact(ref)).toBeNull();
    expect(await reader.readArtifact(ref, { authorization: root })).toBeNull();
    const substituted = Object.defineProperty({ ...projected, token: 'another-root' }, 'requesterHttpProjection',
      { value: projected.requesterHttpProjection });
    expect(await reader.readArtifact(ref, { authorization: substituted })).toBeNull();
    live = false;
    expect(await reader.readArtifact(ref, { authorization: projected })).toBeNull();
    expect(artifactReads()).toHaveLength(count);
  });

  it('supplies Bob private-row crypto on the existing carrier without serializing private ports', async () => {
    const secret = new Uint8Array(32).fill(7);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'e2ee', version: 1,
      signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1 } });
    const result = await projectRequesterAccountActionAuthorization({ authorization,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob-ordinary', encryption: { type: 'legacy', secret } }) });
    const projection = result?.requesterAccountProjection;
    expect(projection).toBeDefined();
    const key = { kind: 'project-organization', serverId: 'home-profile', projectKey: 'project' } as const;
    const payload = { key, value: { pinned: true } };
    const sealed = projection!.projectAccountRowCipher.seal!(payload);
    expect(createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret },
      randomBytes: length => new Uint8Array(length) }).open(key, sealed)).toEqual(payload);
    expect(() => createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
      randomBytes: length => new Uint8Array(length) }).open(key, sealed)).toThrow();
    expect(JSON.parse(JSON.stringify(result))).toEqual(authorization);
    expect(ExternalActionExecutionAuthorizationV1Schema.parse(result)).toEqual(authorization);
    expect(await projection!.readArtifact({ kind: 'doc', serverId: 'another-home', artifactId: 'artifact' })).toBeNull();
  });

  it('opens pre-recovery Project organization rows for an admitted requester holding the replacement key', async () => {
    const homeId = 'srv_project_projection';
    const accountId = 'bob';
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const bearer = fixtureAccountToken(accountId);
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: account.currentness });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, _body, config) => {
      expect(url).toBe(`https://requester-home.test${ACCOUNT_RECOVERY_HISTORY_PATH_V1}`);
      expect(config?.headers?.Authorization === `Bearer ${bearer}`).toBe(true);
      return { status: 200, data: account.history };
    });
    try {
      vi.stubGlobal('fetch', async (url: string) => {
        expect(new URL(url).pathname).toBe('/v1/features/authenticated');
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
      });
      const projected = await projectRequesterAccountActionAuthorization({
        authorization: { ...authorization, binding: { ...authorization.binding, serverIdentityId: homeId } }, serverIdentityId: homeId,
        bootstrap: bootstrap({ token: bearer, encryption: { type: 'rotatedContent',
          contentRoot: account.contentRoot, recoveryLocator: account.locator } }),
      });
      const reader = projected?.requesterAccountProjection?.projectAccountRowCipher;
      if (!reader) throw new Error('Requester Project row reader was not admitted');
      const originalWriter = createProjectAccountRowCipherV1({ mode: 'e2ee',
        material: { type: 'legacy', secret: account.original },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        randomBytes: n => new Uint8Array(n).fill(5),
      });
      const rowKey = { kind: 'project-organization' as const, serverId: 'home-profile', projectKey: 'before' };
      const before = { key: rowKey, value: { environmentBindings: { v: 1 as const, bindings: {
        TOKEN: { ref: formatSharedSavedSecretRefV1('another-persons-secret'), revision: 3 },
      } } } };
      const after = { key: { ...rowKey, projectKey: 'after' }, value: { label: 'After' } };
      const rows = [{ key: before.key, content: originalWriter.seal(before) },
        { key: after.key, content: reader.seal!(after) }];
      await expect(Promise.resolve().then(() => reader.openStoredRows
        ? reader.openStoredRows(rows) : rows.map(row => reader.open(row.key, row.content)))).resolves.toEqual([before, after]);
      expect(post).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it('refuses wrong requester, Home, installation and lost admission before opening any private content', async () => {
    const read = vi.spyOn(axios, 'get');
    const admitted = bootstrap({ token: 'bob', encryption: null });
    for (const binding of [
      { ...authorization.binding, accountId: 'alice' },
      { ...authorization.binding, installationId: 'replaced' },
      { ...authorization.binding, machineId: 'another-machine' },
    ]) {
      expect(await projectRequesterAccountActionAuthorization({ authorization: { ...authorization, binding },
        serverIdentityId: 'stable-home', bootstrap: admitted })).toBeNull();
    }
    expect(await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId: 'another-home', bootstrap: admitted })).toBeNull();
    expect(await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId: 'stable-home',
      bootstrap: bootstrap(admitted.credentials, async () => false) })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('does not turn missing E2EE material into plaintext, or expose a read that loses current admission', async () => {
    let live = true;
    vi.spyOn(axios, 'get').mockImplementation(async () => {
      live = false;
      return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1 } };
    });
    expect(await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId: 'stable-home',
      bootstrap: bootstrap({ token: 'bob', encryption: null }, async () => live) })).toBeNull();
  });

  it('refuses private ports when the authenticated Account mode no longer matches the Home proof', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 2,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 2 } });
    const e2eeProof = { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'e2ee' as const } };
    expect(await projectRequesterAccountActionAuthorization({ authorization: e2eeProof,
      serverIdentityId: 'stable-home', bootstrap: bootstrap({ token: 'bob', encryption: null }) })).toBeNull();
  });

  it('reuses verified AccountSettingsContext on warm same-settingsVersion hits without fabricating defaults and invalidates when settingsVersion advances', async () => {
    const reads: string[] = [];
    let currentSettingsVersion = 4;
    let outputReadDisabled = true;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      reads.push(path);
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: currentSettingsVersion,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v2/account/settings') {
        return {
          status: 200,
          data: {
            content: {
              t: 'plain',
              v: {
                actionsSettingsV1: {
                  v: 1,
                  actions: {
                    'projects.execution.output.read': { enabled: !outputReadDisabled },
                  },
                },
              },
            },
            version: currentSettingsVersion,
          },
        };
      }
      throw new Error(`Unexpected HTTP read ${path}`);
    });
    const observationAuth = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'obs-projects.execution.output.read',
      binding: {
        accountId: 'bob',
        custodianAccountId: 'alice',
        authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: 'plain',
        serverIdentityId: 'stable-home',
        machineId: 'machine',
        installationId: 'installation',
        actionId: 'projects.execution.output.read',
        requestId: 'req-projects.execution.output.read-1',
        requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine' },
      },
    });
    const credentials: StoredCredentials = { token: 'bob-verified-settings-cache', encryption: null };

    // 1. Cold admission fetches real /v2/account/settings (never fabricates empty defaults) and enforces disabled actionsSettingsV1.
    const cold = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: observationAuth,
      credentials,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      purpose: { kind: 'external_action' },
      isCurrent: async () => true,
    });
    expect(cold).not.toBeNull();
    try {
      expect(reads.filter(p => p === '/v2/account/settings')).toHaveLength(1);
      expect(cold!.accountSettingsContext!.source).toBe('network');
      expect(cold!.accountSettingsContext!.settingsVersion).toBe(4);
      expect(cold!.accountSettingsContext!.settings.actionsSettingsV1?.actions['projects.execution.output.read']?.enabled).toBe(false);
    } finally {
      await cold?.dispose();
    }

    // 2. Warm same-settingsVersion admission (even on a different action) skips /v2/account/settings while preserving real actionsSettingsV1.
    reads.length = 0;
    const warm = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...observationAuth, binding: { ...observationAuth.binding, requestId: 'req-projects.execution.output.read-2' } },
      credentials,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      purpose: { kind: 'external_action' },
      isCurrent: async () => true,
    });
    expect(warm).not.toBeNull();
    try {
      expect(reads).toEqual(['/v1/account/profile', '/v1/account/encryption/currentness']);
      expect(warm!.accountSettingsContext!.source).toBe('network');
      expect(warm!.accountSettingsContext!.settingsVersion).toBe(4);
      expect(warm!.accountSettingsContext!.settings.actionsSettingsV1?.actions['projects.execution.output.read']?.enabled).toBe(false);
    } finally {
      await warm?.dispose();
    }

    // 3. Advancing currentness.settingsVersion invalidates the cache and fetches fresh /v2/account/settings.
    reads.length = 0;
    currentSettingsVersion = 5;
    outputReadDisabled = false;
    const refreshed = await requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...observationAuth, binding: { ...observationAuth.binding, requestId: 'req-projects.execution.output.read-3' } },
      credentials,
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      purpose: { kind: 'external_action' },
      isCurrent: async () => true,
    });
    expect(refreshed).not.toBeNull();
    try {
      expect(reads.filter(p => p === '/v2/account/settings')).toHaveLength(1);
      expect(refreshed!.accountSettingsContext!.source).toBe('network');
      expect(refreshed!.accountSettingsContext!.settingsVersion).toBe(5);
      expect(refreshed!.accountSettingsContext!.settings.actionsSettingsV1?.actions['projects.execution.output.read']?.enabled).toBe(true);
    } finally {
      await refreshed?.dispose();
    }

    // 4. Mode mismatch still fails closed even with a warm cache entry.
    await expect(requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...observationAuth, binding: { ...observationAuth.binding, accountEncryptionMode: 'e2ee' } },
      credentials: { token: 'bob-verified-settings-cache', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      purpose: { kind: 'external_action' },
      isCurrent: async () => true,
    })).resolves.toBeNull();
  });

  it('parallelizes encryption_currentness and accountSettings after profile admission and re-fetches settings only if version lags behind currentness', async () => {
    let releaseCurrentness!: () => void;
    const currentnessHeld = new Promise<void>(resolve => { releaseCurrentness = resolve; });
    let currentnessResolved = false;
    let settingsStartedBeforeCurrentnessResolved = false;
    let settingsCalls = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
      if (path === '/v1/account/encryption/currentness') {
        await currentnessHeld;
        currentnessResolved = true;
        return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 5,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
      }
      if (path === '/v2/account/settings') {
        settingsCalls += 1;
        if (!currentnessResolved && settingsCalls === 1) settingsStartedBeforeCurrentnessResolved = true;
        // First parallel read returns stale version 4 (< 5), proving the authoritative version-floor re-read triggers.
        return { status: 200, data: { content: { t: 'plain', v: {} }, version: settingsCalls === 1 ? 4 : 5 } };
      }
      throw new Error(`Unexpected HTTP read ${path}`);
    });
    const pending = requesterAccountOwner.admitRequesterAccountActionContext({
      authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'plain' } },
      credentials: { token: 'bob-parallel-settings', encryption: null },
      serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
      isCurrent: async () => true,
    });
    await vi.waitFor(() => expect(settingsStartedBeforeCurrentnessResolved).toBe(true));
    releaseCurrentness();
    const admitted = await pending;
    try {
      expect(admitted?.accountSettingsContext!.settingsVersion).toBe(5);
      expect(settingsCalls).toBe(2);
    } finally {
      await admitted?.dispose();
    }
  });
});

it('admits a rotated Account paired with only its current root and refuses a stale root', async () => {
  const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  const fingerprintOf = async (root: Uint8Array) => computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(root));
  const contentRoot = new Uint8Array(32).fill(81);
  const settingsContent = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), kind: 'account_settings',
    material: { type: 'contentRoot', contentRoot }, payload: {}, randomBytes: nacl.randomBytes }) };
  // The Home keeps advertising the stable predecessor fingerprint after rotation.
  const currentness = { mode: 'e2ee', version: 1, settingsVersion: 1, accountScopedWriteV2At: 1, accountScopedResealComplete: true,
    signingKeyFingerprint: 'bob-signing', updatedAt: 1, rotatedContentKeyFingerprint: await fingerprintOf(contentRoot),
    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(82)).publicKey) };
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: settingsContent, version: 1 } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
    throw new Error('Unexpected rotated requester read');
  });
  const admit = (token: string, root: Uint8Array) => requesterAccountOwner.admitRequesterAccountActionContext({
    authorization: { ...authorization, binding: { ...authorization.binding, accountEncryptionMode: 'e2ee' } },
    // Terminal pairing after rotation provisions only the current root (`rotatedContent`), never predecessor material.
    credentials: { token, encryption: { type: 'rotatedContent', contentRoot: root, recoveryLocator: new Uint8Array(32).fill(83) } },
    serverId: 'home-profile', serverIdentityId: 'stable-home', serverHttpBaseUrl: 'https://requester-home.test',
    isCurrent: async () => true,
  });
  const admitted = await admit('bob-rotated-current', contentRoot);
  try {
    expect(admitted, 'current rotated custody').not.toBeNull();
  } finally { await admitted?.dispose(); }
  expect(await admit('bob-rotated-stale', new Uint8Array(32).fill(84)), 'stale rotated custody').toBeNull();
});
