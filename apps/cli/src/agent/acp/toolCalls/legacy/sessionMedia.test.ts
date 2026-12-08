import { serialize } from 'node:v8';

import { describe, expect, it } from 'vitest';

import type { AgentMessage } from '@/agent/core';
import { AcpToolCallAccumulator } from '../AcpToolCallAccumulator';
import { LegacyAcpSessionMediaPublisher } from './sessionMedia';

describe('LegacyAcpSessionMediaPublisher', () => {
    it('retains a compact fingerprint per media revision across a long Session', () => {
        let mediaEvents = 0;
        const publisher = new LegacyAcpSessionMediaPublisher((message) => {
            if (message.type === 'event' && message.name === 'session_media') mediaEvents += 1;
        });
        const bytes = Buffer.alloc(32 * 1024);
        bytes.set([0xff, 0xd8, 0xff]);
        const image = (data: string) => [{ type: 'image', data, mimeType: 'image/jpeg' }];
        const media = image(bytes.toString('base64'));
        bytes[3] = 1;
        const revisedMedia = image(bytes.toString('base64'));
        const result = (index: number) => ({
            sessionId: 'session', turnId: 'turn', sidechainId: null, toolCallId: `image-${index}`,
            localId: `result-${index}`, callLocalId: `call-${index}`, toolName: 'capture',
            status: 'completed' as const, isError: false, observedAtMs: index,
        });
        for (let index = 0; index < 256; index += 1) publisher.publish(result(index), media, null);
        publisher.publish(result(0), media, null);
        publisher.publish(result(0), revisedMedia, null);
        publisher.publish(result(0), revisedMedia, null);
        publisher.publish(result(0), media, null);

        expect(mediaEvents).toBe(257);
        expect(publisher.size).toBe(257);
        const retainedBytes = serialize(publisher['publishedFingerprints']).byteLength;
        console.info(`NA-12 media revisions=${publisher.size} retained serialized bytes=${retainedBytes}`);
        expect(retainedBytes).toBeLessThanOrEqual(257 * 72);
    });

    it('deduplicates all published media until the owning session resets', () => {
        const messages: AgentMessage[] = [];
        const publisher = new LegacyAcpSessionMediaPublisher((message) => messages.push(message));
        const accumulator = new AcpToolCallAccumulator();
        const media = [{ type: 'image', mimeType: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0cAAAAASUVORK5CYII=' }];
        const completed = (index: number) => {
            const emission = accumulator.observe({
                sessionId: 'session', turnId: 'turn', sidechainId: null, toolCallId: `image-${index}`,
                revision: 1, observedAtMs: index, source: 'tool_call_update',
                patch: { status: 'completed', rawOutput: media },
            });
            if (emission.kind !== 'terminal' || !emission.result) throw new Error('Expected completed media result');
            return emission.result;
        };
        const first = completed(0);
        publisher.publish(first, media, 'other');
        const imageCount = 1_025;
        for (let index = 1; index < imageCount; index += 1) publisher.publish(completed(index), media, 'other');
        publisher.publish(first, media, 'other');
        expect(messages.filter((message) => message.type === 'event' && message.name === 'session_media'))
            .toHaveLength(imageCount);
        publisher.reset();
        expect(publisher.size).toBe(0);
        publisher.publish(first, media, 'other');
        expect(messages.filter((message) => message.type === 'event' && message.name === 'session_media'))
            .toHaveLength(imageCount + 1);
        accumulator.dispose();
    });
});
