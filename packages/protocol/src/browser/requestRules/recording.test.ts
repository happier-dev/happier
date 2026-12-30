import { expect, it } from 'vitest';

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
