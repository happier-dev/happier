import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { log } from '@/log';
import LogsScreen from '@/app/(app)/dev/logs';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

it('opens an empty logger without adding entries and copies only a real diagnostic', async () => {
    log.clear();
    const copied: string[] = [];
    installBrowserClipboardBoundary(async value => { copied.push(value); });
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><LogsScreen /></InjectedAuthProvider>);
    try {
        expect(log.getLogs()).toEqual([]);
        expect(screen.getTextContent()).toContain('No logs yet');
        expect(screen.getTextContent()).not.toContain('Add Test Log');

        act(() => log.log('A diagnostic from the application'));
        const copy = screen.tree.root.findAll(node =>
            node.props.title === 'Copy All Logs' && typeof node.props.onPress === 'function',
        )[0];
        expect(copy?.props.disabled).toBe(false);
        await pressTestInstanceAsync(copy);
        expect(copied).toEqual(log.getLogs());
        expect(copied).toHaveLength(1);
        expect(copied[0]).toContain('A diagnostic from the application');
    } finally {
        await screen.unmount();
        log.clear();
    }
});
