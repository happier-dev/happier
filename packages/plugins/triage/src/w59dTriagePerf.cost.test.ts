import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginTranslate } from '@happier-dev/plugin-ui';

import { TRIAGE_SESSION_LINKS_RESOURCE_PROJECTION_V1 } from './sessions/sessionLinksResourceProjection.js';
import { readTriageTaskDueV1 } from './ui/list/taskDue.js';
import { readTriageDetailTabSummaryV1 } from './ui/detail/tabs.js';
import { readTriageSourceAttention } from './ui/shell/sourceFailure.js';
import { createTriageNameListFormatter } from './ui/shell/nameList.js';

afterEach(() => vi.restoreAllMocks());

const text: PluginTranslate = (_key, fallback, values) =>
    Object.entries(values ?? {}).reduce(
        (acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)),
        fallback,
    );

describe('W59-D Triage performance cost contracts', () => {
    it('TRIAGE_SESSION_LINKS_RESOURCE_PROJECTION_V1 preserves identity with zero JSON.stringify calls', () => {
        const makeUuid = (n: number) => `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`;
        const payload = {
            kind: 'complete' as const,
            links: Array.from({ length: 100 }, (_, index) => ({
                entryRef: {
                    source: { pluginId: 'happier.github', localId: 'github' },
                    kindId: 'pull_request',
                    collisionScope: 'github.com/acme/repo',
                    entryId: String(index + 1),
                },
                sessionId: `sess-${index}`,
                sourceInstanceId: makeUuid(0),
                linkedAtMs: 1_760_000_000_000 + index,
                displayPath: `acme/repo #${index + 1}`,
            })),
            lanes: Array.from({ length: 10 }, (_, index) => ({
                source: { pluginId: 'happier.github', localId: 'github' },
                sourceInstanceId: makeUuid(index),
                displayLabel: `Instance ${index}`,
                kindIds: ['pull_request', 'issue'],
                health: { kind: 'complete' as const },
            })),
            configureSources: [],
        };
        const bytes = new TextEncoder().encode(JSON.stringify(payload));
        const first = TRIAGE_SESSION_LINKS_RESOURCE_PROJECTION_V1.decode({ bytes, mimeType: 'application/json' });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const second = TRIAGE_SESSION_LINKS_RESOURCE_PROJECTION_V1.decode({ bytes, mimeType: 'application/json' }, first);

        // Exact identity preservation on unchanged snapshot
        expect(second).toBe(first);
        // On HEAD: JSON.stringify is called 400+ times per decode; after: 0 times.
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Real change invalidates only the changed row while preserving unchanged rows
        const mutated = {
            ...payload,
            links: payload.links.map((link, idx) => (idx === 50 ? { ...link, displayPath: 'acme/repo #51 (renamed)' } : link)),
        };
        const mutatedBytes = new TextEncoder().encode(JSON.stringify(mutated));
        stringifySpy.mockClear();
        const third = TRIAGE_SESSION_LINKS_RESOURCE_PROJECTION_V1.decode({ bytes: mutatedBytes, mimeType: 'application/json' }, first);
        expect(third).not.toBe(first);
        expect(third.links[0]).toBe(first.links[0]);
        expect(third.links[50]).not.toBe(first.links[50]);
        expect(third.links[50]!.displayPath).toBe('acme/repo #51 (renamed)');
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('Triage UI Intl formatters cache instances per locale/style and invalidate on constructor identity change', () => {
        const OrigDtf = Intl.DateTimeFormat;
        const OrigNf = Intl.NumberFormat;
        const OrigLf = Intl.ListFormat;
        let dtfCount = 0;
        let nfCount = 0;
        let lfCount = 0;

        const DtfSpy = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            dtfCount += 1;
            return new OrigDtf(...args);
        }) as unknown as typeof Intl.DateTimeFormat;
        const NfSpy = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            nfCount += 1;
            return new OrigNf(...args);
        }) as unknown as typeof Intl.NumberFormat;
        const LfSpy = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.ListFormat>) {
            lfCount += 1;
            return new OrigLf(...args);
        }) as unknown as typeof Intl.ListFormat;

        vi.stubGlobal('Intl', {
            ...Intl,
            DateTimeFormat: DtfSpy,
            NumberFormat: NfSpy,
            ListFormat: LfSpy,
        });

        const nowMs = Date.UTC(2026, 6, 15, 14, 0, 0);
        for (let i = 0; i < 100; i += 1) {
            const due = readTriageTaskDueV1('2026-07-10', 'unstarted', 'en-US', nowMs, text);
            expect(due?.tone).toBe('danger');
            const summary = readTriageDetailTabSummaryV1({ kind: 'number', value: 1200 + i, format: 'compact' }, 'en-US');
            expect(summary?.value.length).toBeGreaterThan(0);
            const attention = readTriageSourceAttention({ count: 3, onReview: () => {}, text, locale: 'en-US' });
            expect(attention.count).toBe('3');
            const listFmt = createTriageNameListFormatter('en-US');
            expect(listFmt(['A', 'B'])).toContain('A');
        }

        // On HEAD: 100 constructions each (400 total); after: 1 per distinct (locale, style)
        expect(dtfCount).toBeLessThanOrEqual(2);
        expect(nfCount).toBeLessThanOrEqual(2);
        expect(lfCount).toBe(1);

        // Hermes constructor-identity safety: replacing Intl.NumberFormat invalidates cache
        let nfCount2 = 0;
        const NfSpy2 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            nfCount2 += 1;
            return new OrigNf(...args);
        }) as unknown as typeof Intl.NumberFormat;
        vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: DtfSpy, NumberFormat: NfSpy2, ListFormat: LfSpy });
        readTriageSourceAttention({ count: 5, onReview: () => {}, text, locale: 'en-US' });
        expect(nfCount2).toBe(1);
    });
});
