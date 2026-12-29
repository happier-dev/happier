import { randomUUID } from 'node:crypto';
import { createActionExecutor } from '@happier-dev/protocol';
import { STORE_ADOPT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StoreAdoptResultV1Schema, type RegistryItemPointerV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { projectRegistryAssetPackListingV1, type RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

// The Home's Action transport and the Account's Artifact writer are the boundaries; adoption and the installed
// pack reader run for real.
const mockExecute = vi.fn();
const mockCreateArtifactDocument = vi.fn();
const mockPublishedAssetFetch = vi.fn<typeof fetch>();
vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({
  scopedHomeActionExecutor: () => mockExecute,
}));

type TestRecipient = Readonly<{ scope: Readonly<{ serverId: string; accountId: string }>; isCurrent: () => boolean }>;

const executor = createActionExecutor({
  randomUUID,
  registryActionExecute: async ({ actionId, input }) => (await mockExecute(actionId, input)).result,
  artifactAction: async ({ input }) => {
    // The Account's own writer names an item that came without an id.
    const { artifactId = randomUUID(), ...item } = input as Readonly<{ artifactId?: string }>;
    await mockCreateArtifactDocument({ artifactId, ...item });
    return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
  },
});

async function copy(kind: 'asset' | Wave2CommunityArtifactKindV1, source: RegistryItemPointerV1,
  recipient: TestRecipient): Promise<string> {
  const result = await executor.execute(STORE_ADOPT_ACTION_ID_V1, { kind, source }, {
    surface: 'ui', authority: 'present_user', bypassApprovals: true,
    serverId: recipient.scope.serverId, runtimeAccountId: recipient.scope.accountId,
  });
  if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
  return StoreAdoptResultV1Schema.parse(result.result).artifactId;
}

async function adoptStoreAssetPack(source: RegistryItemPointerV1, recipient: TestRecipient): Promise<string> {
  return copy('asset', source, recipient);
}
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
} satisfies TestRecipient;

beforeEach(() => {
  mockExecute.mockReset();
  mockCreateArtifactDocument.mockReset();
  mockPublishedAssetFetch.mockReset();
});

/** Signs a reader in to its own Home; every other origin is the public network. */
async function signInReader() {
  const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
  const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
  const accountId = 'pack-reader';
  const home = await serveAccountHomes({
    homes: [{ key: 'reader', serverUrl: 'https://pack-reader.test', accountId, accountMode: 'plain', currentAccount: true }],
    route: () => undefined,
  });
  onTestFinished(home.dispose);
  setRuntimeFetch((url, init) => new URL(String(url)).origin === 'https://pack-reader.test'
    ? home.fetch(url, init) : mockPublishedAssetFetch(url, init));
  return { scope: { serverId: home.homes.reader!.id, accountId }, requests: home.requests };
}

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
  ).toEqual({ packId: artifactId, publishedPackId: 'community/agent-reactions', title: 'Agent reactions', pack });
  // The copy remembers where it came from, so Follow updates can find it.
  expect(written.header.storeCopy).toMatchObject({ lineage: { source } });
});

it('posts a Store sticker with a publication identity that survives uninstall and a different Account', async () => {
  const { HAPPIER_COMMUNITY_SOURCE_ID, COMMUNITY_INDEX_HTTP_PATH_V1 } =
    await import('@happier-dev/protocol/registries');
  const { readDiscussionAssetMembers } = await import('@/components/discussions/readDiscussionAssetMember');
  const { packExpressionItems } = await import('@/components/expressions/expressionCatalog');
  const source = { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: 'agent-reactions', version: '3' };
  mockExecute.mockResolvedValue({
    ok: true,
    result: { item: {
      summary: { ...source, kind: 'asset', title: 'Agent reactions',
        assetPackMetadata: projectRegistryAssetPackListingV1(pack) },
      payload: pack, fetchedAt: 1,
    } },
  });
  const copies = new Map<string, { header: Record<string, unknown>; body: string }>();
  mockCreateArtifactDocument.mockImplementation(async ({ artifactId, header, body }) => {
    copies.set(artifactId, { header, body });
    return { artifactId };
  });
  async function pick(account: typeof recipient) {
    const id = await adoptStoreAssetPack(source, account);
    const copy = copies.get(id)!;
    const installed = parseInstalledAssetPackArtifact({ id, title: null, rawHeader: copy.header, body: copy.body });
    expect(installed).not.toBeNull();
    return { id, ref: packExpressionItems(installed!)[0]?.ref };
  }

  const first = await pick(recipient);
  // Uninstall only removes the sender's private Artifact. The same published asset belongs to neither installer.
  copies.delete(first.id);
  const second = await pick({ ...recipient, scope: { ...recipient.scope, accountId: 'acct-2' } });
  expect(second.id).not.toBe(first.id);
  expect(first.ref).toMatchObject({ kind: 'pack_asset', assetId: 'shipped', version: '3', label: 'Shipped' });
  expect(first.ref!.packId).not.toBe(first.id);
  expect(second.ref).toEqual(first.ref);

  const bytes = new Uint8Array([0, 0, 0]);
  const publicationUrl = new URL(`${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${source.itemId}/versions/3/shipped`,
    'https://api.happier.dev');
  mockPublishedAssetFetch.mockImplementation(async (url, init) => {
    expect(String(url)).toBe(publicationUrl.href);
    expect(init?.credentials).toBe('omit');
    return new Response(bytes, { headers: { 'content-type': 'image/png' } });
  });
  const reader = await signInReader();
  await expect(readDiscussionAssetMembers(reader.scope, [first.ref!])).resolves.toEqual([{ bytes, mediaType: 'image/png' }]);
  expect(reader.requests.filter(request => request.path.includes('/assets/'))).toEqual([]);
});

