import { describe, expect, it } from 'vitest';

import { assistantNativeSetup, assistantTokenSetup, claudeConnectUrl, isOutOfReachForHostedAssistants, resolveAssistantReach } from './assistantRecipes';

describe('resolveAssistantReach', () => {
    it.each([
        ['https://home.mirakovac.dev/mcp', 'public', false],
        ['http://192.168.1.24:3005/mcp', 'network', true],
        ['https://home.local/mcp', 'network', true],
        ['http://localhost:3005/mcp', 'network', true],
        ['http://home.mirakovac.dev/mcp', 'insecure', true],
        // Funnel may make it public, so the page warns and never blocks.
        ['https://studio.tail1234.ts.net/mcp', 'tailscale', false],
    ] as const)('%s is %s', (address, reach, blocked) => {
        expect(resolveAssistantReach(address)).toBe(reach);
        expect(isOutOfReachForHostedAssistants(reach)).toBe(blocked);
    });
});

describe('assistant hand-offs', () => {
    it('gives Claude the Home address whole, its own query included', () => {
        const address = 'https://home.example/base/mcp?team=a&b=1';
        const url = new URL(claudeConnectUrl(address));
        expect(url.origin).toBe('https://claude.ai');
        expect(url.searchParams.get('connectorUrl')).toBe(address);
        expect(url.searchParams.get('modal')).toBe('add-custom-connector');
    });

    // Command Prompt passes single quotes on, so a quoted address registers a server that can't be reached.
    it('gives a plain address without quotes, so the command also works in Windows Command Prompt', () => {
        const address = 'https://home.example:3005/base/mcp';
        expect(assistantNativeSetup('codex', address).add).toBe(`codex mcp add happier --url ${address}`);
        expect(assistantNativeSetup('claudeCode', address).add).toBe(`claude mcp add --transport http happier ${address}`);
        expect(assistantTokenSetup('codex', address).code).toBe(`codex mcp add happier --url ${address} --bearer-token-env-var HAPPIER_MCP_TOKEN`);
    });

    it('never writes a token into what is copied: each assistant reads it from the environment', () => {
        const address = "https://home.example/team's%20space/mcp?team=a&view=b";
        const addressArgument = `'https://home.example/team'"'"'s%20space/mcp?team=a&view=b'`;
        expect(assistantTokenSetup('codex', address)).toEqual({
            language: 'bash',
            code: `codex mcp add happier --url ${addressArgument} --bearer-token-env-var HAPPIER_MCP_TOKEN`,
        });
        expect(assistantTokenSetup('claudeCode', address)).toEqual({
            language: 'bash',
            code: `claude mcp add --transport http happier ${addressArgument} --header 'Authorization: Bearer \${HAPPIER_MCP_TOKEN}'`,
        });
        expect(JSON.parse(assistantTokenSetup('cursor', address).code)).toEqual({ mcpServers: { happier: {
            url: address, headers: { Authorization: 'Bearer ${env:HAPPIER_MCP_TOKEN}' },
        } } });
    });
});
