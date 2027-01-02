import { expect, it } from 'vitest';

import { readWorkflowSuiteAnswerRecordingResultV1 } from '../../workflows/workflowProgressV1.js';
import { BrowserRequestRulesV1Schema } from './v1.js';

const service = { id: 'quotes', name: 'Quotes', origins: ['https://quotes.test'], mode: 'passThrough' };

it('admits a portable recording destination and press-time hash only for one live service', () => {
    const record = { file: 'fixtures/quotes.har', expectedHash: 'a'.repeat(64) };
    const recordingService = { ...service, record };
    const parse = (...services: unknown[]) => BrowserRequestRulesV1Schema.safeParse({ v: 1, services });

    expect(parse(recordingService)).toMatchObject({ success: true, data: { services: [{ record }] } });
    expect(parse({ ...service, record: { ...record, expectedHash: 'absent' } }).success).toBe(true);
    for (const mode of ['answers', 'block']) {
        expect(parse({ ...recordingService, mode }).success).toBe(false);
    }
    expect(parse({ ...service, record: { ...record, file: '../quotes.har' } }).success).toBe(false);
    expect(parse({ ...service, record: { ...record, expectedHash: 'stale' } }).success).toBe(false);
    expect(parse(recordingService, { ...recordingService, id: 'billing', origins: ['https://billing.test'] })
        .success).toBe(false);
});

it('accepts a suite destination on the live service and rejects mixed destinations', () => {
    const record = { destination: 'suite' };
    const parse = (record: unknown) => BrowserRequestRulesV1Schema.safeParse({ v: 1, services: [{ ...service, record }] });
    expect(parse(record)).toMatchObject({ success: true, data: { services: [{ record }] } });
    expect(parse({ ...record, file: 'quotes.har', expectedHash: 'absent' }).success).toBe(false);
});

it('decodes an inline result without changing the existing recording statuses', () => {
    const result = { kind: 'suite-answer-recording.v1', serviceId: service.id, answers: [
        { method: 'GET', path: '/quotes', query: 'key=REDACTED', status: 200, headers: {} },
    ] };
    expect(readWorkflowSuiteAnswerRecordingResultV1(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(readWorkflowSuiteAnswerRecordingResultV1({ ...result, answers: [] })).toBeUndefined();
    expect(readWorkflowSuiteAnswerRecordingResultV1({ status: 'saved', file: 'quotes.har' })).toBeUndefined();
});
