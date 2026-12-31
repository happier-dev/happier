// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { MMKV } from 'react-native-mmkv';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { HAPPIER_SEGMENTED_METRICS } from '@happier-dev/plugin-ui/presentation';
import { SegmentedTabBar } from './SegmentedTabBar';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// The sliding thumb is a real react-native-web view, so Chromium measures the box it draws.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await import('react-native');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

it('exposes and updates glyph-only tab tooltip names on the real web press target', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const renderTabs = async (label: string, glyphOnly: boolean) => {
        await act(async () => root.render(<SegmentedTabBar
            presentation="plain"
            labels={glyphOnly ? 'none' : undefined}
            tabs={[
                { id: 'my-work', label, icon: <View /> },
                { id: 'review', label: 'Review', icon: <View /> },
            ]}
            activeTabId="my-work"
            onSelectTab={() => {}}
            testIDPrefix="space-tabs"
        />));
    };
    try {
        await renderTabs('My work', true);
        const tab = host.querySelector<HTMLElement>('[data-testid="space-tabs:my-work"]')!;
        expect(tab.textContent).toBe('');
        expect(tab.getAttribute('aria-label')).toBe('My work');
        expect(tab.title).toBe('My work');
        expect(host.querySelector<HTMLElement>('[data-testid="space-tabs:review"]')?.title).toBe('Review');
        await renderTabs('Team work', true);
        expect(tab.getAttribute('aria-label')).toBe('Team work');
        expect(tab.title).toBe('Team work');
        await renderTabs('Team work', false);
        expect(tab.textContent).toBe('Team work');
        expect(tab.hasAttribute('title')).toBe(false);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps speech execution locations readable in equal-width stage tabs', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const device = 'Your device’s speech service';
    const machine = 'Living room voice workstation';
    const tabs = [
        { id: 'hear', label: 'Hear', summary: { value: 'This device’s speech', qualifier: device } },
        { id: 'think', label: 'Think', summary: { value: 'The session' } },
        { id: 'speak', label: 'Speak', summary: { value: 'Kokoro', qualifier: machine } },
    ];
    try {
        for (const [width, stageWidth] of [[390, 310], [1440, 620]]) {
            await act(async () => root.render(
                <View style={{ width: stageWidth }}>
                    <SegmentedTabBar tabs={tabs} activeTabId="hear" onSelectTab={() => {}} testIDPrefix="stages" />
                </View>,
            ));
            const layout = await measureWebLayout(host, { viewport: { width, height: 300 }, texts: [device, machine] });
            for (const [stage, location] of [['hear', device], ['speak', machine]]) {
                const locations = layout.textRects(location);
                expect(locations).toHaveLength(1);
                expect(locations[0]!.clipped).toBe(false);
                expect(locations[0]!.bottom).toBeLessThanOrEqual(layout.rect(`stages:${stage}`).bottom);
            }
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([false, true])('keeps a bar (compact: %s) as tall when one of its options gets a badge', async (compact) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const heightWith = async (badge?: string) => {
        await act(async () => root.render(
            <View style={{ width: 420 }}>
                <SegmentedTabBar role="radiogroup" compact={compact} tabs={[{ id: 'small', label: '100 GB', badge }, { id: 'large', label: '500 GB' }]}
                    activeTabId="large" onSelectTab={() => {}} testIDPrefix="sizes" />
            </View>,
        ));
        return (await measureWebLayout(host, { viewport: { width: 480, height: 200 } })).rect('sizes:small').height;
    };
    try {
        const plain = await heightWith();
        expect(plain).toBeGreaterThan(0);
        expect(await heightWith('Planned')).toBe(plain);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('stacks summarized stages into rows on a phone, where the arrows that point at them move the choice', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const chosen: string[] = [];
    const tabs = [
        { id: 'hear', label: 'Hören', summary: { value: 'Happier-Sprachmodell', qualifier: 'Auf deinem Voice-Rechner' } },
        { id: 'think', label: 'Denken', summary: { value: 'google/gemini-3.5-flash-lite', qualifier: 'OpenCode' } },
        { id: 'speak', label: 'Sprechen', summary: { value: 'Stimme dieses Geräts' } },
    ];
    const press = (stage: string, key: string) => act(async () => {
        host.querySelector(`[data-testid="stages:${stage}"]`)!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
    try {
        const at = async (width: number) => {
            await act(async () => root.render(
                <View style={{ width }}>
                    <SegmentedTabBar tabs={tabs} activeTabId="hear" onSelectTab={(id) => { chosen.push(id); }} testIDPrefix="stages" />
                </View>,
            ));
            return measureWebLayout(host, { viewport: { width, height: 400 }, settle: replay => act(replay), texts: ['Sprechen', 'Happier-Sprachmodell'] });
        };
        const phone = await at(310);
        expect(phone.rect('stages:think').top).toBeGreaterThanOrEqual(phone.rect('stages:hear').bottom);
        for (const text of ['Sprechen', 'Happier-Sprachmodell']) {
            expect(phone.textRects(text)).toHaveLength(1);
            expect(phone.textRects(text)[0]!.clipped).toBe(false);
        }
        await press('hear', 'ArrowDown');
        expect(chosen).toEqual(['think']);
        const wide = await at(620);
        expect(wide.rect('stages:think').top).toBe(wide.rect('stages:hear').top);
        await press('hear', 'ArrowRight');
        expect(chosen).toEqual(['think', 'think']);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('owns selected gradient paint on the addressed tab so authored background replaces it', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const authored = document.createElement('style');
    try {
        await act(async () => root.render(<SegmentedTabBar
            tabs={[{ id: 'chat', label: 'Chat' }, { id: 'files', label: 'Files' }]}
            activeTabId="chat" onSelectTab={() => {}} testIDPrefix="paint-tabs" />));
        const painted = host.querySelector<HTMLElement>('[data-testid="paint-tabs:chat"] [data-surface="tab-bar"][data-part="tab"]')!;
        expect(painted).not.toBeNull();
        painted.dataset.testid = 'selected-tab-paint';
        const ordinary = await measureWebLayout(host, { viewport: { width: 390, height: 200 } });
        expect(ordinary.rect('selected-tab-paint').backgroundImage).toContain('linear-gradient');
        expect(painted.dataset.state).toBe('selected');
        authored.textContent = '[data-surface="tab-bar"][data-part="tab"][data-state="selected"] { background: rgb(12, 34, 56) !important; }';
        document.head.append(authored);
        const themed = await measureWebLayout(host, { viewport: { width: 390, height: 200 } });
        expect(themed.rect('selected-tab-paint').backgroundColor).toBe('rgb(12, 34, 56)');
        expect(themed.rect('selected-tab-paint').backgroundImage).toBe('none');
        expect(Array.from(painted.querySelectorAll<HTMLElement>('*')).some(node => node.style.backgroundImage.includes('gradient'))).toBe(false);
    } finally {
        authored.remove();
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each(['segmented', 'plain', 'pills'] as const)('retains tab focus and local wrapper state when fit measurement turns on and off (%s)', async presentation => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const tabs = [{ id: 'overview', label: 'Overview' }, { id: 'code', label: 'Code' }];
    function StatefulTab(props: Readonly<{ children: React.ReactNode }>) {
        const [draft, setDraft] = React.useState('');
        return <div>{props.children}<input data-testid="tab-draft" value={draft}
            onInput={event => setDraft(event.currentTarget.value)} /></div>;
    }
    const wrapTab = (id: string, tab: React.ReactElement) => id === 'overview'
        ? <StatefulTab key={id}>{tab}</StatefulTab> : tab;
    async function render(fit: boolean) {
        await act(async () => root.render(
            <View style={{ width: 600 }}>
                <SegmentedTabBar tabs={tabs} activeTabId="overview" onSelectTab={() => {}} presentation={presentation}
                    wrapTab={wrapTab} overflow={fit ? { label: 'More', testID: 'pages.more' } : undefined} testIDPrefix="pages" />
            </View>,
        ));
        await measureWebLayout(host, { viewport: { width: 800, height: 200 }, settle: replay => act(replay) });
    }
    try {
        await render(false);
        const tab = host.querySelector<HTMLElement>('[data-testid="pages:overview"]')!;
        const draft = host.querySelector<HTMLInputElement>('[data-testid="tab-draft"]')!;
        await act(async () => {
            draft.value = 'Unsubmitted note';
            draft.dispatchEvent(new Event('input', { bubbles: true }));
            tab.focus();
        });
        expect(document.activeElement).toBe(tab);
        for (const fit of [true, false, true]) {
            await render(fit);
            expect(host.querySelector('[data-testid="pages:overview"]')).toBe(tab);
            expect(document.activeElement).toBe(tab);
            expect(host.querySelector('[data-testid="tab-draft"]')).toBe(draft);
            expect(draft.value).toBe('Unsubmitted note');
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([false, true])('keeps a column mode control at its natural height beside growing content (compact=%s)', async compact => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const tabs = [{ id: 'titles', label: 'Titles' }, { id: 'conversations', label: 'Conversations' }];
    try {
        async function measure(height?: number) {
            await act(async () => root.render(
                <View style={{ height }}>
                    <SegmentedTabBar tabs={tabs} activeTabId="titles" onSelectTab={() => {}}
                        role="radiogroup" compact={compact} testIDPrefix="mode" />
                    <View testID="results" style={{ flex: 1 }} />
                </View>,
            ));
            return measureWebLayout(host, { viewport: { width: 390, height: 844 } });
        }
        const natural = await measure();
        const tall = await measure(844);
        const shorter = await measure(400);
        for (const layout of [tall, shorter]) {
            // Height belongs to the control's content, not its parent's spare vertical space.
            expect(layout.rect('mode:titles').height).toBe(natural.rect('mode:titles').height);
            expect(layout.rect('results').top).toBe(natural.rect('results').top);
            // Equal-width segments still fill the available horizontal row.
            expect(layout.rect('mode:titles').width).toBe(natural.rect('mode:titles').width);
            expect(layout.rect('mode:conversations').right).toBe(natural.rect('mode:conversations').right);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('lets a pointer reach every visible page tab and More when the row overflows', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const pages = ['Overview', 'Code', 'Changes', 'Scripts', 'Services', 'Context'].map(label => ({ id: label.toLowerCase(), label }));
    try {
        await act(async () => root.render(
            <View style={{ width: 260 }}>
                <SegmentedTabBar tabs={pages} activeTabId="overview" onSelectTab={() => {}} presentation="plain"
                    overflow={{ label: 'More', testID: 'pages.more' }} testIDPrefix="pages" />
            </View>,
        ));
        const layout = await measureWebLayout(host, { viewport: { width: 400, height: 200 }, settle: replay => act(replay) });
        // The row really overflowed: some pages went behind More.
        expect(layout.rects.has('pages.more')).toBe(true);
        // The off-screen measuring copy of the tabs must never sit on top of the live controls.
        expect(layout.rect('pages.more').receivesPointer).toBe(true);
        expect(layout.rect('pages:overview').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps the selected page a visible tab, before More and inside the row, however narrow the row gets', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const pages = ['Overview', 'Code', 'Changes', 'Scripts', 'Services', 'Context'].map(label => ({ id: label.toLowerCase(), label }));
    try {
        for (const width of [360, 260, 160]) {
            await act(async () => root.render(
                <View testID="project-row" style={{ width }}>
                    <SegmentedTabBar tabs={pages} activeTabId="context" onSelectTab={() => {}} presentation="plain"
                        overflow={{ label: 'More', testID: 'pages.more' }} testIDPrefix="pages" />
                </View>,
            ));
            const layout = await measureWebLayout(host, { viewport: { width: 400, height: 200 }, settle: replay => act(replay) });
            const selected = layout.rect('pages:context');
            const more = layout.rect('pages.more');
            expect(selected.receivesPointer).toBe(true);
            expect(selected.right).toBeLessThanOrEqual(more.left + 0.5);
            expect(more.right).toBeLessThanOrEqual(layout.rect('project-row').right + 0.5);
            expect(host.querySelector('[data-testid="pages:context"]')?.getAttribute('aria-selected')).toBe('true');
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps every page name whole in a phone row by scrolling the track, the selected page in view', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const pages = ['Overview', 'By plan', 'Cohorts', 'Accounts', 'Costs', 'Assumptions'].map((label) => ({ id: label, label }));
    const render = (width: number, selected: string) => act(async () => root.render(
        <View testID="row" style={{ width }}>
            <SegmentedTabBar tabs={pages} activeTabId={selected} onSelectTab={() => {}} segmentSizing="content"
                overflow="scroll" testIDPrefix="pages" />
        </View>,
    ));
    const measure = () => measureWebLayout(host, { viewport: { width: 1200, height: 200 }, settle: (replay) => act(replay) });
    try {
        await render(1000, 'Overview');
        const wide = await measure();
        await render(358, 'Overview');
        const phone = await measure();
        // The row really is too narrow for the six names.
        expect(wide.rect('pages:Assumptions').right - wide.rect('pages:Overview').left).toBeGreaterThan(358);
        for (const { id } of pages) expect(phone.rect(`pages:${id}`).width).toBeCloseTo(wide.rect(`pages:${id}`).width, 0);
        expect(phone.rect('pages:Overview').receivesPointer).toBe(true);
        // A page the route opens past the edge is brought into view.
        const scrolledTo = () => {
            for (let node = host.querySelector('[role="tablist"]'); node; node = node.parentElement) if (node.scrollLeft > 0) return node.scrollLeft;
            return 0;
        };
        expect(scrolledTo()).toBe(0);
        await render(358, 'Assumptions');
        await measure();
        const start = phone.rect('pages:Overview').left;
        expect(scrolledTo()).toBeGreaterThanOrEqual(phone.rect('pages:Assumptions').right - start - 358);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('reserves measured room for explicit More and keeps its pages reachable at wide and narrow widths', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSelectTab = vi.fn();
    const requests = vi.spyOn(globalThis, 'fetch');
    const persistedWrites = vi.spyOn(MMKV.prototype, 'set');
    const pages = [{ id: 'overview', label: 'Overview' }, { id: 'code', label: 'Code' }];
    try {
        let constrainedWidth = 600;
        for (const narrow of [false, true]) {
            const width = narrow ? constrainedWidth : 600;
            await act(async () => root.render(
                <View testID="project-row" style={{ width }}>
                    <SegmentedTabBar tabs={pages} activeTabId="overview" onSelectTab={onSelectTab} presentation="plain"
                        overflow={{ label: 'More', testID: 'pages.more', items: [{ id: 'actions', label: 'Actions', count: 'Running 2 · Failed 1' }] }} testIDPrefix="pages" />
                </View>,
            ));
            const layout = await measureWebLayout(host, { viewport: { width: 800, height: 200 }, settle: replay => act(replay) });
            const more = layout.rect('pages.more');
            expect(more.receivesPointer).toBe(true);
            expect(more.right).toBeLessThanOrEqual(layout.rect('project-row').right + 0.5);
            expect(host.querySelector('[data-testid="pages.more"]')?.getAttribute('aria-label')).toBe('More');
            expect(layout.rects.has('pages:code')).toBe(!narrow);
            // Just less than the measured complete row: both pinned names fit without More,
            // but the explicit menu must reserve its own width and move the trailing tab.
            if (!narrow) constrainedWidth = more.right - layout.rect('pages:overview').left - 1;
            for (const page of pages) {
                if (layout.rects.has(`pages:${page.id}`)) expect(layout.rect(`pages:${page.id}`).right).toBeLessThanOrEqual(more.left);
            }
        }
        expect(onSelectTab).not.toHaveBeenCalled();
        expect(requests).not.toHaveBeenCalled();
        expect(persistedWrites).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        host.remove();
        requests.mockRestore();
        persistedWrites.mockRestore();
    }
});

it('keeps an equal segment\'s cut-short name inside its own padding, as the shared segmented choice does', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 240 }}>
                <SegmentedTabBar tabs={[{ id: 'all', label: 'All' }, { id: 'needs', label: 'Needs you', count: '2', countTone: 'warning' },
                    { id: 'mentions', label: 'Mentions' }]} activeTabId="all" onSelectTab={() => {}} testIDPrefix="inbox" />
            </View>,
        ));
        const segment = host.querySelector<HTMLElement>('[data-testid="inbox:needs"] [data-surface="tab-bar"][data-part="tab"]')!;
        const label = host.querySelector<HTMLElement>('[data-testid="inbox:needs"] [data-surface="tab-bar"][data-part="label"]')!;
        segment.dataset.testid = 'needs-segment';
        label.dataset.testid = 'needs-label';
        const layout = await measureWebLayout(host, { viewport: { width: 400, height: 200 }, settle: replay => act(replay) });
        const inset = HAPPIER_SEGMENTED_METRICS.segmentPaddingTightPx;
        expect(layout.rect('needs-label').left - layout.rect('needs-segment').left).toBeGreaterThanOrEqual(inset);
        expect(layout.rect('needs-segment').right - layout.rect('needs-label').right).toBeGreaterThanOrEqual(inset);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('fits an equal row by its widest tab, so a count drops before the selected name is cut (Inbox on a phone)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 342 }}>
                <SegmentedTabBar tabs={[{ id: 'needs', label: 'Needs you', count: '15290' }, { id: 'updates', label: 'Updates', count: '2483' },
                    { id: 'mentions', label: 'Mentions' }]} activeTabId="needs" onSelectTab={() => {}} overflow={{ label: 'More' }} testIDPrefix="inbox" />
            </View>,
        ));
        const layout = await measureWebLayout(host, { viewport: { width: 400, height: 200 }, settle: replay => act(replay) });
        const label = host.querySelector<HTMLElement>('[data-testid="inbox:needs"] [data-surface="tab-bar"][data-part="label"]')!;
        label.dataset.testid = 'needs-label';
        const measured = await measureWebLayout(host, { viewport: { width: 400, height: 200 }, settle: replay => act(replay) });
        expect(layout.rects.has('inbox:needs')).toBe(true);
        expect(measured.rect('needs-label').clipped).toBe(false);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// A short answer under a centred question (lab agents-at-work story 8, Aim for).
it.each([['a desktop', 1440, 520, 34], ['a phone', 390, 350, 40]] as const)('keeps five filled answers on one row at a control height on %s', async (_, viewportWidth, width, height) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const size = (value: number) => {
        Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value });
        Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
        window.dispatchEvent(new Event('resize'));
    };
    try {
        await act(async () => size(viewportWidth));
        const ids = ['just', 'twice', 'ten', 'hundred', 'own'];
        const labels = ['Just that', 'Twice', '10 times', '100 times', 'My own'];
        await act(async () => root.render(
            <View style={{ width, alignItems: 'center' }}>
                <SegmentedTabBar role="radiogroup" presentation="pills" pillLook="filled" trackAlign="center" testIDPrefix="aim"
                    tabs={ids.map((id, index) => ({ id, label: labels[index]! }))} activeTabId="ten" onSelectTab={() => {}} />
            </View>,
        ));
        ids.forEach((id) => { host.querySelector<HTMLElement>(`[data-testid="aim:${id}"] [data-part="tab"]`)!.dataset.testid = `surface-${id}`; });
        const layout = await measureWebLayout(host, { viewport: { width: viewportWidth, height: 844 }, settle: replay => act(replay) });
        const surfaces = ids.map((id) => layout.rect(`surface-${id}`));
        expect(new Set(surfaces.map((rect) => rect.top)).size).toBe(1);
        expect(surfaces.map((rect) => rect.height)).toEqual(ids.map(() => height));
        if (viewportWidth < 600) expect(layout.rect('surface-own').right - layout.rect('surface-just').left).toBeGreaterThan(width - 8);
    } finally {
        await act(async () => root.unmount());
        Reflect.deleteProperty(document.documentElement, 'clientWidth');
        Reflect.deleteProperty(document.documentElement, 'clientHeight');
        host.remove();
    }
});
