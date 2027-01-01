import { describe, expect, it, vi } from 'vitest';
import { deriveBoxPublicKeyFromSeed, openBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1, createHomeCommunitySourceV1, HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries/registrySourcesV1';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { encodePlainArtifactStoredContent, sealPublicShareDataKeyV1 } from '@happier-dev/protocol';
import { decodeBase64, encodeBase64, messageReactionKey, openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/sharing/public-viewer';
import { loadPublicShareViewerContent } from './publicShareViewerClient';
import { createPublicShareReviewClient, PUBLIC_SHARE_GUEST_SECRET_HEADER, readPublicShareGuestSecret } from './publicShareReviewClient';
import { decodeMarkdownTextQuoteAnchor, encodeMarkdownTextQuoteAnchor } from '@happier-dev/protocol/artifacts/markdownTextQuoteAnchorV1';

// One browser HTTP signature keeps URL admission typed (the network is the boundary under test).
type BrowserFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const fragmentSecret = 'A'.repeat(43);
const guestSecret = 'g'.repeat(43);
const reviewKey = new Uint8Array(32).fill(9);
const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
const ownerSeed = new Uint8Array(32).fill(5);
const pin = { frameId: 'pricing', nodeId: 'team-card', x: 0.25, y: 0.5 };

function encryptedReview() {
    return { commentMode: 'open' as const, commentVisibility: 'own_and_replies' as const,
        sealedDiscussionKey: sealPublicShareDataKeyV1({ dataKey: reviewKey, secret: fragmentSecret, randomBytes }),
        email: { mode: 'encrypted' as const, publicKey: encodeBase64(deriveBoxPublicKeyFromSeed(ownerSeed)) } };
}
function client(review: ReturnType<typeof encryptedReview> | Record<string, unknown>, fetch: BrowserFetch, encrypted = true, consent = true) {
    return createPublicShareReviewClient({ origin: 'https://share.example.test', lookupId: 'look up', guestSecret, fragmentSecret,
        consent, encrypted, review: review as ReturnType<typeof encryptedReview>, fetch, randomBytes });
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('public share guest review client', () => {
    it('keeps one random guest secret per link on this device, and still has one when storage is blocked', () => {
        const saved = new Map<string, string>();
        const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
        const first = readPublicShareGuestSecret(storage, 'link-a', randomBytes);
        expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(readPublicShareGuestSecret(storage, 'link-a', randomBytes)).toBe(first);
        expect(readPublicShareGuestSecret(storage, 'link-b', randomBytes)).not.toBe(first);
        const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
        expect(readPublicShareGuestSecret(blocked, 'link-a', randomBytes)).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    });

    it('sends the guest secret on the admitted content read and hands the review to the page', async () => {
        const review = { commentMode: 'open', commentVisibility: 'everyone', sealedDiscussionKey: null, email: { mode: 'plain' } };
        const fetch = vi.fn<BrowserFetch>().mockResolvedValue(json({
            subject: { kind: 'artifact', id: 'artifact' }, encryptionMode: 'plain', encryptedDataKey: null, keyDerivation: 'fragment_v1',
            isConsentRequired: false, review, content: { kind: 'artifact', headerVersion: 1, bodyVersion: 1,
                header: encodePlainArtifactStoredContent({ title: 'Pricing', kind: 'design_preview.v1' }),
                body: encodePlainArtifactStoredContent({ body: 'frames' }) },
        }));
        const result = await loadPublicShareViewerContent({ location: { origin: 'https://share.example.test', pathname: '/s/lookup',
            hash: `#k=${fragmentSecret}` }, fetch, guestSecret: lookupId => `${lookupId}:${guestSecret}` });
        expect(new Headers(fetch.mock.calls[0]![1]?.headers).get(PUBLIC_SHARE_GUEST_SECRET_HEADER)).toBe(`lookup:${guestSecret}`);
        expect(fetch.mock.calls[0]![1]?.credentials).toBe('omit');
        expect(result).toMatchObject({ status: 'ready', review: { open: review, lookupId: 'lookup', guestSecret: `lookup:${guestSecret}` } });
    });

    it('seals an encrypted link’s comment with its review key and the guest email for the owner only', async () => {
        const fetch = vi.fn<BrowserFetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            return json({ comment: { id: 'comment-1', content: body.content, mine: true, createdAt: 1 } });
        });
        const result = await client(encryptedReview(), fetch).post({ text: 'Show yearly prices', name: 'Ada', email: 'ada@example.test', pins: [pin] });
        const [url, init] = fetch.mock.calls[0]!;
        expect(String(url)).toBe('https://share.example.test/v1/public-shares/look%20up/comments?consent=true');
        expect(new Headers(init?.headers).get(PUBLIC_SHARE_GUEST_SECRET_HEADER)).toBe(guestSecret);
        expect(init?.credentials).toBe('omit');
        const body = JSON.parse(String(init?.body));
        expect(JSON.stringify(body)).not.toContain('Show yearly prices');
        expect(JSON.stringify(body)).not.toContain('ada@example.test');
        expect(await openSessionDataKeyBundleV0(decodeBase64(body.content.c), reviewKey)).toEqual({ status: 'authenticated',
            value: { v: 1, parts: [{ t: 'text', text: 'Show yearly prices' }], publicReview: { name: 'Ada', pin } } });
        const email = openBoxBundle({ bundle: decodeBase64(body.email.c), recipientSecretKeyOrSeed: ownerSeed });
        expect(email && new TextDecoder().decode(email)).toBe('ada@example.test');
        expect(result).toEqual({ ok: true, value: { id: 'comment-1', replyTo: null, mine: true, author: 'guest', createdAt: 1,
            opened: { name: 'Ada', text: 'Show yearly prices', pins: [pin] }, reactions: [] } });
    });

    it.each([['plain', { t: 'plain', v: 'ada@example.test' }], ['hidden', undefined]] as const)(
        'follows the link’s %s email mode and never pins or emails a reply', async (mode, email) => {
            const bodies: Array<Record<string, unknown>> = [];
            const fetch = vi.fn<BrowserFetch>(async (_url, init) => {
                const body = JSON.parse(String(init?.body));
                bodies.push(body);
                return json({ comment: { id: `c${bodies.length}`, content: body.content, mine: true, createdAt: 1 } });
            });
            const reviews = client({ commentMode: 'open', commentVisibility: 'own_and_replies', sealedDiscussionKey: null, email: { mode } }, fetch, false);
            await reviews.post({ text: 'Top', name: 'Ada', email: 'ada@example.test', pins: [pin] });
            await reviews.post({ text: 'Reply', name: 'Ada', email: 'ada@example.test', pins: [pin], replyTo: 'c1' });
            expect(bodies[0]!.email).toEqual(email);
            expect(bodies[0]!.content).toEqual({ t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Top' }], publicReview: { name: 'Ada', pin } } });
            expect(bodies[1]).toMatchObject({ replyTo: 'c1', content: { t: 'plain', v: { publicReview: { name: 'Ada' } } } });
            expect(bodies[1]).not.toHaveProperty('email');
            expect(JSON.stringify(bodies[1])).not.toContain('team-card');
        });

    it('keeps a comment, reply and edit typed with decomposed accents readable at once and after reopening', async () => {
        const decomposed = 'Cafe\u0301';
        const stored: Array<Record<string, unknown>> = [];
        const review = encryptedReview();
        const fetch = vi.fn<BrowserFetch>(async (url, init) => {
            if (init?.method === 'GET') return json({ ...review, nextBeforeSeq: null, comments: stored });
            const body = JSON.parse(String(init?.body));
            if (init?.method === 'PATCH') {
                stored.find(row => String(url).includes(`/comments/${row.id}`))!.content = body.content;
                return json({ success: true });
            }
            const comment = { id: `c${stored.length + 1}`, content: body.content, mine: true, createdAt: 1,
                ...(body.replyTo ? { replyTo: body.replyTo } : {}) };
            stored.push(comment);
            return json({ comment });
        });
        const reviews = client(review, fetch);
        const opened = { name: 'Café', text: 'Café' };
        const posted = await reviews.post({ text: decomposed, name: decomposed });
        expect(posted).toMatchObject({ ok: true, value: { opened } });
        expect(await reviews.post({ text: decomposed, name: decomposed, replyTo: 'c1' })).toMatchObject({ ok: true, value: { opened } });
        expect(await client(review, fetch).list()).toMatchObject({ ok: true, value: { comments: [{ opened }, { opened }] } });
        if (!posted.ok) throw new Error('Expected the posted comment');
        const edited = { name: 'Café', text: 'Café 2' };
        expect(await reviews.edit(posted.value, `${decomposed} 2`)).toMatchObject({ ok: true, value: { opened: edited } });
        expect(await client(review, fetch).list()).toMatchObject({ ok: true, value: { comments: [{ opened: edited }, { opened }] } });
    });

    it('retries equivalent sealed comments and replies after Continue', async () => {
        const sends: string[] = [];
        const fetch = vi.fn<BrowserFetch>(async (_url, init) => {
            sends.push(String(init?.body));
            if (sends.length === 1) throw new TypeError('Response lost');
            if (sends.length === 2) return new Response(null, { status: 504 });
            const body = JSON.parse(sends.at(-1)!);
            return json({ comment: { id: 'guest-comment', ...(body.replyTo ? { replyTo: body.replyTo } : {}),
                content: body.content, mine: true, createdAt: 1 } });
        });
        const review = encryptedReview();
        const reviews = client(review, fetch, true, false);
        const root = { text: 'Café', name: 'Amélie', email: 'ada@example.test', pins: [pin] };
        const reply = { text: 'Résumé', name: 'Amélie', replyTo: 'existing' };
        expect(await reviews.post(root)).toEqual({ ok: false, failure: 'network_error' });
        const timeout = await reviews.post(reply);
        const resumed = reviews.afterConsent(review, true);
        const postedReply = await resumed.post({ ...reply, text: 'Re\u0301sume\u0301 ', name: 'Ame\u0301lie ' });
        const postedRoot = await resumed.post({ ...root, text: ' Cafe\u0301 ', name: ' Ame\u0301lie', email: ' ada@example.test ' });
        expect(postedReply).toMatchObject({ ok: true, value: { replyTo: 'existing', opened: { text: reply.text, name: reply.name } } });
        expect(postedRoot).toMatchObject({ ok: true, value: { opened: { text: root.text, name: root.name, pins: [pin] } } });
        expect(fetch.mock.calls.map(([url]) => new URL(String(url)).searchParams.has('consent'))).toEqual([false, false, true, true]);
        expect(sends[3]).toBe(sends[0]);
        expect(sends[2]).toBe(sends[1]);
        expect(timeout).toEqual({ ok: false, failure: 'network_error' });
    });

    it('uses a fresh send ID for a changed, cancelled, or already confirmed draft', async () => {
        const sentIds: string[] = [];
        const fetch = vi.fn<BrowserFetch>(async (_url, init) => {
            const body = JSON.parse(String(init?.body));
            sentIds.push(body.localId);
            if (sentIds.length <= 2) throw new TypeError('Response lost');
            return json({ comment: { id: body.localId, replyTo: body.replyTo, content: body.content, mine: true, createdAt: 1 } });
        });
        const reviews = client(encryptedReview(), fetch);
        const draft = { text: 'Follow-up', name: 'Ada', replyTo: 'existing' };
        const changed = { ...draft, text: 'One more detail' };
        expect(await reviews.post(draft)).toEqual({ ok: false, failure: 'network_error' });
        expect(await reviews.post(changed)).toEqual({ ok: false, failure: 'network_error' });
        reviews.discardPostDraft('existing');
        expect(await reviews.post(changed)).toMatchObject({ ok: true });
        expect(await reviews.post(changed)).toMatchObject({ ok: true });
        expect(new Set(sentIds).size).toBe(4);
    });

    it('opens what this key can read and marks the rest unreadable instead of failing the list', async () => {
        const readable = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, parts: [{ t: 'text', text: 'Looks good' }],
            publicReview: { name: 'Ben' } }, reviewKey));
        const foreign = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, parts: [{ t: 'text', text: 'Secret' }],
            publicReview: { name: 'Eve' } }, new Uint8Array(32).fill(1)));
        const review = encryptedReview();
        const fetch = vi.fn<BrowserFetch>().mockResolvedValue(json({ ...review, commentVisibility: 'everyone', nextBeforeSeq: 4, comments: [
            { id: 'a', content: { t: 'encrypted', c: readable }, mine: false, createdAt: 2 },
            { id: 'b', content: { t: 'encrypted', c: foreign }, replyTo: 'a', mine: false, createdAt: 3 },
        ] }));
        const result = await client(review, fetch).list(9);
        expect(String(fetch.mock.calls[0]![0])).toContain('beforeSeq=9');
        expect(result).toMatchObject({ ok: true, value: { nextBeforeSeq: 4, review: { commentVisibility: 'everyone' }, comments: [
            { id: 'a', replyTo: null, opened: { name: 'Ben', text: 'Looks good', pins: [] } },
            { id: 'b', replyTo: 'a', opened: null },
        ] } });
    });

    it.each([false, true])('shows private pack labels in owner replies with encryption %s', async encrypted => {
        const review = encrypted ? encryptedReview() : {
            commentMode: 'open', commentVisibility: 'own_and_replies', sealedDiscussionKey: null, email: { mode: 'hidden' },
        };
        const expression = {
            t: 'expression',
            attachment: {
                v: 1, instanceId: 'sticker-reply', attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: 'ship-it',
                value: { kind: 'pack_asset', packId: 'fb0921df-edc8-4295-a66b-5ee8bbc26eb3', assetId: 'ship-it', version: '2', label: 'ship-it' },
                presentation: { label: 'ship-it', typeLabel: 'Sticker' },
            },
        };
        const parts = [[expression], [{ t: 'text', text: 'Ready ' }, expression, { t: 'text', text: ' now' }]];
        const comments = await Promise.all(parts.map(async (body, index) => {
            const value = { v: 1, parts: body, publicReview: { name: 'Owner' } };
            const content = encrypted
                ? { t: 'encrypted', c: encodeBase64(await sealSessionDataKeyBundleV0(value, reviewKey)) }
                : { t: 'plain', v: value };
            return { id: `reply-${index}`, replyTo: 'guest-thread', author: 'owner', content, mine: false, createdAt: index + 1 };
        }));
        const fetch = vi.fn<BrowserFetch>().mockResolvedValue(json({ ...review, comments, nextBeforeSeq: null }));

        const result = await client(review, fetch, encrypted).list();

        expect(result).toMatchObject({ ok: true, value: { comments: [
            { id: 'reply-0', opened: { name: 'Owner', text: ':ship-it:', pins: [] } },
            { id: 'reply-1', opened: { name: 'Owner', text: 'Ready :ship-it: now', pins: [] } },
        ] } });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each(['https://api-alpha.happier.dev', undefined])('reads built-in stickers only from the catalog named by the Home (%s)', async buildCatalogServiceUrl => {
        const origin = 'https://isolated-review.example.test';
        const review = encryptedReview();
        const parts = [{ t: 'expression', attachment: {
            v: 1, instanceId: 'sticker', attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: 'ship-it',
            value: { kind: 'pack_asset', packId: `${HAPPIER_COMMUNITY_SOURCE_ID}/release-pack`, assetId: 'ship-it', version: '2', label: 'ship-it' },
            presentation: { label: 'ship-it', typeLabel: 'Sticker' },
        } }];
        const c = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, parts, publicReview: { name: 'Owner' } }, reviewKey));
        const fetch = vi.fn<BrowserFetch>()
            .mockResolvedValueOnce(json({ ...review, comments: [{ id: 'reply', replyTo: 'guest-thread', author: 'owner', mine: false,
                createdAt: 1, content: { t: 'encrypted', c } }], nextBeforeSeq: null }))
            .mockResolvedValueOnce(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } }));
        const options = { origin, buildCatalogServiceUrl, lookupId: 'link', guestSecret, fragmentSecret,
            consent: false, encrypted: true, review, fetch, randomBytes };
        const result = await createPublicShareReviewClient(options).list();
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.failure);
        const opened = result.value.comments[0]?.opened;
        expect(opened?.text).toBe(':ship-it:');
        if (!buildCatalogServiceUrl) {
            expect(opened?.parts).toBeUndefined();
            return;
        }
        const sticker = opened?.parts?.[0];
        if (!sticker || typeof sticker === 'string' || !sticker.readImage) throw new Error('Expected a published sticker');
        expect(await sticker.readImage(new AbortController().signal)).toBe('data:image/png;base64,iVBORw==');
        expect(fetch).toHaveBeenLastCalledWith(`${buildCatalogServiceUrl}${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/release-pack/versions/2/ship-it`,
            expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
    });

    it('opens a self-hosted published sticker on the review origin without forwarding guest credentials', async () => {
        const origin = 'https://isolated-review.example.test';
        const home = createHomeCommunitySourceV1({ indexUrl: 'https://public-home.example.test', title: 'Home' });
        const foreign = createHomeCommunitySourceV1({ indexUrl: 'https://unrelated-home.example.test', title: 'Other Home' });
        const review = encryptedReview();
        const parts = [home, foreign].map(source => ({
            t: 'expression',
            attachment: {
                v: 1, instanceId: source.id, attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: 'ship-it',
                value: { kind: 'pack_asset', packId: `${source.id}/release-pack`, assetId: 'ship-it', version: '2', label: 'ship-it' },
                presentation: { label: 'ship-it', typeLabel: 'Sticker' },
            },
        }));
        const c = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, parts, publicReview: { name: 'Owner' } }, reviewKey));
        const exactUrl = new URL(`${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/release-pack/versions/2/ship-it`, origin).href;
        const fetch = vi.fn<BrowserFetch>(async target => String(target) === exactUrl
            ? new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } })
            : json({ ...review, comments: [{ id: 'reply', replyTo: 'guest-thread', author: 'owner', mine: false,
                createdAt: 1, content: { t: 'encrypted', c } }], nextBeforeSeq: null }));
        const result = await createPublicShareReviewClient({
            origin, homeCommunitySourceId: home.id, lookupId: 'link', guestSecret, fragmentSecret,
            consent: false, encrypted: true, review, fetch, randomBytes,
        }).list();
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.failure);
        const rendered = result.value.comments[0]?.opened?.parts;
        expect(rendered).toEqual([{ fallback: ':ship-it:', itemType: 'sticker', label: 'ship-it', readImage: expect.any(Function) }, ':ship-it:']);
        const sticker = rendered?.[0];
        if (!sticker || typeof sticker === 'string' || !sticker.readImage) throw new Error('Expected a published sticker');
        expect(await sticker.readImage(new AbortController().signal)).toBe('data:image/png;base64,iVBORw==');
        expect(fetch).toHaveBeenCalledTimes(2);
        const [target, init] = fetch.mock.calls[1]!;
        expect(String(target)).toBe(exactUrl);
        expect(init?.credentials).toBe('omit');
        expect(new Headers(init?.headers).get(PUBLIC_SHARE_GUEST_SECRET_HEADER)).toBeNull();
    });

    it('keeps the typed consent refusal from the review route', async () => {
        const reviews = client(encryptedReview(), vi.fn<BrowserFetch>(async () =>
            json({ error: 'consent_required', requiresConsent: true }, 403)));
        expect(await reviews.list()).toEqual({ ok: false, failure: 'consent_required' });
    });

    it('distinguishes turned-off comments, a revoked link, a missing comment and an unreachable Home', async () => {
        const review = encryptedReview();
        const responses = [
            json({ error: 'public_share_comments_disabled' }, 403),
            json({ error: 'public_share_unavailable' }, 404),
            json({ error: 'discussion_not_found' }, 404),
        ];
        const fetch = vi.fn<BrowserFetch>(async () => {
            const next = responses.shift();
            if (!next) throw new TypeError('offline');
            return next;
        });
        const reviews = client(review, fetch);
        expect(await reviews.post({ text: 'Hi', name: 'Ada' })).toEqual({ ok: false, failure: 'comments_disabled' });
        expect(await reviews.remove('a')).toEqual({ ok: false, failure: 'unavailable' });
        expect(await reviews.remove('b')).toEqual({ ok: false, failure: 'comment_missing' });
        expect(await reviews.list()).toEqual({ ok: false, failure: 'network_error' });
    });

    it('keeps the posted sticker label when a guest reopens the review after a purge', async () => {
        const review = encryptedReview();
        const c = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, parts: [{
            t: 'expression',
            attachment: {
                v: 1, instanceId: 'sticker', attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: 'wave',
                value: { kind: 'pack_asset', packId: 'sunset', assetId: 'wave', version: '1', label: 'wave' },
                presentation: { label: 'wave', typeLabel: 'Sticker' },
            },
        }], publicReview: { name: 'Owner' } }, reviewKey));
        let purged = false;
        const fetch = vi.fn<BrowserFetch>(async target => {
            if (new URL(String(target)).pathname.endsWith('/assets/sunset/versions/1/wave')) {
                return purged ? new Response(null, { status: 404 })
                    : new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'content-type': 'image/png' } });
            }
            return json({ ...review, comments: [{ id: 'reply', author: 'owner', mine: false,
                createdAt: 1, content: { t: 'encrypted', c } }], nextBeforeSeq: null });
        });
        const reviewClient = client(review, fetch);
        const reopen = async () => {
            const result = await reviewClient.list();
            if (!result.ok) throw new Error(result.failure);
            const sticker = result.value.comments[0]?.opened?.parts?.[0];
            if (!sticker || typeof sticker === 'string' || !sticker.readImage) throw new Error('Expected a published sticker');
            return { fallback: sticker.fallback, image: await sticker.readImage(new AbortController().signal) };
        };
        expect(await reopen()).toEqual({ fallback: ':wave:', image: 'data:image/png;base64,iVBORw==' });
        purged = true;
        expect(await reopen()).toEqual({ fallback: ':wave:', image: null });
    });

    it('cannot comment on an encrypted link whose review key does not open with this fragment', async () => {
        const fetch = vi.fn<BrowserFetch>();
        const reviews = createPublicShareReviewClient({ origin: 'https://share.example.test', lookupId: 'lookup', guestSecret,
            fragmentSecret: 'B'.repeat(43), consent: false, encrypted: true, review: encryptedReview(), fetch, randomBytes });
        expect(reviews.readable).toBe(false);
        expect(await reviews.post({ text: 'Hi', name: 'Ada' })).toEqual({ ok: false, failure: 'invalid' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('starts both admitted reaction decrypts before the first settles and preserves reactor order', async () => {
        const review = encryptedReview();
        const reaction = { kind: 'unicode' as const, emoji: '👍' };
        const roles = ['owner', 'account'] as const;
        const facts = await Promise.all(roles.map(async author => ({
            targetKind: 'discussion_message', targetId: 'c1', actorId: author, mine: false, author,
            encryptedPayload: { t: 'encrypted', c: encodeBase64(await sealSessionDataKeyBundleV0(reaction, reviewKey)) },
        })));
        const offTarget = { ...facts[0], targetId: 'c2' };
        const fetch = vi.fn<BrowserFetch>().mockResolvedValue(json({ facts: [facts[0], offTarget, facts[1]] }));
        const subtle = globalThis.crypto.subtle;
        const importedKey = await subtle.importKey('raw', new Uint8Array(reviewKey), 'AES-GCM', false, ['decrypt']);
        const importKey = vi.spyOn(subtle, 'importKey').mockResolvedValue(importedKey);
        const decryptPayload = subtle.decrypt.bind(subtle);
        const firstStarted = Promise.withResolvers<void>();
        const releaseFirst = Promise.withResolvers<void>();
        const decrypt = vi.spyOn(subtle, 'decrypt').mockImplementation(async (...args) => {
            if (decrypt.mock.calls.length === 1) {
                firstStarted.resolve();
                await releaseFirst.promise;
            }
            return decryptPayload(...args);
        });
        const pending = client(review, fetch).react('c1', { operation: 'remove', equalityToken: 'A'.repeat(43) });
        try {
            const started = await Promise.race([firstStarted.promise.then(() => true), pending.then(() => false)]);
            expect(started).toBe(true);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(decrypt).toHaveBeenCalledTimes(2);
        } finally {
            releaseFirst.resolve();
            await pending;
            decrypt.mockRestore();
            importKey.mockRestore();
        }
        expect(await pending).toEqual({ ok: true, value: [{
            key: messageReactionKey(reaction), reaction, count: 2, mine: false, viewerToken: null,
            people: [{ actorId: 'owner', author: 'owner', mine: false }, { actorId: 'account', author: 'account', mine: false }],
        }] });
    });

    it('groups pack reactions by their full asset identity and preserves anonymous participant counts', async () => {
        const review = { commentMode: 'open', commentVisibility: 'everyone', sealedDiscussionKey: null, email: { mode: 'hidden' } };
        const first = { kind: 'pack_asset', packId: 'pack', version: '2', assetId: 'mark:done', label: 'Done' };
        const different = { ...first, version: '2:mark', assetId: 'done', label: 'Different' };
        const renamed = { ...first, label: 'Finished' };
        const facts = [first, different, renamed].map(reaction => ({
            targetKind: 'discussion_message', targetId: 'c1', actorId: 'account', author: 'account', mine: false,
            encryptedPayload: { t: 'plain', v: reaction },
        }));
        const fetch = vi.fn<BrowserFetch>().mockResolvedValue(json({
            ...review, nextBeforeSeq: null, comments: [{
                id: 'c1', content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Ready' }] } }, mine: false, createdAt: 1,
                reactions: facts,
            }],
        }));

        const result = await client(review, fetch, false).list();

        const anonymousAccount = { actorId: 'account', author: 'account', mine: false };
        expect(result).toMatchObject({ ok: true, value: { comments: [{ reactions: [
            { reaction: first, count: 2, people: [anonymousAccount, anonymousAccount] },
            { reaction: different, count: 1, people: [anonymousAccount] },
        ] }] } });
    });

    it('opens reaction facts from list and mutates guest reactions via PUT /comments/:messageId/reactions', async () => {
        const review = encryptedReview();
        const commentCipher = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, parts: [{ t: 'text', text: 'Ship it' }],
            publicReview: { name: 'Ben' } }, reviewKey));
        const thumbs = { kind: 'unicode' as const, emoji: '👍' };
        const ownerCipher = encodeBase64(await sealSessionDataKeyBundleV0(thumbs, reviewKey));
        const guestToken = deriveMessageReactionEqualityTokenV1({ targetKind: 'discussion_message', targetId: 'c1', actorId: 'guest-grant-1' }, thumbs, reviewKey);
        const guestCipher = encodeBase64(await sealSessionDataKeyBundleV0(thumbs, reviewKey));
        const fetch = vi.fn<BrowserFetch>()
            .mockResolvedValueOnce(json({
                ...review,
                guestActorId: 'guest-grant-1',
                nextBeforeSeq: null,
                comments: [{
                    id: 'c1', content: { t: 'encrypted', c: commentCipher }, mine: false, createdAt: 10,
                    reactions: [{
                        targetKind: 'discussion_message', targetId: 'c1', actorId: 'owner', author: 'owner',
                        encryptedPayload: { t: 'encrypted', c: ownerCipher },
                        mine: false,
                    }],
                }],
            }))
            .mockResolvedValueOnce(json({
                facts: [
                    { targetKind: 'discussion_message', targetId: 'c1', actorId: 'owner', author: 'owner',
                        encryptedPayload: { t: 'encrypted', c: ownerCipher }, mine: false },
                    { targetKind: 'discussion_message', targetId: 'c1', actorId: 'guest-grant-1', author: 'guest', equalityToken: guestToken,
                        encryptedPayload: { t: 'encrypted', c: guestCipher }, mine: true },
                ],
            }))
            .mockResolvedValueOnce(json({
                facts: [
                    { targetKind: 'discussion_message', targetId: 'c1', actorId: 'owner', author: 'owner',
                        encryptedPayload: { t: 'encrypted', c: ownerCipher }, mine: false },
                ],
            }));
        const reviews = client(review, fetch);
        const listed = await reviews.list();
        expect(listed.ok).toBe(true);
        if (!listed.ok) return;
        expect(listed.value.comments[0]!.reactions).toEqual([
            { key: messageReactionKey(thumbs), reaction: thumbs, count: 1, mine: false, viewerToken: null,
                people: [{ actorId: 'owner', author: 'owner', mine: false }] },
        ]);

        const added = await reviews.react('c1', { operation: 'add', reaction: thumbs });
        expect(added).toEqual({
            ok: true,
            value: [{ key: messageReactionKey(thumbs), reaction: thumbs, count: 2, mine: true, viewerToken: guestToken,
                people: [{ actorId: 'owner', author: 'owner', mine: false }, { actorId: 'guest-grant-1', author: 'guest', mine: true }] }],
        });
        const [putUrl, putInit] = fetch.mock.calls[1]!;
        expect(String(putUrl)).toBe('https://share.example.test/v1/public-shares/look%20up/comments/c1/reactions?consent=true');
        expect(putInit?.method).toBe('PUT');
        expect(putInit?.credentials).toBe('omit');
        expect(new Headers(putInit?.headers).get(PUBLIC_SHARE_GUEST_SECRET_HEADER)).toBe(guestSecret);
        const putBody = JSON.parse(String(putInit?.body));
        expect(putBody.operation).toBe('add');
        expect(putBody.equalityToken).toBe(guestToken);
        expect(putBody.encryptedPayload.t).toBe('encrypted');

        const removed = await reviews.react('c1', { operation: 'remove', equalityToken: guestToken });
        expect(removed).toEqual({
            ok: true,
            value: [{ key: messageReactionKey(thumbs), reaction: thumbs, count: 1, mine: false, viewerToken: null,
                people: [{ actorId: 'owner', author: 'owner', mine: false }] }],
        });
        const removeBody = JSON.parse(String(fetch.mock.calls[2]![1]?.body));
        expect(removeBody).toEqual({ operation: 'remove', equalityToken: guestToken });
    });

    it('round-trips Markdown text_quote review anchors through E2EE sealing and opening', async () => {
        const key = new Uint8Array(32).fill(5);
        const review = {
            commentMode: 'open' as const,
            commentVisibility: 'everyone' as const,
            sealedDiscussionKey: sealPublicShareDataKeyV1({ dataKey: key, secret: fragmentSecret, randomBytes: (n) => new Uint8Array(n).fill(7) }),
            email: { mode: 'hidden' as const },
        };
        const quote = { kind: 'text_quote' as const, exact: 'reversible', prefix: 'deployments ', suffix: ' and observable' };
        const pin = encodeMarkdownTextQuoteAnchor(quote, { start: 12, end: 22, totalLength: 40 });
        let savedContent: unknown = null;
        const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
            if (init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as { content: { t: string; c?: string } };
                expect(body.content.t).toBe('encrypted');
                expect(body.content.c).not.toContain('reversible');
                savedContent = body.content;
                return Response.json({ comment: { id: 'c-md', mine: true, createdAt: 100, content: savedContent } });
            }
            return Response.json({ ...review, comments: [{ id: 'c-md', mine: true, createdAt: 100, content: savedContent }], nextBeforeSeq: null });
        });
        const reviews = client(review, fetch);
        const posted = await reviews.post({ name: 'Sam', text: 'Check rollback timing.', pins: [pin] });
        expect(posted.ok).toBe(true);
        const listed = await reviews.list();
        expect(listed.ok).toBe(true);
        if (!listed.ok) return;
        const reopenedPin = listed.value.comments[0]!.opened!.pins[0];
        expect(reopenedPin).toEqual(pin);
        expect(decodeMarkdownTextQuoteAnchor(reopenedPin!)).toEqual(quote);
    });

    it('preserves typed rate_limited failures on HTTP 429 responses instead of collapsing to invalid', async () => {
        const review = {
            commentMode: 'open' as const,
            commentVisibility: 'everyone' as const,
            sealedDiscussionKey: null,
            email: { mode: 'hidden' as const },
        };
        const fetch = vi.fn<typeof globalThis.fetch>(async () =>
            new Response(JSON.stringify({ error: 'rate_limited' }), {
                status: 429,
                headers: { 'content-type': 'application/json' },
            }),
        );
        const reviews = client(review, fetch, false);
        expect(await reviews.post({ name: 'Sam', text: 'Fast post' })).toEqual({
            ok: false,
            failure: 'rate_limited',
        });
    });
});

