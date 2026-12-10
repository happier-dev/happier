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

        const host = createDesignExpressionHost({
            executeAction,
            signal: new AbortController().signal,
            askBeforeLoadingExternalGifs: false,
            resolveMediaSource: (providerId) => (
                providerId === 'happier.klipy:klipy' ? { acquireActionId: 'happier.klipy/acquire' } : null
            ),
        });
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

    it('enforces exact pack version matching, never falls back to latest on non-decimal versions, and routes published packs through readPublicPackAsset', async () => {
        const executeAction = vi.fn(async (actionId: string) => {
            if (actionId === 'artifact.get') {
                return {
                    artifact: {
                        artifactId: 'pack-1',
                        header: { kind: 'asset_pack.v1', title: 'Party' },
                        ownerAccountId: 'owner',
                        access: 'owner',
                        body: JSON.stringify({
                            kind: 'asset',
                            version: '2',
                            itemType: 'sticker',
                            items: [{ id: 'confetti', label: 'confetti', mediaType: 'image/png', contentBase64: PNG_BASE64 }],
                        }),
                        revision: { headerVersion: 1, bodyVersion: 2 },
                        seq: 1,
                        createdAt: 1,
                        updatedAt: 1,
                    },
                };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });
        const readPublicPackAsset = vi.fn(async (ref: { packId: string; assetId: string; version: string }) => (
            ref.packId === 'community/party-pack' && ref.version === '1.0.0' && ref.assetId === 'confetti'
                ? { mediaType: 'image/png', dataUrl: `data:image/png;base64,${PNG_BASE64}` }
                : null
        ));

        const host = createDesignExpressionHost({
            executeAction,
            readPublicPackAsset,
            signal: new AbortController().signal,
        });

        // Payload version mismatch ('1' requested, '2' returned) must fail closed.
        expect(await host.resolvePackAsset!({
            kind: 'pack_asset',
            packId: 'pack-1',
            assetId: 'confetti',
            version: '1',
            label: 'confetti',
        })).toBeNull();

        // Semver published reference must NOT call artifact.get without revision; uses readPublicPackAsset.
        executeAction.mockClear();
        expect(await host.resolvePackAsset!({
            kind: 'pack_asset',
            packId: 'community/party-pack',
            assetId: 'confetti',
            version: '1.0.0',
            label: 'confetti',
        })).toEqual({
            mediaType: 'image/png',
            dataUrl: `data:image/png;base64,${PNG_BASE64}`,
        });
        expect(executeAction).not.toHaveBeenCalled();

        // Without a public reader, a non-decimal version must still fail closed with 0 artifact.get calls.
        const privateOnlyHost = createDesignExpressionHost({
            executeAction,
            signal: new AbortController().signal,
        });
        expect(await privateOnlyHost.resolvePackAsset!({
            kind: 'pack_asset',
            packId: 'community/party-pack',
            assetId: 'confetti',
            version: '1.0.0',
            label: 'confetti',
        })).toBeNull();
        expect(executeAction).not.toHaveBeenCalled();
    });

    it('gates linked GIFs on canonical external-media consent and declared mediaSource acquire action (zero guessed acquire)', async () => {
        const executeAction = vi.fn(async (actionId: string, input: unknown) => {
            if (actionId === 'happier.klipy/fetchGif') {
                const { itemRef } = input as { itemRef: string };
                return {
                    kind: 'link',
                    url: `https://media.klipy.test/${itemRef}.gif`,
                    rights: { label: 'KLIPY API Terms', termsUrl: 'https://klipy.com/support/api-terms' },
                    credit: { text: 'KLIPY' },
                };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });

        const gifRef = {
            kind: 'linked_gif' as const,
            providerId: 'happier.klipy:klipy',
            vendorId: 'gif-99',
            label: 'Celebrate',
            attribution: 'KLIPY',
        };

        // 1. Default askBeforeLoadingExternalGifs=true: returns consentRequired with 0 acquire RPCs.
        const consentHost = createDesignExpressionHost({
            executeAction,
            signal: new AbortController().signal,
            resolveMediaSource: (providerId) => (
                providerId === 'happier.klipy:klipy' ? { acquireActionId: 'happier.klipy/fetchGif' } : null
            ),
        });
        expect(await consentHost.resolveLinkedGif!(gifRef)).toEqual({ consentRequired: true });
        expect(executeAction).not.toHaveBeenCalled();

        // Once consent is granted, uses the declared acquireActionId (not guessed `${pluginId}/acquire`).
        expect(await consentHost.resolveLinkedGif!(gifRef, { consent: true })).toEqual({
            url: 'https://media.klipy.test/gif-99.gif',
            alt: 'Celebrate',
            attribution: 'KLIPY',
        });
        expect(executeAction).toHaveBeenCalledWith(
            'happier.klipy/fetchGif',
            { itemRef: 'gif-99' },
            expect.anything(),
        );

        // 2. When source is unavailable (Home disabled / plugin uninstalled), returns unavailable with 0 acquire RPCs.
        executeAction.mockClear();
        const unavailableHost = createDesignExpressionHost({
            executeAction,
            signal: new AbortController().signal,
            askBeforeLoadingExternalGifs: false,
            resolveMediaSource: () => null,
        });
        expect(await unavailableHost.resolveLinkedGif!(gifRef, { consent: true })).toEqual({ unavailable: true });
        expect(executeAction).not.toHaveBeenCalled();

        // 3. Mounted DesignCommentPopover waits for user tap before calling acquire when consent is required.
        executeAction.mockClear();
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);
        await act(async () => {
            root.render(
                <DesignCommentPopover
                    thread={{
                        id: 'thread-1',
                        messages: [{
                            id: 'msg-1',
                            author: { name: 'Ada', initials: 'A', color: '#444', agent: false },
                            createdAt: 'now',
                            parts: [{ text: 'Celebrate', expression: gifRef }],
                        }],
                    }}
                    where="Hero"
                    placement="anchored"
                    style={{}}
                    canAskAgent={false}
                    expressionHost={consentHost}
                    onReply={() => {}}
                    onAskAgent={() => {}}
                    onClose={() => {}}
                />,
            );
        });
        expect(executeAction).not.toHaveBeenCalled();
        expect(container.querySelector('img.dce-expr-gif')).toBeNull();
        const loadBtn = container.querySelector<HTMLButtonElement>('button[data-action="load-gif"]');
        expect(loadBtn).not.toBeNull();
        await act(async () => { loadBtn!.click(); });
        expect(executeAction).toHaveBeenCalledWith('happier.klipy/fetchGif', { itemRef: 'gif-99' }, expect.anything());
        expect(container.querySelector<HTMLImageElement>('img.dce-expr-gif')?.src).toBe('https://media.klipy.test/gif-99.gif');
        await act(async () => { root.unmount(); });
    });
});
