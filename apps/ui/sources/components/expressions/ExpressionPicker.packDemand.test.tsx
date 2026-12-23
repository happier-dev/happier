import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

await initializeArtifactInventoryDemandHarness();
const { ExpressionPicker } = await import('./ExpressionPicker');

it('opens an Emoji reaction picker with emoji bodies and no known sticker bodies', async () => {
    const home = await createArtifactInventoryDemandHarness();
    onTestFinished(async () => { await standardCleanup(); await home.dispose(); });
    const stickerId = '11111111-1111-4111-8111-000000020001';
    const emojiId = '11111111-1111-4111-8111-000000020002';
    const legacyId = '11111111-1111-4111-8111-000000020003';
    const pack = (id: string, title: string, itemType: 'emoji' | 'sticker', declaresItemType = true) =>
        createPlainArtifactHttpFixture({
            id, title, isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title,
                ...(declaresItemType ? { assetPackMetadata: { itemType, itemCount: 1 } } : {}) },
            body: JSON.stringify({ kind: 'asset', itemType, version: '1', items: [
                { id: 'wave', label: 'wave', mediaType: 'image/png', contentBase64: 'AAAA' },
            ] }),
        }, home.accountId);
    home.inventory = [
        pack(stickerId, 'Stickers', 'sticker'),
        pack(emojiId, 'Custom emoji', 'emoji'),
        pack(legacyId, 'Older emoji', 'emoji', false),
    ];

    const screen = await renderScreen(<ExpressionPicker mode="react" onPick={() => {}} onClose={() => {}} />);
    await vi.waitFor(() => {
        expect(screen.findByTestId(`expression-picker-emoji-pack:${emojiId}`)).not.toBeNull();
        expect(screen.findByTestId(`expression-picker-emoji-pack:${legacyId}`)).not.toBeNull();
    });
    expect(home.bodyReads.flat().sort()).toEqual([emojiId, legacyId]);
}, 120_000);