it.each(['plain', 'encrypted'] as const)('sends and reopens album marks in a %s review, including retry and edit', async mode => {
    const encrypted = mode === 'encrypted';
    const review = encrypted ? encryptedReview() : { commentMode: 'open', commentVisibility: 'own_and_replies',
        sealedDiscussionKey: null, email: { mode: 'hidden' } };
    const pins = ['first', 'second', 'third'].map(frameId => ({ ...pin, frameId }));
    const writes: string[] = [];
    const stored = new Map<string, { id: string; content: unknown; mine: boolean; createdAt: number }>();
    const fetch = vi.fn<BrowserFetch>(async (_url, init) => {
        if (init?.method === 'GET') return json({ ...review, comments: [...stored.values()], nextBeforeSeq: null });
        const body = JSON.parse(String(init?.body));
        if (init?.method === 'PATCH') {
            stored.values().next().value!.content = body.content;
            return json({ success: true });
        }
        writes.push(String(init?.body));
        const comment = stored.get(body.localId) ?? { id: body.localId, content: body.content, mine: true, createdAt: 1 };
        stored.set(body.localId, comment);
        if (writes.length === 1 || writes.length === 3) throw new TypeError('Response lost');
        return json({ comment });
    });
    const first = client(review, fetch, encrypted);
    const draft = { text: 'Works across all three', name: 'Ada', pins };
    expect(await first.post(draft)).toMatchObject({ ok: false, failure: 'network_error' });
    expect(await first.post(draft)).toMatchObject({ ok: true, value: { opened: { pins } } });
    expect(writes[1]).toBe(writes[0]);
    expect(stored.size).toBe(1);

    const reopened = client(review, fetch, encrypted);
    const page = await reopened.list();
    expect(page).toMatchObject({ ok: true, value: { comments: [{ opened: { pins } }] } });
    if (!page.ok) throw new Error(page.failure);
    expect(await reopened.edit(page.value.comments[0]!, 'Edited')).toMatchObject({ ok: true, value: { opened: { pins } } });
    expect(await reopened.list()).toMatchObject({ ok: true, value: { comments: [{ opened: { text: 'Edited', pins } }] } });

    expect(await first.post(draft)).toMatchObject({ ok: false, failure: 'network_error' });
    expect(await first.post({ ...draft, pins: pins.slice(0, 2) })).toMatchObject({ ok: true });
    expect(JSON.parse(writes[3]!).localId).not.toBe(JSON.parse(writes[2]!).localId);
});
