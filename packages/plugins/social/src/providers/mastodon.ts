import { mastodonConstraints } from '../providerRegistry.js';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { asObject, field, json, jsonBody, list, publication, request, type Adapter, type Grant, type Media, type Part, type Transport } from './contract.js';


export async function mastodonIdentity(io: Transport, origin: string, token: string) {
    const profile = jsonBody(await request(io, { url: origin + '/api/v1/accounts/verify_credentials' }, { token }));
    const handle = field(profile.acct);
    return { id: field(profile.id), handle, displayName: typeof profile.display_name === 'string' && profile.display_name || handle,
        profileUrl: field(profile.url) };
}

export function mastodonProvider(io: Transport, { origin, token, identity, configuration }: Grant & {
    origin: string; configuration?: Record<string, unknown>;
}): Adapter {
    const statuses = origin + '/api/v1/statuses';
    const instance = asObject(configuration?.statuses);
    const mediaLimits = asObject(configuration?.media_attachments);
    const positive = (value: unknown) => typeof value === 'number' && value > 0 ? value : undefined;
    const constraints = {
        ...mastodonConstraints,
        maxLength: positive(instance.max_characters) ?? mastodonConstraints.maxLength,
        maxImages: positive(instance.max_media_attachments) ?? mastodonConstraints.maxImages,
        maxImageSizeBytes: positive(mediaLimits.image_size_limit) ?? null,
        maxVideoSizeBytes: positive(mediaLimits.video_size_limit) ?? null,
    };
    async function publish(part: Part, parent?: string, key: string = randomUUID()) {
        const uploadMedia = async (media: Media) => {
            try {
                const form = new FormData();
                form.set('file', new Blob([Uint8Array.from(await media.read(0, media.size))], { type: media.type }), media.name);
                if (media.altText) form.set('description', media.altText);
                const upload = new Response(form);
                const body = new Uint8Array(await upload.arrayBuffer());
                const response = await request(io, { url: origin + '/api/v2/media', method: 'POST',
                    headers: { 'content-type': upload.headers.get('content-type')! }, body }, { token });
                const id = field(jsonBody(response).id);
                if (response.status === 202) {
                    for (;;) {
                        await delay(1000, undefined, { signal: io.signal });
                        const status = await request(io, { url: origin + '/api/v1/media/' + encodeURIComponent(id) }, { token });
                        if (status.status !== 206) break;
                    }
                }
                return id;
            } finally { media.release?.(); }
        };
        const attachments = part.media ?? [];
        const ids: string[] = [];
        if (attachments.some(media => media.release)) {
            for (const media of attachments) ids.push(await uploadMedia(media));
        } else {
            ids.push(...await Promise.all(attachments.map(uploadMedia)));
        }
        const result = jsonBody(await request(io, { url: statuses, method: 'POST', ...json({
            status: part.text, ...(parent ? { in_reply_to_id: parent } : {}), ...(ids.length ? { media_ids: ids } : {}),
        }), headers: { 'content-type': 'application/json', 'idempotency-key': key } }, { token, publication: true }));
        return { id: field(result.id, 'outcome_unknown'), url: field(result.url, 'outcome_unknown') };
    }
    const statusPath = (id: string) => statuses + '/' + encodeURIComponent(id);
    return {
        info: { ...identity, provider: 'mastodon', constraints },
        countLength: text => [...text].length,
        createPublication: (part, target, options) => publication(() => publish(part, target?.parent.id, options?.key)),
        reply: (id, part, _root, key) => publish(part, id, key),
        async listReplies(id) {
            const result = jsonBody(await request(io, { url: statusPath(id) + '/context' }, { token }));
            return { items: list(result.descendants).map(item => ({
                id: field(item.id), text: typeof item.content === 'string' ? item.content : '',
                author: field(asObject(item.account).acct), url: field(item.url),
            })), nextCursor: null };
        },
        async readPostMetrics(id) {
            const result = jsonBody(await request(io, { url: statusPath(id) }, { token }));
            return { asOf: Date.now(), counts: Object.fromEntries(
                ['replies_count', 'reblogs_count', 'favourites_count'].flatMap(key =>
                    typeof result[key] === 'number' ? [[key, result[key]]] : []),
            ) };
        },
    };
}
