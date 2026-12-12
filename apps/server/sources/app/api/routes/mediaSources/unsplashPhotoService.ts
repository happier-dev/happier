import { z } from 'zod/mini';
import {
    UNSPLASH_ATTRIBUTION_ORIGIN_V1,
    UNSPLASH_PHOTO_MAX_BYTES_V1,
    UNSPLASH_PHOTO_SEARCH_PAGE_SIZE_V1,
    UnsplashPhotoAttributionUrlV1Schema,
    UnsplashPhotoIdV1Schema,
    UnsplashPhotoImageUrlV1Schema,
    UnsplashPhotoMimeTypeV1Schema,
    type UnsplashMediaSourceErrorV1,
    type UnsplashPhotoAcquireInputV1,
    type UnsplashPhotoAcquireResponseV1,
    type UnsplashPhotoSearchInputV1,
    type UnsplashPhotoSearchResponseV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

const apiOrigin = 'https://api.unsplash.com';
const photographer = z.object({
    name: z.string().check(z.trim(), z.minLength(1)),
    links: z.object({ html: z.string() }),
});
const photoIdentity = {
    id: UnsplashPhotoIdV1Schema,
    user: photographer,
};
const searchPhoto = z.object({
    ...photoIdentity,
    alt_description: z.nullish(z.string()),
    description: z.nullish(z.string()),
    urls: z.object({ small: UnsplashPhotoImageUrlV1Schema }),
});
const searchPage = z.object({
    total_pages: z.number().check(z.int(), z.nonnegative()),
    results: z.array(z.unknown()).check(z.maxLength(UNSPLASH_PHOTO_SEARCH_PAGE_SIZE_V1)),
});
const acquiredPhoto = z.object({
    ...photoIdentity,
    urls: z.object({ regular: UnsplashPhotoImageUrlV1Schema }),
    links: z.object({ download_location: z.string() }),
});

export type UnsplashPhotoServiceResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{
    ok: false;
    error: UnsplashMediaSourceErrorV1['error'];
}>;

function refused(error: UnsplashMediaSourceErrorV1['error']) {
    return { ok: false, error } as const;
}

function addAttributionTags(url: URL): string {
    url.searchParams.set('utm_source', 'happier');
    url.searchParams.set('utm_medium', 'referral');
    return url.href;
}

const providerAttributionUrl = addAttributionTags(new URL(UNSPLASH_ATTRIBUTION_ORIGIN_V1));

function photoCredit({ name, links }: z.infer<typeof photographer>) {
    if (!URL.canParse(links.html)) return null;
    const url = new URL(links.html);
    // Older Unsplash photo records may still link to a photographer over HTTP.
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (!UnsplashPhotoAttributionUrlV1Schema.safeParse(url.href).success) return null;
    return { text: name, url: addAttributionTags(url), providerUrl: providerAttributionUrl };
}

function photoRegistrationUrl(value: string, photoId: string): URL | null {
    if (!URL.canParse(value)) return null;
    const url = new URL(value);
    return url.origin === apiOrigin && !url.username && !url.password && !url.hash
        && url.pathname === `/photos/${photoId}/download` ? url : null;
}

function apiRequest(url: URL, accessKey: string, signal: AbortSignal) {
    return fetch(url, {
        headers: { authorization: `Client-ID ${accessKey}`, 'accept-version': 'v1' },
        redirect: 'error',
        signal,
    });
}

async function discard(response: Response): Promise<void> {
    await response.body?.cancel().catch(() => undefined);
}

function exhausted(response: Response): boolean {
    return response.status === 429
        || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0');
}

export async function searchUnsplashPhotos(
    input: UnsplashPhotoSearchInputV1,
    accessKey: string,
    signal: AbortSignal,
): Promise<UnsplashPhotoServiceResult<UnsplashPhotoSearchResponseV1>> {
    const page = Number(input.cursor ?? '1');
    const url = new URL('/search/photos', apiOrigin);
    url.search = new URLSearchParams({
        query: input.query, page: String(page), per_page: String(UNSPLASH_PHOTO_SEARCH_PAGE_SIZE_V1), content_filter: 'high',
    }).toString();
    try {
        const response = await apiRequest(url, accessKey, signal);
        if (!response.ok) {
            await discard(response);
            return refused(exhausted(response) ? 'unsplash_rate_limited' : 'unsplash_provider_unavailable');
        }
        const body = searchPage.safeParse(await response.json());
        if (!body.success) return refused('unsplash_provider_unavailable');
        const items: UnsplashPhotoSearchResponseV1['items'] = [];
        for (const raw of body.data.results) {
            const photo = searchPhoto.safeParse(raw);
            if (!photo.success) continue;
            const credit = photoCredit(photo.data.user);
            if (!credit) continue;
            items.push({
                photoId: photo.data.id,
                label: photo.data.alt_description?.trim() || photo.data.description?.trim() || credit.text,
                previewUrl: photo.data.urls.small,
                credit,
            });
        }
        return { ok: true, value: { items, ...(page < body.data.total_pages ? { nextCursor: String(page + 1) } : {}) } };
    } catch {
        return refused('unsplash_provider_unavailable');
    }
}

type OfflinePhoto = Pick<UnsplashPhotoAcquireResponseV1, 'mimeType' | 'bytesBase64'>;

async function fetchOfflinePhoto(imageUrl: string, signal: AbortSignal): Promise<UnsplashPhotoServiceResult<OfflinePhoto>> {
    try {
        const response = await fetch(imageUrl, { redirect: 'error', signal });
        const mime = UnsplashPhotoMimeTypeV1Schema.safeParse(response.headers.get('content-type')?.split(';', 1)[0]?.trim());
        if (!response.ok || !response.body || !mime.success) {
            await discard(response);
            return refused('unsplash_image_unavailable');
        }
        if (Number(response.headers.get('content-length')) > UNSPLASH_PHOTO_MAX_BYTES_V1) {
            await discard(response);
            return refused('unsplash_image_too_large');
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
            while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                length += chunk.value.byteLength;
                if (length > UNSPLASH_PHOTO_MAX_BYTES_V1) {
                    await reader.cancel().catch(() => undefined);
                    return refused('unsplash_image_too_large');
                }
                chunks.push(chunk.value);
            }
        } finally {
            reader.releaseLock();
        }
        if (length === 0) return refused('unsplash_image_unavailable');
        return { ok: true, value: { mimeType: mime.data, bytesBase64: Buffer.concat(chunks, length).toString('base64') } };
    } catch {
        return refused('unsplash_image_unavailable');
    }
}

