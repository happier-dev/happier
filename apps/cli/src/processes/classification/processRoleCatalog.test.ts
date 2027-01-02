import { describe, expect, it } from 'vitest';
import { GH_INSTALLABLE_DESCRIPTOR } from '@happier-dev/protocol/installables';
import { projectProcessRoleCatalog, readProcessRoleCatalog } from './processRoleCatalog';
import { classifyProcessRole } from './classifyProcessRole';

describe('process role catalog projection', () => {
    it('classifies the bundled Codex code-mode host as part of the Agent', () => {
        const catalog = readProcessRoleCatalog();
        expect(classifyProcessRole({ command: '/x/bin/codex app-server', ...catalog }).role).toBe('agent');
        for (const executable of ['/x/bin/codex-code-mode-host', String.raw`C:\x\bin\codex-code-mode-host.exe`]) {
            expect(classifyProcessRole({ command: `${executable} --listen grpc+stdio://`, ...catalog }).role, executable)
                .toBe('agent');
        }
        for (const executable of ['bwrap', 'codex-command-runner.exe', 'codex-windows-sandbox-setup.exe']) {
            expect(classifyProcessRole({ command: `/x/codex-resources/${executable}`, ...catalog }).role, executable)
                .not.toBe('agent');
        }
    });
    it('uses canonical installable command metadata to identify configured MCP processes', () => {
        const catalog = projectProcessRoleCatalog({ catalogEntriesById: {}, agentDefinitionsById: new Map(),
            systemToolsById: new Map(), managedDependenciesByKey: new Map([['acme.tools/gh', {
                pluginId: 'acme.tools', provenance: 'external', source: { kind: 'path' }, definition: GH_INSTALLABLE_DESCRIPTOR,
            }]]), mcpServers: [{ pluginId: 'acme.tools', provenance: 'external', source: { kind: 'path' },
                definition: { id: 'repo-mcp', title: 'Repo MCP', kind: 'static',
                    transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: 'gh' } } } }] });
        expect(classifyProcessRole({ command: '/managed/bin/gh --mcp', ...catalog })).toMatchObject({ role: 'mcp_server', displayName: 'repo-mcp' });
    });
    it('counts only the program itself as the Agent or MCP server, not a word of its command', () => {
        const catalog = { agentExecutables: [{ name: 'Catalog Agent', executable: 'catalog-agent' }],
            mcpServers: [{ name: 'Catalog MCP', executable: 'catalog-mcp' }] };
        const roleOf = (argv: readonly string[]) => classifyProcessRole({ command: argv.join(' '), argv, ...catalog }).role;
        for (const argv of [
            ['/opt/catalog-agent', 'serve'], ['C:\\Program Files\\Agent\\catalog-agent.exe'], ['node', '--max-old-space-size=4096', '/opt/bin/catalog-agent'],
            ['node', '--import', './hook.mjs', '/usr/local/bin/catalog-agent'], ['node', '-r', './hook.cjs', '/usr/local/bin/catalog-agent'],
            ['node', '--env-file', '.env', '/usr/local/bin/catalog-agent'],
            // What an Agent is told to do never makes it a dev server.
            ['/opt/catalog-agent', '--prompt', 'run npm start'],
        ]) expect(roleOf(argv), argv.join(' ')).toBe('agent');
        expect(roleOf(['python3', '/opt/catalog-mcp', '--port', '1'])).toBe('mcp_server');
        for (const argv of [
            ['bash', '-lc', 'catalog-agent --version && sleep 9'], ['grep', '-r', 'catalog-agent', '.'],
            ['node', 'watch.mjs', '/opt/catalog-agent'], ['tail', '-f', '/var/log/catalog-mcp'],
            ['node', '-e', 'setInterval(() => {}, 1)', 'catalog-agent'],
            ['node', '--import', '/opt/catalog-agent', 'watch.mjs'],
        ]) expect(['agent', 'mcp_server'], argv.join(' ')).not.toContain(roleOf(argv));
        // Without separate arguments the same rule reads the command text.
        expect(classifyProcessRole({ command: String.raw`"C:\Agent Files\catalog-agent.exe" serve`, ...catalog }).role).toBe('agent');
        expect(classifyProcessRole({ command: 'bash -lc "catalog-agent --version"', ...catalog }).role).toBe('tool_shell');
    });
    it('preserves browser helper evidence and a redacted driver while classifying actual shell and test commands', () => {
        expect(classifyProcessRole({ command: '/bin/bash -lc build' }).role).toBe('tool_shell');
        expect(classifyProcessRole({ command: 'vitest run' }).role).toBe('test_runner');
        const browser = classifyProcessRole({ command: 'chromium --type=renderer', ancestors: [{ command: 'playwright --token=secret' }] });
        expect(browser).toMatchObject({ role: 'browser', browserEngine: 'chromium', browserHelper: true });
        expect(browser.driverLabel).not.toContain('secret');
    });
});
