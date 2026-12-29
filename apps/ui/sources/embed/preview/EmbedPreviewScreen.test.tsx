/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';
import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';
import { buildEmbedPreviewConfigureEnvelope } from './embedPreviewConfiguration';

installWebLayoutBridge();
installAgentInputCommonModuleMocks({ reactNative: async () => import('@/platform/shims/reactNativeWebShim') });
vi.mock('@/components/ui/forms/MultiTextInput', async () => import('@/components/ui/forms/MultiTextInput.web'));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const { installSessionPaneRuntimeTestHarness } = await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness();
const { EmbedPreviewScreen } = await import('./EmbedPreviewScreen');

it('shows model controls and no text field when the preview grants model choice without Send', async () => {
    const identity = { instanceId: 'preview-1', mountNonce: 'nonce-1' };
    const previousUrl = window.location.href;
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    window.history.replaceState(null, '', '?i=preview-1&n=nonce-1&newChat=1&send=0');
    try {
        await act(async () => {
            root.render(<runtime.Wrapper><EmbedPreviewScreen /></runtime.Wrapper>);
        });
        const data = buildEmbedPreviewConfigureEnvelope({
            identity, sequence: 1, configuration: { style: null, ui: { modelPicker: true } },
        });
        await act(async () => {
            window.dispatchEvent(new MessageEvent('message', { source: window, origin: window.location.origin, data }));
        });
        expect(container.querySelector('[data-testid="embed-preview"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="new-session-composer-input"]')).toBeNull();
        expect(container.querySelector('[data-testid="agent-input-agent-chip"]')).not.toBeNull();
    } finally {
        await act(async () => root.unmount());
        container.remove();
        window.history.replaceState(null, '', previousUrl);
    }
});
