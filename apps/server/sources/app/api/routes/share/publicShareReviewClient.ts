/// <reference lib="dom" />


import {
    decodeBase64, deriveMessageReactionEqualityTokenV1, encodeBase64, openPublicShareDataKeyV1, openSessionDataKeyBundleV0,
    sealPublicShareReviewEmailV1, sealSessionDataKeyBundleV0,
    DiscussionTextMessageContentV1Schema, MessageReactionV1Schema, PublicShareReviewCommentResultV1Schema, PublicShareReviewGuestCommentsV1Schema,
    PublicShareReviewMutationResultV1Schema, PublicShareReviewReactionMutationResponseV1Schema,
    formatExpressionFallbackV1, messageReactionKey, readDiscussionMessageExpressionV1, readRegistryPublishedAssetMemberAddressV1,
    RegistryAssetMediaTypeV1Schema, HAPPIER_COMMUNITY_SOURCE_ID,
    buildDiscussionPublicReviewDisplayV1, readDiscussionPublicReviewPinsV1,
    type DiscussionPublicReviewPinV1, type MessageReactionV1, type PublicShareReviewCommentInputV1, type PublicShareReviewOpenV1,
} from '@happier-dev/protocol/sharing/public-viewer';

export const PUBLIC_SHARE_GUEST_SECRET_HEADER = 'x-public-share-guest-secret';
const GUEST_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

type GuestStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * One random guest secret per link, kept on this device: it is how the server knows which comments are this
 * guest's own across visits. It is independent of the link's fragment key and never leaves in a URL.
 */
export function readPublicShareGuestSecret(storage: GuestStorage | null, lookupId: string,
    randomBytes: (length: number) => Uint8Array, onFallback?: (secret: string) => void): string {
    const key = `happier.publicShare.guest.${lookupId}`;
    try {
        const saved = storage?.getItem(key);
        if (saved && GUEST_SECRET_PATTERN.test(saved)) return saved;
    } catch { /* Storage can be blocked; this visit keeps a secret of its own. */ }
    const secret = encodeBase64(randomBytes(32), 'base64url');
    try {
        if (storage) {
            storage.setItem(key, secret);
            return secret;
        }
    } catch { /* As above. */ }
    onFallback?.(secret);
    return secret;
}

export type PublicShareReviewPin = Readonly<DiscussionPublicReviewPinV1>;
export type PublicShareGuestCommentReaction = Readonly<{
    key: string;
    reaction: MessageReactionV1;
    count: number;
    mine: boolean;
    viewerToken: string | null;
    /** Who reacted, in the order they did. */
    people: readonly PublicShareGuestReactor[];
}>;
/** Only guests carry an identity of their own; the server sends other people as their role. */
export type PublicShareGuestReactor = Readonly<{ actorId: string; author: 'guest' | 'owner' | 'account'; mine: boolean }>;
export type PublicShareGuestReactionChange = Readonly<
    | { operation: 'add'; reaction: Extract<MessageReactionV1, { kind: 'unicode' }> }
    | { operation: 'remove'; equalityToken: string }
>;
type GuestReviewCommentWire = ReturnType<typeof PublicShareReviewGuestCommentsV1Schema.parse>['comments'][number];
type GuestCommentPart = string | Readonly<{
    fallback: string;
    label: string;
    itemType: 'emoji' | 'sticker';
    readImage(signal: AbortSignal): Promise<string | null>;
}>;
type PublishedStickerReads = Map<string, Promise<string | null>>;
export type PublicShareGuestComment = Readonly<{
    id: string; replyTo: string | null; mine: boolean; createdAt: number;
    author?: GuestReviewCommentWire['author'];
    /** The guest's reaction identity, which names their reactions elsewhere in the panel. */
    guestActorId?: string;
    /** Null when this device cannot open the comment (wrong key or a damaged body). */
    opened: Readonly<{ name: string; text: string; pins: readonly PublicShareReviewPin[]; parts?: readonly GuestCommentPart[] }> | null;
    reactions: readonly PublicShareGuestCommentReaction[];
}>;
export type PublicShareReviewFailure = 'consent_required' | 'comment_missing' | 'comments_disabled' | 'rate_limited' | 'unavailable' | 'network_error' | 'invalid';
export type PublicShareReviewResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; failure: PublicShareReviewFailure }>;
export type PublicShareReviewPage = Readonly<{
    review: PublicShareReviewOpenV1; comments: readonly PublicShareGuestComment[]; nextBeforeSeq: number | null;
}>;
export type PublicShareCommentDraft = Readonly<{ text: string; name: string; email?: string; pins?: readonly PublicShareReviewPin[]; replyTo?: string }>;

