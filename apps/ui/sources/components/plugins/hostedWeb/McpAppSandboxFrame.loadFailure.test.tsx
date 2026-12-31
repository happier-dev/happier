import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { McpAppSandboxFrame } from './McpAppSandboxFrame.web';

afterEach(() => vi.unstubAllGlobals());

it('reports a failed sandbox document after returning to a hidden MCP App', async () => {
    const location = new URL('https://app.example.test/session');
    vi.stubGlobal('location', location);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location }));
    type Entry = Readonly<{ name: string; responseStatus: number }>;
    const listOf = (entry: Entry) => ({ getEntriesByName: (name: string) => entry.name === name ? [entry] : [] });
    const observers = new Set<(list: ReturnType<typeof listOf>) => void>();
    vi.stubGlobal('PerformanceObserver', class {
        constructor(private readonly deliver: (list: ReturnType<typeof listOf>) => void) {}
        observe() { observers.add(this.deliver); }
        disconnect() { observers.delete(this.deliver); }
    });

    const onError = vi.fn();
    const presentation = {
        html: '<p>Counter</p>',
        csp: {},
        channel: { receive: vi.fn(), attach: () => () => {} },
    };
    const screenFor = (mode: 'visible' | 'hidden') => (
        <React.Activity mode={mode}>
            <McpAppSandboxFrame title="Counter" testID="counter" presentation={presentation} onError={onError} />
        </React.Activity>
    );
    const screen = await renderScreen(screenFor('visible'), {
        createNodeMock: node => node.type === 'iframe' ? { contentWindow: {} } : null,
    });
    try {
        await screen.update(screenFor('hidden'));
        await screen.update(screenFor('visible'));
        const returnedFrame = screen.findByType('iframe');
        const requestFailed = (name: string) => {
            for (const deliver of [...observers]) deliver(listOf({ name, responseStatus: 0 }));
        };
        await act(async () => requestFailed('https://app.example.test/mcp-app-sandbox.html#frame=other'));
        expect(onError).not.toHaveBeenCalled();
        await act(async () => {
            returnedFrame.props.onLoad();
            requestFailed(returnedFrame.props.src);
            requestFailed(returnedFrame.props.src);
        });
        expect(onError).toHaveBeenCalledOnce();
    } finally {
        await screen.unmount();
    }
});
