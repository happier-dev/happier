/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

installPopoverCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

const { AgentInputSubmitButton } = await import('./AgentInputSubmitButton');
await import('@/components/ui/overlays/AnchoredTooltip');

const REASON = 'Continue in a new session to send';

it('says why a disabled Send cannot be used when it has the focus, and still refuses the press', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
    window.dispatchEvent(new Event('resize'));
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    const onSend = vi.fn();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => { root.render(<AgentInputSubmitButton testID="send" sessionId="s1" dictationStatus="idle" disabled hasSendableContent
            submitAccessibilityLabel={REASON} submitDisabledReason={REASON} onSend={onSend} />); });
        const send = container.querySelector<HTMLElement>('[data-testid="send"]')!;
        expect(send.getAttribute('aria-disabled')).toBe('true');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { send.focus(); });
        expect(document.activeElement).toBe(send);
        await vi.waitFor(() => expect(document.body.textContent).toContain(REASON), { timeout: 5_000 });
        await act(async () => { send.click(); });
        expect(onSend).not.toHaveBeenCalled();
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    }
});
