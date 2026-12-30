import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { AgentInputKeyboardAccessory } from './AgentInputKeyboardAccessory';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

describe('composer software keyboard controls', () => {
    it.each([{ touchPoints: 5, visible: true }, { touchPoints: 0, visible: false }])(
        'responds to a wide viewport keyboard with $touchPoints touch points',
        async ({ touchPoints, visible }) => {
            const viewport = Object.assign(new EventTarget(), { width: 1024, height: 768, offsetTop: 0 });
            const document = Object.assign(new EventTarget(), { activeElement: null as { tagName: string } | null });
            vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: touchPoints });
            vi.stubGlobal('document', document);
            vi.stubGlobal('window', Object.assign(new EventTarget(), { innerHeight: 768, visualViewport: viewport }));
            const screen = await renderScreen(<AgentInputKeyboardAccessory />);
            const hasControls = (expected: boolean) => {
                for (const id of ['agent-input-dismiss-keyboard', 'agent-input-keep-keyboard']) {
                    expect(screen.findByTestId(id) !== null).toBe(expected);
                }
            };
            try {
                hasControls(false);
                act(() => {
                    document.activeElement = { tagName: 'TEXTAREA' };
                    document.dispatchEvent(new Event('focusin'));
                    viewport.height = 612;
                    viewport.dispatchEvent(new Event('resize'));
                });
                hasControls(visible);
                act(() => {
                    document.activeElement = null;
                    document.dispatchEvent(new Event('focusout'));
                });
                hasControls(false);
            } finally {
                await screen.unmount();
                vi.unstubAllGlobals();
            }
        },
    );
});
