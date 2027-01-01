import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios, { AxiosHeaders, type AxiosRequestConfig } from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';

import { createActionExecutor, openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { wrapApiTokenEncryptionAccessV1, wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { projectInstalledCredentialsForCall } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { executeExternalAction } from './executeExternalAction';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

afterEach(() => { vi.restoreAllMocks(); });

const accountId = 'catalog-owner';
const serverIdentityId = 'srv_catalog';
const credentialId = '11111111-1111-4111-8111-111111111111';
const machineId = 'catalog-machine';
const installationId = 'catalog-installation';
const serverHttpBaseUrl = 'https://catalog-home.test';
const target = { kind: 'machine', machineId } as const;
const agentTargetKey = 'agent:happier.agent.opencode/opencode';
const connectionId = 'pc_catalog';
const reads = [
  { actionId: 'providers.connections.describe', input: { connectionId }, result: {
    status: 'success', connections: [], available: [], discoveryCandidates: [], diagnosticsTruncated: false,
    diagnostics: [], availableTruncated: false,
  } },
  { actionId: 'providers.models.list', input: { connectionId }, result: {
    status: 'success', connectionId, connectionRevision: 7, manualModelPolicy: 'catalog-only',
    modelLoadAction: 'descriptor_absent', models: [],
  } },
  { actionId: 'providers.models.projection', input: { sourceConnectionId: connectionId, mode: 'management', agentTargetKey },
    result: { status: 'success', agentTargetKey, groups: [] } },
] as const;

async function sendCatalogRead(
  read: typeof reads[number],
  accessVersion: 1 | 2,
  recipient: 'owner' | 'independent' | 'wrong-operand',
) {
  const custodianAccountId = recipient === 'independent' ? 'independent-machine-owner' : accountId;
  const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
  const contentPrivateKey = new Uint8Array(32).fill(9);
  const contentRoot = new Uint8Array(32).fill(51);
  const wrappingSecret = new Uint8Array(32).fill(3);
  const dataKey = tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey);
  const contentPublicKey = encodeBase64(dataKey.publicKey);
  const pins = { serverIdentityId, accountId, tokenId: credentialId, contentPublicKey };
  const encryptionAccess = accessVersion === 1
    ? wrapApiTokenEncryptionAccessV1({ context: pins, wrappingSecret, contentPrivateKey, randomBytes: tweetnacl.randomBytes })
    : await wrapApiTokenEncryptionAccessV2({ context: { ...pins,
      accountXWingPublicKey: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url') },
      wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes });
  const selectedMachine = recipient === 'wrong-operand' ? 'different-machine' : machineId;
  const binding = { serverIdentityId, accountId, credentialId, actionId: read.actionId, requestId: 'catalog-read', target };
  // An independent installation can open its own recipient frame, which is not the PAT owner's Account frame.
  const material = recipient === 'independent'
    ? { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(21) }
    : accessVersion === 1 ? { type: 'dataKey' as const, machineKey: contentPrivateKey }
      : { type: 'contentRoot' as const, contentRoot };
  const installedEncryption = { type: 'dataKey' as const,
    machineKey: recipient === 'independent' ? new Uint8Array(32).fill(21) : contentPrivateKey,
    publicKey: dataKey.publicKey, ...(recipient === 'independent' ? {} : { contentRoot }),
  };
  const envelope = sealExternalActionRequestV2({
    binding, material, input: { ...read.input, machineId: selectedMachine }, randomBytes: tweetnacl.randomBytes,
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
    writePolicy: recipient === 'independent' ? 'invocation' : admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accessVersion === 2 ? 1 : null }),
    // Even a caller that manually includes this wrapper cannot spend it for a different recipient.
    apiTokenContentAccess: { contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url') },
  });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1, token: 'catalog-home-proof', binding: { ...binding, principalId: accountId, custodianAccountId,
      grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'e2ee', machineId, installationId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
  });
  const verifyMachineSignature = (path: string, body: unknown, headers: AxiosRequestConfig['headers']) => {
    const signed = AxiosHeaders.from(headers);
    expect(signed.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(authorization.token);
    expect(signed.get('Authorization')).toBeUndefined();
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: read.actionId,
      target, installationId, requestId: binding.requestId, method: 'POST', path, body,
      publicKey: installation.publicKey, signature: String(signed.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
  };
  // Substitute Home HTTP. The daemon verifies the admitted envelope, signs the
  // two Home requests, opens token custody, and derives the real Action context.
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    expect(path).toBe(`/v1/actions/${read.actionId}/execution-authorization/verify`);
    expect(body).toMatchObject({ binding: authorization.binding });
    verifyMachineSignature(path, body, options?.headers);
    return { status: 200, data: { ok: true } };
  });
  const accessRead = vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(config.url!).pathname;
    expect(path).toBe('/v1/auth/api-tokens/encryption-access');
    verifyMachineSignature(path, config.data, config.headers);
    return { status: 200, data: { v: 1, accountId, tokenId: credentialId, encryptionAccess } };
  });
  let successfulMachineReads = 0;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    readActionsSettings: () => ({ v: 1, actions: {} }),
    providerActionExecute: createProviderActionExecuteV1({
      assertCurrent: context => context.signal?.throwIfAborted(),
      setDefault: async () => { throw new Error('Unexpected Provider write'); },
      // The exact-Machine RPC is the second external boundary. Observe the
      // same production key admission the daemon applies before creating its executor.
      rpc: async ({ machineId: resolvedMachineId, request, context }) => {
        expect(resolvedMachineId).toBe(machineId);
        expect(request.actionId).toBe(read.actionId);
        const installed = { token: 'installed-sign-in', encryption: installedEncryption };
        const projected = projectInstalledCredentialsForCall(installed, context.externalActionExecutionAuthorization);
        if (projected.encryptionUnavailable) throw createActionExecuteFailureError(projected.encryptionUnavailable);
        expect(projected.encryption).toBe(installed.encryption);
        successfulMachineReads += 1;
        return read.result;
      },
    }),
  });
  const result = await executeExternalAction({
    receivingCustody: {
      ...testAccountActionCustody,
      readInstalledAccountKeys: async () => ({ token: 'installed-sign-in', encryption: installedEncryption }),
    },
    actionId: read.actionId, envelope, executionAuthorization: authorization,
    principal: { accountId, principalId: accountId, credentialId, authority: 'account_automation', grant: API_TOKEN_FULL_GRANT_V1 },
    currentAccountId: custodianAccountId, currentMachineId: machineId, currentServerId: serverIdentityId,
    currentServerHttpBaseUrl: serverHttpBaseUrl, currentInstallationId: installationId,
    externalActionMachineRequestPrivateKey: installation.secretKey,
    verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
      privateKey: installation.secretKey, installationId, serverHttpBaseUrl }),
    resolveEncryption: async () => ({ serverIdentityId, material, accountContentEncryption: installedEncryption,
      resolveAuthenticatedOwnAccountId: async () => custodianAccountId }),
    resolveTarget: async request => request.target ?? target,
    executor,
  });
  if (result.kind !== 'response' || result.response.v !== 2) throw new Error(`Expected protected response, got ${JSON.stringify(result)}`);
  return {
    result: openExternalActionResponseV2({ envelope: result.response, binding, material, request: envelope }),
    accessReads: accessRead.mock.calls.length, successfulMachineReads,
  };
}

it.each(reads)('opens $actionId from the Account-root frame without looking up the token wrapper', async read => {
  expect(await sendCatalogRead(read, 2, 'owner')).toMatchObject({
    result: { ok: true, result: read.result }, accessReads: 0, successfulMachineReads: 1,
  });
});

it('opens content for a full token while the Account still waits for an older computer', async () => {
  expect(await sendCatalogRead(reads[1], 1, 'owner')).toMatchObject({
    result: { ok: true, result: reads[1].result }, accessReads: 0, successfulMachineReads: 1,
  });
});

it('does not open the PAT owner’s Account through an independent recipient', async () => {
  expect(await sendCatalogRead(reads[1], 2, 'independent')).toMatchObject({
    result: { ok: false, errorCode: 'client_required', details: { requiredFact: 'api_token_encryption_access' } },
    accessReads: 0, successfulMachineReads: 0,
  });
});

it('refuses a Provider operand for a different Machine despite the own signed target', async () => {
  expect(await sendCatalogRead(reads[1], 2, 'wrong-operand')).toMatchObject({
    result: { ok: false, errorCode: 'target_not_local' }, accessReads: 0, successfulMachineReads: 0,
  });
});
