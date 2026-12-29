import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpRequest, HttpResponse, HttpService } from '@happier-dev/plugin-sdk/http';

export type Provider = string;
export type Identity = { id: string; handle: string; displayName: string; profileUrl: string };
export type Grant = { token: string; identity: Identity };
export type Transport = { http: Pick<HttpService, 'request'>; signal: AbortSignal };
export type MediaType = 'image/png' | 'image/jpeg' | 'video/mp4';
export type Media = {
    type: MediaType;
    name: string;
    size: number;
    altText?: string;
    deliveryUrl?: string;
    /** Digest from an admitted hosted Artifact; the delivery endpoint verifies bytes on read. */
    admittedSha256?: string;
    resolveDeliveryUrl?(): Promise<string | undefined>;
    artifact?: { artifactId: string; revision: { bodyVersion: number; headerVersion?: number } };
    read(start: number, end: number): Promise<Uint8Array>;
    /** Release a retained hosted upload body after this part finishes. */
    release?(): void;
};

/** Graph media ingestion requires a credential-free HTTPS link without a fragment. */
export function normalizePublicMediaDeliveryUrl(value: string | undefined): string | null {
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? url.href : null;
    } catch {
        return null;
    }
}

export type Article = { title: string; canonicalUrl?: string; tags?: readonly string[] };
export type Part = { text: string; article?: Article; media?: readonly Media[] };
export type Post = { id: string; url: string; cid?: string };
export type ReplyTarget = { root: Post; parent: Post };
export type Replies = { items: readonly { id: string; text: string; author: string; url?: string }[]; nextCursor: string | null };
export type Constraints = {
    maxLength: number;
    lengthUnit: 'chars' | 'graphemes' | 'weighted';
    threadSupported: boolean;
    replyReadSupported: boolean;
    replyWriteSupported?: boolean;
    maxImages: number;
    maxImageSizeBytes: number | null;
    maxVideoSizeBytes: number | null;
    mixedMediaSupported?: boolean;
};
export type PublicationFailure = { code: string; details?: JsonValue };
export type UnconfirmedPublication = { status: 'outcome_unknown'; code?: 'reconnect_required' };
export type PublicationResult =
    | { status: 'completed'; post: Post }
    | UnconfirmedPublication
    | { status: 'failed'; cause: PublicationFailure; error?: PluginError };
export type Container = { id: string; createdAt: number; expiresAt?: number; finalizing?: boolean };
export type Inspection = PublicationResult | { status: 'processing'; retryAfterMs: number } | { status: 'ready' };
export type OutcomeLookup =
    | { status: 'published'; post: Post }
    | { status: 'not_published' }
    | UnconfirmedPublication;
export type PublicationAttempt = {
    key?: string;
    resume?: Container;
    checkpoint?(container: Container): Promise<void>;
    sleep?(milliseconds: number): Promise<void>;
};
export type PublicationOptions = Omit<PublicationAttempt, 'checkpoint'> & {
    signal?: AbortSignal;
    checkpoint?(container: Container, posts: readonly Post[]): Promise<void>;
    onPost?(posts: readonly Post[]): Promise<void>;
};
export type Adapter = {
    info: Identity & { provider: Provider; constraints: Constraints };
    countLength(text: string): number;
    validatePart?(part: Part): void;
    createPublication(part: Part, reply?: ReplyTarget, options?: PublicationAttempt): Promise<PublicationResult>;
    inspectPublication?(container: Container): Promise<Inspection>;
    finalizePublication?(container: Container): Promise<PublicationResult>;
    lookupOutcome?(container: Container): Promise<OutcomeLookup>;
    reply?(targetId: string, part: Part, rootPostId?: string, key?: string): Promise<Post>;
    listReplies?(postId: string, cursor?: string): Promise<Replies>;
    readPostMetrics?(postId: string): Promise<{ asOf: number; counts: Record<string, number> }>;
};

/** An observation error cannot establish whether a publication went out. */
export function unconfirmedPublication(error: unknown, signal?: AbortSignal): UnconfirmedPublication {
    signal?.throwIfAborted();
    if (isPluginError(error) && error.code === 'reconnect_required') {
        return { status: 'outcome_unknown', code: error.code };
    }
    return { status: 'outcome_unknown' };
}

export async function publication(send: () => Promise<Post>): Promise<PublicationResult> {
    try {
        return { status: 'completed', post: await send() };
    } catch (error) {
        if (!isPluginError(error)) throw error;
        if (error.code === 'outcome_unknown') return { status: 'outcome_unknown' };
        return { status: 'failed', cause: {
            code: error.code, ...(error.details === undefined ? {} : { details: error.details }),
        }, error };
    }
}

export function asPost(result: PublicationResult): Post {
    if (result.status === 'completed') return result.post;
    if (result.status === 'failed') throw result.error ?? new PluginError(result.cause);
    throw refusal('outcome_unknown');
}

export function refusal(code: string, details?: Record<string, string | number>) {
    return new PluginError({ code, ...(details ? { details } : {}) });
}

export function asObject(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function jsonBody(response: HttpResponse): Record<string, unknown> {
    try { return asObject(JSON.parse(Buffer.from(response.body).toString('utf8'))); }
    catch { return {}; }
}

export function json(value: unknown) {
    return { headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(value)) };
}

export function header(response: HttpResponse, name: string) {
    return Object.entries(response.headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

export async function request(
    transport: Transport, input: Omit<HttpRequest, 'redirect'>,
    options: { token?: string; publication?: boolean; forbidden?: string } = {},
) {
    transport.signal.throwIfAborted();
    let response: HttpResponse;
    try {
        response = await transport.http.request({
            ...input, redirect: 'error',
            headers: { ...input.headers, ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
        }, { signal: transport.signal });
    } catch (error) {
        if (isPluginError(error)) {
            if (options.publication && error.code === 'plugin_fetch_response_too_large') {
                throw refusal('outcome_unknown');
            }
            if (options.publication || error.code !== 'outcome_unknown') throw error;
        }
        if (options.publication) throw refusal('outcome_unknown');
        transport.signal.throwIfAborted();
        throw refusal('provider_unavailable');
    }
    if (response.status >= 200 && response.status < 300) return response;
    const providerError = jsonBody(response).error;
    // Meta reports an invalid or expired token as HTTP 400 with Graph code 190.
    if (response.status === 401 || providerError === 'ExpiredToken' || providerError === 'InvalidToken'
        || asObject(providerError).code === 190) {
        throw refusal('reconnect_required');
    }
    if (response.status === 403) throw refusal(options.forbidden ?? 'unsupported_by_provider');
    if (response.status === 402 && options.forbidden) throw refusal(options.forbidden);
    if (response.status === 429) {
        const epoch = header(response, 'x-rate-limit-reset');
        const retryAfter = header(response, 'retry-after');
        const seconds = Number(retryAfter);
        const resetAt = epoch ? Number(epoch) * 1000 : !retryAfter ? NaN
            : Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(retryAfter);
        throw refusal('rate_limited', Number.isFinite(resetAt) ? { resetAt } : undefined);
    }
    if (options.publication && (response.status >= 500 || response.status === 408)) throw refusal('outcome_unknown');
    throw refusal(response.status >= 500 ? 'provider_unavailable' : 'provider_rejected');
}

export function field(value: unknown, failure = 'provider_unavailable'): string {
    if (typeof value !== 'string' || value.length === 0) throw refusal(failure);
    return value;
}

export function list(value: unknown) {
    return Array.isArray(value) ? value.map(asObject) : [];
}
