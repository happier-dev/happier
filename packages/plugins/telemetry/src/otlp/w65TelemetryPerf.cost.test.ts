import { afterEach, describe, expect, it, vi } from 'vitest';

import { normalizeOtlpEnvelope } from './normalization.js';
import { describeTelemetryEnvironment } from '../ui/widgets/telemetryWidgetModel.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const noopNormalizeStatement = () => ({
    shape: null,
    fingerprint: null,
    statementKind: 'unknown' as const,
    maskedSql: null,
});

describe('W65-PLUGINS-P6 Telemetry performance cost contracts', () => {
    it('normalizeOtlpEnvelope skips Object.entries/Object.keys per non-DB non-GenAI span', () => {
        const spans = Array.from({ length: 100 }, (_, i) => ({
            traceId: String(i + 1).padStart(32, 'a'),
            spanId: String(i + 1).padStart(16, 'b'),
            name: `GET /api/items/${i}`,
            kind: 2,
            startTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(i) * 1_000_000n),
            endTimeUnixNano: String(1_700_000_000_005_000_000n + BigInt(i) * 1_000_000n),
            attributes: [
                { key: 'http.route', value: { stringValue: '/api/items/:id' } },
                { key: 'http.request.method', value: { stringValue: 'GET' } },
                { key: 'http.response.status_code', value: { intValue: '200' } },
            ],
        }));

        const entriesSpy = vi.spyOn(Object, 'entries');
        const keysSpy = vi.spyOn(Object, 'keys');

        const batch = normalizeOtlpEnvelope(
            'traces',
            {
                resourceSpans: [{
                    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
                    scopeSpans: [{ scope: { name: 'http' }, spans }],
                }],
            },
            noopNormalizeStatement,
        );

        expect(batch.spans).toHaveLength(100);
        // On HEAD: Object.entries and Object.keys are each called >= 100 times (once per span).
        expect(entriesSpy).toHaveBeenCalledTimes(0);
        expect(keysSpy).toHaveBeenCalledTimes(0);
    });

    it('describeTelemetryEnvironment reuses module-level TextDecoder', () => {
        const bytes = new TextEncoder().encode(JSON.stringify({
            items: [{ environment: { id: 'env-1' }, projectSourceName: 'billing-api', title: 'Production' }],
        }));
        const OrigDecoder = globalThis.TextDecoder;
        let decoderCount = 0;
        vi.stubGlobal('TextDecoder', vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
            decoderCount += 1;
            return new OrigDecoder(...args);
        }));

        for (let i = 0; i < 40; i += 1) {
            expect(describeTelemetryEnvironment(bytes, 'env-1')).toBe('billing-api · Production');
        }
        // On HEAD: constructs 40 TextDecoder instances; after: 0.
        expect(decoderCount).toBe(0);
    });
});
