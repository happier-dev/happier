import axios from 'axios';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import credentialAxios from '@/api/client/credentialAxios';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import * as installationStore from '@/daemon/identity/store';
import { retainPressedWorkflowMaterial } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

import { installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

import { createCliActionExecutor } from './createCliActionExecutor';

beforeAll(async () => {
  const lease = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}) }),
  });
  await lease.release();
});
afterAll(() => pluginReloadController.shutdown());

it('carries an admitted encrypted guest Workflow through the CLI requester projection', async () => {
  onTestFinished(() => { vi.restoreAllMocks(); });
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23));
  const ownerToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
  const serverId = 'home-profile';
  const serverIdentityId = 'srv_workflow_guest';
  const serverHttpBaseUrl = 'https://guest-workflow-projection.test';
  const installationId = 'owner-installation';
  const target = { kind: 'machine', machineId: 'owner-machine' } as const;
  const actionId = WORKFLOW_RUN_START_ACTION_ID_V1;
  const requestId = '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d';
  const input = { runId: requestId, source: { kind: 'inline', definition: { version: 1,
    blocks: [{ kind: 'wait', id: 'check', document: { text: 'Guest step', references: [], attachments: [] } }],
  } } };
  const confirmation = { actionId, requestId, accountId: 'guest', serverId: serverIdentityId, target,
    inputDigest: computeActionInputApprovalDigestV1(actionId, input) } as const;
  const person = { surface: 'ui', authority: 'present_user' } as const;
  const guestSecret = new Uint8Array(32).fill(72);
  const runDataKey = new Uint8Array(32).fill(45);
  const keys = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId: 'guest', accountSecret: guestSecret });
  const guestRecipient = keys.signedXWingRecipient.binding;
  const birth = {
    accountXWingPublicKey: encodeBase64(decodeBase64(guestRecipient.xWingDraft11Pk, 'base64url')),
    accountXWingPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(guestRecipient).bindingFingerprint,
    birth: {
      runDataKey: encodeBase64(runDataKey),
      dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run',
        contentRoot: deriveAccountContentRootV2(guestSecret), dataKey: runDataKey, randomBytes })),
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
    },
  };
  const authorization = sealManagedControllerActionCodecV1({
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-home-root', binding: {
      accountId: 'guest', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
      serverIdentityId, machineId: target.machineId, installationId, actionId, requestId, target,
      requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'e2ee', restrictedTarget: true, restrictedWorkflowStart: true,
      workflowRequesterConfirmation: { runId: requestId, inputDigest: confirmation.inputDigest,
        requesterDisclosure: { custodianAccountId: 'owner', effectiveAccessClass: 'restricted' } },
    } }),
    material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(35) },
    invocation: { ...person, caller: { kind: 'host' }, presentUserConfirmation: confirmation },
    restrictedWorkflowBirth: birth,
    ...installationRecipientFixture(installation), randomBytes,
  });
  const projected = await projectExternalActionRequesterHttpAuthorization({ authorization, serverId, serverIdentityId,
    serverHttpBaseUrl, target, installationId, privateKey: installation.secretKey, rootAdmitted: true });
  if (!projected) throw new Error('Expected the admitted requester transport');
  const admitted = retainVerifiedExternalActionRequester({ authorization: projected, isCurrent: async () => true });
  retainPressedWorkflowMaterial(admitted, { birth });

  const verify = async (url: string) => {
    if (String(url).endsWith('/verify')) return { status: 200, data: { ok: true } };
    throw new Error(`Unexpected Home POST ${url}`);
  };
  vi.spyOn(axios, 'post').mockImplementation(verify);
  vi.spyOn(credentialAxios, 'post').mockImplementation(verify);
  const currentness = vi.spyOn(credentialAxios, 'get').mockImplementation(async url => {
    if (String(url).endsWith('/v1/account/encryption/currentness')) {
      // The next owner refuses this Run's retained key after the guest's mode changes.
      return { status: 200, data: { mode: 'plain', version: 2, contentKeyFingerprint: null } };
    }
    throw new Error(`Unexpected Home GET ${url}`);
  });
  const executor = createCliActionExecutor({ token: ownerToken, credentials: { token: ownerToken, encryption: null },
    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId, serverIdentityId, serverHttpBaseUrl, runtimeActionMachineId: target.machineId,
    externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
    resolveServerFeaturesSnapshot: async () => ({ status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } },
        capabilities: { serverIdentity: { serverIdentityId } } }) }),
  });
  const context: RpcActionExecutorContext = { ...person, actionCaller: { kind: 'host' },
    actionRequestId: requestId, defaultSessionMachineId: target.machineId, externalActionTarget: target,
    externalActionExecutionAuthorization: admitted, verifyMachineAdmissionCurrent: async () => true,
    interactivePresentation: 'unavailable', callerPermissionMode: 'default', bypassApprovals: true,
    runtimeAccountId: 'guest', serverId, serverIdentityId, presentUserConfirmation: confirmation,
    externalActionContinuation: true, externalRequesterPolicy: { actionId, requestId, approvalRequired: false },
    verifiedExternalActionRequester: { authorization: admitted, isCurrent: async () => true },
  };
  const prepared = await executor.prepare(actionId, input, context);
  const outcome = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared;
  expect(currentness.mock.calls.map(([url]) => new URL(String(url)).pathname), JSON.stringify(outcome))
    .toContain('/v1/account/encryption/currentness');
});
