import { field, json, jsonBody, publication, refusal, request, type Adapter, type Grant, type Part, type Transport } from './contract.js';

export const DEVTO_ORIGIN = 'https://dev.to';
export const devtoConstraints = {
    maxLength: Number.MAX_SAFE_INTEGER, lengthUnit: 'chars', threadSupported: false, replyReadSupported: false,
    maxImages: 0, maxImageSizeBytes: null, maxVideoSizeBytes: 0,
} as const;

function apiKey(token: string) { return { 'api-key': token, accept: 'application/vnd.forem.api-v1+json' }; }

export async function devtoIdentity(io: Transport, token: string) {
    const result = jsonBody(await request(io, { url: DEVTO_ORIGIN + '/api/users/me', headers: apiKey(token) }));
    const handle = field(result.username);
    return { id: String(result.id ?? handle), handle, displayName: field(result.name), profileUrl: DEVTO_ORIGIN + '/' + encodeURIComponent(handle) };
}

export function devtoProvider(io: Transport, { token, identity }: Grant): Adapter {
    function validatePart({ article }: Part) {
        if (!article?.title.trim()) throw refusal('article_title_required');
        if (article.canonicalUrl) {
            const url = URL.parse(article.canonicalUrl);
            if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw refusal('article_canonical_url_invalid');
        }
    }
    return {
        info: { ...identity, provider: 'devto', constraints: devtoConstraints },
        countLength: text => [...text].length,
        validatePart,
        createPublication: part => publication(async () => {
            validatePart(part);
            const { title, canonicalUrl, tags } = part.article!;
            const payload = json({ article: {
                title, body_markdown: part.text, published: true,
                ...(canonicalUrl ? { canonical_url: canonicalUrl } : {}),
                ...(tags?.length ? { tags } : {}),
            } });
            const result = jsonBody(await request(io, { url: DEVTO_ORIGIN + '/api/articles', method: 'POST',
                ...payload, headers: { ...payload.headers, ...apiKey(token) } }, { publication: true }));
            const id = field(typeof result.id === 'number' ? String(result.id) : result.id, 'outcome_unknown');
            return { id, url: field(result.url, 'outcome_unknown') };
        }),
    };
}
