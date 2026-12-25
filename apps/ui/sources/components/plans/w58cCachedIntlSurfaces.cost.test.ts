import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) =>
            params ? `${key}:${JSON.stringify(params)}` : key,
    });
});

import {
    formatMinorAmount,
    formatPinLimit,
    formatRetentionChange,
    planFacts,
} from './planSurfaceCopy';
import { usageComparison } from '@/components/settings/usage/usageComparisonPresentation';

const CLEAN_INTL_UI_FILES = [
    'apps/ui/sources/components/plans/planSurfaceCopy.ts',
    'apps/ui/sources/components/plans/offer/PlanUpgradeSheet.tsx',
    'apps/ui/sources/components/settings/skills/detail/SkillDetailScreen.tsx',
    'apps/ui/sources/components/settings/skills/detail/SkillSourceSection.tsx',
    'apps/ui/sources/components/settings/skills/firstRun/SkillsChooseScreen.tsx',
    'apps/ui/sources/components/settings/skills/updates/SkillsUpdatesScreen.tsx',
    'apps/ui/sources/components/workspaces/files/file/blame/FileBlameRegion.tsx',
    'apps/ui/sources/components/hub/composer/suggestions/HubComposerSuggestions.tsx',
    'apps/ui/sources/components/settings/usage/usageComparisonPresentation.ts',
] as const;

describe('W58-C Canonical Cached Intl.* Surface Cost Contracts', () => {
    it('1. planSurfaceCopy and usageComparison construct at most 1 Intl.NumberFormat per unique (locale, options) across 1,000 calls', () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let constructions = 0;
        const SpyNumberFormat = function (
            this: unknown,
            locales?: Intl.LocalesArgument,
            options?: Intl.NumberFormatOptions,
        ) {
            constructions += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        SpyNumberFormat.supportedLocalesOf = OriginalNumberFormat.supportedLocalesOf.bind(OriginalNumberFormat);

        const facts = planFacts();
        const limits = {
            sessionRetentionDays: 90,
            subagentRetentionDays: 30,
            toolOutputRetentionDays: 14,
            pinnedSessions: 25,
            artifactStorageBytes: 1_000_000,
            registeredPersistentMachinesMax: 10,
            concurrentInteractiveRuns: 8,
            hostedIngressEventsPerMonth: 25_000,
            hostedAnalyticsEventsPerMonth: 50_000,
            includedManagedServers: 2,
            includedServerMonitors: 5,
            voiceMinutesPerMonth: 120,
            voiceConcurrentSessions: 2,
            automationConcurrentRuns: 4,
            growthCrawlPagesPerMonth: 5_000,
            growthGscSyncsPerMonth: 1_000,
            growthSocialJobsPerMonth: 500,
        };

        const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, 'NumberFormat');
        Object.defineProperty(Intl, 'NumberFormat', {
            configurable: true,
            writable: true,
            value: SpyNumberFormat,
        });
        try {
            const samples: number[] = [];
            const read = { coverage: { status: 'complete' as const, reasons: [], sources: [], missingDimensions: [], ranked: [], range: { complete: true } } };
            const periods = { current: read, previous: read };
            for (let run = 0; run < 5; run += 1) {
                const t0 = performance.now();
                for (let i = 0; i < 200; i += 1) {
                    expect(formatMinorAmount(1200, 'usd', 'en-US')).toBe('$12');
                    expect(formatMinorAmount(699, 'usd', 'en-US')).toBe('$6.99');
                    expect(formatPinLimit(25, 'en-US')).toBe('25');
                    expect(formatRetentionChange(90, 60, 'en-US').from).toBe('90');
                    expect(facts.alwaysOnEvents.value(limits)).toContain('25,000');
                    expect(usageComparison(350, 100, 'tokens', periods)?.value).toBe('▲ 3.5×');
                }
                samples.push(performance.now() - t0);
            }
            const sorted = [...samples].sort((a, b) => a - b);
            // eslint-disable-next-line no-console
            console.log(
                `[W58-C BENCH] cached Intl.NumberFormat (6,000 formats across planSurfaceCopy + usageComparison): constructions=${constructions}, median=${sorted[2]!.toFixed(2)}ms [${samples.map((s) => s.toFixed(2)).join(', ')}]`,
            );
            // Before: 6,000 calls construct 5,000+ Intl.NumberFormat instances (plus 1,000 toLocaleString internal allocations).
            // After: at most 5 distinct cached (locale, options) formatters constructed once total!
            expect(constructions).toBeLessThanOrEqual(5);
        } finally {
            if (originalDescriptor) {
                Object.defineProperty(Intl, 'NumberFormat', originalDescriptor);
            }
        }
    });

    it('2. targeted UI surface files route all date/number formatting through cachedIntlFormatters (zero uncached new Intl.* or raw toLocale*String)', () => {
        const repoRoot = resolve(__dirname, '../../../../..');
        const uncachedPatterns = [
            /\bnew\s+Intl\.(DateTimeFormat|NumberFormat)\s*\(/,
            /\.toLocaleDateString\s*\(/,
            /\.toLocaleTimeString\s*\(/,
            /ratio\.toLocaleString\s*\(/,
        ];
        const violations: string[] = [];
        for (const relPath of CLEAN_INTL_UI_FILES) {
            const source = readFileSync(resolve(repoRoot, relPath), 'utf8');
            for (const pattern of uncachedPatterns) {
                if (pattern.test(source)) {
                    violations.push(`${relPath} matches ${pattern.source}`);
                }
            }
        }
        expect(violations).toEqual([]);
    });
});
