import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { z } from 'zod/v4';

import { decodeBase64, decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import {
  ArtifactRevisionHeadersResponseV1Schema, ArtifactRevisionV1Schema, ArtifactStoredBodyRevisionV1Schema,
} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  ArtifactBlobReadResponseV1Schema, ArtifactBlobReferenceV1Schema, ArtifactBodyEnvelopeV1Schema,
} from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../plugins/design/src/actions/designActionIds';
import { DesignWorkV1Schema } from '../../../plugins/design/src/artifacts/designWorkV1';
import { openDesignSystemSnapshot } from '../../../plugins/design/src/artifacts/projectDesignPrompt';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

type Account = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
const run = createRunDirs({ runLabel: 'design-library-sharing' });
const receiptSchema = z.object({ artifactId: z.string().min(1), revision: ArtifactRevisionV1Schema });
const readWorkSchema = z.object({ work: DesignWorkV1Schema });
const startingImage = {
  label: 'Template starting value',
  mime: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
};
const updatedImage = {
  label: 'Updated team brand',
  mime: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGO4MSXiSJ4TQ56T4pIYcwAqkQVBjz5ZkAAAAABJRU5ErkJggg==',
};

it('shares a forked Design Work block and its archived package with the granted Account', async ({ onTestFinished }) => {
  const testDir = run.testDir('design-library-sharing');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    },
  });
  onTestFinished(() => home.stop());
  const baseUrl = home.server.baseUrl;
  const [owner, collaborator, outsider] = await Promise.all([
    home.createAccount('owner', { encryptionMode: 'plain' }),
    home.createAccount('collaborator', { encryptionMode: 'plain' }),
    home.createAccount('outsider', { encryptionMode: 'plain' }),
  ]);
  const machine = await home.enrollDaemon(owner);
  async function design(localId: string, label: string, input: unknown) {
    const actionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
    const output = await runCliJson({
      testDir, cliHomeDir: machine.homeDir, serverUrl: baseUrl, webappUrl: baseUrl, label,
      env: process.env, launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
        '--input-json', JSON.stringify(input), '--yes', '--json'],
    });
    expect(output).toMatchObject({ ok: true, kind: 'actions_invoke' });
    return output.data;
  }
  const ref = (artifactId: string) => ({ artifactId, serverId: home.serverId });
  const read = (account: Account, path: string) => fetchJson<unknown>(new URL(path, baseUrl).href, {
    headers: { Authorization: `Bearer ${account.auth.token}` },
  });

  const authored = receiptSchema.parse(await design(DESIGN_ACTION_IDS.create, 'create-work', {
    title: 'Brand Work', images: [startingImage, updatedImage],
  }));
  const workRef = ref(authored.artifactId);
  const { work } = readWorkSchema.parse(await design(DESIGN_ACTION_IDS.read, 'read-work', { ref: workRef }));
  const frame = Object.values(work.frames)[0];
  if (!frame) throw new Error('The saved Work has no frame');
  const fromWork = (label: string) => {
    const nodeId = frame.layerTree.roots.find(id => {
      const node = frame.layerTree.nodes[id];
      return node?.kind === 'element' && node.attributes.alt === label;
    });
    if (!nodeId) throw new Error(`The saved Work has no image named ${label}`);
    return { ref: workRef, frameId: frame.frameId, nodeId };
  };

  const original = receiptSchema.parse(await design(DESIGN_ACTION_IDS.blockPut, 'create-template-library', {
    createSystem: { title: 'Template library' }, blockId: 'original', title: 'Original',
    fromWork: fromWork(startingImage.label),
  }));
  const originalPath = `/v1/artifacts/${original.artifactId}`;
  const originalBefore = ArtifactHttpReadV1Schema.parse((await read(owner, originalPath)).data);
  const block = { blockId: 'brand', title: 'Brand' };
  const fork = receiptSchema.parse(await design(DESIGN_ACTION_IDS.blockPut, 'fork-library', {
    ...block, createSystem: { title: 'Shared library', forkFrom: ref(original.artifactId) },
    fromWork: fromWork(startingImage.label),
  }));
  const updated = receiptSchema.parse(await design(DESIGN_ACTION_IDS.blockPut, 'update-library', {
    ...block, ref: ref(fork.artifactId), expectedRevision: fork.revision, fromWork: fromWork(updatedImage.label),
  }));
  expect(fork).toMatchObject({ revision: { headerVersion: 1, bodyVersion: 1 } });
  expect(fork.artifactId).not.toBe(original.artifactId);
  expect(updated).toEqual({ artifactId: fork.artifactId, revision: { headerVersion: 2, bodyVersion: 2 } });
  expect((await read(owner, originalPath)).data).toMatchObject({
    headerVersion: originalBefore.headerVersion, bodyVersion: originalBefore.bodyVersion, body: originalBefore.body,
  });

  const ownerId = await fetchAccountId(baseUrl, owner.auth.token);
  const collaboratorId = await fetchAccountId(baseUrl, collaborator.auth.token);
  await setUsername(baseUrl, owner.auth.token, 'design_library_owner');
  await setUsername(baseUrl, collaborator.auth.token, 'design_library_collaborator');
  await addFriend(baseUrl, owner.auth.token, collaboratorId);
  await addFriend(baseUrl, collaborator.auth.token, ownerId);

  const artifactPath = `/v1/artifacts/${fork.artifactId}`;
  const current = async (account: Account) => {
    const response = await read(account, artifactPath);
    expect(response.status).toBe(200);
    return ArtifactHttpReadV1Schema.parse(response.data);
  };
  const bodyRef = (envelope: unknown) => ArtifactBlobReferenceV1Schema.parse(ArtifactBodyEnvelopeV1Schema.parse(envelope).body);
  const blobPath = (blobId: string) => `${artifactPath}/blobs/${blobId}`;
  const historyListPath = `${artifactPath}/revisions?projection=headers`;
  const ownerHead = bodyRef(decodePlainArtifactStoredContent((await current(owner)).body));
  for (const path of [artifactPath, historyListPath, blobPath(ownerHead.blobId)]) {
    expect((await read(collaborator, path)).status).toBe(404);
  }

  expect(await owner.executeReviewed('artifact.access.grants.set', {
    artifactId: fork.artifactId, principal: { kind: 'account', accountId: collaboratorId }, accessLevel: 'view',
  })).toMatchObject({ ok: true });

  const shared = await current(collaborator);
  expect(shared).toMatchObject({ bodyVersion: updated.revision.bodyVersion, encryptionMode: 'plain' });
  const head = bodyRef(decodePlainArtifactStoredContent(shared.body));
  const history = await read(collaborator, historyListPath);
  expect(history.status).toBe(200);
  const previous = ArtifactRevisionHeadersResponseV1Schema.parse(history.data).revisions
    .find(revision => revision.bodyVersion === fork.revision.bodyVersion);
  if (!previous) throw new Error('The fork revision is not in the granted Account’s retained history');
  const archivePath = `${artifactPath}/revisions/${previous.bodyVersion}`;
  const archived = await read(collaborator, archivePath);
  expect(archived.status).toBe(200);
  const archivedBody = ArtifactStoredBodyRevisionV1Schema.parse(archived.data);
  expect(archivedBody.bodyVersion).toBe(previous.bodyVersion);
  const archive = bodyRef(decodePlainArtifactStoredContent(archivedBody.body));
  expect(head.blobId).toBe(ownerHead.blobId);
  expect(archive.blobId).not.toBe(head.blobId);

  for (const [descriptor, image, revision] of [[head, updatedImage, 2], [archive, startingImage, 1]] as const) {
    const response = await read(collaborator, blobPath(descriptor.blobId));
    expect(response.status).toBe(200);
    const { content } = ArtifactBlobReadResponseV1Schema.parse(response.data);
    if (content.t !== 'plain') throw new Error('The granted Plain Artifact returned encrypted package bytes');
    const bytes = decodeBase64(content.v);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(descriptor.sha256);
    const { system, media } = openDesignSystemSnapshot(descriptor, bytes, { includeAssets: true });
    expect(system.blocks?.map(entry => entry.id)).toEqual(['original', block.blockId]);
    const savedBlock = system.blocks?.find(entry => entry.id === block.blockId);
    expect(savedBlock?.revision).toBe(revision);
    const picture = savedBlock?.layerTree.roots.map(id => savedBlock.layerTree.nodes[id])
      .find(node => node?.kind === 'element' && node.attributes.alt === image.label);
    if (!picture || picture.kind !== 'element' || !picture.assetId) throw new Error('The selected Work image is missing');
    expect(media?.assets.get(picture.assetId)?.bytes).toEqual(decodeBase64(image.data));
  }

  for (const path of [artifactPath, historyListPath, archivePath, blobPath(head.blobId), blobPath(archive.blobId)]) {
    expect((await read(outsider, path)).status).toBe(404);
  }
}, 0);
