import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { admitPluginListFilterFieldV1 } from '@happier-dev/plugin-sdk/ui';
import type { AccountPlanQuotaV1, TeamUsageResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { countryName } from './machines/managed/managedMachineDisplay';
import { teamMemberUsageLine } from './teams/plan/teamPlanOverviewSummary';
import { serviceFieldReadout } from '@/components/projects/deployments/ServiceColumnCell';

beforeEach(async () => {
    await preloadTranslationsForSettings('en');
    setPreferredLanguageFromSettings('en');
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W60-DISC-REV-P4 Settings & Deployments Hermes-safe Intl caching cost contracts', () => {
    it('caches Intl.DisplayNames in countryName with Hermes constructor-identity and undefined guards', () => {
        const OriginalDisplayNames = Intl.DisplayNames;
        let ctorCount1 = 0;
        const SpyDisplayNames1 = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DisplayNames>) {
            ctorCount1 += 1;
            return new OriginalDisplayNames(...args);
        } as unknown as typeof Intl.DisplayNames;

        let ctorCount2 = 0;
        const SpyDisplayNames2 = function (this: unknown, ...args: ConstructorParameters<typeof Intl.DisplayNames>) {
            ctorCount2 += 1;
            return new OriginalDisplayNames(...args);
        } as unknown as typeof Intl.DisplayNames;

        try {
            Object.defineProperty(Intl, 'DisplayNames', { value: SpyDisplayNames1, configurable: true, writable: true });
            for (let i = 0; i < 60; i += 1) {
                expect(countryName('US', 'en')).toBe('United States');
                expect(countryName('DE', 'en')).toBe('Germany');
            }
            expect(ctorCount1).toBe(1);

            Object.defineProperty(Intl, 'DisplayNames', { value: SpyDisplayNames2, configurable: true, writable: true });
            expect(countryName('FR', 'en')).toBe('France');
            expect(ctorCount2).toBe(1);

            Object.defineProperty(Intl, 'DisplayNames', { value: undefined, configurable: true, writable: true });
            expect(countryName('US', 'en')).toBe('');
        } finally {
            Object.defineProperty(Intl, 'DisplayNames', { value: OriginalDisplayNames, configurable: true, writable: true });
        }
    });

    it('caches Intl.NumberFormat in teamMemberUsageLine and makes ServiceColumnCell Hermes-safe', () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let ctorCount1 = 0;
        const SpyNumberFormat1 = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            ctorCount1 += 1;
            return new OriginalNumberFormat(...args);
        } as unknown as typeof Intl.NumberFormat;

        let ctorCount2 = 0;
        const SpyNumberFormat2 = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            ctorCount2 += 1;
            return new OriginalNumberFormat(...args);
        } as unknown as typeof Intl.NumberFormat;

        const pool = (metric: AccountPlanQuotaV1['meters'][number]['metric'], used: number, limit: number) =>
            ({ metric, used, baseLimit: limit, granted: 0, limit, remaining: limit - used });
        const usage: TeamUsageResponseV1 = {
            quota: {
                period: '2026-12',
                expiresAt: '2027-01-01T00:00:00.000Z',
                meters: [pool('voice_seconds', 1800, 3600), pool('hosted_ingress_events', 3900, 25000)],
            } as AccountPlanQuotaV1,
            members: [
                {
                    accountId: 'chloe',
                    meters: [
                        { metric: 'voice_seconds', reserved: 0, settled: 1800 },
                        { metric: 'hosted_ingress_events', reserved: 100, settled: 3800 },
                    ],
                },
            ],
        };

        const admitted = admitPluginListFilterFieldV1({
            pluginId: 'com.acme.telemetry',
            factKeys: new Set(),
            field: { id: 'p95', title: 'p95', source: { resource: 'latency' }, value: { kind: 'number', unit: 'ms' } },
        });
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted field');
        const field = { title: 'p95', source: 'Telemetry', field: admitted.field };

        try {
            Object.defineProperty(Intl, 'NumberFormat', { value: SpyNumberFormat1, configurable: true, writable: true });
            for (let i = 0; i < 40; i += 1) {
                expect(teamMemberUsageLine(usage, 'chloe', 'en')).toBe('Inbound events 3,900 · Voice minutes 30');
                expect(serviceFieldReadout(field, { value: 4750.125 }, 'en-GB', 1700000000000)).toContain('4,750.125 ms');
            }
            expect(ctorCount1).toBeLessThanOrEqual(2);

            Object.defineProperty(Intl, 'NumberFormat', { value: SpyNumberFormat2, configurable: true, writable: true });
            expect(serviceFieldReadout(field, { value: 1234.5 }, 'en-GB', 1700000000000)).toContain('1,234.5 ms');
            expect(ctorCount2).toBe(1);

            Object.defineProperty(Intl, 'NumberFormat', { value: undefined, configurable: true, writable: true });
            expect(() => serviceFieldReadout(field, { value: 42 }, 'en-GB', 1700000000000)).not.toThrow();
            expect(() => teamMemberUsageLine(usage, 'chloe', 'en')).not.toThrow();
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', { value: OriginalNumberFormat, configurable: true, writable: true });
        }
    });
});
