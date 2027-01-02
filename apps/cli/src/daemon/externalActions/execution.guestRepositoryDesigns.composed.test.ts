import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import type { ProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { readProjectRequestRowsScopeV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { DesignRepoReadResultSchema } from '../../../../../packages/plugins/design/src/actions/designRepoContracts';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
  PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { FilesystemUploadOutputAnswerSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createTransferManifestHash, startFiniteTransfer } from '@happier-dev/transfers/node';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { copyDesignWorkToRepo, openDesignRepoWork } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { manifest } from '../../../../../packages/plugins/design/src/manifest';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { prepareSourceCliPluginUiArtifacts } from '../../../scripts/prepareSourcePluginUiArtifacts.mjs';
import { designPackageAssetIdFromSha256 } from '../../../../../packages/plugins/design/src/artifacts/designPackageV1';
import { custodianId, homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

beforeAll(async () => {
  expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: resolve(import.meta.dirname, '../../../../..'),
    workspaceNames: ['plugins-design'] })).toMatchObject({ pluginFailures: [] });
}, 180_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

it.each([
  { name: 'lists, opens and saves a shared checkout with encrypted Manage access', mode: 'e2ee', role: 'manage', signerId: requesterId, expected: 'existing' },
  { name: 'accepts a signed picture from the plain Full Use guest', mode: 'plain', role: 'use', signerId: requesterId, expected: 'accepted' },
  { name: 'accepts a signed picture from the plain owner', mode: 'plain', role: 'manage', signerId: custodianId, expected: 'accepted' },
  { name: 'refuses a signed picture on a Restricted machine', mode: 'plain', role: 'use', signerId: requesterId, expected: 'restricted' },
  { name: 'refuses a signed picture after the share was withdrawn', mode: 'plain', role: 'use', signerId: requesterId, expected: 'withdrawn' },
] as const)('$name', async ({ mode, role, signerId, expected }) => {
  const root = await mkdtemp(join(tmpdir(), 'guest-repository-designs-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const workspaceId = 'guest-checkout';
  const folder = join(root, 'project');
  await mkdir(folder);
  await promisify(execFile)('git', ['init', '--quiet', folder]);
  const checkout = await openLocalWorktreeCheckout({ rootPath: folder, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!checkout) throw new Error('Temporary checkout unavailable');
  const ref = { kind: 'repo', machineId, workspaceId, path: '.happier/designs/launch/work.json' } as const;
  await copyDesignWorkToRepo(checkout, { ref, title: 'Shared launch', work: DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Launch', children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
      layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Before' } } } } },
    viewports: [], themeModes: [], assets: [],
  }) });
  const bundled = PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1,
    hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] });
  const openedRoots: string[] = [];
  let shareCurrent = true;
  const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  cleanups.push(() => lifecycle.stop());
  await onAnotherPersonsMachine({ mode, signerId, uploadLifecycle: lifecycle, isExecutionAuthorizationCurrent: () => shareCurrent, ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [DESIGN_PLUGIN_ID], openWorktreeCheckout: ({ rootPath, signal }) => {
      openedRoots.push(rootPath);
      return openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    } },
    homeRoutes(app) {
      const row = createPlainProjectAccountRefRow({ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 });
      app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, async (request, reply) => {
        const response = projectAccountRowsReadHttpResponse([row], request.url, request.body);
        return reply.code(response.status).send(response.data);
      });
      app.get(`/v1/machines/${machineId}`, async () => ({ machine: { id: machineId, kind: 'persistent', active: true,
        installationId: 'installation', revokedAt: null, replacedByMachineId: null, dataEncryptionKey: 'c2VhbGVkLWZvci10aGUtcmVxdWVzdGVy',
        accessClass: expected === 'restricted' ? 'restricted' : 'full',
        access: { custodian: { accountId: custodianId, displayName: 'Owner' }, role, resourceMode: mode, accessState: 'ready' } } }));
      app.get(`/v1/account/plugin-storage/${encodeURIComponent(DESIGN_PLUGIN_ID)}`, async () => ({ status: 'absent' }));
      app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async () => bundled);
      app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async request => {
        const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(request.body);
        return PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1, pluginIds: [], failedPluginIds: [],
          intentReads: (input.pluginIds ?? input.knownPluginIds ?? [DESIGN_PLUGIN_ID]).map(pluginId => ({ pluginId, response: bundled })) });
      });
    },
  }, async machine => {
    // Project Open here names the folder, and the person's own device saves it.
    let theirs: ProjectAccountSnapshotV1 = { workspaceRefs: [], relationships: [] };
    await saveProjectRequestRowsV1({ ok: true, result: { kind: 'opened', directory: folder, setup: 'notRequired',
      workspace: { serverId: homeId, machineId, workspaceId, rootPath: folder },
      accountRows: [{ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 }] } },
      { actionId: 'projects.open', machineId, async write(change) { theirs = change(theirs); }, async list() {} });
    const inTheirApp = { pluginId: DESIGN_PLUGIN_ID, pluginVersion: manifest.version, occurrenceId: 'design-in-their-app',
      sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-design' } } } as const;
    // The App sends either the page's Action, or the step that Action takes here when the App runs it itself.
    const send = async (localId: string, input: Record<string, unknown>, runningAction?: string) => {
      const request = { action: { pluginId: DESIGN_PLUGIN_ID, localId }, input };
      const scope = readProjectRequestRowsScopeV1('action.invoke', request, machineId);
      if (scope?.kind !== 'checkouts') throw new Error('Expected the request to name its checkout');
      return machine.deliver(await machine.sealAction('action.invoke', request, role, {
        ...(signerId === custodianId ? { confirmed: true as const } : {}),
        ...(expected === 'restricted' ? { restrictedTarget: true as const } : {}),
        projectRows: selectProjectRequestRowsV1({ ...theirs, organizations: [] }, machineId, scope.workspaceIds),
        ...(expected !== 'restricted' ? { pluginInvocation: runningAction
          ? { kind: 'clientPluginAction', clientActionBinding: { ...inTheirApp, contributionLocalId: runningAction } }
          : { kind: 'mountedPluginSurface', mountedBinding: { ...inTheirApp, contributionLocalId: 'project-design' } } } : {}) }));
    };
    const ask = async (localId: string, input: Record<string, unknown>, runningAction?: string) => {
      const answer = await send(localId, input, runningAction);
      expect(answer, JSON.stringify([answer, machine.requests.slice(-25)])).toMatchObject({ ok: true });
      return (answer as { result: unknown }).result;
    };
    const open = async () => DesignRepoReadResultSchema.parse(await ask(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: 'scene' }, DESIGN_ACTION_IDS.read));
    if (expected !== 'existing') {
      const opened = await openDesignRepoWork(checkout, ref, { includeAssets: false });
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const assetId = designPackageAssetIdFromSha256('image/png', sha256);
      const source = { sourceId: randomUUID(), sizeBytes: bytes.length, sha256 };
      if (expected === 'withdrawn') shareCurrent = false;
      const answer = await send(DESIGN_ACTION_IDS.repoSave, { ref, repoSaveBasis: opened.repoSaveBasis, source,
        pickedImage: { mime: 'image/png' },
        edit: { frameId: 'frame', expectedFrameRevision: opened.work.frames.frame!.frameRevision,
          operations: [{ op: 'insert_layers', parentId: null, index: 1, layerTree: { roots: ['photo'],
            nodes: { photo: { kind: 'element', namespace: 'html', tag: 'img', attributes: {}, styles: {}, children: [], assetId } } } }] },
      }, DESIGN_ACTION_IDS.edit);
      if (expected !== 'accepted') {
        if (expected === 'restricted') {
          expect(await send(DESIGN_ACTION_IDS.repoList, { machineId, workspaceId }, DESIGN_ACTION_IDS.listRepo)).toMatchObject({
            ok: false, errorCode: 'access_denied', failureCause: { nativeErrorReason: 'restricted_machine' },
          });
        }
        expect(answer).toMatchObject(expected === 'restricted' ? { ok: false, errorCode: 'access_denied',
          failureCause: { nativeErrorReason: 'restricted_machine' } } : { ok: false });
        expect(openedRoots).toEqual([]);
        expect((await openDesignRepoWork(checkout, ref, { includeAssets: false })).work.frames.frame!.layerTree?.nodes.photo).toBeUndefined();
        return;
      }
      expect(answer, JSON.stringify([answer, machine.requests.slice(-25)])).toMatchObject({
        ok: true, result: { status: 'accepted', sourceId: source.sourceId, prepared: { expectedSizeBytes: bytes.length } },
      });
      const receipt = FilesystemUploadOutputAnswerSchema.parse((answer as { result: unknown }).result);
      if (!receipt.success || receipt.status !== 'accepted') throw new Error('Expected the prepared upload');
      const { prepared, operationId } = receipt;
      const base = new URL(prepared.endpointCandidates[0]!.url).pathname;
      const sendBytes = async (accountId: string, uploadId = prepared.uploadId) => {
        const admission = { homeId, accountId, grantId: prepared.uploadId };
        const sender = await startFiniteTransfer({
          context: { ...admission, transferId: prepared.uploadId, direction: 'upload' },
          manifest: { transferId: prepared.uploadId, sizeBytes: bytes.length, totalChunks: 1, manifestHash: createTransferManifestHash(bytes) },
          recipientPublicKeyBase64: prepared.recipientPublicKeyBase64,
        });
        return lifecycle.requestPreparedTransfer({ t: 'prepared_machine_transfer_v1', httpMethod: 'PUT',
          path: `${base.slice(0, base.lastIndexOf('/') + 1)}${uploadId}/chunks/0`, body: { payloadBase64: await sender.sealChunk(0, bytes),
            encryptedDataKeyEnvelopeBase64: sender.manifest.encryptedDataKeyEnvelopeBase64 } }, admission);
      };
      expect((await sendBytes(signerId === custodianId ? requesterId : custodianId, prepared.uploadId)).status).toBe(400);
      expect((await sendBytes(signerId, source.sourceId)).status).toBe(404);
      expect((await sendBytes(signerId)).status).toBe(200);
      expect((await lifecycle.requestPreparedTransfer({ t: 'prepared_machine_transfer_v1', httpMethod: 'POST', path: `${base}/finalize` },
        { homeId, accountId: signerId, grantId: prepared.uploadId })).status).toBe(200);
      const full = await machine.operations!.handlers.getV2({ operationId, waitForTerminal: true }, {
        machineAdmission: { actorAccountId: signerId, custodianAccountId: custodianId, machineId,
          installationId: 'installation', role, encryptionMode: mode },
        verifyMachineAdmissionCurrent: async () => true,
      });
      expect(full).toMatchObject({ kind: 'found', operation: { state: 'succeeded', actionId: buildQualifiedPluginContributionKey({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.repoSave }),
        scope: { accountId: signerId, machineId } } });
      const persisted = await openDesignRepoWork(checkout, ref, { includeAssets: true });
      expect(persisted.work.frames.frame!.layerTree?.nodes.photo).toMatchObject({ assetId });
      const saved = persisted.media?.assets.get(assetId)?.bytes;
      expect(saved && Buffer.from(saved)).toEqual(bytes);
      return;
    }
    const listed = { works: [expect.objectContaining({ ref, title: 'Shared launch' })] };
    expect(await ask(DESIGN_ACTION_IDS.listRepo, { machineId, workspaceId })).toMatchObject(listed);
    expect(await ask(DESIGN_ACTION_IDS.repoList, { machineId, workspaceId }, DESIGN_ACTION_IDS.listRepo)).toMatchObject(listed);
    const opened = await open();
    const before = opened.work.frames.frame!;
    await ask(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work, repoSaveBasis: opened.repoSaveBasis, work: { ...opened.work, frames: { frame: { ...before,
      frameRevision: before.frameRevision + 1, layerTree: { ...before.layerTree!, nodes: { title: { kind: 'text', text: 'After' } } } } } } }, DESIGN_ACTION_IDS.update);
    expect((await open()).work.frames.frame!.layerTree?.nodes.title).toMatchObject({ text: 'After' });
    // The computer's owner opens the same file.
    const { work } = await openDesignRepoWork(checkout, ref, { includeAssets: false });
    expect(work.frames.frame!.layerTree?.nodes.title).toMatchObject({ text: 'After' });
    expect(new Set(openedRoots)).toEqual(new Set([folder]));
  });
}, 180_000);
