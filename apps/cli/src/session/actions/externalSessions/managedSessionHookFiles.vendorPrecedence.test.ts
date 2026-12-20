import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it } from 'vitest';

import { CODEBUDDY_ACP_MANAGED_HOOK_FILES } from '../../../../../../packages/plugins/codebuddy/src/agent/acp/managedHookFiles';
import { COPILOT_ACP_MANAGED_HOOK_FILES } from '../../../../../../packages/plugins/copilot/src/agent/acp/managedHookFiles';
import { DROID_ACP_MANAGED_HOOK_FILES } from '../../../../../../packages/plugins/droid/src/agent/acp/managedHookFiles';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { KIMI_PLUGIN } from '../../../../../../packages/plugins/kimi/src/manifest';
import { createKimiAgentRuntime } from '../../../../../../packages/plugins/kimi/src/agent/runtime/factory';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createPublicAcpSession } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createManagedSessionHookFileOperations } from './managedSessionHookFiles';
import { createManagedSessionHookControl } from './pluginSessionHookManagementHost';

const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'tool fixture' }] }] };
const copilotHooks = { version: 1, hooks: { sessionStart: [{ type: 'command', bash: 'printf hook' }] } };

function open(definition: NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']>, cwd: string, home: string) {
    return createManagedSessionHookControl({
        sessionId: 'native-hook-fixture',
        operations: createManagedSessionHookFileOperations({
            definition, launchScope: { cwd, env: { HOME: home, USERPROFILE: home } },
        }),
    });
}

async function write(path: string, bytes: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
}

async function list(control: ReturnType<typeof open>) {
    const inventory = await control({ operation: 'list' });
    if (!inventory.ok || inventory.operation !== 'list') throw new Error(JSON.stringify(inventory));
    return inventory.hooks;
}

it.each([
    {
        name: 'CodeBuddy', definition: CODEBUDDY_ACP_MANAGED_HOOK_FILES,
        userPath: '.codebuddy/settings.json', winnerPath: '.codebuddy/settings.local.json',
        userConfig: { hooks, disableAllHooks: false }, winnerConfig: { disableAllHooks: true },
        winnerEnabled: { disableAllHooks: false }, restartRequired: true,
    },
    {
        name: 'Droid', definition: DROID_ACP_MANAGED_HOOK_FILES,
        userPath: '.factory/hooks.json', winnerPath: '.factory/settings.local.json',
        userConfig: { ...hooks, hooksDisabled: false }, winnerConfig: { hooks: { hooksDisabled: true } },
        winnerEnabled: { hooks: { hooksDisabled: false } }, restartRequired: false,
    },
])('$name toggles the deciding settings file when its value overrides a hook source', async ({
    definition, userPath, winnerPath, userConfig, winnerConfig, winnerEnabled, restartRequired,
}) => {
    await withTempDir('hook-precedence-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        const userFile = join(home, userPath);
        const winner = join(cwd, winnerPath);
        await write(userFile, JSON.stringify(userConfig));
        await write(winner, JSON.stringify(winnerConfig));

        const control = open(definition, cwd, home);
        const inventory = await list(control);
        expect(inventory.map(row => ({ source: basename(row.source), enabled: row.enabled, restartRequired: row.restartRequired })))
            .toEqual(expect.arrayContaining([
                { source: basename(userFile), enabled: false, restartRequired },
                { source: basename(winner), enabled: false, restartRequired },
            ]));
        const source = inventory.find(row => row.scope === 'user');
        if (!source) throw new Error('Missing user hook');
        await expect(control({ operation: 'set_enabled', hookId: source.id, enabled: true }))
            .resolves.toMatchObject({ ok: true, enabled: true, restartRequired });
        expect(JSON.parse(await readFile(winner, 'utf8'))).toEqual(winnerEnabled);
        expect(await readFile(userFile, 'utf8')).toBe(JSON.stringify(userConfig));
        expect(await list(open(definition, cwd, home))).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: source.id, enabled: true }),
        ]));
    });
});

