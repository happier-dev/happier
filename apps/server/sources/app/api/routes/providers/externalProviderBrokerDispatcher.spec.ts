import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/utils/logging/log';
import { TeamCredentialTestActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';

import {
    mapProviderBrokerApplicationFailure,
} from './externalProviderBrokerDispatcher';

import { dispatchWithUpstreamResponse } from './externalProviderBrokerDispatcher.testkit';

describe('external Provider broker dispatcher', () => {
    afterEach(() => vi.restoreAllMocks());
    it('maps only trusted broker denial codes to the closed public error vocabulary', () => {
        expect(mapProviderBrokerApplicationFailure(403, {
            'x-happier-provider-broker-error-code': 'team_credential_usage_limit',
            'x-happier-provider-broker-limit-metric': 'total_tokens',
            'x-happier-provider-broker-limit-remaining': '0',
            'x-happier-provider-broker-limit-resets-at': '2026-09-15T00:00:00.000Z',
        })).toEqual({ error: 'team_credential_usage_limit', retryAtMs: Date.parse('2026-09-15T00:00:00.000Z') });
        expect(mapProviderBrokerApplicationFailure(403, {
            'x-happier-provider-broker-error-code': 'cost_limit_unavailable',
        })).toEqual({ error: 'cost_limit_unavailable' });
        expect(mapProviderBrokerApplicationFailure(403, {
            'x-happier-provider-broker-error-code': 'resource_changed',
        })).toEqual({ error: 'resource_unavailable' });
        expect(mapProviderBrokerApplicationFailure(499, {
            'x-happier-provider-broker-error-code': 'request_cancelled',
        })).toEqual({ error: 'request_cancelled' });
        expect(mapProviderBrokerApplicationFailure(403, {
            'x-happier-provider-broker-error-code': 'secret-provider-detail',
        })).toEqual({ error: 'policy_denied' });
    });

    it('keeps transport cancellation valid for the Team credential Test consumer', async () => {
        const cancellation = new AbortController();
        cancellation.abort();
        const { result } = await dispatchWithUpstreamResponse(httpResponse('unused'), { cancellation });
        expect(result).toMatchObject({ ok: false, error: 'request_cancelled',
            failureDetail: { stage: 'relay_admission' } });
        if (result.ok) throw new Error('Expected cancellation');
        expect(TeamCredentialTestActionOutputV1Schema.parse({
            result: 'needs_attention', code: result.failureDetail?.code ?? result.error,
            failureDetail: result.failureDetail, readiness: { kind: 'source_unavailable' },
        })).toMatchObject({ code: 'request_cancelled', failureDetail: { stage: 'relay_admission' } });
    });

    it('preserves the broker request-size refusal through the relay without classifying an upstream outage', async () => {
        const response = new TextEncoder().encode('HTTP/1.1 413 Payload Too Large\r\nx-happier-provider-broker-error-code: request_too_large\r\nContent-Length: 0\r\n\r\n');
        const { result } = await dispatchWithUpstreamResponse(response);
        expect(result).toEqual({ ok: false, error: 'invalid_request',
            failureDetail: { code: 'request_too_large', stage: 'application_response', httpStatus: 413 } });
    });

    function httpResponse(body: string) {
        return new TextEncoder().encode(
            `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
        );
    }

    it.each([401, 403, 429, 503])('preserves upstream HTTP %i without relabelling it as a broker refusal', async status => {
        const body = JSON.stringify({ error: { type: 'rate_limit_error', code: 'rate_limit_exceeded' } });
        const { result, transportCloseCount } = await dispatchWithUpstreamResponse(new TextEncoder().encode(
            `HTTP/1.1 ${status} Provider Refusal\r\nContent-Type: application/json\r\nRetry-After: 120\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
        ));
        expect(result).toMatchObject({ ok: true, statusCode: status, headers: { 'retry-after': '120' } });
        if (!result.ok) return;
        const chunks: Uint8Array[] = [];
        for await (const chunk of result.body) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString('utf8')).toBe(body);
        expect(transportCloseCount()).toBe(1);
    });

    it('settles a Home relay admission refusal without waiting for caller cancellation', async () => {
        const cancellation = new AbortController();
        let settled = false;
        const pending = dispatchWithUpstreamResponse(httpResponse('unused'), { denyOnOpen: true, cancellation })
            .finally(() => { settled = true; });
        const terminal = pending.catch(() => undefined);
        try {
            await vi.waitFor(() => expect(settled).toBe(true));
            await expect(pending).resolves.toMatchObject({ result: { ok: false, error: 'broker_unavailable' } });
        } finally {
            cancellation.abort();
            await terminal;
        }
    });

    it.each([
        [{ env: {} }, 'signing', 'missing_server_secret'],
        [{ relaySocketId: '' }, 'relay_authorization', 'invalid_scope'],
        [{ closeOnOpen: true }, 'request_write', 'write_failed'],
    ] as const)('records a content-free stage when carrier setup fails: %j', async (options, stage, code) => {
        const diagnostics = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const { result } = await dispatchWithUpstreamResponse(httpResponse('ok'), options);
        expect(result).toEqual({ ok: false, error: 'broker_unavailable', failureDetail: { code: 'broker_unavailable', stage } });
        expect(diagnostics).toHaveBeenCalledWith({ module: 'provider-broker-carrier', stage, code });
    });

    it('records the trusted update-required refusal without response content', async () => {
        const code = 'update_required';
        const diagnostics = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const { result } = await dispatchWithUpstreamResponse(new TextEncoder().encode(
            `HTTP/1.1 403 Forbidden\r\nX-Happier-Provider-Broker-Error-Code: ${code}\r\nX-Private: private payload\r\n\r\nprivate body`,
        ));
        expect(result).toMatchObject({ ok: false, error: 'broker_unavailable' });
        expect(result).toMatchObject({ reason: 'incompatible' });
        expect(diagnostics).toHaveBeenCalledWith({ module: 'provider-broker-carrier', stage: 'application_response', code, statusCode: 403 });
        expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('private');
    });

    // The relay coalesces whatever it has: a small control response and a legal
    // 32 KiB body can both arrive in the dispatcher's first chunk. The header
    // budget bounds headers, so neither may be refused as an oversized header.
    it.each([128, 32 * 1024])('accepts the admitted broker machine binary response coalesced with a %i-byte body', async (size) => {
        const body = 'o'.repeat(size);
        const { result, removeAbortListener, transportCloseCount } = await dispatchWithUpstreamResponse(httpResponse(body));
        expect(result).toMatchObject({ ok: true, statusCode: 200 });
        if (!result.ok) return;
        const chunks: Uint8Array[] = [];
        for await (const chunk of result.body) chunks.push(chunk);
        expect(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8')).toBe(body);
        expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
        expect(transportCloseCount()).toBe(1);
    });

    it('still refuses a header segment larger than the header budget', async () => {
        const diagnostics = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const { result } = await dispatchWithUpstreamResponse(
            new TextEncoder().encode(`HTTP/1.1 200 OK\r\nX-Oversized: ${'h'.repeat(24 * 1024)}`),
        );
        expect(result).toEqual({ ok: false, error: 'upstream_unavailable', failureDetail: { stage: 'response_headers' } });
        expect(diagnostics).toHaveBeenCalledWith({ module: 'provider-broker-carrier', stage: 'response_headers', code: 'headers_too_large' });
    });

    it.each([
        ['', 'response_incomplete'],
        ['HTTP/1.1 200 OK\r\nContent-Length: 0', 'response_incomplete'],
        ['invalid status\r\n\r\n', 'status_invalid'],
    ])('diagnoses a closed or malformed application response: %j', async (wire, code) => {
        const diagnostics = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const { result } = await dispatchWithUpstreamResponse(new TextEncoder().encode(wire));
        expect(result).toEqual({ ok: false, error: 'upstream_unavailable', failureDetail: { stage: 'response_headers' } });
        expect(diagnostics).toHaveBeenCalledWith({ module: 'provider-broker-carrier', stage: 'response_headers', code });
    });

    it.each(['resource_changed', 'source_unavailable', 'model_not_allowed', 'connected_service_credential_reconnect_required', 'provider_endpoint_rate_limited', 'provider_endpoint_unreachable', 'provider_incompatible_with_agent', 'private-unknown'])('preserves only a closed application refusal: %s', async code => {
        const diagnostics = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const { result } = await dispatchWithUpstreamResponse(new TextEncoder().encode(
            `HTTP/1.1 403 Forbidden\r\nX-Happier-Provider-Broker-Error-Code: ${code}\r\n\r\nprivate body`,
        ));
        expect(result).toMatchObject({ ok: false });
        expect(result).toMatchObject({ failureDetail: { stage: 'application_response', httpStatus: 403 } });
        if (code === 'private-unknown') expect(result).not.toHaveProperty('failureDetail.code');
        else expect(result).toHaveProperty('failureDetail.code', code);
        if (code === 'source_unavailable') expect(result).toHaveProperty('error', 'upstream_unavailable');
        if (code.startsWith('provider_')) expect(result).toHaveProperty('error', 'upstream_unavailable');
        expect(JSON.stringify(result)).not.toContain('private');
        if (code === 'connected_service_credential_reconnect_required') expect(result).toHaveProperty('error', code);
        expect(diagnostics).toHaveBeenCalledWith({ module: 'provider-broker-carrier', stage: 'application_response',
            code: code === 'private-unknown' ? 'application_refusal_unclassified' : code, statusCode: 403 });
        expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('private');
    });

    it('assembles a fragmented chunked response once per validated chunk with linear copied bytes', async () => {
        const encoder = new TextEncoder();
        const measureFragmentedChunk = async (fragmentCount: number) => {
            const fragmentSize = 1024;
            const totalSize = fragmentCount * fragmentSize;
            const frames: Uint8Array[] = [
                encoder.encode(`HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${totalSize.toString(16)}\r\n`),
            ];
            for (let index = 0; index < fragmentCount; index += 1) {
                frames.push(new Uint8Array(fragmentSize).fill(65 + (index % 26)));
            }
            frames.push(encoder.encode('\r\n0\r\n\r\n'));

            const { result, transportCloseCount } = await dispatchWithUpstreamResponse(new Uint8Array(0), {
                responseFrames: frames,
            });
            expect(result).toMatchObject({ ok: true, statusCode: 200 });
            if (!result.ok) throw new Error('Expected ok response');

            const originalConcat = Buffer.concat;
            let concatCalls = 0;
            let copiedBytes = 0;
            const concatSpy = vi.spyOn(Buffer, 'concat').mockImplementation((list, totalLength) => {
                concatCalls += 1;
                for (const item of list) copiedBytes += item.byteLength;
                return originalConcat(list, totalLength);
            });
            const chunks: Uint8Array[] = [];
            try {
                for await (const chunk of result.body) chunks.push(chunk);
            } finally {
                concatSpy.mockRestore();
            }

            expect(chunks).toHaveLength(1);
            expect(chunks[0]?.byteLength).toBe(totalSize);
            expect(chunks[0]?.[0]).toBe(65);
            expect(chunks[0]?.[totalSize - 1]).toBe(65 + ((fragmentCount - 1) % 26));
            expect(transportCloseCount()).toBe(1);
            return { totalSize, concatCalls, copiedBytes };
        };

        const small = await measureFragmentedChunk(32);
        const large = await measureFragmentedChunk(128);
        // Assembling once per validated chunk keeps copied bytes linear in payload size (1x),
        // rather than quadratic O(fragments^2) concatenation across relay frames.
        expect(small.concatCalls).toBeLessThanOrEqual(2);
        expect(large.concatCalls).toBeLessThanOrEqual(2);
        expect(small.copiedBytes).toBeLessThanOrEqual(small.totalSize + 64);
        expect(large.copiedBytes).toBeLessThanOrEqual(large.totalSize + 64);
    });

    it('preserves split chunk headers, terminator validation before delivery, truncation, cancellation and cleanup', async () => {
        const encoder = new TextEncoder();

        // 1. Split headers (including CR/LF split across frames) + chunk extension + multiple chunks
        const splitFrames = [
            encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n'),
            encoder.encode('6;ext=1\r'),
            encoder.encode('\nhel'),
            encoder.encode('lo \r\n5\r'),
            encoder.encode('\nworld\r'),
            encoder.encode('\n0\r\n\r\n'),
        ];
        const splitRes = await dispatchWithUpstreamResponse(new Uint8Array(0), { responseFrames: splitFrames });
        expect(splitRes.result).toMatchObject({ ok: true, statusCode: 200 });
        if (!splitRes.result.ok) throw new Error('Expected ok response');
        const delivered: Uint8Array[] = [];
        for await (const chunk of splitRes.result.body) delivered.push(chunk);
        expect(delivered.map((c) => Buffer.from(c).toString('utf8'))).toEqual(['hello ', 'world']);
        expect(splitRes.transportCloseCount()).toBe(1);

        // 2. Invalid chunk terminator refuses before yielding any bytes of that chunk
        const badTermFrames = [
            encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nab'),
            encoder.encode('cdXX0\r\n\r\n'),
        ];
        const badTermRes = await dispatchWithUpstreamResponse(new Uint8Array(0), { responseFrames: badTermFrames });
        expect(badTermRes.result).toMatchObject({ ok: true, statusCode: 200 });
        if (!badTermRes.result.ok) throw new Error('Expected ok response');
        const badTermBody = badTermRes.result.body;
        const badTermYielded: Uint8Array[] = [];
        await expect((async () => {
            for await (const chunk of badTermBody) badTermYielded.push(chunk);
        })()).rejects.toThrow('invalid chunk terminator');
        expect(badTermYielded).toHaveLength(0);
        expect(badTermRes.transportCloseCount()).toBe(1);

        // 3. Truncated chunk body refuses before yielding any partial bytes
        const truncBodyFrames = [
            encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n10\r\nab'),
            encoder.encode('cd'),
        ];
        const truncBodyRes = await dispatchWithUpstreamResponse(new Uint8Array(0), { responseFrames: truncBodyFrames });
        expect(truncBodyRes.result).toMatchObject({ ok: true, statusCode: 200 });
        if (!truncBodyRes.result.ok) throw new Error('Expected ok response');
        const truncBody = truncBodyRes.result.body;
        const truncYielded: Uint8Array[] = [];
        await expect((async () => {
            for await (const chunk of truncBody) truncYielded.push(chunk);
        })()).rejects.toThrow('truncated chunk');
        expect(truncYielded).toHaveLength(0);
        expect(truncBodyRes.transportCloseCount()).toBe(1);

        // 4. Truncated chunk header refuses cleanly and cleans up
        const truncHeaderFrames = [
            encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4'),
        ];
        const truncHeaderRes = await dispatchWithUpstreamResponse(new Uint8Array(0), { responseFrames: truncHeaderFrames });
        expect(truncHeaderRes.result).toMatchObject({ ok: true, statusCode: 200 });
        if (!truncHeaderRes.result.ok) throw new Error('Expected ok response');
        const truncHeaderBody = truncHeaderRes.result.body;
        await expect((async () => {
            for await (const _chunk of truncHeaderBody) { /* noop */ }
        })()).rejects.toThrow('truncated chunk header');
        expect(truncHeaderRes.transportCloseCount()).toBe(1);

        // 5. Caller cancellation mid-chunk cleans up transport and abort listener
        const cancellation = new AbortController();
        const cancelFrames = [
            encoder.encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n10\r\nab'),
        ];
        const cancelRes = await dispatchWithUpstreamResponse(new Uint8Array(0), {
            responseFrames: cancelFrames,
            closeAfterFrames: false,
            cancellation,
        });
        expect(cancelRes.result).toMatchObject({ ok: true, statusCode: 200 });
        if (!cancelRes.result.ok) throw new Error('Expected ok response');
        const cancelYielded: Uint8Array[] = [];
        const iter = cancelRes.result.body[Symbol.asyncIterator]();
        const nextPromise = iter.next();
        cancellation.abort();
        await expect(nextPromise).rejects.toThrow();
        expect(cancelYielded).toHaveLength(0);
        expect(cancelRes.removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
        expect(cancelRes.transportCloseCount()).toBe(1);
    });
});
