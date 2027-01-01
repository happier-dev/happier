import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as action } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';

import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createCliActionDeps } from './createCliActionDeps';

afterEach(() => vi.restoreAllMocks());

it('lists shared folders on the selected Home for the original Session requester', async () => {
  const actionId = action.list;
  const target = { kind: 'machine' as const, machineId: 'serving-machine' };
  const keys = installationKeyPairFixture();
  const serverHttpBaseUrl = 'https://shared-folders.test';
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-admission', binding: {
    accountId: 'requester', custodianAccountId: 'installer', authentication: { kind: 'account', tokenEpoch: 0 },
    serverIdentityId: 'home', machineId: target.machineId, installationId: 'installation',
    actionId, requestId: 'folder-list-request', target, accountEncryptionMode: 'plain',
    requestEnvelopeDigest: 'd'.repeat(43),
  } });
  const folder = { id: 'folder', name: 'Design', parentId: null, projectKey: 'design', ownerAccountId: 'owner', access: 'view' };
  let allowed = true;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    expect(url).toBe(serverHttpBaseUrl + '/v1/artifact-folders?projectKey=design');
    expect(options?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
    expect(options?.headers?.Authorization).toBeUndefined();
    const signature = options?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
    if (typeof signature !== 'string') throw new Error('Missing Machine signature');
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: actionId,
      method: 'GET', path: '/v1/artifact-folders?projectKey=design', signature,
      target, installationId: 'installation', requestId: authorization.binding.requestId, publicKey: keys.publicKey })).toBe(true);
    return allowed ? { status: 200, data: { folders: [folder] } }
      : { status: 403, data: { error: 'artifact_folder_access_forbidden' } };
  });
  const token = 'e30.eyJzdWIiOiJpbnN0YWxsZXIifQ.signature';
  const executor = createActionExecutor(createCliActionDeps({
    token, credentials: { token, encryption: null }, sessionId: 'session', mode: 'plain', ctx: null,
    serverId: 'profile', serverIdentityId: 'home', serverHttpBaseUrl,
    rawSession: { metadata: JSON.stringify(createTestMetadata()) },
    externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'installation',
  }));
  const context = {
    surface: 'agent' as const, serverId: 'profile', authority: 'account_automation' as const, defaultSessionId: 'session',
    actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    externalActionExecutionAuthorization: authorization, externalActionTarget: target,
  };
  await expect(executor.execute(actionId, { projectKey: 'design' }, context))
    .resolves.toEqual({ ok: true, result: { folders: [folder] } });
  allowed = false;
  await expect(executor.execute(actionId, { projectKey: 'design' }, context))
    .resolves.toMatchObject({ ok: false, errorCode: 'artifact_folder_access_forbidden' });
});

it.each(['cli', 'agent'] as const)('explains a protected item’s placement refusal to the %s caller', async surface => {
  const token = 'e30.eyJzdWIiOiJpbnN0YWxsZXIifQ.signature';
  const serverHttpBaseUrl = 'https://shared-folders.test';
  const request = vi.spyOn(axios, 'post').mockResolvedValue({
    status: 403, data: { error: 'artifact_folder_item_sharing_restricted' },
  });
  const executor = createActionExecutor(createCliActionDeps({
    token, credentials: { token, encryption: null }, sessionId: 'session', mode: 'plain', ctx: null,
    serverId: 'profile', serverIdentityId: 'home', serverHttpBaseUrl,
    rawSession: { metadata: JSON.stringify(createTestMetadata()) },
  }));
  await expect(executor.execute(action.previewPlacement, { artifactId: 'item', folderId: 'destination' }, {
    surface, serverId: 'profile', authority: 'account_automation', defaultSessionId: 'session',
  })).resolves.toMatchObject({
    ok: false, errorCode: 'artifact_folder_item_sharing_restricted',
    error: 'An item’s sharing rules don’t allow this change.',
  });
  expect(request).toHaveBeenCalledWith(
    serverHttpBaseUrl + '/v1/artifacts/item/folder/preview?includeAccessDowngrade=1',
    { folderId: 'destination' },
    expect.anything(),
  );
});
