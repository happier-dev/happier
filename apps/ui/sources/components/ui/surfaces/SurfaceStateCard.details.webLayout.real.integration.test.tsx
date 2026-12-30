// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

it('opens a list of technical facts under its toggle, at the full width of the failure', async () => {
    const { SurfaceStateCard } = await import('./SurfaceStateCard');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 350 }}>
                <SurfaceStateCard testID="failure" kind="error" size="line" title="The registry found nothing."
                    diagnosticCode="native_failed"
                    diagnosticDetail={'Phase: deployment.native.image.registry\nCode: deployment_image_not_found'} />
            </View>,
        ));
        await act(async () => host.querySelector<HTMLElement>('[data-testid="failure-details-toggle"]')!.click());
        const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 } });
        const toggle = layout.rect('failure-details-toggle');
        const code = layout.rect('failure-details-code');
        expect(code.top).toBeGreaterThanOrEqual(toggle.bottom);
        expect(code.left).toBeLessThan(toggle.right);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