it('toggles the Droid folder setting that overrides the Git root for a nested launch', async () => {
    await withTempDir('droid-folder-hooks-', async directory => {
        const fixture = await realpath(directory);
        const project = join(fixture, 'project');
        const folder = join(project, 'packages', 'service');
        const cwd = join(folder, 'src');
        const home = join(fixture, 'home');
        const rootSettings = join(project, '.factory', 'hooks.json');
        const folderSettings = join(folder, '.factory', 'settings.local.json');
        const rootBytes = JSON.stringify({ ...hooks, hooksDisabled: false });
        await mkdir(cwd, { recursive: true });
        execFileSync('git', ['init', '--quiet', project]);
        await write(rootSettings, rootBytes);
        await write(folderSettings, JSON.stringify({ hooks: { hooksDisabled: true }, model: 'fixture' }));

        const control = open(DROID_ACP_MANAGED_HOOK_FILES, cwd, home);
        const rows = await list(control);
        const root = rows.find(row => row.source === rootSettings);
        expect(root).toMatchObject({ enabled: false, restartRequired: false });
        expect(rows).toContainEqual(expect.objectContaining({ source: folderSettings, enabled: false }));
        if (!root) throw new Error('Missing Droid project hook');

        await expect(control({ operation: 'set_enabled', hookId: root.id, enabled: true }))
            .resolves.toMatchObject({ ok: true, enabled: true, restartRequired: false });
        expect(await readFile(rootSettings, 'utf8')).toBe(rootBytes);
        expect(JSON.parse(await readFile(folderSettings, 'utf8')))
            .toEqual({ hooks: { hooksDisabled: false }, model: 'fixture' });
        const reopened = await list(open(DROID_ACP_MANAGED_HOOK_FILES, cwd, home));
        expect(reopened).toContainEqual(expect.objectContaining({ id: root.id, enabled: true }));
    });
});

it('reads a Droid legacy file only while the current file is absent and refuses writes to it', async () => {
    await withTempDir('droid-legacy-hooks-', async directory => {
        const fixture = await realpath(directory);
        const cwd = join(fixture, 'project');
        const home = join(fixture, 'home');
        const modern = join(cwd, '.factory', 'hooks.json');
        const legacy = join(cwd, '.factory', 'hooks', 'hooks.json');
        const user = join(home, '.factory', 'hooks.json');
        const legacyBytes = JSON.stringify({ ...hooks, hooksDisabled: true });
        await write(legacy, legacyBytes);
        await write(user, JSON.stringify({ ...hooks, hooksDisabled: false }));

        const control = open(DROID_ACP_MANAGED_HOOK_FILES, cwd, home);
        const rows = await list(control);
        for (const source of [legacy, user]) {
            const row = rows.find(candidate => candidate.source === source);
            expect(row).toMatchObject({ enabled: false, policyReadOnly: true, readOnlyReason: 'legacy_file' });
            if (!row) throw new Error('Missing Droid hook');
            await expect(control({ operation: 'set_enabled', hookId: row.id, enabled: true }))
                .resolves.toMatchObject({ ok: false, diagnostic: { code: 'permission_denied', retryable: false } });
        }
        expect(await readFile(legacy, 'utf8')).toBe(legacyBytes);
        await expect(readFile(modern, 'utf8')).rejects.toHaveProperty('code', 'ENOENT');

        await write(modern, '{}');
        const reopened = await list(open(DROID_ACP_MANAGED_HOOK_FILES, cwd, home));
        expect(reopened).toEqual([expect.objectContaining({ source: user, enabled: true, policyReadOnly: false })]);
    });
});

