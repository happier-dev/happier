import { expect, it, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

await initializeArtifactInventoryDemandHarness();
const { NEW_SESSION_COMPOSER_SUGGESTION_KINDS: kinds, resolveComposerSuggestionKind } = await import('./composerSuggestionKinds');
const { findActiveWord } = await import('./findActiveWord');
const { applySuggestion } = await import('./applySuggestion');
const { getSuggestions } = await import('./suggestions');
const { useActiveSuggestions } = await import('./useActiveSuggestions');
const { useInstalledAssetPacks } = await import('@/components/store/catalog/storeAssetsInstalled');

const composerSuggestions: import('./useActiveSuggestions').ActiveSuggestionsHandler = (query, signal, onUpdate) =>
    getSuggestions(null, query, { kinds, signal, onUpdate });

function makePack(accountId: string, id: string, itemType: 'emoji' | 'sticker', label: string) {
    return createPlainArtifactHttpFixture({
        id, isDecrypted: true, title: label, rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: label },
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        body: JSON.stringify({ kind: 'asset', itemType, version: '2', items: [
            { id: label, label, mediaType: 'image/png', contentBase64: 'Z2lm' },
        ] }),
    }, accountId);
}

it('shows Unicode during cold shortcode search and discovers installed emoji and stickers with one shared pack read', async () => {
    const fixture = await createArtifactInventoryDemandHarness();
    const bodies = createDeferred<void>();
    const emoji = makePack(fixture.accountId, '11111111-1111-4111-8111-000000010001', 'emoji', 'shipit');
    const sticker = makePack(fixture.accountId, '11111111-1111-4111-8111-000000010002', 'sticker', 'ship-dance');
    fixture.inventory.push(emoji, sticker);
    fixture.holdBodies = () => bodies.promise;
    fixture.pages.length = 0;
    fixture.bodyReads.length = 0;

    const hook = await renderHook(({ text, open }: { text: string; open: boolean }) => {
        const activeWord = findActiveWord(text, { start: text.length, end: text.length }, kinds)?.activeWord ?? null;
        const [suggestions] = useActiveSuggestions(activeWord, composerSuggestions);
        const packs = useInstalledAssetPacks(open);
        return { suggestions, packs };
    }, { initialProps: { text: '', open: false } });
    try {
        for (const text of ['ordinary prose', ':', ':s', 'time 12:30']) {
            await hook.rerender({ text, open: false });
            await flushHookEffects();
        }
        expect(fixture.pages).toEqual([]);
        expect(fixture.bodyReads).toEqual([]);
        expect(fixture.exactReads).toEqual([]);

        await hook.rerender({ text: ':ship', open: false });
        await vi.waitFor(() => expect(hook.getCurrent().suggestions.map(row => row.text)).toContain('🚢'));
        await vi.waitFor(() => expect(fixture.bodyReads).toEqual([[emoji.id, sticker.id]]));
        await hook.rerender({ text: ':ship', open: true });
        await flushHookEffects();
        expect(hook.getCurrent().packs).toEqual([]);
        expect(fixture.bodyReads).toEqual([[emoji.id, sticker.id]]);

        bodies.resolve();
        await vi.waitFor(() => {
            expect(hook.getCurrent().suggestions.map(row => row.text)).toEqual(expect.arrayContaining([':shipit:', '🚢', ':ship-dance:']));
            expect(hook.getCurrent().packs.map(pack => pack.packId).sort()).toEqual([emoji.id, sticker.id]);
        });
        expect(hook.getCurrent().suggestions.find(row => row.text === ':shipit:')?.expressionRef).toEqual({
            kind: 'pack_asset', packId: emoji.id, assetId: 'shipit', version: '2', label: 'shipit',
        });
        expect(fixture.pages).toEqual([{ kinds: JSON.stringify([ASSET_PACK_ARTIFACT_KIND_V1]), headers: 2 }]);
        expect(fixture.bodyReads).toEqual([[emoji.id, sticker.id]]);
        expect(fixture.exactReads).toEqual([]);

        const onExpressionAttachment = vi.fn();
        const results = [];
        for (const [prefix, suffix, pick] of [
            [':ship:', '. Next', '🚢'],
            [':ship', '. Next', '🚢'],
            [':shipit:', '/next', ':shipit:'],
            [':shipi', 't:—next', ':shipit:'],
        ] as const) {
            const inputText = prefix + suffix;
            const selection = { start: prefix.length, end: prefix.length };
            const activeWord = findActiveWord(inputText, selection, kinds)!;
            const rows = await composerSuggestions(activeWord.activeWord, new AbortController().signal, () => {});
            const suggestion = rows.find(row => row.text === pick)!;
            expect(suggestion).toBeDefined();
            const result = await resolveComposerSuggestionKind('expression').applySelection!({
                suggestion, inputText, selection, activeWord, onExpressionAttachment,
            });
            results.push(result.handled ? result.text : applySuggestion(inputText, selection, suggestion.text, kinds).text);
        }
        expect(onExpressionAttachment).toHaveBeenCalledTimes(2);
        expect(results).toEqual(['🚢 . Next', '🚢 . Next', '/next', '—next']);
        expect(applySuggestion('Open @README.md next', { start: 13, end: 13 }, '@guide.md', kinds).text)
            .toBe('Open @guide.md next');
    } finally {
        bodies.resolve();
        await hook.unmount();
        await fixture.dispose();
    }
}, 120_000);