export async function acquireUnsplashPhoto(
    { photoId }: UnsplashPhotoAcquireInputV1,
    accessKey: string,
    signal: AbortSignal,
): Promise<UnsplashPhotoServiceResult<UnsplashPhotoAcquireResponseV1>> {
    let raw: unknown;
    try {
        const response = await apiRequest(new URL(`/photos/${photoId}`, apiOrigin), accessKey, signal);
        if (!response.ok) {
            await discard(response);
            if (response.status === 404) return refused('unsplash_not_found');
            return refused(exhausted(response) ? 'unsplash_rate_limited' : 'unsplash_provider_unavailable');
        }
        raw = await response.json();
    } catch {
        return refused('unsplash_provider_unavailable');
    }

    const photo = acquiredPhoto.safeParse(raw);
    if (!photo.success || photo.data.id !== photoId) return refused('unsplash_provider_unavailable');
    const credit = photoCredit(photo.data.user);
    if (!credit) return refused('unsplash_provider_unavailable');
    const registration = photoRegistrationUrl(photo.data.links.download_location, photoId);
    if (!registration) return refused('unsplash_download_registration_failed');
    try {
        // The API-provided download_location query belongs to the exact photo and application.
        const response = await apiRequest(registration, accessKey, signal);
        await discard(response);
        if (!response.ok) {
            return refused(exhausted(response) ? 'unsplash_rate_limited' : 'unsplash_download_registration_failed');
        }
    } catch {
        return refused('unsplash_download_registration_failed');
    }

    // The returned hotlink remains the live image. The derivative is for offline use and export.
    const imageUrl = photo.data.urls.regular;
    const offline = await fetchOfflinePhoto(imageUrl, signal);
    if (!offline.ok) return offline;
    return { ok: true, value: { photoId, imageUrl, credit, ...offline.value } };
}
