import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { standardCleanup } from '@/dev/testkit';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useOptionalCurrentUiContextReader, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { t } from '@/text';
import { buildUsageAnalyticsViewModel, type UsageFilterState } from '@/sync/api/account/usageAnalytics';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageRecapComposed } from '@happier-dev/protocol/usage/usageRecap';

import { formatTokenCount } from '@/utils/format/usageNumbers';
import { buildRecapStorySlides } from '@/sync/domains/usage/recap/buildRecapStorySlides';
import { RecapStorySurface } from './RecapStorySurface';

// Browser keys: Metro picks this module's web file on web.
vi.mock('@/components/ui/storyDeck/StoryDeckKeyboardShortcuts', async () =>
    await vi.importActual('@/components/ui/storyDeck/StoryDeckKeyboardShortcuts.web'));
const announcements = vi.hoisted(() => [] as string[]);
vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({
    announceAccessibilityMessage: (message: string) => { announcements.push(message); },
}));

let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
let reader: CurrentUiContextReader | null = null;
async function renderStory(children: React.ReactNode) {
    home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://recap-story.test', accountId: 'a' }], route: () => undefined });
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    function Reader() { reader = useOptionalCurrentUiContextReader(); return null; }
    return renderMountedCurrentUiContext(<><Reader />{children}</>);
}
afterEach(async () => { standardCleanup(); retireActiveServerAccountScopeLifetime(); await home?.dispose(); home = undefined; reader = null; });

const filters: UsageFilterState = {
    period: '30days',
    metric: 'tokens',
    focus: null,
    costMode: 'auto',
};

