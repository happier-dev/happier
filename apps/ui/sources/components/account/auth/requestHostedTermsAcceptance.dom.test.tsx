/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
        const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
        return vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
    },
    text: () => vi.importActual('@/text'),
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});

const { ModalProvider } = await import('@/modal/ModalProvider');
const { requestHostedTermsAcceptance } = await import('./requestHostedTermsAcceptance');

it.each(['Escape', 'backdrop'] as const)('declines hosted Terms when dismissed with %s', async dismissal => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const decided = vi.fn<(accepted: boolean) => void>();
    try {
        await act(async () => root.render(<ModalProvider><span /></ModalProvider>));
        await act(async () => { void requestHostedTermsAcceptance().then(decided); });
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(dialog).not.toBeNull();
        await act(async () => {
            if (dismissal === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            else dialog.click();
        });
        await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
        expect(decided).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
