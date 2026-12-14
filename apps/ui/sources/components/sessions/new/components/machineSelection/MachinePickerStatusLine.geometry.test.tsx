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
