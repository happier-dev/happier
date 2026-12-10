import { describe, expect, it } from 'vitest';
import { createDesignExpressionHost } from './designExpressionHost.js';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('W72 designExpressionHost asset-pack picker concurrency cost contract', () => {
    it('reads asset packs on a page concurrently via Promise.all while preserving exact item order', async () => {
        const packIds = ['pack-1', 'pack-2', 'pack-3', 'pack-4', 'pack-5', 'pack-6'];
        let inFlight = 0;
        let maxInFlight = 0;

        const host = createDesignExpressionHost({
            signal: new AbortController().signal,
            executeAction: async (actionId, input) => {
                if (actionId === 'artifact.list') {
                    return { items: packIds.map((artifactId) => ({ artifactId })) };
                }
                if (actionId === 'artifact.get') {
                    const { artifactId } = input as { artifactId: string };
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await new Promise((resolve) => setTimeout(resolve, 15));
                    inFlight -= 1;
                    return {
                        artifact: {
                            artifactId,
                            header: { kind: 'asset_pack.v1', title: artifactId },
                            ownerAccountId: 'owner',
                            access: 'owner',
                            body: JSON.stringify({
                                kind: 'asset',
                                version: '1',
                                itemType: 'sticker',
                                items: [{ id: `item-${artifactId}`, label: `Label ${artifactId}`, mediaType: 'image/png', contentBase64: PNG_BASE64 }],
                            }),
                            revision: { headerVersion: 1, bodyVersion: 1 },
                            seq: 1,
                            createdAt: 1,
                            updatedAt: 1,
                        },
                    };
                }
                throw new Error(`Unexpected action ${actionId}`);
            },
        });

        const options = await host.loadAvailableExpressions!();
        expect(options.map((o) => o.label)).toEqual(packIds.map((id) => `Label ${id}`));
        expect(maxInFlight).toBeGreaterThanOrEqual(4);
    });
});
