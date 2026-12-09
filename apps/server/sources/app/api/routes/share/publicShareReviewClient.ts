/// <reference lib="dom" />

import {
    decodeBase64, encodeBase64, openPublicShareDataKeyV1, openSessionDataKeyBundleV0, sealBoxBundle, sealSessionDataKeyBundleV0,
    DiscussionTextMessageContentV1Schema, PublicShareReviewCommentResultV1Schema, PublicShareReviewGuestCommentsV1Schema,
    PublicShareReviewMutationResultV1Schema, type PublicShareReviewCommentV1, type PublicShareReviewOpenV1,
} from '@happier-dev/protocol/sharing/public-viewer';

export const PUBLIC_SHARE_GUEST_SECRET_HEADER = 'x-public-share-guest-secret';
const GUEST_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

type GuestStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * One random guest secret per link, kept on this device: it is how the server knows which comments are this
 * guest's own across visits. It is independent of the link's fragment key and never leaves in a URL.
 */
export function readPublicShareGuestSecret(storage: GuestStorage | null, lookupId: string,
    randomBytes: (length: number) => Uint8Array): string {
    const key = `happier.publicShare.guest.${lookupId}`;
    try {
        const saved = storage?.getItem(key);
        if (saved && GUEST_SECRET_PATTERN.test(saved)) return saved;
    } catch { /* Storage can be blocked; this visit keeps a secret of its own. */ }
    const secret = encodeBase64(randomBytes(32), 'base64url');
    try { storage?.setItem(key, secret); } catch { /* As above. */ }
    return secret;
}

export type PublicShareReviewPin = Readonly<{ frameId: string; nodeId: string; x: number; y: number }>;
export type PublicShareGuestComment = Readonly<{
    id: string; replyTo: string | null; mine: boolean; createdAt: number;
    /** Null when this device cannot open the comment (wrong key or a damaged body). */
    opened: Readonly<{ name: string; text: string; pin: PublicShareReviewPin | null }> | null;
}>;
export type PublicShareReviewFailure = 'comments_disabled' | 'unavailable' | 'network_error' | 'invalid';
export type PublicShareReviewResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; failure: PublicShareReviewFailure }>;
export type PublicShareReviewPage = Readonly<{
    review: PublicShareReviewOpenV1; comments: readonly PublicShareGuestComment[]; nextBeforeSeq: number | null;
}>;
export type PublicShareCommentDraft = Readonly<{ text: string; name: string; email?: string; pin?: PublicShareReviewPin | null; replyTo?: string }>;

export type PublicShareReviewClient = Readonly<{
    /** Comments can be sealed and opened on this device (an encrypted link needs its review key). */
    readable: boolean;
    list(beforeSeq?: number): Promise<PublicShareReviewResult<PublicShareReviewPage>>;
    post(draft: PublicShareCommentDraft): Promise<PublicShareReviewResult<PublicShareGuestComment>>;
    edit(comment: PublicShareGuestComment, text: string): Promise<PublicShareReviewResult<PublicShareGuestComment>>;
    remove(commentId: string): Promise<PublicShareReviewResult<null>>;
}>;

