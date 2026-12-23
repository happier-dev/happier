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
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
afterEach(() => { clearSessionListViewFilterRetentionForTests(); });

const KINDS = ['sessions', 'runs', 'discussions', 'reviews'] as const;

function KindsBand() {
    const defaults = createSessionListViewFilterDefaults({ homeServerIds: ['home-a'] });
    const retained = useSessionListViewFilters({ contextKey: 'kinds-band-width', defaults, accountScopeResolutions: new Map() });
    const controller: SessionListViewFilterController = {
        filters: retained.filters, displayFilters: retained.filters, defaultFilters: defaults, contextDefaultFilters: defaults, updateFilters: retained.updateFilters, setSearchQuery: vi.fn(),
        removeAuthoritativelyDeletedSelections: vi.fn(), resetFilters: vi.fn(), includeInactive: true,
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

// U10 D1: at 1440 the kinds band cut every word ("A.. / Sessio… / Discussio…") inside the column's content width.
it('keeps every kind word whole in the desktop column, scrolling sideways rather than cutting a word', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const labels = buildSessionListFilterEditorLabels();
    const words = [t('common.all'), ...KINDS.map(kind => readWorkKindLabel(kind, labels))];
    try {
        // The column's content width at 1440 (the lab's kinds row spans 287 px).
        await act(async () => root.render(<View style={{ width: 287 }}><KindsBand /></View>));
        const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 200 }, texts: words, settle: replay => act(replay) });
        for (const word of words) {
            const [box] = layout.textRects(word);
            expect(box, word).toBeDefined();
            expect(box!.clipped ?? false, `${word} is cut`).toBe(false);
            expect(box!.text, word).toBe(word);
        }
        // The selected word stands in the band, on the column's plane (no segmented track around the words).
        const all = layout.rect('session-list-kinds:all');
        expect(all.width).toBeGreaterThan(0);
        expect(layout.rect('session-list-kinds:all').left).toBeLessThan(layout.rect('session-list-kinds:sessions').left);
    } finally {
        await act(async () => root.unmount());
        host.remove();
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
