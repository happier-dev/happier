import { beforeEach, expect, it, vi } from 'vitest';
import { projectRegistryAssetPackListingV1, type RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

// The Home's Action transport and the Account's Artifact writer are the boundaries; adoption and the installed
// pack reader run for real.
const mockExecute = vi.fn();
const mockCreateArtifactDocument = vi.fn();
vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({
  scopedHomeActionExecutor: () => mockExecute,
}));
vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
  captureLazyActionAccountContext: vi.fn(async () => ({
    createArtifactDocument: mockCreateArtifactDocument,
    dispose: () => {},
  })),
}));

const { adoptStoreAssetPack } = await import('./adoptStoreItem');
const { parseInstalledAssetPackArtifact } =
  await import('../catalog/resolveAssetPackPickerData');

const pack: RegistryAssetPackPayloadV1 = {
  kind: 'asset',
  version: '3',
  itemType: 'sticker',
  items: [
    {
      id: 'shipped',
      label: 'Shipped',
      mediaType: 'image/png',
      contentBase64: 'AAAA',
    },
  ],
};
const recipient = {
  scope: { serverId: 'home-1', accountId: 'acct-1' },
  isCurrent: () => true,
} as unknown as Parameters<typeof adoptStoreAssetPack>[1];

beforeEach(() => {
  mockExecute.mockReset();
  mockCreateArtifactDocument.mockReset();
});

it('installs a Store asset pack as the Account pack Artifact the installed pickers already read', async () => {
  const source = {
    sourceId: 'community',
    itemId: 'agent-reactions',
    version: '3',
  };
  mockExecute.mockResolvedValueOnce({
    ok: true,
    result: {
      item: {
        summary: {
          sourceId: 'community',
          itemId: 'agent-reactions',
          kind: 'asset',
          title: 'Agent reactions',
          version: '3',
          assetPackMetadata: projectRegistryAssetPackListingV1(pack),
        },
        payload: pack,
        fetchedAt: 1,
      },
    },
  });
  mockCreateArtifactDocument.mockImplementationOnce(
    async ({ artifactId }: { artifactId: string }) => ({ artifactId }),
  );

  const artifactId = await adoptStoreAssetPack(source, recipient);

  const written = mockCreateArtifactDocument.mock.calls[0]![0] as {
    artifactId: string;
    header: Record<string, unknown>;
    body: string;
  };
  expect(written.artifactId).toBe(artifactId);
  expect(
    parseInstalledAssetPackArtifact({
      id: artifactId,
      title: null,
      rawHeader: written.header,
      body: written.body,
    } as never),
  ).toEqual({ packId: artifactId, title: 'Agent reactions', pack });
  // The copy remembers where it came from, so Follow updates can find it.
  expect(written.header.storeCopy).toMatchObject({ lineage: { source } });
});

it('refuses a listing whose pinned version is no longer the asset pack it named', async () => {
  mockExecute.mockResolvedValueOnce({
    ok: true,
    result: {
      item: {
        summary: {
          sourceId: 'community',
          itemId: 'agent-reactions',
          kind: 'asset',
          title: 'Agent reactions',
          version: '4',
          assetPackMetadata: projectRegistryAssetPackListingV1({ ...pack, version: '4' }),
        },
        payload: { ...pack, version: '4' },
        fetchedAt: 1,
      },
    },
  });
  await expect(
    adoptStoreAssetPack(
      { sourceId: 'community', itemId: 'agent-reactions', version: '3' },
      recipient,
    ),
  ).rejects.toMatchObject({ code: 'listing_unavailable' });
  expect(mockCreateArtifactDocument).not.toHaveBeenCalled();
});
