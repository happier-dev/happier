import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

import { agentSessionMcpStreamableHttp } from '@happier-dev/plugin-sdk/agents/runtime';

import { assertClaudeMcpConfigArgsSafeForDirectSpawn, buildClaudeMcpConfigArgs, materializeClaudeMcpConfigArgsForSpawn } from './materializeConfigArgs.js';

describe('Claude spawn configuration arguments', () => {
    const inline = '{"mcpServers":{}}';

    it.each([
        { switched: '1', offered: true, expected: { type: 'http', url: 'http://127.0.0.1:41000', headers: { Authorization: 'Bearer fixture' } } },
        { switched: '1', offered: false, expected: { command: 'holder', args: ['mcp-relay'] } },
        { switched: undefined, offered: true, expected: { command: 'holder', args: ['mcp-relay'] } },
    ])('gives Claude Happier\'s tools as an address only when the switch asks for it (switch=$switched, offered=$offered)', ({ switched, offered, expected }) => {
        const [, config] = buildClaudeMcpConfigArgs({
            happier: { command: 'holder', args: ['mcp-relay'],
                ...(offered ? { [agentSessionMcpStreamableHttp]: { url: 'http://127.0.0.1:41000', authorization: 'Bearer fixture' } } : {}) },
            notes: { command: 'notes' },
        }, switched ? { HAPPIER_CLAUDE_MCP_DIRECT_HTTP: switched } : {});
        expect(JSON.parse(config!)).toEqual({ mcpServers: { happier: expected, notes: { command: 'notes' } } });
    });

    it('does not interpret a prompt operand or positional text as MCP configuration', async () => {
        const args = ['--system-prompt', '--mcp-config', inline, '--', '--mcp-config', inline];
        expect(() => assertClaudeMcpConfigArgsSafeForDirectSpawn(args)).not.toThrow();
        const materialized = materializeClaudeMcpConfigArgsForSpawn(args);
        try {
            expect(materialized.args).toEqual(args);
            expect(materialized.requiredFiles).toEqual([]);
        } finally { await materialized.cleanup(); }
    });

    it('materializes every inline operand of a native variadic MCP option', async () => {
        const args = ['--mcp-config', 'config.json', inline, '--strict-mcp-config'];
        expect(() => assertClaudeMcpConfigArgsSafeForDirectSpawn(args)).toThrow('Inline Claude MCP configuration');
        const materialized = materializeClaudeMcpConfigArgsForSpawn(args);
        try {
            expect(materialized.requiredFiles).toHaveLength(1);
            expect(materialized.args).toEqual(['--mcp-config', 'config.json', materialized.requiredFiles[0], '--strict-mcp-config']);
        } finally { await materialized.cleanup(); }
    });

    it('leaves nothing of a private configuration folder behind', async () => {
        const materialized = materializeClaudeMcpConfigArgsForSpawn(['--settings', '{"hooks":{}}'], undefined, ['--settings']);
        const folder = dirname(materialized.requiredFiles[0]!);
        expect(existsSync(folder)).toBe(true);
        await materialized.cleanup();
        expect(readdirSync(dirname(folder)).filter(name => name.startsWith(basename(folder)))).toEqual([]);
    });
});
