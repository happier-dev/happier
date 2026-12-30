import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createBundledTerminalLauncher } from '@/testkit/process/terminalLauncher';

import type { HostAgentNativeLaunchAuthority } from '@/plugins/runtime/invocation/services/exec';
import { isHostProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { projectNativeAgentCliRuntimeDescriptor } from './agentCliMetadata';
import { projectAgentProviderCliAttachCatalogEntry } from './agentCatalogEntryHooks';
import { OPEN_CODE_V2_SYSTEM_TOOL_ID, resolveOpenCodeSystemToolId } from '../../../../../../packages/plugins/opencode/src/agent/systemTool';
import { buildOpenCodeAgentRuntimeDescriptorV1 } from '../../../../../../packages/plugins/opencode/src/agent/identity/runtimeDescriptor';
import {
    createOpenCodeAttachArgs,
    resolveOpenCodeAttachReachability,
    resolveOpenCodeAttachTarget,
} from '../../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/attach/descriptor';

// The real launcher runs as its own Node process, and a source checkout may have no built packages for it.
const bundled = vi.hoisted(() => ({ launcherPath: '' }));
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, spawn: (...[command, args, options]: Parameters<typeof actual.spawn>) => actual.spawn(command,
        args[0]?.endsWith('terminal_launch_spec_runner.cjs') ? [bundled.launcherPath, ...args.slice(1)] : args, options) };
});
let launcher: Awaited<ReturnType<typeof createBundledTerminalLauncher>> | undefined;
beforeAll(async () => { launcher = await createBundledTerminalLauncher(); bundled.launcherPath = launcher.path; });
afterAll(async () => { await launcher?.dispose(); });

