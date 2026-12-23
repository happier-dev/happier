// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { MachinePickerStatusLine } = await import('./MachineSelectionRowAccessory');
const { ItemSubtitleTextStyleProvider } = await import('@/components/ui/lists/ItemSubtitleText');
const { Text } = await import('@/components/ui/text/Text');
const { Typography } = await import('@/constants/Typography');
const { createMachineFixture } = await import('@/dev/testkit');
const { storage } = await import('@/sync/domains/state/storageStore');

it('draws the complete picker facts with the same spacing as a canonical fact line', async () => {
    const parts = ['Online', 'Linux'];
    const reference = joinHappierFacts(...parts);
    const subtitleStyle = Typography.variant('meta');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <ItemSubtitleTextStyleProvider value={subtitleStyle}>
                <div data-testid="picker-status" style={{ width: 358 }}>
                    <MachinePickerStatusLine serverId="spacing-home" machineId="spacing-machine" parts={parts} />
                </div>
                <Text testID="reference" style={subtitleStyle} numberOfLines={1}>{reference}</Text>
            </ItemSubtitleTextStyleProvider>,
        ));
        // Label the real RNW fact boxes, rather than adding a production-only measurement seam.
        const status = host.querySelector('[data-testid="picker-status"]')?.firstElementChild?.firstElementChild;
        expect(status).not.toBeNull();
        const facts = Array.from(status!.children);
        expect(facts).toHaveLength(parts.length);
        facts.forEach((fact, index) => fact.setAttribute('data-testid', `fact-${index}`));
        const layout = await measureWebLayout(host, {
            viewport: { width: 390, height: 844 }, texts: [reference],
        });
        const first = layout.rect('fact-0');
        const last = layout.rect('fact-1');
        const referenceFragments = layout.textRects(reference)[0]?.textFragments;
        expect(referenceFragments).toHaveLength(1);
        expect(last.top).toBe(first.top);
        expect(first.clipped).toBe(false);
        expect(last.clipped).toBe(false);
        // A leading ordinary space disappears in a separate text box. The original implementation
        // therefore measured one space narrower than the canonical inline line despite identical strings.
        expect(last.right - first.left).toBeCloseTo(referenceFragments![0]!.width, 1);
        expect(last.right).toBeLessThanOrEqual(layout.rect('picker-status').right);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// W-3: at 390 the live row read "Online", a hole, "· Short on memory", then "· runs directly" on a second line. The web
// sheet's row style carries no line height a component can read, so the line may not depend on one to stay one line.
it.each([
    { width: 358, shown: ['Online', 'runs directly'] },
    { width: 190, shown: ['Online'] },
    // New Session at 1440 read "O. · System disk nearly full": a state word that doesn't fit is left to the row's dot.
    { width: 110, shown: [] },
])('keeps one line with the attention reason whole and no hole before it ($width px)', async ({ width, shown }) => {
    const before = storage.getState();
    const machine = createMachineFixture({ id: 'short-machine', activeAt: Date.now(), daemonState: { resources: {
        v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
        attention: { level: 'needs_you', reasons: [{ key: 'memory', level: 'needs_you', since: 1, metric: 'memory',
            kind: 'memory_pressure', pressure: 'critical', swapping: false }] },
    } } });
    storage.setState({ machineListByServerId: { 'short-home': [machine] }, machineListStatusByServerId: { 'short-home': 'idle' } });
    const { fontSize, fontFamily } = Typography.variant('meta') as { fontSize: number; fontFamily?: string };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const facts = ['Online', 'runs directly', 'Last seen today by this computer'];
    try {
        await act(async () => root.render(
            <ItemSubtitleTextStyleProvider value={{ fontSize, fontFamily }}>
                <div data-testid="picker-status" style={{ width }}>
                    <MachinePickerStatusLine serverId="short-home" machineId="short-machine" parts={facts} />
                </div>
                <Text testID="one-line" style={{ fontSize, fontFamily }} numberOfLines={1}>Online</Text>
            </ItemSubtitleTextStyleProvider>,
        ));
        const texts = Array.from(host.querySelectorAll('[data-testid="picker-status"] [dir]'));
        const mark = (id: string, words: string) => {
            const node = texts.find((entry) => (entry.textContent ?? '').replace(/^[\u00A0 ]*· |[\u00A0 ]*·[\u00A0 ]*$/gu, '') === words);
            expect(node, words).toBeDefined();
            node!.setAttribute('data-testid', id);
        };
        facts.forEach((fact, index) => mark(`fact-${index}`, fact));
        const reason = texts.find((entry) => !facts.some((fact) => (entry.textContent ?? '').includes(fact)));
        expect(reason).toBeDefined();
        reason!.setAttribute('data-testid', 'reason');
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 } });
        const frame = layout.rect('picker-status');
        const visible = (id: string) => layout.rect(id).top < frame.bottom - 1;
        expect(frame.height).toBeCloseTo(layout.rect('one-line').height, 0);
        expect(layout.rect('reason').clipped).toBe(false);
        expect(layout.rect('reason').right).toBeLessThanOrEqual(frame.right + 0.5);
        expect(facts.filter((_, index) => visible(`fact-${index}`))).toEqual(shown);
        // What is drawn runs on without a hole: each piece starts where the one before it ends.
        const drawn = ['reason', ...facts.map((_, index) => `fact-${index}`)].filter(visible)
            .map((id) => layout.rect(id)).sort((left, right) => left.left - right.left);
        drawn.slice(1).forEach((piece, index) => expect(piece.left - drawn[index]!.right).toBeLessThan(1));
    } finally {
        await act(async () => root.unmount());
        host.remove();
        storage.setState(before);
    }
});
