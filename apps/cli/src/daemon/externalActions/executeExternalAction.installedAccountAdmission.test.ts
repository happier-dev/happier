import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionExecutionAuthorizationBindingV1,
  openExternalActionResponseV2,
  sealExternalActionRequestV2,
} from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectManagedCreationContinuationV1, sealManagedControllerActionCodecV1, sealManagedCreationActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { admitCliReportedAccountMode } from '@/api/client/accountModeAdmission';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readOwnInstallationRecipient } from './openInstalledControllerCodec';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction, type ExternalActionExecutor } from './executeExternalAction';

const accountId = 'installed-account';
const serverIdentityId = 'srv_home';
const target = { kind: 'machine', machineId: 'target-machine' } as const;
const installationId = 'target-installation';
const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
const contentRoot = new Uint8Array(32).fill(3);
const credentials = { token: 'installed', encryption: {
  type: 'rotatedContent' as const, contentRoot, recoveryLocator: new Uint8Array(32).fill(5),
} };
const authentication = { kind: 'account', tokenEpoch: 0 } as const;

function receiver() {
  const execute = vi.fn<ExternalActionExecutor['execute']>().mockResolvedValue({ ok: true, result: { machines: [] } });
  return {
    execute,
    input: {
      currentMachineId: target.machineId, currentAccountId: accountId, currentInstallationId: installationId,
      currentServerId: serverIdentityId, externalActionMachineRequestPrivateKey: installation.secretKey,
      // The local fixture supplies Home's currentness decision and the installed credential read.
      verifyExecutionAuthorization: async () => true,
      receivingCustody: {
        kind: 'account' as const,
        readInstalledAccountKeys: async () => credentials,
        admitPlainOwnAccount: async () => { await admitCliReportedAccountMode('plain', credentials); },
      },
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: { execute },
    },
  };
}

