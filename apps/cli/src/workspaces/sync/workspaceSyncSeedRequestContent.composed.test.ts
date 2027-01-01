import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { computeWorkspaceSyncPolicyDigest, createDefaultWorkspaceContentPolicyV1, type WorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { WorkspaceSyncSeedRoutingV1Schema, WorkspaceSyncSourceExecutionV1Schema, WorkspaceSyncSourceRoutingV1Schema,
  WorkspaceSyncSourceWriterTargetRoutingV1Schema, WorkspaceSyncTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';

import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createExternalActionMachineRpcExecution } from '@/api/externalActionExecutionAuthorization';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerMachineDirectTransferExportRpcHandlers } from '@/api/machine/rpcHandlers.directTransferExports';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createWorkspaceSyncTargetContent } from '@/api/rpc/workspaceSyncTargetContent';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { prepareWorkspaceSyncSeedExport } from '@/machines/transfer/prepareWorkspaceSyncSeedExport';
import { createScmBackendRegistry } from '@/scm/registry';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { deriveWorkspaceSyncRelationshipId } from './workspaceSyncRelationshipIdentity';
import { createWorkspaceRootOwnershipManager } from './workspaceSyncRootOwnership';
import { createWorkspaceSyncSeedExport, resolveWorkspaceSyncSeedTransfer } from './workspaceSyncSeedTransfer';
import { WorkspaceSyncController } from './workspaceSyncController';
import { createMutagenChangeWaitBoundary } from './transport/workspaceSyncBrokerClient.testkit';

afterEach(() => { vi.restoreAllMocks(); });

const homeId = 'srv_seed_request_home';
const accountId = 'project-owner';
const requestId = 'open-request';
const callId = '0123456789abcdef0123456789abcdef';
const workspaceId = 'project-workspace';
const sourceComputer = { machineId: 'source-computer', installationId: 'source-installation' };
const targetComputer = { machineId: 'target-computer', installationId: 'target-installation' };
const authentication = { kind: 'account', tokenEpoch: 1 } as const;
const fileText = 'only for the target computer\n';

const customPolicy = (): WorkspaceContentPolicyV1 => {
  const policy = { v: 1 as const, selection: 'git_worktree' as const, extraIgnorePatterns: ['notes/**'], extraIncludePatterns: [] };
  return { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) };
};

