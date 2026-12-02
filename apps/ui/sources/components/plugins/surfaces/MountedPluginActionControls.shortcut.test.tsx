import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiActionControlEventV1, PluginUiHostApiRequestEnvelopeV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { createPluginSurfaceActionControls } from './pluginSurfaceActionControls';
import { MountedPluginActionControls } from './MountedPluginActionControls';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web', select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default } }));

// Only the window's key delivery is replaced; the provider, registry and control registry stay real.
function installKeyboardWindow() {
    const listeners = new Set<(event: KeyboardEvent) => void>();
    Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
            addEventListener: (type: string, listener: (event: KeyboardEvent) => void) => { if (type === 'keydown') listeners.add(listener); },
            removeEventListener: (type: string, listener: (event: KeyboardEvent) => void) => { if (type === 'keydown') listeners.delete(listener); },
            dispatchEvent: (event: KeyboardEvent) => { for (const listener of listeners) listener(event); return true; },
        },
    });
}
const modEnter = () => ({ key: 'Enter', code: 'Enter', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, repeat: false,
    preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn(), target: null }) as unknown as KeyboardEvent;

function fixture() {
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
    const controls = createPluginSurfaceActionControls({ pluginId: DATABASE_PLUGIN_ID_V1, surfaceId: 'console',
        hostAction: { execute: executor.execute }, signal: new AbortController().signal,
        isCurrent: () => true, captureCurrentBinding: () => () => true });
    const request = (payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 => ({
        version: 1, requestId: 'presentation', method: 'actionControl', payload,
        surface: { pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'console', surfaceId: 'console',
            placement: 'appSurface', platform: 'web', channel: 'development', resourceScope: [], diagnostics: [] },
    });
    const events: PluginUiActionControlEventV1[] = [];
    const bind = (subscriptionId: string, localId: string) => controls.handleRequest(request({
        kind: 'bind', subscriptionId, action: localId, presentation: { title: localId },
    }), { actionControlSubscription: { retain() {}, publish(event) { events.push(event); } } });
    return { controls, events, bind };
}

describe('Database Console Run shortcut', () => {
    beforeEach(() => { vi.stubGlobal('navigator', { platform: 'Win32' }); installKeyboardWindow(); });
    afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

    it('Mod+Enter presses the mounted Run control, never Explain', async () => {
        const f = fixture();
        await f.bind('run', 'statement/run');
        await f.bind('explain', 'statement/explain');
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}><MountedPluginActionControls controls={f.controls} /></KeyboardShortcutProvider>);
        try {
            await act(async () => { window.dispatchEvent(modEnter()); });
            await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'prepare')).toHaveLength(1));
        } finally { await screen.unmount(); f.controls.dispose(); }
    });
});