describe('installed Account admission at Action dispatch', () => {
  it('refuses a Plain-mode call for the installed encrypted Account even without an API token', async () => {
    const { input, execute } = receiver();
    const actionId = 'machines.managed.list';
    const requestId = 'plain-mode-account-action';
    const envelope = { v: 1 as const, input: { homeId: serverIdentityId }, requestId, target };
    const principal = { accountId, authority: 'present_user', authentication } as const;
    const binding = { accountId, custodianAccountId: accountId, authentication,
      accountEncryptionMode: 'plain', serverIdentityId, actionId, requestId, target, machineId: target.machineId,
      installationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } satisfies ExternalActionExecutionAuthorizationBindingV1;
    const result = await executeExternalAction({ ...input, actionId, principal, envelope,
      executionAuthorization: { v: 1, token: 'home-authorization', binding } });
    expect(result).toMatchObject({ kind: 'response', response: {
      execution: { ok: false, errorCode: 'account_mode_downgrade_unverified' },
    } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses an own Workflow start with only an invocation key', async () => {
    const { input, execute } = receiver();
    const actionId = 'workflow.run.start';
    const requestId = 'workflow-start';
    const material = { type: 'dataKey', machineKey: new Uint8Array(32).fill(11) } as const;
    const frame = { serverIdentityId, accountId, authentication, actionId, requestId, target } as const;
    const envelope = sealExternalActionRequestV2({ binding: frame, material, writePolicy: 'invocation',
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes,
      input: { source: { kind: 'saved', definitionId: 'saved-workflow' } },
    });
    const binding = { ...frame, custodianAccountId: accountId, machineId: target.machineId, installationId,
      accountEncryptionMode: 'e2ee', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) } satisfies ExternalActionExecutionAuthorizationBindingV1;
    const result = await executeExternalAction({ ...input, actionId, envelope,
      principal: { accountId, authority: 'present_user', authentication },
      executionAuthorization: { v: 1, token: 'home-authorization', binding },
      resolveEncryption: async () => ({ serverIdentityId, material }),
    });
    expect(result).toMatchObject({ kind: 'response' });
    if (result.kind !== 'response') throw new Error(result.errorCode);
    expect(openExternalActionResponseV2({ envelope: result.response, request: envelope, binding: frame, material }))
      .toMatchObject({ ok: false, errorCode: 'account_key_proof_required' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a connected assistant command without a saved connection proof or content consent', async () => {
    const { input, execute } = receiver();
    const actionId = 'machines.command.run';
    const requestId = 'assistant-command';
    const envelope = { v: 1 as const, input: { command: 'printf test', machineId: target.machineId }, target, requestId };
    const connection = { accountId, principalId: 'assistant', credentialId: 'connection', grant: API_TOKEN_FULL_GRANT_V1 };
    const principal = { ...connection, authority: 'account_automation' as const };
    const binding = { ...connection, custodianAccountId: accountId, serverIdentityId, machineId: target.machineId,
      installationId, accountEncryptionMode: 'e2ee', homeMcp: true, actionId, requestId, target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } satisfies ExternalActionExecutionAuthorizationBindingV1;
    const result = await executeExternalAction({ ...input, actionId, principal, envelope,
      executionAuthorization: { v: 1, token: 'home-authorization', binding } });
    expect(result).toMatchObject({ kind: 'response', response: {
      execution: { ok: false, errorCode: 'client_required', details: { requiredFact: 'api_token_encryption_access' } },
    } });
    expect(execute).not.toHaveBeenCalled();
  });
});

function assistantConnection() {
  const credentialId = 'assistant-connection';
  const baseGrant = { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: 'https://home.test/mcp', scope: 'mcp:tools' } } as const;
  const proof = createRemoteAssistantConsentProofV2({
    accountContentRoot: contentRoot, serverIdentityId, accountId, tokenId: credentialId, grant: baseGrant,
  });
  return { accountId, principalId: 'assistant', credentialId,
    grant: { ...baseGrant, oauth: { ...baseGrant.oauth, encryptedContentProof: proof } } };
}

describe('approval routing for managed Actions', () => {
  const actionId = 'machines.managed.acquire';
  const acquire = { selection: { kind: 'preset', homeId: serverIdentityId, id: 'preset', revision: 1 },
    controller: { machineId: target.machineId, installationId } };

  it('keeps the normal approval policy for an assistant creating from its own preset', async () => {
    const { input, execute } = receiver();
    const envelope = { v: 1 as const, input: acquire, requestId: 'own-acquire', target };
    const connection = assistantConnection();
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-authorization', binding: {
      ...connection, custodianAccountId: accountId, serverIdentityId, actionId, requestId: envelope.requestId, target,
      machineId: target.machineId, installationId, accountEncryptionMode: 'e2ee', homeMcp: true, managedAcquireDelegation: true,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    await executeExternalAction({ ...input, actionId, envelope, executionAuthorization: authorization,
      principal: { ...connection, authority: 'account_automation' } });
    expect(execute).toHaveBeenCalledOnce();
    const context = execute.mock.calls[0]?.[2];
    expect(context?.surface).toBe('mcp');
    expect(context?.bypassApprovals).toBeUndefined();
    expect(context?.approvalProfileId).toBeUndefined();
  });

  it('uses the controller approval for a member creating from a delegated preset', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'delegated-preset-admission-', machineId: target.machineId }, async () => {
      const { input, execute } = receiver();
      const installed = await readOrCreateInstallationIdentity();
      const envelope = { v: 1 as const, input: acquire, requestId: 'delegated-acquire', target };
      const member = { accountId: 'team-member', authentication, authority: 'present_user' } as const;
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-authorization', binding: {
        accountId: member.accountId, authentication, custodianAccountId: accountId, serverIdentityId, actionId,
        requestId: envelope.requestId, target, machineId: target.machineId, installationId: installed.installationId, accountEncryptionMode: 'plain',
        admittedMachineRole: 'use', managedAcquireDelegation: true,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      const recipient = await readOwnInstallationRecipient(installed);
      const executionAuthorization = sealManagedControllerActionCodecV1({ ...recipient, authorization: root,
        material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(11) }, randomBytes: nacl.randomBytes });
      await executeExternalAction({ ...input, actionId, envelope, executionAuthorization, principal: member,
        currentInstallationId: installed.installationId, externalActionMachineRequestPrivateKey: decodeBase64(installed.privateKey, 'base64url') });
      expect(execute).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0]?.[2]).toMatchObject({ bypassApprovals: true, approvalProfileId: null });
    });
  });
});

describe('approval routing for native credential delivery', () => {
  const actionId = 'machines.managed.credentials.install';
  const delivery = { homeId: serverIdentityId, managedId: 'managed-machine', sessionId: 'session', bindingKey: 'binding',
    expectedResourceRevision: 1, expectedSourceRevision: 'source', expectedProviderTicket: 'ticket' };

  it('keeps the normal approval policy for an assistant releasing its own credential delivery', async () => {
    const { input, execute } = receiver();
    const envelope = { v: 1 as const, input: { ...delivery, operation: 'release' as const }, requestId: 'own-release', target };
    const connection = assistantConnection();
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-authorization', binding: {
      ...connection, custodianAccountId: accountId, serverIdentityId, actionId, requestId: envelope.requestId, target,
      machineId: target.machineId, installationId, accountEncryptionMode: 'e2ee', homeMcp: true,
      managedAdmission: { actionId, input: envelope.input }, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    await executeExternalAction({ ...input, actionId, envelope, executionAuthorization: authorization,
      principal: { ...connection, authority: 'account_automation' } });
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[2]?.bypassApprovals).toBeUndefined();
  });

  it('continues installing the selected credential after the assistant Session start was approved', async () => {
    const { input, execute } = receiver();
    const envelope = { v: 1 as const, input: delivery, requestId: 'spawn-install', target };
    const connection = assistantConnection();
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-authorization', binding: {
      ...connection, custodianAccountId: accountId, serverIdentityId, actionId, requestId: envelope.requestId, target,
      machineId: target.machineId, installationId, accountEncryptionMode: 'e2ee', homeMcp: true,
      managedAdmission: { actionId, input: delivery }, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      nativeCredentialSpawnChild: { requestId: 'approved-start', requestEnvelopeDigest: 'a'.repeat(43) },
    } });
    await executeExternalAction({ ...input, actionId, envelope, executionAuthorization: authorization,
      principal: { ...connection, authority: 'account_automation' } });
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[2]).toMatchObject({ bypassApprovals: true });
  });
});

