// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDesignExpressionHost } from './designExpressionHost.js';
import { DesignCommentPopover, type DesignCommentInput } from './editor/designCollaboration.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('createDesignExpressionHost', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('resolves pack assets via artifact.get with exact bodyVersion, resolves linked GIFs via acquire, and loads picker options lazily on demand from canonical paged artifact.list', async () => {
        const packBody1 = JSON.stringify({
            kind: 'asset',
            version: '2',
            itemType: 'sticker',
            items: [{ id: 'confetti', label: 'confetti', mediaType: 'image/png', contentBase64: PNG_BASE64 }],
        });
        const packBody2 = JSON.stringify({
            kind: 'asset',
            version: '1',
            itemType: 'emoji',
            items: [{ id: 'sparkle', label: 'sparkle', mediaType: 'image/png', contentBase64: PNG_BASE64 }],
        });
        const executeAction = vi.fn(async (actionId: string, input: unknown) => {
            if (actionId === 'artifact.list') {
                const cursor = (input as { cursor?: string } | undefined)?.cursor;
                if (!cursor) {
                    return { items: [{ artifactId: 'pack-1' }], nextCursor: 'cursor-page-2' };
                }
                if (cursor === 'cursor-page-2') {
                    return { items: [{ artifactId: 'pack-2' }] };
                }
                return { items: [] };
            }
            if (actionId === 'artifact.get') {
                const artifactId = (input as { artifactId: string }).artifactId;
                return {
                    artifact: {
                        artifactId,
                        header: { kind: 'asset_pack.v1', title: artifactId === 'pack-1' ? 'Party' : 'Sparkles' },
                        ownerAccountId: 'owner',
                        access: 'owner',
                        body: artifactId === 'pack-1' ? packBody1 : packBody2,
                        revision: { headerVersion: 1, bodyVersion: artifactId === 'pack-1' ? 2 : 1 },
                        seq: 1,
                        createdAt: 1,
                        updatedAt: 1,
                    },
                };
            }
            if (actionId === 'happier.klipy/acquire') {
                const { itemRef } = input as { itemRef: string };
                return itemRef === 'gif-42'
                    ? {
                        kind: 'link',
                        url: 'https://media.klipy.test/gif-42.gif',
                        rights: { label: 'KLIPY API Terms', termsUrl: 'https://klipy.com/support/api-terms' },
                        credit: { text: 'KLIPY' },
                    }
                    : { kind: 'refused', code: 'not_found' };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });

        const host = createDesignExpressionHost({ executeAction, signal: new AbortController().signal });
        // Creating the host performs zero mount-time RPCs.
        expect(executeAction).not.toHaveBeenCalled();

        const resolvedPack = await host.resolvePackAsset!({
            kind: 'pack_asset',
            packId: 'pack-1',
            assetId: 'confetti',
            version: '2',
            label: 'confetti',
        });
        expect(resolvedPack).toEqual({
            mediaType: 'image/png',
            dataUrl: `data:image/png;base64,${PNG_BASE64}`,
        });
        expect(executeAction).toHaveBeenCalledWith(
            'artifact.get',
            { artifactId: 'pack-1', revision: { bodyVersion: 2 } },
            expect.anything(),
        );

        const resolvedGif = await host.resolveLinkedGif!({
            kind: 'linked_gif',
            providerId: 'happier.klipy:klipy',
            vendorId: 'gif-42',
            label: 'Party',
            attribution: 'KLIPY',
        });
        expect(resolvedGif).toEqual({
            url: 'https://media.klipy.test/gif-42.gif',
            alt: 'Party',
            attribution: 'KLIPY',
        });

        // Mount DesignCommentPopover with this host and verify lazy picker load + expression-only send.
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        const onReply = vi.fn<(draft: DesignCommentInput) => void>();
        await act(async () => {
            root.render(
                <DesignCommentPopover
                    thread={null}
                    where="Hero"
                    placement="anchored"
                    style={{}}
                    canAskAgent={false}
                    expressionHost={host}
                    onReply={onReply}
                    onAskAgent={() => {}}
                    onClose={() => {}}
                />,
            );
        });
        const addBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Add expression"]');
        expect(addBtn).not.toBeNull();
        await act(async () => { addBtn!.click(); });
        const optionBtns = [...container.querySelectorAll<HTMLButtonElement>('.dce-expr-picker button')];
        const optionBtn = optionBtns.find((btn) => btn.textContent === 'confetti');
        const page2OptionBtn = optionBtns.find((btn) => btn.textContent === 'sparkle');
        expect(optionBtn).toBeDefined();
        expect(page2OptionBtn).toBeDefined();
        await act(async () => { optionBtn!.click(); });
        const sendBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
        expect(sendBtn.disabled).toBe(false);
        await act(async () => { sendBtn.click(); });
        expect(onReply).toHaveBeenCalledWith({
            text: '',
            expressions: [{
                kind: 'pack_asset',
                packId: 'pack-1',
                assetId: 'confetti',
                version: '2',
                label: 'confetti',
            }],
        });
        await act(async () => { root.unmount(); });
    });
});
