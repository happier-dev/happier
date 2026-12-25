import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { hashRegistryCopyContentV1, makeRegistryPublishedAssetPackIdV1, type RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { IModal } from '@/modal';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const dialogs = vi.hoisted(() => ({ confirm: vi.fn<IModal['confirm']>(async () => true) }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: dialogs }).module);

await initializeArtifactInventoryDemandHarness();
await import('@/sync/ops/actions/defaultActionExecutor');
const { StoreAssetPackInstalled } = await import('./StoreAssetPackInstalled');
const { useInstalledAssetCopy, readInstalledAssetPacks } = await import('./catalog/storeAssetsInstalled');
const { createArtifactActionsClient } = await import('@/components/artifacts/artifactActionsClient');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getStorage } = await import('@/sync/domains/state/storageStore');

const pack: RegistryAssetPackPayloadV1 = { kind: 'asset', itemType: 'sticker', version: '3',
    items: [{ id: 'shipped', label: 'Shipped', mediaType: 'image/png', contentBase64: 'AAAA' }] };
const copyA = '11111111-1111-4111-8111-000000020001';
const copyB = '11111111-1111-4111-8111-000000020002';
const otherPack = '11111111-1111-4111-8111-000000020003';
const received = '11111111-1111-4111-8111-000000020004';
const receivedAdmin = '11111111-1111-4111-8111-000000020005';

/** A pack listing's installed line, bound to the installed copy exactly as the listing binds it. */
function InstalledLine({ itemId, title }: Readonly<{ itemId: string; title: string }>) {
    const { copy } = useInstalledAssetCopy(makeRegistryPublishedAssetPackIdV1({ sourceId: 'community', itemId }), '3');
    return copy ? <StoreAssetPackInstalled copy={copy} title={title} /> : null;
}

async function installedHome(options?: Parameters<typeof createArtifactInventoryDemandHarness>[0]) {
    const fixture = await createArtifactInventoryDemandHarness(options);
    fixture.inventory = [];
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => fixture.accountId, encryptionMode: 'plain' });
    fixture.artifactStore = artifacts;
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    // The header adoptStoreAssetPack writes for a Store install (adoptStoreItem.assetPack.test proves it parses).
    const storeCopy = (id: string, seq: number, itemId: string, ownerAccountId: string) => createPlainArtifactHttpFixture({
        id, isDecrypted: true, title: 'Agent reactions', headerVersion: 1, bodyVersion: 1, seq, createdAt: seq, updatedAt: seq,
        rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Agent reactions', storeCopy: { lineage: {
            source: { sourceId: 'community', itemId, version: '3' }, baseContentHash: hashRegistryCopyContentV1(pack) } } },
        body: JSON.stringify(pack), access: 'owner', ownerAccountId,
    }, ownerAccountId);
    const install = (id: string, seq: number, itemId: string) => artifacts.replaceStoredRow(storeCopy(id, seq, itemId, fixture.accountId));
    // Someone else's install of the same pack, shared with this Account.
    const receive = (id: string, seq: number, itemId: string, access: 'view' | 'admin') => {
        artifacts.replaceStoredRow(storeCopy(id, seq, itemId, 'pack-sharing-account'));
        artifacts.seedAccountGrant(id, fixture.accountId, access);
    };
    return { fixture, artifacts, install, receive };
}

it('matches a listing from its copy header without reading another pack body already in memory', async () => {
    const { fixture, install } = await installedHome();
    install(copyA, 1, 'agent-reactions');
    install(otherPack, 2, 'other-pack');
    // Warm the same Account inventory the Expression picker or Design would already have hydrated.
    expect(await readInstalledAssetPacks()).toHaveLength(2);
    const store = getStorage();
    const artifact = store.getState().artifacts[otherPack];
    if (!artifact?.isDecrypted) throw new Error('Expected an open asset pack');
    const body = artifact.body;
    expect(body).toBe(JSON.stringify(pack));
    let bodyReads = 0;
    store.setState(state => ({ artifacts: { ...state.artifacts, [otherPack]: {
        ...artifact,
        get body() { bodyReads += 1; return body; },
    } } }));
    bodyReads = 0;
    fixture.bodyReads.length = 0;

    const screen = await renderScreen(<InstalledLine itemId="agent-reactions" title="Agent reactions" />);
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.installed')).not.toBeNull());
    expect(bodyReads).toBe(0);
    expect(fixture.bodyReads).toEqual([]);
}, 120_000);

