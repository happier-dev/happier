import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { expect, it, vi } from 'vitest';

import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createControlAdapterAutomationTransport } from './controlBridge';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;

it.skipIf(!executable)('refuses the matching button after native hover replaces its document', async () => {
    let secondPagePresses = 0;
    const server = createServer((request, response) => {
        if (request.url === '/pressed') {
            secondPagePresses++;
            response.writeHead(204).end();
            return;
        }
        response.setHeader('content-type', 'text/html');
        if (request.url === '/first') {
            response.end('<button style="margin:100px" id="same" onpointerenter="location.href = \'/second\'">Continue</button>');
        } else {
            response.end('<button style="margin:100px" id="same" onmousedown="navigator.sendBeacon(\'/pressed\')">Continue</button>');
        }
    });
    const profile = await mkdtemp(join(tmpdir(), 'happier-click-document-'));
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const exited = once(child, 'close');
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing fixture address');
        const origin = `http://127.0.0.1:${address.port}`;
        const cdp = await connectBrowserSidecarCdpTransport({
            pipe: { writable: child.stdio[3] as Writable, readable: child.stdio[4] as Readable },
        });
        const view = { browserSessionId: 'native-click-document', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        try {
            await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
            const handle = adapter.resolvePageHandle(view)!;
            const evaluate = async (expression: string): Promise<unknown> => {
                const reply = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
                return (reply as { result: { value?: unknown } }).result.value;
            };
            const opened = await cdp.dispatchPageCommand({ ...handle, method: 'Page.navigate', params: { url: `${origin}/first` } });
            expect(opened).not.toHaveProperty('errorText');
            await vi.waitFor(async () => expect(await evaluate('location.pathname + ":" + document.querySelector("#same")?.id')).toBe('/first:same'));
            const generation = adapter.getNavigationState(view)!.navigationGeneration;
            const transport = {
                ...cdp,
                async dispatchPageCommand(command: Parameters<typeof cdp.dispatchPageCommand>[0]) {
                    const reply = await cdp.dispatchPageCommand(command);
                    if (command.method === 'Input.dispatchMouseEvent' && command.params?.type === 'mouseMoved') {
                        // Put a real Chromium commit in the reported gap before delivering the acknowledgement.
                        await vi.waitFor(() => expect(adapter.getNavigationState(view)?.currentUrl).toBe(`${origin}/second`));
                        await vi.waitFor(async () => expect(await evaluate('Boolean(document.querySelector("#same"))')).toBe(true));
                    }
                    return reply;
                },
            };
            const bridge = createControlAdapterAutomationTransport({ adapter, contextCapture: {
                transport, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
                getDocumentLoaderId: adapter.getDocumentLoaderId, awaitInitialDocument: adapter.awaitInitialDocument,
            } });
            const result = await bridge.dispatchInputCommand!({
                ...view, navigationGeneration: generation, actionKind: 'click', payload: { selector: '#same' },
            });
            // Flush preceding input and beacon delivery through the renderer and HTTP fixture.
            await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: {
                expression: 'fetch("/barrier")', awaitPromise: true,
            } });
            expect.soft(secondPagePresses).toBe(0);
            expect(result).toEqual({ ok: false, errorCode: 'stale_navigation' });
        } finally {
            adapter.dispose();
            cdp.dispose();
        }
    } finally {
        child.kill('SIGTERM');
        await exited;
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await rm(profile, { recursive: true, force: true });
    }
});