it.each([
    {
        name: 'Droid', definition: DROID_ACP_MANAGED_HOOK_FILES, folder: '.factory',
        editableName: 'hooks.json', commentName: 'settings.json', invalidName: 'settings.local.json',
        editableValue: hooks, commentedValue: { hooks },
    },
    {
        name: 'Copilot', definition: COPILOT_ACP_MANAGED_HOOK_FILES, folder: '.github/hooks',
        editableName: 'valid.json', commentName: 'commented.json', invalidName: 'invalid.json',
        editableValue: copilotHooks, commentedValue: copilotHooks,
    },
])('$name refuses individual noneditable files and can still toggle valid hooks', async ({
    definition, folder, editableName, commentName, invalidName, editableValue, commentedValue,
}) => {
    await withTempDir('hook-parse-refusal-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        const editable = join(cwd, folder, editableName);
        const commented = join(cwd, folder, commentName);
        const invalid = join(cwd, folder, invalidName);
        const commentedBytes = '\uFEFF// User comment\n' + JSON.stringify(commentedValue);
        const invalidBytes = '{ invalid document';
        await write(editable, JSON.stringify(editableValue));
        await write(commented, commentedBytes);
        await write(invalid, invalidBytes);
        execFileSync('git', ['init', '--quiet', cwd]);

        const control = open(definition, cwd, home);
        const inventory = await list(control);
        const valid = inventory.find(row => basename(row.source) === editableName);
        const refused = inventory.find(row => basename(row.source) === commentName);
        const malformed = inventory.find(row => basename(row.source) === invalidName);
        expect(valid).toMatchObject({ enabled: true, policyReadOnly: false });
        expect(refused).toMatchObject({ policyReadOnly: true, readOnlyReason: 'edit_in_file', enabled: true });
        expect(refused?.name).not.toMatch(/read.only|comments/i);
        expect(malformed).toMatchObject({ policyReadOnly: true, readOnlyReason: 'unreadable', enabled: null });
        expect(malformed?.name).toBe(invalidName);
        if (!valid || !refused || !malformed) throw new Error('Missing file rows');

        for (const row of [refused, malformed]) {
            await expect(control({ operation: 'set_enabled', hookId: row.id, enabled: false }))
                .resolves.toMatchObject({ ok: false, diagnostic: { code: 'permission_denied' } });
        }
        await expect(control({ operation: 'set_enabled', hookId: valid.id, enabled: false }))
            .resolves.toMatchObject({ ok: true, enabled: false });
        expect(await readFile(commented, 'utf8')).toBe(commentedBytes);
        expect(await readFile(invalid, 'utf8')).toBe(invalidBytes);
    });
});

it('lists readable Copilot settings when another hook location cannot be enumerated', async () => {
    await withTempDir('copilot-unavailable-hook-directory-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        const badDirectory = join(cwd, '.github/hooks');
        const userSettings = join(home, '.copilot/settings.json');
        await write(badDirectory, 'A regular file at the directory path');
        await write(userSettings, '{ "disableAllHooks": false }');
        execFileSync('git', ['init', '--quiet', cwd]);

        await expect(list(open(COPILOT_ACP_MANAGED_HOOK_FILES, cwd, home))).resolves.toEqual(
            expect.arrayContaining([
                expect.objectContaining({ source: badDirectory, enabled: null, readOnlyReason: 'unreadable', restartRequired: true }),
                expect.objectContaining({ source: userSettings, enabled: true, kind: 'all_hooks_setting' }),
            ]),
        );
    });
});

it('lists Copilot user hook files outside a worktree and applies the effective global switch', async () => {
    await withTempDir('copilot-user-hook-location-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        const userHook = join(home, '.copilot/hooks/tool.json');
        const bytes = JSON.stringify(copilotHooks);
        await write(userHook, bytes);
        await mkdir(cwd);

        const control = open(COPILOT_ACP_MANAGED_HOOK_FILES, cwd, home);
        const row = (await list(control)).find(row => row.source === userHook);
        expect(row).toMatchObject({ scope: 'user', enabled: true, policyReadOnly: true, readOnlyReason: 'edit_in_file' });
        if (!row) throw new Error('Missing Copilot user hook');
        await expect(control({ operation: 'set_enabled', hookId: row.id, enabled: false }))
            .resolves.toMatchObject({ ok: false, diagnostic: { code: 'permission_denied' } });
        expect(await readFile(userHook, 'utf8')).toBe(bytes);

        execFileSync('git', ['init', '--quiet', cwd]);
        await write(join(cwd, '.github/copilot/settings.json'), '{ "disableAllHooks": true }');
        expect((await list(open(COPILOT_ACP_MANAGED_HOOK_FILES, cwd, home))).find(candidate => candidate.source === userHook))
            .toMatchObject({ id: row.id, enabled: false, readOnlyReason: 'all_hooks_setting' });
    });
});

