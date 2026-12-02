import { describe, expect, it } from 'vitest';

import type { McpServerConfig } from '@/agent';
import { managedMcpDirectEndpoint } from '@/mcp/servers/managedMcpDirectEndpoint';

import { projectClaudeMcpServers } from './projectClaudeMcpServers';

const servers: Record<string, McpServerConfig> = {
    happier: {
        command: '/usr/bin/node',
        args: ['/opt/happier/happyMcpStdioBridge.mjs', '--url', 'http://127.0.0.1:41000/'],
        [managedMcpDirectEndpoint]: { transport: 'http', url: 'http://127.0.0.1:41000/' },
    },
    events: {
        command: '/usr/bin/node',
        args: ['/opt/happier/remoteMcpStdioBridge.mjs'],
        [managedMcpDirectEndpoint]: { transport: 'sse', url: 'https://mcp.example.com/sse' },
    },
    local: { command: 'my-server', args: ['--stdio'], env: { TOKEN: 'x' } },
};

describe('projectClaudeMcpServers', () => {
    it('delivers servers with a direct endpoint as that URL when direct endpoints are preferred', () => {
        const projected = projectClaudeMcpServers(servers, { preferDirectEndpoints: true });

        expect(JSON.parse(JSON.stringify(projected))).toEqual({
            happier: { type: 'http', url: 'http://127.0.0.1:41000/' },
            events: { type: 'sse', url: 'https://mcp.example.com/sse' },
            local: { command: 'my-server', args: ['--stdio'], env: { TOKEN: 'x' } },
        });
    });

    it('keeps the stdio bridge commands when direct endpoints are not preferred', () => {
        const projected = projectClaudeMcpServers(servers, { preferDirectEndpoints: false });

        expect(JSON.parse(JSON.stringify(projected))).toEqual({
            happier: { command: '/usr/bin/node', args: ['/opt/happier/happyMcpStdioBridge.mjs', '--url', 'http://127.0.0.1:41000/'] },
            events: { command: '/usr/bin/node', args: ['/opt/happier/remoteMcpStdioBridge.mjs'] },
            local: { command: 'my-server', args: ['--stdio'], env: { TOKEN: 'x' } },
        });
    });
});
