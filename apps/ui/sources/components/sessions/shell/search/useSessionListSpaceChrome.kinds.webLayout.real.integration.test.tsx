// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { t } from '@/text';
import { buildSessionListFilterEditorLabels } from './SessionListFilterControl';
import { readWorkKindLabel } from './sessionListFilterEditorModel';
import { createSessionListViewFilterDefaults } from './sessionListViewFilters';
import { clearSessionListViewFilterRetentionForTests, useSessionListViewFilters } from './useSessionListViewFilters';
import type { SessionListViewFilterController } from './useSessionListViewFilterController';
import { useSessionListSpaceChrome } from './useSessionListSpaceChrome';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => { const dom = await import('react-dom'); return { requireReactDOM: () => dom }; });
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await import('react-native');
    return { KeyboardAvoidingView: View };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
afterEach(() => { clearSessionListViewFilterRetentionForTests(); });

const KINDS = ['sessions', 'runs', 'discussions', 'reviews'] as const;

function KindsBand() {
    const defaults = createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] });
    const retained = useSessionListViewFilters({ contextKey: 'kinds-band-width', defaults, accountScopeResolutions: new Map() });
    const controller: SessionListViewFilterController = {
        filters: retained.filters, displayFilters: retained.filters, defaultFilters: defaults, contextDefaultFilters: defaults, updateFilters: retained.updateFilters, setSearchQuery: vi.fn(),
        resetFilters: vi.fn(), includeInactive: true,
        navigationRequest: null, acknowledgeNavigationRequest: vi.fn(),
        corpusStorage: 'active', setIncludeInactive: vi.fn(), setSource: vi.fn(), queryEnabled: true, identityConflictHomeIds: [],
        corpusPresentation: 'semantic_query', queryHomes: [], pagingHomes: [], followingAvailable: true,
        sourceAvailable: true, homeOptions: [{ serverId: 'home-a', label: 'Home A' }],
        viewContext: { kind: 'global' }, viewContextKey: 'global', retentionScopeKey: 'home-a',
        spaces: [], selectedSpaceId: 'my-work', selectedSpace: null, spacesReady: false,
        activeSpace: null, spacesEnabled: false,
        spaceSettingsScope: null, includeNeedsYouEverywhere: false, isSpaceModified: false,
    };
    const spaceDropRef = React.useRef(null);
    const chrome = useSessionListSpaceChrome({ controller, organizationProjectionsByServerId: {}, spaceDropRef, availableKinds: [...KINDS] });
    return <>{chrome.filterTokens}</>;
}

it('keeps fitting kind labels whole and exposes overflow through More in the narrow desktop column', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const labels = buildSessionListFilterEditorLabels();
    const words = [t('common.all'), ...KINDS.map(kind => readWorkKindLabel(kind, labels))];
    // RNW uses document dimensions to choose its desktop menu in jsdom.
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(360);
    window.dispatchEvent(new Event('resize'));
    try {
        // A narrowed column has less room than the default column below.
        await act(async () => root.render(<View style={{ width: 262 }}><KindsBand /></View>));
        const options = { viewport: { width: 1440, height: 360 }, texts: words, settle: (replay: () => Promise<void>) => act(replay) };
        const layout = await measureWebLayout(host, options);
        const more = host.querySelector<HTMLElement>('[data-testid="session-list-kinds:more"]');
        expect(more).not.toBeNull();
        const moreBox = layout.rect('session-list-kinds:more');
        expect(moreBox.width).toBeGreaterThan(0);
        vi.spyOn(more!.parentElement!, 'getBoundingClientRect').mockReturnValue(
            new DOMRect(moreBox.left, moreBox.top, moreBox.width, moreBox.height),
        );
        await act(async () => {
            more!.click();
            await new Promise<number>(resolve => requestAnimationFrame(resolve));
        });
        expect(more!.getAttribute('aria-expanded')).toBe('true');
        const findReviewMenuItem = () => document.querySelector<HTMLElement>('[data-testid="session-list-kinds:more:reviews"]');
        await vi.waitFor(() => expect(findReviewMenuItem()).not.toBeNull());

        const choices = [
            { id: 'all', word: t('common.all') },
            ...KINDS.map(id => ({ id, word: readWorkKindLabel(id, labels) })),
        ];
        for (const { id, word } of choices) {
            const tab = host.querySelector(`[data-testid="session-list-kinds:${id}"]`);
            const menuItem = document.querySelector<HTMLElement>(`[data-testid="session-list-kinds:more:${id}"]`);
            if (tab) {
                const [box] = layout.textRects(word);
                expect(box, word).toBeDefined();
                expect(box!.clipped ?? false, `${word} is cut`).toBe(false);
                expect(box!.text, word).toBe(word);
                expect(menuItem, word).toBeNull();
            } else {
                expect(menuItem?.textContent ?? '', word).toContain(word);
            }
        }
        const all = layout.rect('session-list-kinds:all');
        expect(all.width).toBeGreaterThan(0);
        expect(all.left).toBeLessThan(layout.rect('session-list-kinds:sessions').left);

        await act(async () => {
            findReviewMenuItem()!.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
            await new Promise<number>(resolve => requestAnimationFrame(resolve));
        });
        const selected = await measureWebLayout(host, options);
        const [box] = selected.textRects(readWorkKindLabel('reviews', labels));
        expect(box?.text).toBe(readWorkKindLabel('reviews', labels));
        expect(box?.clipped ?? false).toBe(false);
        expect(host.querySelector('[data-testid="session-list-kinds:reviews"]')?.getAttribute('aria-selected')).toBe('true');
    } finally {
        await act(async () => root.unmount());
        host.remove();
        width.mockRestore();
        height.mockRestore();
        window.dispatchEvent(new Event('resize'));
    }
});

// FO-VISUAL-E E2: in the default 1440 column "Reviews" ran under the edge as "R", so a person could not see the fifth Kind.
it('stands all five kinds in the default desktop column at once', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    // The default column less its rows' 8 px inset on each side (the nav rows span 8 to 312 in the 1440 frame).
    const width = HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX - 16;
    try {
        await act(async () => root.render(<View style={{ width }}><KindsBand /></View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 200 }, settle: replay => act(replay) });
        const all = layout.rect('session-list-kinds:all');
        expect(layout.rect('session-list-kinds:reviews').right - all.left).toBeLessThanOrEqual(width);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
