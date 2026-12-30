import { describe, expect, it, vi } from 'vitest';

import { connectMcpAppSandbox } from './mcpAppSandbox.web';

const hostOrigin = 'https://app.example.test';
const proxyOrigin = 'null';
const proxyReady = { jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} };

describe('MCP Apps web sandbox channel', () => {
    it('discloses HTML once to the live proxy and rejects direct, same-origin and retired senders', () => {
        const proxy = { postMessage: vi.fn() };
        const guest = { postMessage: vi.fn() };
        const receive = vi.fn();
        const attach = vi.fn(() => vi.fn());
        const sandbox = connectMcpAppSandbox({
            proxy, html: '<b>Results</b>',
            csp: {}, channel: { receive, attach },
        });
        const request = { jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name: 'save' } };
        sandbox.receive({ source: proxy, origin: proxyOrigin, data: request });
        sandbox.receive({ source: guest, origin: 'null', data: proxyReady });
        sandbox.receive({ source: proxy, origin: hostOrigin, data: proxyReady });
        expect(proxy.postMessage).not.toHaveBeenCalled();
        sandbox.receive({ source: proxy, origin: proxyOrigin, data: proxyReady });
        sandbox.receive({ source: proxy, origin: proxyOrigin, data: proxyReady });
        expect(proxy.postMessage).toHaveBeenCalledExactlyOnceWith({
            jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready',
            params: {
                html: '<b>Results</b>', csp: { connectDomains: [], resourceDomains: [] },
                _meta: { contentSecurityPolicy: expect.stringContaining("connect-src 'none'") },
            },
        }, '*');
        sandbox.receive({ source: guest, origin: 'null', data: request });
        sandbox.receive({ source: proxy, origin: proxyOrigin, data: request });
        sandbox.dispose();
        sandbox.receive({ source: proxy, origin: proxyOrigin, data: request });
        expect(receive).toHaveBeenCalledExactlyOnceWith(request);
    });
});