describe('Agent provider CLI attach catalog projection', () => {
    it('reports an unavailable local executable before contacting a remote Session', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-attach-program-'));
        const executable = join(root, process.platform === 'win32' ? 'attach.cmd' : 'attach');
        const http = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', http);
        const hooks = projectAgentProviderCliAttachCatalogEntry({
            agentId: 'opencode', pluginId: 'happier.agent.opencode', localAgentId: 'opencode',
            systemTools: [{ id: 'fixture-attach', title: 'Attach fixture', executableNames: [executable] }],
            providerCliAttach: {
                commandToolIds: ['fixture-attach'], resolveCommandToolId: () => 'fixture-attach',
                cliVersionArgs: ['--version'],
                resolveTarget: resolveOpenCodeAttachTarget, createArgs: createOpenCodeAttachArgs,
                resolveReachability: resolveOpenCodeAttachReachability,
            },
        });
        const metadata = { path: '/repo', runtimeDescriptorV1: buildOpenCodeAgentRuntimeDescriptorV1({
            backendMode: 'server', providerSessionId: 'native-session',
            serverBaseUrl: 'https://remote.example.test', serverBaseUrlExplicit: true,
        }) };
        try {
            const attach = (await hooks.resolveHostAgentRuntimeSurfaces?.())?.attach;
            const request = {
                operation: 'attach', sessionId: 'remote-session', metadata, depth: 'live',
                currentMachineId: 'local-machine', sessionMachineId: 'remote-machine',
            } as const;
            writeExecutableShimSync({
                dir: root, fileName: process.platform === 'win32' ? 'attach.cmd' : 'attach',
                contents: process.platform === 'win32' ? '@echo 2.0.15' : '#!/bin/sh\nprintf 2.0.15',
            });
            await expect(attach?.evaluateAvailability?.(request)).resolves.toEqual({ available: true });
            expect(http).toHaveBeenCalledWith('https://remote.example.test/api/info', expect.anything());
            http.mockClear();
            await rm(executable);

            await expect(attach?.evaluateAvailability?.(request)).resolves.toMatchObject({
                available: false, reasonCode: 'agent_unavailable', safeMessage: expect.stringMatching(/Attach fixture.*Install it.*PATH/i),
            });
            expect(http).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            await rm(root, { recursive: true, force: true });
        }
    });

    it.each([true, false])('preserves declared managed access without a host resolver (declared=%s)', async (declared) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-provider-attach-missing-access-'));
        const log = join(root, 'child.log');
        const executable = writeExecutableShimSync({
            dir: root, fileName: process.platform === 'win32' ? 'attach.cmd' : 'attach',
            contents: process.platform === 'win32'
                ? `@echo off\necho attached>>"${log}"`
                : `#!/bin/sh\nprintf attached > '${log}'`,
        });
        const http = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
        vi.stubGlobal('fetch', http);
        const hooks = projectAgentProviderCliAttachCatalogEntry({
            agentId: 'opencode', pluginId: 'happier.agent.opencode', localAgentId: 'opencode',
            systemTools: [{ id: 'fixture-attach', title: 'Attach fixture', executableNames: [executable] }],
            providerCliAttach: {
                commandToolIds: ['fixture-attach'], resolveCommandToolId: () => 'fixture-attach',
                resolveTarget: resolveOpenCodeAttachTarget, createArgs: createOpenCodeAttachArgs,
                resolveReachability: resolveOpenCodeAttachReachability,
                ...(declared ? { managedServiceAccess: {
                    credentialEnvironmentKey: 'OPENCODE_SERVER_PASSWORD',
                    resolveTargetBaseUrl: (target: { baseUrl?: string }) => target.baseUrl ?? null,
                } } : {}),
            },
        });
        const metadata = { path: '/repo', runtimeDescriptorV1: buildOpenCodeAgentRuntimeDescriptorV1({
            backendMode: 'server', providerSessionId: 'ses-exact-parent',
            serverBaseUrl: 'http://127.0.0.1:4096', serverBaseUrlExplicit: true,
        }) };
        try {
            const attach = (await hooks.resolveHostAgentRuntimeSurfaces?.())?.attach;
            const availability = await attach?.evaluateAvailability?.({
                operation: 'attach', sessionId: 'session-one', metadata, depth: 'live', hasLocalAttachmentInfo: true,
            });
            expect(availability?.available).toBe(!declared);
            const result = await attach?.attach({ sessionId: 'session-one', metadata });
            expect(result?.ok).toBe(!declared);
            expect(existsSync(log)).toBe(!declared);
            expect(http.mock.calls.length).toBe(declared ? 0 : 1);
        } finally {
            vi.unstubAllGlobals();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('uses the settings-selected declared tool for both version probing and attach spawn', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-provider-attach-tool-selection-'));
        const stableLog = join(root, 'stable.log');
        const v2Log = join(root, 'v2.log');
        const stable = writeExecutableShimSync({
            dir: root,
            fileName: process.platform === 'win32' ? 'opencode-stable.cmd' : 'opencode-stable',
            contents: process.platform === 'win32'
                ? `@echo off\necho stable:%*>>"${stableLog}"\nif "%1"=="--version" echo 1.18.25`
                : `#!/bin/sh\nprintf 'stable:%s\\n' "$*" >> '${stableLog}'\nif [ "$1" = "--version" ]; then printf 1.18.25; fi`,
        });
        const v2 = writeExecutableShimSync({
            dir: root,
            fileName: process.platform === 'win32' ? 'opencode-v2.cmd' : 'opencode-v2',
            contents: process.platform === 'win32'
                ? `@echo off\necho v2:%*:%EXACT_SERVER_PASSWORD%:%CANONICAL_PASSWORD%>>"${v2Log}"\nif "%1"=="--version" echo 2.0.15`
                : `#!/bin/sh\nprintf 'v2:%s:%s:%s\\n' "$*" "$EXACT_SERVER_PASSWORD" "$CANONICAL_PASSWORD" >> '${v2Log}'\nif [ "$1" = "--version" ]; then printf 2.0.15; fi`,
        });
        const resolveManagedServiceSessionClientAccess = vi.fn(async () => ({
            baseUrl: 'http://127.0.0.1:4096/',
            request: async () => ({ ok: true }),
            childEnvironment: Object.freeze({
                EXACT_SERVER_PASSWORD: 'exact-host-owned-password',
            }),
        }));
        const hooks = projectAgentProviderCliAttachCatalogEntry({
            agentId: 'opencode',
            pluginId: 'happier.agent.opencode',
            localAgentId: 'opencode',
            resolveManagedServiceSessionClientAccess,
            resolvePluginSettings: async () => ({ account: { opencodeCliGeneration: 'v2' } }),
            systemTools: [
                { id: 'opencode-cli-stable', title: 'Stable', executableNames: [stable] },
                { id: 'opencode-cli-v2', title: 'V2', executableNames: [v2] },
            ],
            providerCliAttach: {
                commandToolIds: ['opencode-cli-stable', 'opencode-cli-v2'],
                resolveCommandToolId: ({ accountSettings }) => (
                    accountSettings?.opencodeCliGeneration === 'v2'
                        ? 'opencode-cli-v2'
                        : 'opencode-cli-stable'
                ),
                cliVersionArgs: ['--version'],
                managedServiceAccess: {
                    credentialEnvironmentKey: 'EXACT_SERVER_PASSWORD',
                    credentialEnvironmentAliases: ['CANONICAL_PASSWORD'],
                    resolveTargetBaseUrl: (target) => target.baseUrl ?? null,
                },
                resolveTarget: () => ({
                    ok: true,
                    value: { baseUrl: 'http://127.0.0.1:4096/' },
                }),
                createArgs: (_target, host) => ['attach', `--observed-version=${host.cliVersion ?? ''}`],
                resolveReachability: () => null,
            },
        });

        try {
            const attach = (await hooks.resolveHostAgentRuntimeSurfaces?.())?.attach;
            await expect(attach?.attach({ sessionId: 'session-v2', metadata: {} }))
                .resolves.toEqual({ ok: true, value: { exitCode: 0 } });
            expect(readFileSync(v2Log, 'utf8')).toBe(
                'v2:--version:exact-host-owned-password:exact-host-owned-password\n'
                + 'v2:attach --observed-version=2.0.15:exact-host-owned-password:exact-host-owned-password\n',
            );
            expect(existsSync(stableLog)).toBe(false);
            expect(resolveManagedServiceSessionClientAccess).toHaveBeenCalledWith({
                pluginId: 'happier.agent.opencode',
                sessionId: 'session-v2',
                contributionId: 'happier.agent.opencode/agents/opencode',
                targetBaseUrl: 'http://127.0.0.1:4096/',
                environmentKey: 'EXACT_SERVER_PASSWORD',
            });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('prepares an own-terminal attach with the OpenCode 2 program outside PATH', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-opencode-own-terminal-'));
        const windows = process.platform === 'win32';
        const executable = writeExecutableShimSync({
            dir: root, fileName: windows ? 'opencode.cmd' : 'opencode',
            contents: windows ? '@echo 2.6.7' : '#!/bin/sh\nprintf "2.6.7\n"',
        });
        vi.stubEnv('PATH', join(root, 'empty'));
        vi.stubEnv('HAPPIER_OPENCODE_PATH', executable);
        try {
            const manifest = PluginManifestV2Schema.parse(OPENCODE_MANIFEST);
            const agent = manifest.contributes.agents[0];
            if (!agent?.cli) throw new Error('Expected the OpenCode CLI declaration');
            const hooks = projectAgentProviderCliAttachCatalogEntry({
                agentId: 'opencode', pluginId: manifest.id, localAgentId: agent.id,
                agentCliSystemTool: agent.catalog?.agentCliSystemTool,
                runtimeSpec: projectNativeAgentCliRuntimeDescriptor({ agentId: 'opencode', pluginId: manifest.id,
                    title: agent.title, cli: agent.cli }),
                systemTools: manifest.contributes.systemTools,
                providerCliAttach: {
                    commandToolIds: [OPEN_CODE_V2_SYSTEM_TOOL_ID],
                    resolveCommandToolId: ({ accountSettings }) => resolveOpenCodeSystemToolId(accountSettings?.opencodeCliGeneration),
                    cliVersionArgs: ['--version'],
                    resolveTarget: resolveOpenCodeAttachTarget, createArgs: createOpenCodeAttachArgs,
                    resolveReachability: resolveOpenCodeAttachReachability,
                },
                resolvePluginSettings: async () => ({ account: { opencodeCliGeneration: 'v2' } }),
            });
            const attach = (await hooks.resolveHostAgentRuntimeSurfaces?.())?.attach;
            if (!isHostProviderCliAttachSurface(attach)) throw new Error('Expected the host attach surface');
            const baseUrl = 'http://127.0.0.1:4096/';
            await expect(attach.prepareInvocation({ sessionId: 'session-v2', metadata: { path: root,
                runtimeDescriptorV1: buildOpenCodeAgentRuntimeDescriptorV1({
                    backendMode: 'server', providerSessionId: 'native-session',
                    serverBaseUrl: baseUrl, serverBaseUrlExplicit: true,
                }),
            } })).resolves.toMatchObject({ ok: true, value: { invocation: {
                command: executable, args: ['--server', baseUrl, '--session', 'native-session', root],
            } } });
        } finally {
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    });

    it.each(['settings', 'agentCli'] as const)('starts the program an open Session finds for its own user, not one of this process (%s)', async selection => {
        const memberProgram = '/var/lib/happier/members/person/.happier/tools/opencode';
        const resolveSystemTool = vi.fn<HostAgentNativeLaunchAuthority['resolveSystemTool']>(async request => ({
            executable: { kind: 'systemTool', id: request.toolId }, executablePath: memberProgram,
            command: memberProgram, args: ['--member'],
        }));
        // The daemon answers for the Session's user; nothing here can read that user's folder.
        const nativeLaunchAuthority: HostAgentNativeLaunchAuthority = {
            signal: new AbortController().signal, admit: async () => {}, resolveSystemTool,
            authorize: async () => { throw new Error('Preparation starts nothing'); },
        };
        const hooks = projectAgentProviderCliAttachCatalogEntry({
            agentId: 'opencode', pluginId: 'happier.agent.opencode', localAgentId: 'opencode',
            agentCliSystemTool: { toolId: 'opencode-cli' },
            systemTools: [{ id: 'opencode-cli-v2', title: 'V2', executableNames: ['not-installed-here'] }],
            providerCliAttach: {
                ...(selection === 'settings' ? { commandToolIds: ['opencode-cli-v2'], resolveCommandToolId: () => 'opencode-cli-v2' } : {}),
                resolveTarget: () => ({ ok: true, value: {} }), createArgs: () => ['attach'], resolveReachability: () => null,
            },
        });
        const attach = (await hooks.resolveHostAgentRuntimeSurfaces?.())?.attach;
        if (!isHostProviderCliAttachSurface(attach)) throw new Error('Expected the host attach surface');
        await expect(attach.prepareInvocation({ sessionId: 'member-session', metadata: {}, nativeLaunchAuthority }))
            .resolves.toMatchObject({ ok: true, value: { invocation: { command: memberProgram, args: ['--member', 'attach'] } } });
        expect(resolveSystemTool.mock.calls.map(([request]) => request.toolId))
            .toEqual([selection === 'settings' ? 'opencode-cli-v2' : 'opencode-cli']);
    });

    it('binds the host fallback reader to the exact plugin contribution and Session', async () => {
        const resolveManagedServiceSessionBaseUrl = vi.fn(async () => (
            'http://127.0.0.1:49197'
        ));
        const hooks = projectAgentProviderCliAttachCatalogEntry({
            agentId: 'opencode',
            pluginId: 'happier.agent.opencode',
            localAgentId: 'opencode',
            resolveManagedServiceSessionBaseUrl,
            providerCliAttach: {
                resolveTarget: ({ fallbackServerBaseUrl }) => {
                    const baseUrl = fallbackServerBaseUrl;
                    return baseUrl
                        ? { ok: true, value: { baseUrl } }
                        : { ok: false, reason: 'missing server URL' };
                },
                createArgs: (target) => ['attach', target.baseUrl],
                resolveReachability: () => null,
            },
        });
        const attach = (await hooks.resolveHostAgentRuntimeSurfaces?.())?.attach;

        await expect(attach?.evaluateAvailability?.({
            operation: 'attach',
            sessionId: 'happier-session',
            metadata: {},
            depth: 'metadata',
            hasLocalAttachmentInfo: true,
        })).resolves.toEqual({ available: true });
        expect(resolveManagedServiceSessionBaseUrl).toHaveBeenCalledWith({
            pluginId: 'happier.agent.opencode',
            sessionId: 'happier-session',
            contributionId: 'happier.agent.opencode/agents/opencode',
        });
    });
});
