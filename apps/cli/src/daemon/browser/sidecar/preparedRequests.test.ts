import { createMaskedBrowserHar } from '@happier-dev/protocol/browser/diagnostics/egress/har';
import { expect, it } from 'vitest';

import { createPreparedBrowserRequests, materializeBrowserRequestRules } from './preparedRequests';

it('replays a masked HAR query with a new credential and requires the other parameters', async () => {
    const origin = 'https://service.test';
    const har = createMaskedBrowserHar([{
        url: origin + '/records?api_key=recorded-secret&status=open&tag=one&tag=two',
        method: 'GET', startedAtMs: 0, durationMs: 0, status: 200,
        responseBody: { mimeType: 'text/plain', text: 'prepared' },
    }]);
    expect(har.log.entries[0]?.request.url).toContain('api_key=REDACTED');
    const materialized = await materializeBrowserRequestRules({
        v: 1, services: [{ id: 'outside', name: 'Outside', mode: 'answers', origins: [origin], recordingFile: 'prepared.har' }],
    }, async () => Buffer.from(JSON.stringify(har)));
    const policy = createPreparedBrowserRequests(materialized);
    const get = (query: string) => policy.answerRequest({ method: 'GET', address: origin + '/records?' + query });
    expect(get('status=open&api_key=runtime-secret&tag=one&tag=two')).toMatchObject({
        kind: 'answer', answer: { status: 200, body: { data: 'prepared' } },
    });
    expect(get('api_key=runtime-secret&status=closed&tag=one&tag=two')).toEqual({ kind: 'block' });
    expect(get('status=open&tag=one&tag=two')).toEqual({ kind: 'block' });
    expect(get('api_key=runtime-secret&status=open&tag=one&tag=two&extra=yes')).toEqual({ kind: 'block' });
    expect(get('api_key=runtime-secret&status=open&tag=one&tag=one')).toEqual({ kind: 'block' });
    expect(policy.read().unanswered).toEqual([{ serviceId: 'outside', method: 'GET', address: origin + '/records' }]);
});

it('passes only unprepared paths for the opted-in service at the request and network boundaries', () => {
    const preview = 'http://preview.test';
    const sealed = 'http://sealed.test';
    const services = [{
        id: 'preview', name: 'Preview', mode: 'answers', unanswered: 'pass', origins: [preview],
        answers: [{ method: 'GET', path: '/saved', query: 'example=one', status: 200, headers: {} }],
    }] as const;
    const previewService = { ...services[0], origins: [...services[0].origins], answers: [...services[0].answers] };
    const policy = createPreparedBrowserRequests({ v: 1, services: [
        previewService,
        { id: 'sealed', name: 'Sealed', mode: 'answers', origins: [sealed] },
    ] });
    expect(policy.answerRequest({ method: 'GET', address: preview + '/new' })).toEqual({ kind: 'pass' });
    expect(policy.stopAtNetworkBoundary({ method: 'GET', address: preview + '/new' })).toBe(false);
    expect(policy.answerRequest({ method: 'GET', address: preview + '/saved?example=one' })).toMatchObject({ kind: 'answer' });
    expect(policy.answerRequest({
        method: 'OPTIONS', address: preview + '/saved?example=one',
        headers: { Origin: 'http://app.test', 'Access-Control-Request-Method': 'GET' },
    })).toMatchObject({ kind: 'answer', answer: { status: 204 } });
    expect(policy.answerRequest({ method: 'GET', address: preview + '/saved?example=two' })).toEqual({ kind: 'block' });
    expect(policy.stopAtNetworkBoundary({ method: 'POST', address: preview + '/saved?example=one' })).toBe(true);
    expect(policy.stopAtNetworkBoundary({ method: 'GET', address: sealed + '/new' })).toBe(true);
    expect(policy.read().unanswered).toEqual([
        { serviceId: 'preview', method: 'GET', address: preview + '/saved' },
        { serviceId: 'preview', method: 'POST', address: preview + '/saved' },
        { serviceId: 'sealed', method: 'GET', address: sealed + '/new' },
    ]);
});
