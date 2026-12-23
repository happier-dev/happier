import { describe, expect, it } from 'vitest';

import { assertClaudeMcpConfigArgsSafeForDirectSpawn, materializeClaudeMcpConfigArgsForSpawn } from './materializeConfigArgs.js';

describe('Claude spawn configuration arguments', () => {
    const inline = '{"mcpServers":{}}';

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
});