const response: UsageAnalyticsQueryResponse = {
    v: 1,
    totals: {
        eventCount: 6,
        tokens: { input: 900, output: 300, reasoning: 100, cacheRead: 250, cacheWrite: 40, total: 1590 },
        cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
    },
    series: [
        {
            bucketStartMs: 1_700_000_000_000,
            bucketEndMs: 1_700_086_400_000,
            eventCount: 6,
            tokens: { input: 900, output: 300, reasoning: 100, cacheRead: 250, cacheWrite: 40, total: 1590 },
            cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD', costSource: 'provider_reported', billingContext: 'api_usage' },
        },
    ],
    breakdowns: {
        model: [{ key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet', eventCount: 6, tokens: { input: 900, output: 300, reasoning: 100, cacheRead: 250, cacheWrite: 40, total: 1590 }, cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' } }],
        backendMode: [{ key: 'claude:remote', label: 'Claude Remote', eventCount: 6, tokens: { input: 900, output: 300, reasoning: 100, cacheRead: 250, cacheWrite: 40, total: 1590 }, cost: { reportedUsd: 12, estimatedUsd: 8, currency: 'USD' } }],
    },
    insights: {
        activeDays: 3,
        longestStreakDays: 3,
        sessionsUsed: 4,
        messagesUsed: 20,
        modelsTried: 1,
        favoriteModel: { key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet' },
        favoriteModelChangeCount: 0,
        busiestMonth: { key: '2024-04', label: 'Apr 2024' },
        busiestDay: { key: '2024-04-25', label: 'Thu' },
        busiestHour: { key: '13', label: '1 PM' },
    },
    activity: {
        calendarDays: [
            { date: '2024-04-24', eventCount: 2 },
            { date: '2024-04-25', eventCount: 4 },
        ],
        weekdayHourBuckets: [
            { weekday: 4, hour: 13, eventCount: 4 },
            { weekday: 5, hour: 14, eventCount: 2 },
        ],
    },
    leaders: {
        agents: [{ key: 'anthropic', label: 'Anthropic', eventCount: 6 }],
        models: [{ key: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet', eventCount: 6 }],
        sessions: [],
        projects: [],
        workspaces: [],
        engines: [{ key: 'claude:remote', label: 'Claude Remote', eventCount: 6 }],
    },
    messageStats: { sessionCount: 4, messageCount: 20 },
    costPresentation: { mode: 'auto', effectiveUsd: 12, currency: 'USD', source: 'provider_reported' },
};

describe('recap story mode (L6 T4)', () => {
    it('writes one sentence per slide from the measured facts and never a share it cannot read', () => {
        const viewModel = buildUsageAnalyticsViewModel(response, filters);
        const slides = buildRecapStorySlides({ viewModel, filters, cacheSavings: viewModel.cacheSavings });
        expect(slides.every(slide => slide.sentence.length > 0)).toBe(true);
        expect(slides.find(slide => slide.id === 'streak')).toMatchObject({ value: '2', sentence: t('usage.board.recap.story.streak', { count: 2 }) });
        expect(slides.find(slide => slide.id === 'model')).toMatchObject({
            sentence: t('usage.board.recap.story.modelShare', { share: '100%' }), visual: { kind: 'share', ratio: 1 } });
        // The period total has no share of anything to draw (the old bar was always full).
        expect(slides.find(slide => slide.id === 'usage')?.visual).toBeNull();

        const unread = buildUsageAnalyticsViewModel({ ...response, breakdowns: { ...response.breakdowns, model: [] } }, filters);
        expect(buildRecapStorySlides({ viewModel: unread, filters, cacheSavings: null }).find(slide => slide.id === 'model'))
            .toMatchObject({ sentence: t('usage.board.recap.story.model'), visual: null });
    });

    it('moves with the arrow keys, says where it is on every slide, and speaks the sentence with its value', async () => {
        const listeners = new Set<(event: unknown) => void>();
        vi.stubGlobal('window', { ...(globalThis as { window?: object }).window,
            addEventListener: (type: string, listener: (event: unknown) => void) => { if (type === 'keydown') listeners.add(listener); },
            removeEventListener: (_type: string, listener: (event: unknown) => void) => { listeners.delete(listener); } });
        try {
            const press = (key: string) => act(async () => {
                for (const listener of [...listeners]) listener({ key, defaultPrevented: false, preventDefault() {} });
            });
            const viewModel = buildUsageAnalyticsViewModel(response, filters);
            const onDismiss = vi.fn();
            const screen = await renderStory(<RecapStorySurface viewModel={viewModel} filters={filters}
                cacheSavings={viewModel.cacheSavings} onDismiss={onDismiss} />);
            const position = () => screen.findByTestId('usage-recap-story-progress')?.props;
            for (const [index, id] of ['usage', 'streak', 'model', 'cache', 'rhythm'].entries()) {
                if (index > 0) await press('ArrowRight');
                expect(screen.findByTestId(`usage-recap-story-slide-${id}`)).toBeTruthy();
                expect(position()).toMatchObject({ 'aria-valuenow': index + 1, 'aria-valuemax': 5 });
            }
            const sentence = t('usage.board.recap.story.rhythm');
            expect(screen.findByTestId('usage-recap-story-facts')?.props.accessibilityLabel).toContain(sentence);
            expect(announcements.at(-1)).toContain(sentence);
            await press('ArrowLeft');
            expect(position()).toMatchObject({ 'aria-valuenow': 4 });
            expect(onDismiss).not.toHaveBeenCalled();
        } finally { vi.unstubAllGlobals(); }
    });

    it('speaks every Agent share it draws', async () => {
        const viewModel = buildUsageAnalyticsViewModel(response, filters);
        const periodEnd = 1_700_086_400_000;
        const recap: UsageRecapComposed = {
            kind: 'composed', v: 1, style: 'daybreak', format: 'story', selectedFields: ['agentMix'], unavailableFields: [],
            period: { startMs: 1_700_000_000_000, endMs: periodEnd, timeZoneOffsetMinutes: 0 }, asOfMs: periodEnd,
            coverage: { accounting: null, sourceCoverage: [], sourceStatuses: [], pending: false },
            facts: { agentMix: [{ agentId: 'codex', tokens: 300, events: 1 }, { agentId: 'claude', tokens: 100, events: 1 }] },
        };
        const screen = await renderStory(<RecapStorySurface viewModel={viewModel} filters={filters} cacheSavings={null} recap={recap} />);
        for (let turn = 0; turn < 10 && !screen.findByTestId('usage-recap-story-slide-agentMix'); turn += 1) {
            await screen.pressByTestIdAsync('usage-recap-story-forward');
        }
        const label = screen.findByTestId('usage-recap-story-facts')?.props.accessibilityLabel;
        expect(label).toMatch(/Codex 75%/);
        expect(label).toMatch(/Claude[^,.]* 25%/);
        expect(announcements.at(-1)).toContain(label);
    });

    it('applies the same private field selection before composing story slides', () => {
        const costFilters = { ...filters, metric: 'cost' as const };
        const viewModel = buildUsageAnalyticsViewModel(response, costFilters);
        const slides = buildRecapStorySlides({ viewModel, filters: costFilters, cacheSavings: viewModel.cacheSavings,
            shareFields: { names: false, dollars: false } });
        expect(JSON.stringify(slides)).not.toContain('Claude 3.7 Sonnet');
        expect(JSON.stringify(slides)).not.toContain('$');
        expect(slides.find(slide => slide.id === 'usage')?.value).toBe(formatTokenCount(1590));
    });

    it('builds the five-slide story in IA order when cache savings exist', () => {
        const viewModel = buildUsageAnalyticsViewModel(response, filters);
        const slides = buildRecapStorySlides({
            viewModel,
            filters,
            cacheSavings: viewModel.cacheSavings,
        });

        expect(slides.map((slide) => slide.id)).toEqual(['usage', 'streak', 'model', 'cache', 'rhythm']);
        expect(slides.find((slide) => slide.id === 'cache')?.value).toBe('250');
    });

    it('omits the cache slide when the period had no cached reads', () => {
        const viewModel = buildUsageAnalyticsViewModel(response, filters);
        const slides = buildRecapStorySlides({ viewModel, filters, cacheSavings: null });

        expect(slides.map((slide) => slide.id)).toEqual(['usage', 'streak', 'model', 'rhythm']);
    });

    it('advances on the forward tap zone and dismisses past the last slide', async () => {
        const viewModel = buildUsageAnalyticsViewModel(response, filters);
        const onDismiss = vi.fn();

        const screen = await renderStory(React.createElement(RecapStorySurface, {
            viewModel,
            filters,
            cacheSavings: viewModel.cacheSavings,
            onDismiss,
        }));

        expect(screen.findByTestId('usage-recap-story-slide-usage')).toBeTruthy();
        expect(screen.findByTestId('usage-recap-story-share')).toBeTruthy();

        const back = reader!.readCurrentUiContext()!.commands.find(command => command.title === t('common.back'));
        expect(back).toBeDefined();
        await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
            input: { commandId: back!.id }, context: { surface: 'agent' } })).toMatchObject({
            ok: true, result: { value: { status: 'unchanged' } },
        }); });
        expect(screen.findByTestId('usage-recap-story-slide-usage')).toBeTruthy();

        const forward = reader!.readCurrentUiContext()!.commands.find(command => command.title === t('common.continue'));
        expect(forward).toBeDefined();
        await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
            input: { commandId: forward!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
        expect(screen.findByTestId('usage-recap-story-slide-streak')).toBeTruthy();

        await screen.pressByTestIdAsync('usage-recap-story-back');
        expect(screen.findByTestId('usage-recap-story-slide-usage')).toBeTruthy();

        // Walk to the end: usage → streak → model → cache → rhythm → dismiss.
        await screen.pressByTestIdAsync('usage-recap-story-forward');
        await screen.pressByTestIdAsync('usage-recap-story-forward');
        await screen.pressByTestIdAsync('usage-recap-story-forward');
        await screen.pressByTestIdAsync('usage-recap-story-forward');
        expect(onDismiss).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('usage-recap-story-forward');
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it('closes from the explicit close control', async () => {
        const viewModel = buildUsageAnalyticsViewModel(response, filters);
        const onDismiss = vi.fn();

        const screen = await renderStory(React.createElement(RecapStorySurface, {
            viewModel,
            filters,
            cacheSavings: viewModel.cacheSavings,
            onDismiss,
        }));

        await screen.pressByTestIdAsync('usage-recap-story-close');
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });
});
