import * as React from 'react';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { expect, it, onTestFinished, vi } from 'vitest';

import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { renderScreen } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';

import { PostedExpressionList, type PostedExpression } from './PostedExpressionList';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

// Load the real lazy reader and Sync test entry before the timed interaction.
await Promise.all([loadSyncSingletonForTests(), import('@/components/discussions/readDiscussionAssetMember')]);

it('keeps the existing exact pack read when a sibling is added and reacquires on reopen', async () => {
  const accountId = 'posted-pack-viewer';
  const packs = [
    { packId: '93e2e87b-df0d-4200-a3a6-f6223a48460d', assetId: 'first', label: 'First sticker' },
    { packId: 'e3126334-8382-4330-aaf0-f673383c921a', assetId: 'second', label: 'Second sticker' },
  ];
  const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
  const png = 'iVBORw0KGgo=';
  const expressions: PostedExpression[] = packs.map(({ packId, assetId, label }) => {
    const header = { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: label };
    const body = JSON.stringify({ kind: 'asset', version: '1', itemType: 'sticker',
      items: [{ id: assetId, label, mediaType: 'image/png', contentBase64: png }] });
    artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: packId, title: label,
      isDecrypted: true, header, rawHeader: header, body, headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' }, accountId));
    return { key: assetId, testID: `sticker-${assetId}`, expression: { kind: 'pack_asset', packId, assetId, label, version: '1' } };
  });
  const [first, second] = expressions;
  const [firstPath, secondPath] = packs.map(({ packId }) => `/v1/artifacts/${packId}`);
  let firstAvailable = true;
  const home = await serveAccountHomes({
    homes: [{ key: 'captured', serverUrl: 'https://posted-pack-cost.test', accountId, accountMode: 'plain', currentAccount: true }],
    route: async request => {
      if (request.path === firstPath && !firstAvailable) return new Response(null, { status: 404 });
      return await artifacts.handle(`${request.path}${request.url.search}`, {
        method: request.method, headers: request.headers, signal: request.signal,
      }) ?? undefined;
    },
  });
  let unmount: (() => Promise<void>) | undefined;
  onTestFinished(async () => {
    try { await unmount?.(); } finally { await home.dispose(); }
  });
  const binding = await resolveServerCredentialAccountScope(home.homes.captured!.id);
  if (binding.kind !== 'bound') throw new Error(`Fixture Account admission failed: ${binding.kind}`);
  const accountLifetime = captureServerCredentialAccountScopeLifetime(binding);
  const render = (items: readonly PostedExpression[]) => (
    <PostedExpressionList expressions={items} accountLifetime={accountLifetime} />
  );
  const screen = await renderScreen(render([first!]));
  unmount = () => screen.unmount();
  const pictureCount = () => screen.findAllByType(MediaPicture).filter((node) => node.props.uri === `data:image/png;base64,${png}`).length;
  const getCount = (path: string | undefined) => home.httpRequests.filter((request) => request.method === 'GET' && request.path === path).length;
  await vi.waitFor(() => expect(pictureCount()).toBe(1));
  expect(getCount(firstPath)).toBe(1);

  await screen.update(render([first!, second!]));
  await vi.waitFor(() => expect(pictureCount()).toBe(2));
  expect([getCount(firstPath), getCount(secondPath)]).toEqual([1, 1]);

  firstAvailable = false;
  await screen.update(<></>);
  await screen.update(render([first!]));
  await vi.waitFor(() => expect(getCount(firstPath)).toBe(2));
  expect(pictureCount()).toBe(0);
  expect(screen.getTextContent()).toContain('First sticker');
});
