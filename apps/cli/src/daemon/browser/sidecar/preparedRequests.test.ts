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