it('omits a commented Droid settings file with no hook rules or switch', async () => {
    await withTempDir('droid-commented-empty-hooks-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        await write(join(cwd, '.factory', 'settings.json'), '// My preferences\n{"model":"fixture"}\n');
        await expect(list(open(DROID_ACP_MANAGED_HOOK_FILES, cwd, home))).resolves.toEqual([]);
    });
});

it('reports Copilot repository settings disabling the per-file hook without rewriting it', async () => {
    await withTempDir('copilot-repo-hook-disable-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        const repoSettings = join(cwd, '.github/copilot/settings.json');
        const localSettings = join(cwd, '.github/copilot/settings.local.json');
        const userSettings = join(home, '.copilot', 'settings.json');
        await write(userSettings, '{ "disableAllHooks": false }');
        const perFile = join(cwd, '.github/hooks/tool.json');
        await write(repoSettings, '{ "disableAllHooks": true }');
        await write(perFile, JSON.stringify(copilotHooks));
        execFileSync('git', ['init', '--quiet', cwd]);
        const control = open(COPILOT_ACP_MANAGED_HOOK_FILES, cwd, home);
        const inventory = await list(control);
        const row = inventory.find(row => basename(row.source) === 'tool.json');
        expect(row).toMatchObject({ enabled: false, policyReadOnly: true, readOnlyReason: 'all_hooks_setting' });
        expect(inventory).toContainEqual(expect.objectContaining({
            kind: 'all_hooks_setting', readOnlyReason: 'edit_in_file', name: 'settings.json',
        }));
        if (!row) throw new Error('Missing Copilot hook');
        await expect(control({ operation: 'set_enabled', hookId: row.id, enabled: true }))
            .resolves.toMatchObject({ ok: false, diagnostic: { code: 'permission_denied' } });
        expect(await readFile(perFile, 'utf8')).toBe(JSON.stringify(copilotHooks));

        await write(localSettings, '{ "disableAllHooks": false }');
        expect((await list(control)).find(row => row.source === perFile))
            .toMatchObject({ enabled: true, policyReadOnly: false });

        await rm(localSettings);
        await rm(repoSettings);
        await write(userSettings, '{ "disableAllHooks": true }');
        expect((await list(control)).find(row => row.source === perFile))
            .toMatchObject({ enabled: false, policyReadOnly: true, readOnlyReason: 'all_hooks_setting' });
    });
});