/** A running copy at the source computer: real ingress, authorization, controller and file list; only the network publication is captured. */
async function requestFilesDuringCopy(copyPolicy: WorkspaceContentPolicyV1, bring: 'nothing' | 'another value' | 'the value of the copy') {
  const root = await mkdtemp(join(tmpdir(), 'workspace-sync-seed-request-'));
  const sourceRoot = join(root, 'source');
  try {
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'plan.txt'), fileText);
    const sourceKeys = installationKeyPairFixture();
    const openingKeys = installationKeyPairFixture();
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, ...sourceComputer, createdAt: 1,
      publicKey: Buffer.from(sourceKeys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(sourceKeys.secretKey).toString('base64url') });

    // The person's own encrypted request, as their device sealed it.
    const target = { kind: 'machine', machineId: targetComputer.machineId } as const;
    const frame = { serverIdentityId: homeId, accountId, authentication, actionId: 'projects.open', requestId, target } as const;
    const input = OpenProjectInputV1Schema.parse({ serverId: homeId, machineId: targetComputer.machineId,
      source: { kind: 'workspace', workspaceId, checkout: { serverId: homeId, workspaceId, machineId: sourceComputer.machineId, rootPath: sourceRoot } },
      materialization: { kind: 'sync', targetPath: '/target/project', workspaceAction: { kind: 'copy_once', contentPolicy: copyPolicy } } });
    const envelope = sealExternalActionRequestV2({ binding: frame, input, writePolicy: 'invocation',
      material: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
    const admission = { actorAccountId: accountId, custodianAccountId: accountId, ...sourceComputer, role: 'manage' as const, encryptionMode: 'e2ee' as const };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-authorization', binding: {
      ...frame, ...targetComputer, custodianAccountId: accountId, accountEncryptionMode: 'e2ee',
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId),
        sourceWorkspaceRefId: envelope.workspaceSyncAdmission!.sourceWorkspaceRefId, source: admission },
    } });
    const source = WorkspaceSyncSourceRoutingV1Schema.parse({ v: 1, phase: 'prepare', operationId: requestId, accountServerId: homeId,
      sourceMachineId: sourceComputer.machineId, sourceRootPath: '/source/project', originalActionEnvelope: envelope,
      sourceContext: { machineAdmission: admission, callerAuthority: 'account_automation', workspaceWrites: 'allow' } });

    // The start of the copy, which the opening computer signed and sent through the Home.
    const startMethod = `${sourceComputer.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
    const recipient = installationRecipientFixture(sourceKeys, sourceComputer.installationId);
    const startParams = await socketRpcCodec.encodeParams(createWorkspaceSyncTargetContent({ destination: sourceComputer, recipient,
      method: startMethod, routing: source }), input, { method: startMethod, callId });
    const start = WorkspaceSyncSourceExecutionV1Schema.parse({ method: startMethod, requestId: 'start-packet', params: startParams,
      externalActionExecution: createExternalActionMachineRpcExecution({ context: {
        externalActionExecutionAuthorization: authorization, externalActionTarget: target }, effectActionId: 'projects.open',
        installationId: targetComputer.installationId, method: startMethod, requestId: 'start-packet', params: startParams,
        privateKey: openingKeys.secretKey, workspaceSyncSourceRouting: source }) });

    const controller = new WorkspaceSyncController({
      adapter: { waitForChange: createMutagenChangeWaitBoundary().waitForChange } as unknown as ConstructorParameters<typeof WorkspaceSyncController>[0]['adapter'],
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      localServerId: homeId, localMachineId: sourceComputer.machineId,
      resolveWorkspaceRef: id => id === workspaceId ? { serverId: homeId, machineId: sourceComputer.machineId, rootPath: sourceRoot }
        : { serverId: homeId, machineId: targetComputer.machineId, rootPath: '/target/project' },
      rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(root, 'locks') }),
    });
    const published: { fileList: string; fileTexts: string[] }[] = [];
    const rpc = new RpcHandlerManager({ scopePrefix: sourceComputer.machineId, localMachineId: sourceComputer.machineId,
      encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request, origin) => authorizeMachineRpcRequest(request, {
        machineId: sourceComputer.machineId, resolveCustodianAccountId: async () => accountId,
        resolveInstallationId: () => sourceComputer.installationId, resolveHomeServerIdentityId: async () => homeId,
        readOwnerShareCustody: () => ({ installed: { token: createOtherComputerSignInToken(accountId, sourceComputer.machineId) }, read: async () => null }),
        verifyMachineAdmission: async () => { throw new Error('A request on the Home connection is admitted by the Home itself'); },
      }, origin) });
    registerMachineDirectTransferExportRpcHandlers({ rpcHandlerManager: rpc, prepareExportSession: async request => {
      if (request.t !== 'workspace_sync_seed_v1') throw new Error('This source only publishes copies');
      return await prepareWorkspaceSyncSeedExport({ request,
        lifecycle: { publishTransferWhenReady: async transfer => {
          if (transfer.payloadSource.kind !== 'file') throw new Error('The file list is published from a file');
          const fileList = await readFile(transfer.payloadSource.filePath, 'utf8');
          const { blobTransferIds } = JSON.parse(fileList) as { blobTransferIds: Record<string, string> };
          const fileTexts = await Promise.all(Object.values(blobTransferIds).map(async transferId => {
            const file = await transfer.onDemandScope!.resolvePayloadSourceOnOpen({ transferId } as Parameters<
              NonNullable<typeof transfer.onDemandScope>['resolvePayloadSourceOnOpen']>[0]);
            if (!file || file.kind !== 'file') throw new Error('The copy serves its files from disk');
            return await readFile(file.filePath, 'utf8');
          }));
          published.push({ fileList, fileTexts });
          return { transferId: transfer.transferId, endpointCandidates: [], expiresAt: Date.now() + 60_000 } as never;
        } },
        prepareSourceSeedExport: copy => controller.withAuthorizedSourceSeedExport(copy, sourcePath => createWorkspaceSyncSeedExport({
          operationId: copy.operationId, activeServerDir: root, sourcePath, registry: createScmBackendRegistry([]),
          workspaceTransfer: resolveWorkspaceSyncSeedTransfer(copy.contentPolicy) })) });
    } });

    // The target computer's request for the files.
    const visibleSync = envelope.workspaceSyncAdmission!;
    const writerTarget = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1, sourceWriter: sourceComputer, source,
      target: { v: 1, phase: 'prepare', operationId: requestId, accountServerId: homeId,
        targetMachineId: targetComputer.machineId, targetRootPath: '/target/project' } });
    const seed = WorkspaceSyncSeedRoutingV1Schema.parse({ v: 1, sourceWriterTarget: writerTarget,
      target: WorkspaceSyncTargetRoutingV1Schema.parse({ ...writerTarget.target,
        targetContext: { ...source.sourceContext, machineAdmission: { ...admission, ...targetComputer } } }) });
    const method = `${sourceComputer.machineId}:${RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE}`;
    const content = createWorkspaceSyncTargetContent({ destination: sourceComputer, recipient, method, routing: seed });
    const request = async (seedRequestKey?: string) => {
      const result = await rpc.handleRequest({ method, machineAdmission: admission, callerAuthority: 'account_automation',
        callerInputAuthorization: authorization, workspaceSyncSeedRouting: seed, workspaceSyncSourceExecution: start,
        params: await socketRpcCodec.encodeParams(content, { t: 'workspace_sync_seed_v1', operationId: authorization.binding.requestId,
          sourceWorkspaceRefId: visibleSync.sourceWorkspaceRefId, targetMachineId: authorization.binding.machineId,
          ...(seedRequestKey === undefined ? {} : { seedRequestKey }),
          contentPolicy: createDefaultWorkspaceContentPolicyV1() }, { method, callId }) }, undefined, 'authenticated_home_socket');
      return result && typeof result === 'object' && 'errorCode' in result ? result
        : await socketRpcCodec.decodeResult(content, { ok: true, result }, callId);
    };

    const roots = createWorkspaceRootOwnershipManager({ lockDirectory: join(root, 'copy-locks') });
    const held = await roots.tryAcquire({ ownerId: requestId, canonicalRoot: sourceRoot, operation: 'handoff' });
    if ('kind' in held) throw new Error('The source folder is free in this fixture');
    try {
      const another = 'a'.repeat(64);
      const before = await request(another);
      const during = await controller.withSourceSeedAuthorization({ v: 1, operationId: requestId, controllerMachineId: sourceComputer.machineId,
        alphaWorkspaceRefId: workspaceId, betaWorkspaceRefId: 'target-workspace', contentPolicy: copyPolicy }, [held],
      async seedRequestKey => await request(bring === 'nothing' ? undefined : bring === 'another value' ? another : seedRequestKey));
      return { before, during, published };
    } finally {
      await held.release();
      await controller.shutdown();
    }
  } finally {
    await removeTempDir(root);
  }
}

describe('a request for the files of a running copy', () => {
  it.each(['nothing', 'another value'] as const)('is refused when it brings %s', async bring => {
    const { before, during, published } = await requestFilesDuringCopy(createDefaultWorkspaceContentPolicyV1(), bring);
    expect(before).not.toMatchObject({ success: true });
    expect(during).not.toMatchObject({ success: true });
    expect(published.map(({ fileTexts }) => fileTexts)).toEqual([]);
  });

  it('gets the files when it brings the value of this copy', async () => {
    const { before, during, published } = await requestFilesDuringCopy(createDefaultWorkspaceContentPolicyV1(), 'the value of the copy');
    expect(before).toMatchObject({ success: false, code: 'relationship_not_ready' });
    expect(during).toMatchObject({ success: true, transferId: requestId });
    expect(published.map(({ fileTexts }) => fileTexts)).toEqual([[fileText]]);
  });

  it('is refused when it names another file selection than the copy', async () => {
    const { during, published } = await requestFilesDuringCopy(customPolicy(), 'the value of the copy');
    expect(during).toMatchObject({ success: false, code: 'relationship_definition_conflict' });
    expect(published).toEqual([]);
  });
});
