import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import * as installationStore from '@/daemon/identity/store';
import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, expect, it, vi } from 'vitest';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { WorkspaceSyncTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createWorkspaceSyncTargetContent, openWorkspaceSyncTargetContent } from './workspaceSyncTargetContent';

beforeEach(() => {
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
});

it('opens later continuation requests only for the original reply recipient and route', async () => {
  const keys = installationKeyPairFixture();
  const destination = { machineId: 'target', installationId: 'installation', installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url') };
  const installation = { version: 1 as const, installationId: 'installation', createdAt: 1,
    publicKey: encodeBase64(keys.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
  const routing = WorkspaceSyncTargetRoutingV1Schema.parse({ v: 1, phase: 'remove', operationId: 'sync', accountServerId: 'home',
    targetMachineId: 'target', targetRootPath: '/checkout', targetContext: { machineAdmission: {
      actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'target', installationId: 'installation', role: 'manage',
      encryptionMode: 'plain' }, callerAuthority: 'present_user', workspaceWrites: 'allow' } });
  const method = 'target:remove';
  const source = createWorkspaceSyncTargetContent({ destination, recipient: installationRecipientFixture(keys), method, routing });
  const initial = await socketRpcCodec.encodeParams(source, { kind: 'remove' }, { method, callId: '11'.repeat(16) });
  const target = await openWorkspaceSyncTargetContent({ ciphertext: String(initial), installation, machineId: 'target', method, routing });
  expect(target).not.toBeNull();
  const later = await socketRpcCodec.encodeParams(source, { kind: 'review' }, { method, callId: '22'.repeat(16) });
  expect(await socketRpcCodec.decodeRequestParams(target!, later, method)).toEqual({ params: { kind: 'review' }, callId: '22'.repeat(16) });
  const foreign = createWorkspaceSyncTargetContent({ destination, recipient: installationRecipientFixture(keys), method, routing });
  const foreignFrame = await socketRpcCodec.encodeParams(foreign, { kind: 'review' }, { method, callId: '33'.repeat(16) });
  await expect(socketRpcCodec.decodeRequestParams(target!, foreignFrame, method)).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.UPDATE_REQUIRED });
});
