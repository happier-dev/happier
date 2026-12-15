import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) => params ? `${key} ${JSON.stringify(params)}` : key,
}));

describe('takeover dialog target Machine', () => {
    it('names the Machine through its name owner and never shows its raw id', async () => {
        const { ExternalSessionTakeoverDialog } = await import('./showExternalSessionTakeoverDialog');
        const screen = await renderScreen(
            <ExternalSessionTakeoverDialog
                canTakeOverDirect
                canTakeOverPersist
                target={{ machineId: 'machine-7f3a9c2e', machineHomeDir: '/Users/tester', initialDirectory: '/Users/tester/app', serverId: 'srv-unknown' }}
                onResolve={() => {}}
                onClose={() => {}}
            />,
        );
        expect(screen.getTextContent()).not.toContain('machine-7f3a9c2e');
    });
});