/** The guest's comment requests on one admitted link: the same credential-free fetch as the content read, plus the guest secret. */
export function createPublicShareReviewClient(input: Readonly<{
    origin: string; lookupId: string; guestSecret: string; fragmentSecret: string; consent: boolean; encrypted: boolean;
    review: PublicShareReviewOpenV1; fetch: typeof fetch; randomBytes: (length: number) => Uint8Array;
}>): PublicShareReviewClient {
    let review = input.review;
    const key = review.sealedDiscussionKey
        ? openPublicShareDataKeyV1({ encryptedDataKey: review.sealedDiscussionKey, secret: input.fragmentSecret }) : null;
    const readable = input.encrypted ? key !== null : true;
    const base = `/v1/public-shares/${encodeURIComponent(input.lookupId)}/comments`;

    async function request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, query: Record<string, string>, body?: unknown) {
        const url = new URL(path, input.origin);
        if (input.consent) url.searchParams.set('consent', 'true');
        for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
        let response: Response;
        try {
            response = await input.fetch(url.toString(), {
                method, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
                headers: { [PUBLIC_SHARE_GUEST_SECRET_HEADER]: input.guestSecret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
        } catch {
            return { ok: false as const, failure: 'network_error' as const };
        }
        let raw: unknown = null;
        try { raw = await response.json(); } catch { /* An empty or broken body is judged by its status below. */ }
        if (response.ok) return { ok: true as const, raw };
        const code = raw !== null && typeof raw === 'object' && 'error' in raw ? (raw as { error: unknown }).error : null;
        return { ok: false as const, failure: code === 'public_share_comments_disabled' ? 'comments_disabled' as const
            : response.status === 503 ? 'network_error' as const : response.status === 404 || response.status === 403 ? 'unavailable' as const
                : 'invalid' as const };
    }

    async function open(row: PublicShareReviewCommentV1): Promise<PublicShareGuestComment> {
        let value: unknown = null;
        try {
            if (row.content.t === 'plain') value = row.content.v;
            else if (key) {
                const opened = await openSessionDataKeyBundleV0(decodeBase64(row.content.c), key);
                if (opened.status === 'authenticated') value = opened.value;
            }
        } catch { value = null; }
        const parsed = DiscussionTextMessageContentV1Schema.safeParse(value);
        const display = parsed.success ? parsed.data.publicReview : undefined;
        const text = parsed.success ? parsed.data.parts.flatMap(part => part.t === 'text' ? [part.text] : []).join('') : '';
        return { id: row.id, replyTo: row.replyTo ?? null, mine: row.mine, createdAt: row.createdAt,
            opened: display && text ? { name: display.name, text, pin: display.pin ?? null } : null };
    }

    async function content(text: string, name: string, pin: PublicShareReviewPin | null | undefined) {
        const message = { v: 1, parts: [{ t: 'text', text }], publicReview: { name, ...(pin ? { pin } : {}) } };
        return key ? { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(message, key)) }
            : { t: 'plain' as const, v: message };
    }

    function email(value: string | undefined) {
        const address = value?.trim();
        if (!address || review.email.mode === 'hidden') return undefined;
        if (review.email.mode === 'plain') return { t: 'plain' as const, v: address };
        return { t: 'encrypted' as const, c: encodeBase64(sealBoxBundle({ plaintext: new TextEncoder().encode(address),
            recipientPublicKey: decodeBase64(review.email.publicKey), randomBytes: input.randomBytes })) };
    }

    return {
        readable,
        async list(beforeSeq) {
            const response = await request('GET', base, beforeSeq === undefined ? {} : { beforeSeq: String(beforeSeq) });
            if (!response.ok) return response;
            const parsed = PublicShareReviewGuestCommentsV1Schema.safeParse(response.raw);
            if (!parsed.success) return { ok: false, failure: 'invalid' };
            const { comments, nextBeforeSeq, ...open_ } = parsed.data;
            review = open_;
            return { ok: true, value: { review, comments: await Promise.all(comments.map(open)), nextBeforeSeq } };
        },
        async post(draft) {
            if (!readable) return { ok: false, failure: 'invalid' };
            const sealedEmail = draft.replyTo ? undefined : email(draft.email);
            const response = await request('POST', base, {}, {
                localId: globalThis.crypto.randomUUID(),
                content: await content(draft.text, draft.name, draft.replyTo ? null : draft.pin),
                ...(draft.replyTo ? { replyTo: draft.replyTo } : {}),
                ...(sealedEmail ? { email: sealedEmail } : {}),
            });
            if (!response.ok) return response;
            const parsed = PublicShareReviewCommentResultV1Schema.safeParse(response.raw);
            return parsed.success ? { ok: true, value: await open(parsed.data.comment) } : { ok: false, failure: 'invalid' };
        },
        async edit(comment, text) {
            if (!readable || !comment.opened) return { ok: false, failure: 'invalid' };
            const response = await request('PATCH', `${base}/${encodeURIComponent(comment.id)}`, {},
                { content: await content(text, comment.opened.name, comment.opened.pin) });
            if (!response.ok) return response;
            if (!PublicShareReviewMutationResultV1Schema.safeParse(response.raw).success) return { ok: false, failure: 'invalid' };
            return { ok: true, value: { ...comment, opened: { ...comment.opened, text } } };
        },
        async remove(commentId) {
            const response = await request('DELETE', `${base}/${encodeURIComponent(commentId)}`, {});
            if (!response.ok) return response;
            return PublicShareReviewMutationResultV1Schema.safeParse(response.raw).success ? { ok: true, value: null } : { ok: false, failure: 'invalid' };
        },
    };
}