it('says a listing is installed from its header alone, cancels, then uninstalls after one inline confirm', async () => {
    const { fixture, artifacts, install } = await installedHome();
    install(copyA, 1, 'agent-reactions');
    install(otherPack, 2, 'other-pack');

    const screen = await renderScreen(<>
        <InstalledLine itemId="agent-reactions" title="Agent reactions" />
        <InstalledLine itemId="another-pack" title="Another pack" />
    </>);
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.uninstall')).not.toBeNull());
    // Only the listing the Account installed says so, and opening it reads no pack's body (they carry its media).
    expect(screen.findAllByTestId('store.asset.installed')).toHaveLength(1);
    expect(fixture.bodyReads.flat()).toEqual([]);

    await screen.pressByTestIdAsync('store.asset.uninstall');
    await screen.pressByTestIdAsync('store.asset.uninstall.cancel');
    expect(screen.findByTestId('store.asset.uninstall.confirm')).toBeNull();
    expect(artifacts.read(copyA)).not.toBeNull();

    await screen.pressByTestIdAsync('store.asset.uninstall');
    expect(screen.findByTestId('store.asset.uninstall.confirm')).not.toBeNull();
    expect(screen.findByTestId('store.asset.uninstall')).toBeNull();
    await screen.pressByTestIdAsync('store.asset.uninstall.confirm.press');

    await vi.waitFor(() => expect(artifacts.read(copyA)).toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.installed')).toBeNull());
    expect(artifacts.read(otherPack)).not.toBeNull();
    expect(dialogs.confirm).not.toHaveBeenCalled();
}, 120_000);

it('never lets an open prompt pass to another copy, and retries a refused uninstall through the same owner', async () => {
    let refuseNextDelete = false;
    const { artifacts, install } = await installedHome({ handleRequest: async (url, init) => {
        if (init?.method !== 'DELETE' || !refuseNextDelete || !url.pathname.startsWith('/v1/artifacts/')) return null;
        refuseNextDelete = false;
        return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
    } });
    // Use in the Store adds a fresh copy each time, so one listing can have two (adoptStoreItem.ts).
    install(copyA, 1, 'agent-reactions');
    install(copyB, 2, 'agent-reactions');
    const screen = await renderScreen(<InstalledLine itemId="agent-reactions" title="Agent reactions" />);
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.uninstall')).not.toBeNull());

    // The Home lists newest first, so the prompt opens for copy B; then another surface deletes copy B.
    await screen.pressByTestIdAsync('store.asset.uninstall');
    expect(screen.findByTestId('store.asset.uninstall.confirm')).not.toBeNull();
    const scope = captureActiveServerAccountScopeLifetime()!.scope;
    expect(await createArtifactActionsClient(scope).deleteArtifact(
        { artifactId: copyB, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, { confirmed: true })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.uninstall.confirm')).toBeNull());
    // The listing still says Installed for the remaining copy, with nothing armed against it.
    expect(screen.findByTestId('store.asset.uninstall')).not.toBeNull();
    expect(artifacts.read(copyA)).not.toBeNull();

    refuseNextDelete = true;
    await screen.pressByTestIdAsync('store.asset.uninstall');
    await screen.pressByTestIdAsync('store.asset.uninstall.confirm.press');
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.uninstall')).not.toBeNull());
    expect(refuseNextDelete).toBe(false);
    expect(artifacts.read(copyA)).not.toBeNull();

    await screen.pressByTestIdAsync('store.asset.uninstall');
    await screen.pressByTestIdAsync('store.asset.uninstall.confirm.press');
    await vi.waitFor(() => expect(artifacts.read(copyA)).toBeNull());
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.installed')).toBeNull());
    expect(dialogs.confirm).not.toHaveBeenCalled();
}, 120_000);

it('says Installed only for a copy the Account owns, even when shared copies of the pack, one with Admin access, are listed first', async () => {
    const { artifacts, install, receive } = await installedHome();
    install(copyA, 1, 'agent-reactions');
    // Newer, so the Home lists them ahead of the Account's own copy. Admin access can manage a copy but not delete it.
    receive(received, 2, 'agent-reactions', 'view');
    receive(receivedAdmin, 3, 'agent-reactions', 'admin');
    const screen = await renderScreen(<InstalledLine itemId="agent-reactions" title="Agent reactions" />);
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.uninstall')).not.toBeNull());

    await screen.pressByTestIdAsync('store.asset.uninstall');
    await screen.pressByTestIdAsync('store.asset.uninstall.confirm.press');
    await vi.waitFor(() => expect(artifacts.read(copyA)).toBeNull());
    // Only the shared copies are left: they stay the sharer's, and the listing no longer says Installed.
    await vi.waitFor(() => expect(screen.findByTestId('store.asset.installed')).toBeNull());
    expect(artifacts.read(received)).not.toBeNull();
    expect(artifacts.read(receivedAdmin)).not.toBeNull();
}, 120_000);
