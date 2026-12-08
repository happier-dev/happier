import { describe, expect, it } from 'vitest';

import { resolveApplicableServerBindingV1, type DetectedMcpServerV1, type McpServersSettingsV1 } from '@happier-dev/protocol';

import { buildImportedMcpServerFromDetectedV1, resolveImportedMcpServerFromDetectedV1 } from './importDetectedMcpServerV1';

function createEmptySettings(): McpServersSettingsV1 {
    return { v: 1, strictMode: false, servers: [], bindings: [] };
}

describe('buildImportedMcpServerFromDetectedV1', () => {
    it('sanitizes the detected name into a valid server name', () => {
        const settings = createEmptySettings();
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'My Server!',
            transport: 'stdio',
            stdio: { command: 'node', args: ['server.js'] },
            envKeys: [],
            enabled: true,
            source: { kind: 'user', path: '/tmp/config.json' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'm1',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.entry.name).toBe('my_server');
        expect(out.entry.id).toBe('id1');
    });

    it('avoids reserved and colliding server names by appending a suffix', () => {
        const settings: McpServersSettingsV1 = {
            v: 1,
            strictMode: false,
            servers: [
                {
                    id: 'existing',
                    name: 'happier_2',
                    transport: 'stdio',
                    stdio: { command: 'node', args: [] },
                    env: {},
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
            bindings: [],
        };

        const detected: DetectedMcpServerV1 = {
            provider: 'codex',
            name: 'Happier',
            transport: 'stdio',
            stdio: { command: 'node', args: [] },
            envKeys: [],
            enabled: null,
            source: { kind: 'user', path: '/tmp/config.toml' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'm1',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.entry.name).toBe('happier_3');
    });

    it('maps detected env keys to machine-env templates by default', () => {
        const settings = createEmptySettings();
        const detected: DetectedMcpServerV1 = {
            provider: 'opencode',
            name: 'tooling',
            transport: 'stdio',
            stdio: { command: 'bash', args: ['-lc', 'echo ok'] },
            envKeys: ['API_KEY'],
            enabled: true,
            source: { kind: 'project', path: '/workspace/.opencode/opencode.json' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'm1',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.entry.env).toEqual({ API_KEY: { t: 'literal', v: '${API_KEY}' } });
    });

    it('maps detected remote headers to machine-env templates with stable env var naming', () => {
        const settings = createEmptySettings();
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'Remote Tools',
            transport: 'http',
            remote: { url: 'https://example.test/mcp', headers: ['Authorization', 'X-API-Key'] },
            envKeys: [],
            enabled: true,
            source: { kind: 'user', path: '/tmp/claude.json' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'm1',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.entry.transport).toBe('http');
        expect(out.entry.remote?.headers).toEqual({
            Authorization: { t: 'literal', v: '${MCP_REMOTE_TOOLS_AUTHORIZATION}' },
            'X-API-Key': { t: 'literal', v: '${MCP_REMOTE_TOOLS_X_API_KEY}' },
        });
    });

    it('creates a machine binding and carries detected enabled state (defaulting to true)', () => {
        const settings = createEmptySettings();
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'x',
            transport: 'stdio',
            stdio: { command: 'node', args: ['x'] },
            envKeys: [],
            enabled: false,
            source: { kind: 'user', path: '/tmp/claude.json' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'machine-123',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.binding.enabled).toBe(false);
        expect(out.binding.target).toEqual({ t: 'machine', machineId: 'machine-123' });
        expect(out.binding.serverId).toBe(out.entry.id);
    });

    it('creates a workspace binding when the detected config is project-scoped', () => {
        const settings = createEmptySettings();
        const detected: DetectedMcpServerV1 = {
            provider: 'opencode',
            name: 'project-tools',
            transport: 'stdio',
            stdio: { command: 'node', args: ['server.js'] },
            envKeys: [],
            enabled: true,
            source: { kind: 'project', path: '/repo/.opencode/opencode.json' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'machine-123',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.binding.target).toEqual({ t: 'workspace', machineId: 'machine-123', workspaceRoot: '/repo' });
    });

    it('prefers the explicit source workspaceRoot over the config file location', () => {
        const settings = createEmptySettings();
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'local-tools',
            transport: 'http',
            remote: { url: 'http://localhost:1234/mcp', headers: [] },
            envKeys: [],
            enabled: null,
            source: { kind: 'project', path: '/home/alice/.claude.json', workspaceRoot: '/work/repo ' },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'machine-123',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.binding.target).toEqual({ t: 'workspace', machineId: 'machine-123', workspaceRoot: '/work/repo ' });
    });

    it.each(['C:\\repo\\', 'C:\\', '/', '/work/repo /', '/work/repo\\'])('persists the exact explicit workspaceRoot (%s)', (workspaceRoot) => {
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'local-tools',
            transport: 'http',
            remote: { url: 'http://localhost:1234/mcp', headers: [] },
            envKeys: [],
            enabled: null,
            source: { kind: 'project', path: 'C:\\Users\\alice\\.claude.json', workspaceRoot },
        };

        const out = buildImportedMcpServerFromDetectedV1({
            existingSettings: createEmptySettings(),
            detected,
            machineId: 'machine-123',
            nowMs: 123,
            generateId: (() => 'id1') as any,
        });

        expect(out.binding.target).toEqual({ t: 'workspace', machineId: 'machine-123', workspaceRoot });
    });

    it.each([
        { existingRoot: 'C:/repo', detectedRoot: 'C:\\repo\\', action: 'reused' },
        { existingRoot: '/work/repo', detectedRoot: '/work/repo\\', action: 'updated' },
        { existingRoot: '/work/repo', detectedRoot: '/work/repo ', action: 'updated' },
        { existingRoot: '/work/repo', detectedRoot: '/work/repo/subdir', action: 'reused' },
    ])('compares binding identity for $existingRoot and $detectedRoot', ({ existingRoot, detectedRoot, action }) => {
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'local-tools',
            transport: 'http',
            remote: { url: 'http://localhost:1234/mcp', headers: [] },
            envKeys: [],
            enabled: true,
            source: { kind: 'project', path: '/home/alice/.claude.json', workspaceRoot: existingRoot },
        };
        const params = { machineId: 'machine-123', nowMs: 1 };
        const initial = resolveImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: createEmptySettings(),
            detected,
            generateId: () => 'initial',
        });
        const result = resolveImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: initial.nextSettings,
            detected: { ...detected, source: { ...detected.source, workspaceRoot: detectedRoot } },
            generateId: () => 'repeat',
        });

        expect(result.action).toBe(action);
        expect(result.nextSettings.bindings.map((binding) => binding.target)).toEqual([
            { t: 'workspace', machineId: params.machineId, workspaceRoot: existingRoot },
            ...(action === 'updated' ? [{ t: 'workspace', machineId: params.machineId, workspaceRoot: detectedRoot }] : []),
        ]);
    });

    it.each(['machine', 'workspace'] as const)('applies a workspace import without overwriting a wider %s policy', (scope) => {
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'local-tools',
            transport: 'http',
            remote: { url: 'http://localhost:1234/mcp', headers: [] },
            envKeys: [],
            enabled: true,
            source: { kind: 'project', path: '/home/alice/.claude.json', workspaceRoot: '/work/repo' },
        };
        let nextId = 0;
        const params = { machineId: 'machine-123', nowMs: 1, generateId: () => String(++nextId) };
        const { entry, binding } = buildImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: createEmptySettings(),
            detected,
        });
        const globalBinding = { ...binding, id: 'global', target: { t: 'allMachines' as const } };
        const widerBinding = {
            ...binding,
            id: 'wider',
            enabled: false,
            target: scope === 'machine'
                ? { t: 'machine' as const, machineId: params.machineId }
                : { t: 'workspace' as const, machineId: params.machineId, workspaceRoot: '/work' },
        };
        const imported = resolveImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: { ...createEmptySettings(), servers: [entry], bindings: [globalBinding, widerBinding] },
            detected,
        });

        expect(imported.binding).toMatchObject({ enabled: true, target: binding.target });
        expect(imported.nextSettings.bindings).toEqual([globalBinding, widerBinding, imported.binding]);

        const disabled = resolveImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: imported.nextSettings,
            detected: { ...detected, enabled: false },
        });
        expect(disabled.binding).toMatchObject({ id: imported.binding?.id, enabled: false, target: binding.target });
        expect(disabled.nextSettings.bindings).toEqual([globalBinding, widerBinding, disabled.binding]);
    });

    it('uses the detected endpoint in the imported workspace while preserving an ancestor override', () => {
        const detected: DetectedMcpServerV1 = {
            provider: 'claude',
            name: 'local-tools',
            transport: 'http',
            remote: { url: 'http://localhost:1234/mcp', headers: [] },
            envKeys: [],
            enabled: true,
            source: { kind: 'project', path: '/home/alice/.claude.json', workspaceRoot: '/work/repo' },
        };
        let nextId = 0;
        const params = { machineId: 'machine-123', nowMs: 1, generateId: () => String(++nextId) };
        const { entry, binding } = buildImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: createEmptySettings(),
            detected,
        });
        const ancestor = {
            ...binding,
            target: { t: 'workspace' as const, machineId: params.machineId, workspaceRoot: '/work' },
            overrides: { remote: { url: 'http://localhost:5678/mcp' } },
        };
        const imported = resolveImportedMcpServerFromDetectedV1({
            ...params,
            existingSettings: { ...createEmptySettings(), servers: [entry], bindings: [ancestor] },
            detected,
        });
        const resolution = { server: entry, bindings: imported.nextSettings.bindings, machineId: params.machineId };

        expect(imported.nextSettings.servers).toEqual([entry]);
        expect(resolveApplicableServerBindingV1({ ...resolution, directory: '/work/repo' }).config.remote?.url)
            .toBe(detected.remote?.url);
        expect(resolveApplicableServerBindingV1({ ...resolution, directory: '/work/other' }).config.remote?.url)
            .toBe(ancestor.overrides.remote.url);
    });

    it('reuses an existing imported server instead of creating a suffixed duplicate', () => {
        const settings: McpServersSettingsV1 = {
            v: 1,
            strictMode: false,
            servers: [
                {
                    id: 'existing-server',
                    name: 'sequential-thinking',
                    title: 'sequential-thinking',
                    transport: 'stdio',
                    stdio: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] },
                    env: {},
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
            bindings: [
                {
                    id: 'existing-binding',
                    serverId: 'existing-server',
                    enabled: true,
                    target: { t: 'machine', machineId: 'machine-123' },
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
        };

        const detected: DetectedMcpServerV1 = {
            provider: 'codex',
            name: 'sequential-thinking',
            transport: 'stdio',
            stdio: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] },
            envKeys: [],
            enabled: true,
            source: { kind: 'user', path: '/tmp/config.toml' },
        };

        const out = resolveImportedMcpServerFromDetectedV1({
            existingSettings: settings,
            detected,
            machineId: 'machine-123',
            nowMs: 123,
            generateId: (() => 'new-id') as any,
        });

        expect(out.action).toBe('reused');
        expect(out.entry.id).toBe('existing-server');
        expect(out.nextSettings).toBe(settings);
    });
});