describe('installed Account proof at codec dispatch', () => {
  it.each(['reviewed Setup leaf', 'managed Session continuation'] as const)('refuses an own %s without the Account proof', async (kind) => {
    await withConfiguredDaemonTestHome({ prefix: 'own-codec-admission-' }, async () => {
      const installed = await readOrCreateInstallationIdentity();
      const installationPrivateKey = decodeBase64(installed.privateKey, 'base64url');
      const recipient = await readOwnInstallationRecipient(installed);
      const { input, execute } = receiver();
      const creation = kind === 'managed Session continuation';
      const actionId = creation ? 'session.spawn_new' : 'machines.setup.apply';
      const requestId = 'installed-codec-request';
      const material = { type: 'dataKey', machineKey: new Uint8Array(32).fill(11) } as const;
      const frame = { serverIdentityId, accountId, authentication, actionId, requestId, target };
      const base = sealExternalActionRequestV2({ binding: frame, material, writePolicy: 'invocation',
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes,
        input: creation ? {
          executionTarget: { serverId: serverIdentityId, machineId: target.machineId },
          directory: { kind: 'managed' }, memoryEnabled: false,
          creationKey: 'fixture-session-key',
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
          connectedServices: { v: 2, bindingsByServiceId: {} },
        } : { homeId: serverIdentityId, machineId: target.machineId, targets: [{
          homeId: serverIdentityId, machineId: target.machineId, desiredRevision: 0, recipePlans: [],
          sources: [{ kind: 'direct', setup: {} }],
        }] },
      });
      const binding = { ...frame, custodianAccountId: accountId, machineId: target.machineId,
        installationId: installed.installationId, accountEncryptionMode: 'e2ee' as const, admittedMachineRole: 'manage' as const,
        ...(base.machineRuntimeDemand ? { machineRuntimeDemand: base.machineRuntimeDemand } : {}),
        ...(base.deploymentPreparationAdmission ? { deploymentPreparationAdmission: base.deploymentPreparationAdmission } : {}) };
      const workflowActionOrigin = { runId: 'reviewed-setup', requestId };
      let envelope = base;
      let executionAuthorization;
      if (creation) {
        const controller = { machineId: 'controller', installationId: 'controller-installation' };
        const parent = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-parent', binding: {
          ...binding, ...controller, target: { kind: 'machine', machineId: controller.machineId },
          actionId: 'machines.managed.acquire', custodianAccountId: 'preset-owner', requestEnvelopeDigest: 'a'.repeat(43),
        } });
        const continuation = { managedId: 'created-machine', creationRequestId: requestId, expectedIntentRevision: 1 };
        const xwing = { installationId: installed.installationId,
          installationXWingPublicKey: encodeBase64(recipient.installationXWing.publicKey, 'base64url') };
        envelope = sealManagedCreationActionCodecV1({
          authorization: parent, actionId: 'session.spawn_new', continuation, envelope: base, material,
          recipient: { ...xwing, machineId: target.machineId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installed) },
          kem: recipient.installationXWing.kem, randomBytes: nacl.randomBytes,
        });
        executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-child', binding: {
          ...binding, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          managedContinuation: projectManagedCreationContinuationV1(parent.binding, continuation),
        } });
      } else {
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-leaf', binding: {
          ...binding, workflowActionOrigin, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        executionAuthorization = sealManagedControllerActionCodecV1({ ...recipient, authorization, material, randomBytes: nacl.randomBytes });
      }
      const result = await executeExternalAction({ ...input, actionId, envelope, executionAuthorization,
        currentInstallationId: installed.installationId, externalActionMachineRequestPrivateKey: installationPrivateKey,
        principal: creation ? { accountId, authority: 'present_user', authentication }
          : { accountId, authority: 'account_automation', authentication, workflowActionOrigin },
      });
      if (result.kind !== 'response') throw new Error(JSON.stringify(result));
      expect(result).toMatchObject({ kind: 'response' });
      expect(openExternalActionResponseV2({ envelope: result.response, request: envelope, binding: frame, material }))
        .toMatchObject({ ok: false, errorCode: 'account_key_proof_required' });
      expect(execute).not.toHaveBeenCalled();
    });
  });
});
