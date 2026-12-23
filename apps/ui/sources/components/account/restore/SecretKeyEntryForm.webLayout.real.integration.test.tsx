// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { t } from '@/text';
import { SecretKeyEntryForm } from './SecretKeyEntryForm';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The native animation and gradient boundaries keep real RNW layout boxes during browser measurement.
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-linear-gradient', async () => {
    const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { LinearGradient: native.View };
});

installWebLayoutBridge();

// PQ VISUAL-CHECK-1214 row 58: the refused key's error stood left of the key (about 48 px at 1440, 7 px at 390),
// centred under the column instead of on the key's own edges.
it.each([
    // At 1440 the step column is wider than the key at its largest cells; at 390 the cells round down inside the column.
    { name: 'desktop', column: 640, viewport: { width: 1440, height: 900 } },
    { name: 'phone', column: 358, viewport: { width: 390, height: 844 } },
])('keeps the refused key\'s error within the key\'s own edges ($name)', async ({ column, viewport }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: column }}>
                <SecretKeyEntryForm submitTitle="Continue" onSubmit={async () => ({ kind: 'completed' as const })} />
            </View>,
        ));
        const input = host.querySelector<HTMLInputElement>('[data-testid="restore-manual-secret-input"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'malformed not-a-key');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.focus();
        });
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        });
        await vi.waitFor(() => expect(host.querySelector('[data-testid="restore-manual-secret-error"]')).not.toBeNull());
        // The drawn key is the grid the input lies over (the cells carry no id of their own).
        input.previousElementSibling!.setAttribute('data-testid', 'test-recovery-key-grid');
        // The box the error's line wraps in bounds how wide any message can run, whatever its copy's length.
        host.querySelector('[data-testid="restore-manual-secret-error"]')!.parentElement!.setAttribute('data-testid', 'test-error-line');
        const layout = await measureWebLayout(host, { viewport, texts: [t('connect.invalidSecretKey')], settle: replay => act(replay) });
        const key = layout.rect('test-recovery-key-grid');
        const error = layout.rect('restore-manual-secret-error');
        const line = layout.rect('test-error-line');
        expect(key.width).toBeGreaterThan(0);
        expect(line.left, 'the error line starts on the key\'s edge').toBeGreaterThanOrEqual(key.left - 1);
        expect(line.right, 'and ends on it').toBeLessThanOrEqual(key.right + 1);
        // A field's line reads from the field's own left edge; centred under the column, a short refusal floats mid-key.
        expect(Math.abs(error.left - key.left), 'the error starts on the key\'s left edge').toBeLessThanOrEqual(1);
        expect(error.right).toBeLessThanOrEqual(key.right + 1);
        expect(error.top).toBeGreaterThan(key.bottom);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