it('projects personal and managed Kimi TOML through the Session Action as read-only', async () => {
    await withTempDir('kimi-hook-policy-', async directory => {
        const cwd = join(directory, 'project');
        const home = join(directory, 'home');
        const managedRoot = join(directory, 'system');
        const config = join(home, '.kimi-code', 'config.toml');
        const policy = join(managedRoot, 'policy.toml');
        const rule = '[[hooks]]\nevent = "PreToolUse"\ncommand = "printf fixture-only"\n';
        const policyText = '[hooks]\ndisabled = ["PreToolUse"]\nallow_managed_only = true\n';
        await mkdir(cwd);
        const rules = rule + rule.replace('PreToolUse', 'PostToolUse');
        const managedConfig = join(managedRoot, 'config.d', '10-hooks.toml');
        await write(config, rules);
        await write(managedConfig, rules);
        await write(policy, '\uFEFF' + policyText);
        const nativeId = 'native-kimi-fixture';
        const journal = join(home, '.kimi-code', 'sessions', 'workspace', nativeId);
        await write(join(home, '.kimi-code', 'session_index.jsonl'), JSON.stringify({
            sessionId: nativeId, sessionDir: journal, workDir: cwd,
        }) + '\n');
        await write(join(journal, 'agents', 'main', 'wire.jsonl'), '');

        const agent = PluginAgentContributionV2Schema.parse(KIMI_PLUGIN.manifest.contributes.agents?.[0]);
        const signal = new AbortController().signal;
        const sessionId = 'kimi-hook-fixture';
        const script = writeAcpTestAgentScript({ dir: directory, fileName: 'kimi-hook-agent.mjs', source: String.raw`
          import { createInterface } from 'node:readline';
          // Kimi Code 2.9.1 includes its mode catalog in session/new.
          const modes = { currentModeId: 'default', availableModes: [
            { id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' },
            { id: 'auto', name: 'Auto' }, { id: 'yolo', name: 'YOLO' },
          ] };
          const send = response => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...response }) + '\n');
          for await (const line of createInterface({ input: process.stdin })) {
            const { id, method, params } = JSON.parse(line);
            if (id === undefined) continue;
            if (method === 'session/set_mode'
              && (params.sessionId !== 'native-kimi-fixture' || params.modeId !== 'default')) {
              send({ id, error: { code: -32602, message: 'Unexpected mode for this fixture' } });
              continue;
            }
            const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { loadSession: true } }
              : method === 'session/new' ? { sessionId: 'native-kimi-fixture', modes } : {};
            send({ id, result });
          }
        ` });
        const fixture = createAcpSessionRuntimeContextFixture({
            agent, pluginId: KIMI_PLUGIN.manifest.id, sessionId, directory: cwd, signal,
            protocols: { acp: { open: (request, options) => {
                const definition = options.definition?.managedHookFiles;
                if (!definition) throw new Error('Kimi runtime did not declare hook inventory');
                return createPublicAcpSession(request, { ...options, definition: { ...options.definition, managedHookFiles: {
                    ...definition,
                    locations: input => definition.locations(input).map(location => location.scope === 'managed'
                        ? { ...location, path: join(managedRoot, basename(location.path)) }
                        : location),
                } } }, {
                    pluginId: KIMI_PLUGIN.manifest.id, agentId: agent.id, signal, isCurrent: () => true,
                    systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: {
                        kind: 'binary', executablePath: process.execPath, args: [script],
                    } }) },
                    interactions: { async request() { throw new Error('Unexpected interaction'); } },
                    media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
                    models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
                });
            } } },
        });
        const runtime = await createKimiAgentRuntime({
            plugin: { id: KIMI_PLUGIN.manifest.id, version: KIMI_PLUGIN.manifest.version }, agent: { id: agent.id }, signal,
        });
        try {
            const session = await runtime.sessions!.open({ kind: 'create', sessionId, cwd,
                launchEnvironment: { values: { HOME: home, USERPROFILE: home }, unset: ['KIMI_CODE_HOME'] },
            }, fixture.context);
            try {
                const operations = session.managedSessionHooks;
                if (!operations) throw new Error('Missing Kimi managed hooks');
                expect(operations.setEnabled).toBeUndefined();
                const control = createManagedSessionHookControl({ sessionId, operations });
                const rows = await list(control);
                expect(rows).toEqual(expect.arrayContaining([
                    expect.objectContaining({ source: config, scope: 'user', event: 'PreToolUse', enabled: false, policyReadOnly: true, readOnlyReason: 'policy' }),
                    expect.objectContaining({ source: config, scope: 'user', event: 'PostToolUse', enabled: false, policyReadOnly: true, readOnlyReason: 'policy' }),
                    expect.objectContaining({ source: policy, scope: 'managed', event: 'PreToolUse', enabled: false, policyReadOnly: true, readOnlyReason: 'policy' }),
                    expect.objectContaining({ source: managedConfig, scope: 'managed', event: 'PreToolUse', enabled: false, policyReadOnly: true, readOnlyReason: 'policy' }),
                    expect.objectContaining({ source: managedConfig, scope: 'managed', event: 'PostToolUse', enabled: true, policyReadOnly: true }),
                    expect.objectContaining({ source: policy, name: expect.stringMatching(/managed hooks only/i), policyReadOnly: true }),
                ]));
                expect(JSON.stringify(rows)).not.toContain('printf fixture-only');
                expect(await readFile(config, 'utf8')).toBe(rules);
                expect(await readFile(policy, 'utf8')).toBe('\uFEFF' + policyText);
            } finally { await session.dispose(); }
        } finally { await fixture.dispose(); }
    });
});
