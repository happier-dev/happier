import { createHash } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/action-ids';
import { hostedBrokerPluginImports } from '@/app/plugins/hostedBrokerPluginImports';
import type { BrokerSocialMediaSource } from '@happier-dev/plugins-social/scheduled-posts';
import { BrokerJobRequestWithScheduleV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { readConfiguredGrowthMediaDeliveryLimits, waitForGrowthMediaBody } from '@/app/growth/growthMediaDelivery';
import { brokerFailure, brokerUnavailable } from './runPrivateBrokerOperation';

export const BROKER_SOCIAL_MEDIA_PATH = '/v1/private/broker/social/media';
const contentType = 'application/octet-stream';
const envelope = z.strictObject({
    job: BrokerJobRequestWithScheduleV1Schema,
    delivery: z.array(z.nullable(z.string())),
});

function readStream(stream: Readable, signal: AbortSignal) {
    const iterator = stream[Symbol.asyncIterator]();
    let buffer = Buffer.alloc(0);
    async function read(max: number) {
        signal.throwIfAborted();
        if (!buffer.length) {
            const next = await iterator.next();
            if (next.done) return null;
            if (!Buffer.isBuffer(next.value)) throw new Error('Expected Social media bytes');
            buffer = next.value;
        }
        const bytes = buffer.subarray(0, max);
        buffer = buffer.subarray(bytes.length);
        return bytes;
    }
    async function consume(size: number, receive: (chunk: Buffer) => Promise<void>) {
        while (size > 0) {
            const chunk = await read(size);
            if (!chunk?.length) throw new Error('Incomplete Social media body');
            await receive(chunk);
            size -= chunk.length;
        }
    }
    return {
        read,
        consume,
        async readPrefix(size: number) {
            const bytes = Buffer.alloc(size);
            let offset = 0;
            await consume(size, async chunk => { offset += chunk.copy(bytes, offset); });
            return bytes;
        },
    };
}

type LoadMedia = () => Promise<readonly BrokerSocialMediaSource[] | ReturnType<typeof brokerFailure>>;

export function registerPrivateBrokerSocialMedia(
    app: FastifyInstance,
    env: NodeJS.ProcessEnv,
    execute: (request: FastifyRequest, reply: FastifyReply, job: unknown, loadMedia: LoadMedia) => Promise<unknown>,
) {
    const limits = readConfiguredGrowthMediaDeliveryLimits(env);
    app.register(async route => {
        route.addContentTypeParser(contentType, (_request, payload, done) => done(null, payload));
        route.post<{ Body: Readable }>(BROKER_SOCIAL_MEDIA_PATH, async (request, reply) => {
            const signal = createRequestAbortSignal(reply);
            const reader = readStream(request.body, signal);
            const header = await (async () => {
                const size = (await reader.readPrefix(4)).readUInt32BE();
                if (size > app.initialConfig.bodyLimit!) return null;
                const parsed = envelope.safeParse(JSON.parse((await reader.readPrefix(size)).toString('utf8')));
                return parsed.success ? parsed.data : null;
            })().catch(() => null);
            if (!header) return reply.code(403).send(brokerUnavailable());
            const { brokerScheduledPublicationInput, readHostedSocialMediaDeliveryProvider } =
                await hostedBrokerPluginImports[SOCIAL_PLUGIN_ID].load();
            const input = brokerScheduledPublicationInput.safeParse(header.job.input);
            if (!input.success || !limits) return reply.code(403).send(brokerFailure('media_delivery_unavailable'));

            let release: (() => void) | undefined;
            let directory: string | undefined;
            let file: Awaited<ReturnType<typeof open>> | undefined;
            try {
                return await execute(request, reply, header.job, async () => {
                    const attachments = input.data.targets.flatMap(target => target.parts.flatMap(part =>
                        (part.media ?? []).map(descriptor => ({ descriptor,
                            fromUrl: readHostedSocialMediaDeliveryProvider(target.destination.service.localId) !== undefined,
                        }))));
                    if (attachments.length !== header.delivery.length
                        || attachments.some(({ descriptor }) => !Number.isSafeInteger(descriptor.size)
                            || descriptor.size <= 0 || descriptor.size > limits.maxPlaintextBytes)) {
                        return brokerFailure('media_changed');
                    }
                    if (attachments.some(attachment => !attachment.fromUrl)) {
                        release = await waitForGrowthMediaBody(limits.concurrentBodies, signal);
                        directory = await mkdtemp(join(tmpdir(), 'happier-social-media-'));
                        file = await open(join(directory, 'content'), 'wx+');
                    }
                    const media: BrokerSocialMediaSource[] = [];
                    let offset = 0;
                    for (const [index, { descriptor, fromUrl }] of attachments.entries()) {
                        const deliveryUrl = header.delivery[index];
                        if (fromUrl) {
                            if (!deliveryUrl) return brokerFailure('media_delivery_unavailable');
                            media.push({ deliveryUrl, async read() { throw new Error('Vendor media is delivered by URL'); } });
                            continue;
                        }
                        if (deliveryUrl !== null || !file) return brokerFailure('media_changed');
                        const body = file;
                        const startAt = offset;
                        const hash = createHash('sha256');
                        try {
                            await reader.consume(descriptor.size, async chunk => {
                                hash.update(chunk);
                                await body.writeFile(chunk);
                            });
                        } catch {
                            return brokerFailure('media_changed');
                        }
                        if (hash.digest('hex') !== descriptor.sha256) return brokerFailure('media_changed');
                        offset += descriptor.size;
                        media.push({ async read(start, end) {
                            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
                                || start < 0 || start > end || end > descriptor.size) {
                                throw new Error('Invalid Social media byte range');
                            }
                            const bytes = Buffer.alloc(end - start);
                            let offset = 0;
                            while (offset < bytes.length) {
                                const { bytesRead } = await body.read(bytes, offset, bytes.length - offset, startAt + start + offset);
                                if (!bytesRead) throw new Error('Social media body could not be read');
                                offset += bytesRead;
                            }
                            return bytes;
                        } });
                    }
                    if (await reader.read(1) !== null) return brokerFailure('media_changed');
                    return media;
                });
            } finally {
                await file?.close().catch(() => undefined);
                await (directory && rm(directory, { recursive: true, force: true }).catch(() => undefined));
                release?.();
            }
        });
    });
}

export async function* encodeBrokerSocialMediaRequest(
    job: z.output<typeof BrokerJobRequestWithScheduleV1Schema>,
    media: readonly ({ deliveryUrl: string } | { bytes: AsyncIterable<Uint8Array> })[],
) {
    const header = Buffer.from(JSON.stringify({ job, delivery: media.map(item => 'deliveryUrl' in item ? item.deliveryUrl : null) }));
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(header.length);
    yield prefix;
    yield header;
    for (const item of media) if ('bytes' in item) yield* item.bytes;
}