it('reopens the exact posted sticker from a configured public inline Catalog', async () => {
  const { readDiscussionAssetMembers } = await import('@/components/discussions/readDiscussionAssetMember');
  const { projectInstalledPackMember } = await import('../catalog/resolveAssetPackPickerData');
  const source = { sourceId: 'registry:fixture', itemId: 'agent-reactions', version: '3' };
  const url = 'https://catalog.example/catalog.json';
  const summary = {
    ...source, kind: 'asset' as const, title: 'Agent reactions',
    assetPackMetadata: projectRegistryAssetPackListingV1(pack),
  };
  mockExecute.mockResolvedValueOnce({ ok: true, result: { item: { summary, payload: pack, fetchedAt: 1 } } });
  mockCreateArtifactDocument.mockImplementationOnce(async ({ artifactId }) => ({ artifactId }));
  const artifactId = await adoptStoreAssetPack(source, recipient);
  const { header, body } = mockCreateArtifactDocument.mock.calls[0]![0];
  const installed = parseInstalledAssetPackArtifact({ id: artifactId, title: null, rawHeader: header, body });
  const reference = installed && projectInstalledPackMember(installed, pack.items[0]!);
  expect(reference).toMatchObject({ packId: 'registry:fixture/agent-reactions', version: '3', assetId: 'shipped' });

  const configured = {
    id: source.sourceId, url, format: 'happier-catalog', kinds: ['asset'], title: 'Example Catalog',
    enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
  };
  const reader = await signInReader();
  let sources: object[] = [configured];
  mockExecute.mockImplementation(async actionId => actionId === 'registries.sources.list'
    ? { ok: true, result: { sources } } : { ok: false, error: 'not served' });
  mockPublishedAssetFetch.mockImplementation(async (input, init) => {
    if (String(input) !== url || init?.credentials !== 'omit') return new Response(null, { status: 404 });
    return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary, payload: pack }] });
  });
  await expect(readDiscussionAssetMembers(reader.scope, [reference!, { ...reference!, assetId: 'missing' }]))
    .resolves.toEqual([{ bytes: new Uint8Array([0, 0, 0]), mediaType: 'image/png' }, null]);

  // A registry that needs a token is read by the registry's own reader, which sends the person's token.
  sources = [{ ...configured, token: { secretRef: 'private' } }];
  mockPublishedAssetFetch.mockClear();
  mockExecute.mockImplementation(async (actionId, input) => actionId === 'registries.sources.list' ? { ok: true, result: { sources } }
    : actionId === 'registries.items.read' && input.sourceId === source.sourceId && input.itemId === source.itemId && input.version === '3'
      ? { ok: true, result: { item: { summary, payload: pack, fetchedAt: 1 } } } : { ok: false, error: 'not served' });
  await expect(readDiscussionAssetMembers(reader.scope, [reference!]))
    .resolves.toEqual([{ bytes: new Uint8Array([0, 0, 0]), mediaType: 'image/png' }]);
  expect(mockPublishedAssetFetch).not.toHaveBeenCalled();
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

it('says where an installed pack came from: a Store copy shows its version, a pack the Account made says Your library', async () => {
  const { projectInstalledAssetRows } = await import('../catalog/storeAssetsInstalled');
  const { presentInventoryRow } = await import('../inventory/inventoryRows');
  const { t } = await import('@/text');
  mockExecute.mockResolvedValueOnce({
    ok: true,
    result: { item: {
      summary: { sourceId: 'community', itemId: 'agent-reactions', kind: 'asset', title: 'Agent reactions', version: '3',
        assetPackMetadata: projectRegistryAssetPackListingV1(pack) },
      payload: pack, fetchedAt: 1,
    } },
  });
  mockCreateArtifactDocument.mockImplementationOnce(async ({ artifactId }: { artifactId: string }) => ({ artifactId }));
  const storeId = await adoptStoreAssetPack({ sourceId: 'community', itemId: 'agent-reactions', version: '3' }, recipient);
  const written = mockCreateArtifactDocument.mock.calls[0]![0] as { header: Record<string, unknown>; body: string };
  // Design's Save as pack writes this header (createDesignAssetPackArtifactInput): kind and title, no Store lineage.
  const madeHere = { id: 'made-here', title: null, access: 'owner',
    rawHeader: { kind: 'asset_pack.v1', title: 'Crew faces' }, body: written.body };
  const store = { id: storeId, title: null, access: 'owner', rawHeader: written.header, body: written.body };
  const scope = recipient.scope;
  const present = (artifacts: readonly object[]) => projectInstalledAssetRows(artifacts as never, scope)
    .map(row => presentInventoryRow(row, { scope, machine: null, projectKey: null }).facts.context);

  // A cold Installed holds headers only: a Store copy already says what it is and its version.
  expect(present([{ ...store, body: undefined }, { ...madeHere, body: undefined }]))
    .toEqual([`${t('agentInput.expressions.packSticker')} · 3`, t('agentInput.expressions.yourLibrary')]);
  // Once the bodies are held (a reopen), the item type joins.
  expect(present([store, madeHere])).toEqual([
    `${t('agentInput.expressions.packSticker')} · 3`,
    `${t('agentInput.expressions.packSticker')} · ${t('agentInput.expressions.yourLibrary')}`,
  ]);
  // A pack shared with this Account is not one it made.
  expect(present([{ ...madeHere, access: 'view' }])).toEqual([t('agentInput.expressions.packSticker')]);
});