export type PublicShareReviewClient = Readonly<{
    /** Comments can be sealed and opened on this device (an encrypted link needs its review key). */
    readable: boolean;
    readonly canAddReaction: boolean;
    list(beforeSeq?: number): Promise<PublicShareReviewResult<PublicShareReviewPage>>;
    post(draft: PublicShareCommentDraft): Promise<PublicShareReviewResult<PublicShareGuestComment>>;
    /** Forgets the unconfirmed send of a new comment, or of the reply to the named comment. */
    discardPostDraft(replyTo?: string): void;
    edit(comment: PublicShareGuestComment, text: string): Promise<PublicShareReviewResult<PublicShareGuestComment>>;
    remove(commentId: string): Promise<PublicShareReviewResult<null>>;
    react(commentId: string, change: PublicShareGuestReactionChange): Promise<PublicShareReviewResult<readonly PublicShareGuestCommentReaction[]>>;
}>;

type PreparedPost = Readonly<{ key: string; body: Promise<PublicShareReviewCommentInputV1 | null> }>;
type AdmittedPublicShareReviewClient = PublicShareReviewClient & Readonly<{
    afterConsent: (review: PublicShareReviewOpenV1, encrypted: boolean) => AdmittedPublicShareReviewClient;
}>;

/** The guest's comment requests on one admitted link: the same credential-free fetch as the content read, plus the guest secret. */
export function createPublicShareReviewClient(input: Readonly<{
    origin: string; homeCommunitySourceId?: string; buildCatalogServiceUrl?: string;
    lookupId: string; guestSecret: string; fragmentSecret: string; consent: boolean; encrypted: boolean;
    review: PublicShareReviewOpenV1; fetch: typeof fetch; randomBytes: (length: number) => Uint8Array;
}>, preparedPosts = new Map<string | undefined, PreparedPost>()): AdmittedPublicShareReviewClient {
    let review = input.review;
    let guestActorId: string | null = null;
    const key = review.sealedDiscussionKey
        ? openPublicShareDataKeyV1({ encryptedDataKey: review.sealedDiscussionKey, secret: input.fragmentSecret }) : null;
    const readable = input.encrypted ? key !== null : true;
    const base = `/v1/public-shares/${encodeURIComponent(input.lookupId)}/comments`;

    async function request(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, query: Record<string, string>, body?: unknown) {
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
        if (response.status === 403 && code === 'consent_required') {
            return { ok: false as const, failure: 'consent_required' as const };
        }
        if (code === 'discussion_not_found' || code === 'discussion_invalid_reply_target') {
            return { ok: false as const, failure: 'comment_missing' as const };
        }
        return {
            ok: false as const,
            failure: code === 'public_share_comments_disabled'
                ? 'comments_disabled' as const
                : response.status === 429 || code === 'rate_limited'
                    ? 'rate_limited' as const
                    : response.status === 503 || response.status === 504
                        ? 'network_error' as const
                        : response.status === 404 || response.status === 403
                            ? 'unavailable' as const
                            : 'invalid' as const,
        };
    }

    async function openReactions(messageId: string, rows: GuestReviewCommentWire['reactions']): Promise<readonly PublicShareGuestCommentReaction[]> {
        if (!rows || rows.length === 0) return [];
        const openedRows = await Promise.all(rows.map(async row => {
            if (row.targetKind !== 'discussion_message' || row.targetId !== messageId) return null;
            let raw: unknown = null;
            try {
                if (row.encryptedPayload.t === 'plain') {
                    if (input.encrypted) return null;
                    raw = row.encryptedPayload.v;
                } else if (key) {
                    const opened = await openSessionDataKeyBundleV0(decodeBase64(row.encryptedPayload.c), key);
                    if (opened.status === 'authenticated') raw = opened.value;
                }
            } catch { raw = null; }
            const parsed = MessageReactionV1Schema.safeParse(raw);
            if (!parsed.success) return null;
            // The server removes Account identity/equality evidence at the anonymous boundary.
            // Encrypted payloads have already passed authentication above; guest facts retain full equality checks.
            if (row.author === 'guest') {
                const expected = deriveMessageReactionEqualityTokenV1(
                    { targetKind: 'discussion_message', targetId: messageId, actorId: row.actorId }, parsed.data, key,
                );
                if (expected !== row.equalityToken) return null;
            }
            return { row, reaction: parsed.data };
        }));

        const groups = new Map<string, { reaction: MessageReactionV1; count: number; mine: boolean; viewerToken: string | null; people: PublicShareGuestReactor[] }>();
        for (const opened of openedRows) {
            if (!opened) continue;
            const { row, reaction } = opened;
            const viewerToken = row.author === 'guest' && row.mine ? row.equalityToken : null;
            const k = messageReactionKey(reaction);
            const person = { actorId: row.actorId, author: row.author, mine: row.mine };
            const existing = groups.get(k);
            if (existing) {
                existing.count += 1;
                existing.people.push(person);
                if (viewerToken) { existing.mine = true; existing.viewerToken = viewerToken; }
            } else {
                groups.set(k, {
                    reaction,
                    count: 1,
                    mine: row.mine,
                    viewerToken,
                    people: [person],
                });
            }
        }
        return [...groups.entries()].map(([k, group]) => ({ key: k, ...group }));
    }

    async function readPublishedSticker(url: string, signal: AbortSignal): Promise<string | null> {
        try {
            const response = await input.fetch(url, {
                credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal,
            });
            if (!response.ok) return null;
            const mediaType = RegistryAssetMediaTypeV1Schema.safeParse(response.headers.get('content-type')?.split(';', 1)[0]);
            if (!mediaType.success) return null;
            const bytes = new Uint8Array(await response.arrayBuffer());
            return signal.aborted ? null : `data:${mediaType.data};base64,${encodeBase64(bytes)}`;
        } catch {
            return null;
        }
    }

    async function open(row: GuestReviewCommentWire, stickerReads: PublishedStickerReads = new Map()): Promise<PublicShareGuestComment> {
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
        const parts = parsed.success ? parsed.data.parts.flatMap((part): GuestCommentPart[] => {
            if (part.t === 'text') return [part.text];
            const expression = readDiscussionMessageExpressionV1(part);
            if (!expression) return [];
            const fallback = formatExpressionFallbackV1(expression);
            if (expression.kind === 'linked_gif') return [`${fallback} · GIF unavailable`];
            const address = readRegistryPublishedAssetMemberAddressV1(expression);
            // Anonymous visitors can use the share's Home and the built-in public catalog.
            if (!address) return [fallback];
            const { sourceId } = address;
            const sourceOrigin = sourceId === null || sourceId === input.homeCommunitySourceId
                ? input.origin
                : sourceId === HAPPIER_COMMUNITY_SOURCE_ID ? input.buildCatalogServiceUrl : null;
            if (!sourceOrigin) return [fallback];
            const url = new URL(address.path, sourceOrigin).href;
            return [{
                fallback,
                label: expression.label,
                itemType: part.t === 'expression' && part.attachment.presentation.expressionItemType === 'emoji' ? 'emoji' : 'sticker',
                readImage(signal) {
                    const pending = stickerReads.get(url);
                    if (pending) return pending;
                    const image = readPublishedSticker(url, signal);
                    stickerReads.set(url, image);
                    return image;
                },
            }];
        }) : [];
        const text = parts.map(part => typeof part === 'string' ? part : part.fallback).join('');
        return {
            id: row.id, replyTo: row.replyTo ?? null, mine: row.mine, createdAt: row.createdAt,
            // Mutation results and older viewers' server responses omit author. Only guests start threads or post as this visitor.
            author: row.author ?? (row.mine || row.replyTo === undefined ? 'guest' : undefined),
            ...(row.guestActorId ? { guestActorId: row.guestActorId } : {}),
            opened: display && text ? {
                name: display.name, text, pins: row.replyTo ? [] : readDiscussionPublicReviewPinsV1(display),
                ...(parts.some(part => typeof part !== 'string') ? { parts } : {}),
            } : null,
            reactions: await openReactions(row.id, row.reactions),
        };
    }

    function messageFor(text: string, name: string, pins: readonly PublicShareReviewPin[]) {
        return { v: 1 as const, parts: [{ t: 'text' as const, text: text.normalize('NFC') }],
            publicReview: buildDiscussionPublicReviewDisplayV1(name, pins) };
    }

    async function content(message: ReturnType<typeof messageFor>) {
        return key ? { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(message, key)) }
            : { t: 'plain' as const, v: message };
    }

    async function email(address: string | undefined) {
        if (!address || review.email.mode === 'hidden') return undefined;
        if (review.email.mode === 'plain') return { t: 'plain' as const, v: address };
        return await sealPublicShareReviewEmailV1(address, review.email, input.randomBytes);
    }

    async function preparePost(message: ReturnType<typeof messageFor>, replyTo: string | undefined, address: string | undefined) {
        const sealedEmail = replyTo ? undefined : await email(address).catch(() => null);
        if (sealedEmail === null) return null;
        return {
            localId: globalThis.crypto.randomUUID(),
            content: await content(message),
            ...(replyTo ? { replyTo } : {}),
            ...(sealedEmail ? { email: sealedEmail } : {}),
        };
    }

    return {
        readable,
        // A new comment and each reply keep their exact ID and envelope until Home confirms the write or the guest abandons it.
        afterConsent: (review, encrypted) => createPublicShareReviewClient({ ...input, consent: true, review, encrypted }, preparedPosts),
        get canAddReaction() { return guestActorId !== null; },
        async list(beforeSeq) {
            const response = await request('GET', base, beforeSeq === undefined ? {} : { beforeSeq: String(beforeSeq) });
            if (!response.ok) return response;
            const parsed = PublicShareReviewGuestCommentsV1Schema.safeParse(response.raw);
            if (!parsed.success) return { ok: false, failure: 'invalid' };
            const { comments, nextBeforeSeq, guestActorId: actorId, ...open_ } = parsed.data;
            if (actorId) guestActorId = actorId;
            if (beforeSeq === undefined) review = open_;
            const stickerReads: PublishedStickerReads = new Map();
            return { ok: true, value: { review: open_, comments: await Promise.all(comments.map(row => open(row, stickerReads))), nextBeforeSeq } };
        },
        async post(draft) {
            if (!readable) return { ok: false, failure: 'invalid' };
            const pins = draft.replyTo ? [] : draft.pins ?? [];
            const message = messageFor(draft.text.trim(), draft.name.trim(), pins);
            const address = draft.email?.trim() || undefined;
            const draftKey = JSON.stringify([message, draft.replyTo, address]);
            const previous = preparedPosts.get(draft.replyTo);
            const prepared = previous?.key === draftKey ? previous : { key: draftKey, body: preparePost(message, draft.replyTo, address) };
            preparedPosts.set(draft.replyTo, prepared);
            let releasePrepared = true;
            try {
                const body = await prepared.body;
                if (!body) return { ok: false, failure: 'invalid' };
                // A refusal can describe this attempt while an earlier attempt may already have reached Home.
                releasePrepared = false;
                const response = await request('POST', base, {}, body);
                if (!response.ok) return response;
                const parsed = PublicShareReviewCommentResultV1Schema.safeParse(response.raw);
                if (!parsed.success) return { ok: false, failure: 'invalid' };
                releasePrepared = true;
                return { ok: true, value: await open(parsed.data.comment) };
            } finally {
                if (releasePrepared && preparedPosts.get(draft.replyTo) === prepared) preparedPosts.delete(draft.replyTo);
            }
        },
        discardPostDraft(replyTo) { preparedPosts.delete(replyTo); },
        async edit(comment, draftText) {
            if (!readable || !comment.opened) return { ok: false, failure: 'invalid' };
            const text = draftText.normalize('NFC');
            const response = await request('PATCH', `${base}/${encodeURIComponent(comment.id)}`, {},
                { content: await content(messageFor(text, comment.opened.name, comment.opened.pins)) });
            if (!response.ok) return response;
            if (!PublicShareReviewMutationResultV1Schema.safeParse(response.raw).success) return { ok: false, failure: 'invalid' };
            return { ok: true, value: { ...comment, opened: { name: comment.opened.name, pins: comment.opened.pins, text } } };
        },
        async remove(commentId) {
            const response = await request('DELETE', `${base}/${encodeURIComponent(commentId)}`, {});
            if (!response.ok) return response;
            return PublicShareReviewMutationResultV1Schema.safeParse(response.raw).success ? { ok: true, value: null } : { ok: false, failure: 'invalid' };
        },
        async react(commentId, change) {
            if (!readable) return { ok: false, failure: 'invalid' };
            let body: unknown;
            if (change.operation === 'remove') {
                body = { operation: 'remove', equalityToken: change.equalityToken };
            } else {
                if (!guestActorId) return { ok: false, failure: 'invalid' };
                const equalityToken = deriveMessageReactionEqualityTokenV1(
                    { targetKind: 'discussion_message', targetId: commentId, actorId: guestActorId },
                    change.reaction,
                    key,
                );
                const encryptedPayload = key
                    ? { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(change.reaction, key)) }
                    : { t: 'plain' as const, v: change.reaction };
                body = { operation: 'add', equalityToken, encryptedPayload };
            }
            const response = await request('PUT', `${base}/${encodeURIComponent(commentId)}/reactions`, {}, body);
            if (!response.ok) return response;
            const parsed = PublicShareReviewReactionMutationResponseV1Schema.safeParse(response.raw);
            if (!parsed.success) return { ok: false, failure: 'invalid' };
            return { ok: true, value: await openReactions(commentId, parsed.data.facts) };
        },
    };
}
