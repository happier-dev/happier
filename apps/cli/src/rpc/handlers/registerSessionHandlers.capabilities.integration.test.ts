/**
 * Tests for the checklist-based capabilities RPCs:
 * - capabilities.describe
 * - capabilities.detect
 *
 * These replace legacy detect-cli / detect-capabilities / dep-status.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFilesystemEffectAdmission } from './fileSystem/accessPolicy/filesystemEffectAdmission';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { registerSessionHandlers } from './registerSessionHandlers';
import { chmod, mkdtemp, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type {
    CapabilitiesDescribeResponse,
    CapabilitiesDetectRequest,
    CapabilitiesDetectResponse,
    CapabilitiesInvokeRequest,
    CapabilitiesInvokeResponse,
} from '@happier-dev/protocol';
import { CHECKLIST_IDS, resumeChecklistId } from '@happier-dev/protocol/checklists';
import { CODEX_ACP_DEP_ID } from '@happier-dev/protocol/installables';
import { createEncryptedRpcTestClient } from './encryptedRpc.testkit';
import { reloadConfiguration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

function createTestRpcManager(params?: { scopePrefix?: string }) {
    const scopePrefix = params?.scopePrefix ?? 'machine-test';
    const encryptionKey = new Uint8Array(32).fill(7);
    return createEncryptedRpcTestClient({
        scopePrefix,
        encryptionKey,
        logger: () => undefined,
        // Only the Home's own check of the caller is replaced; this computer's admission is real.
        manager: new RpcHandlerManager({ scopePrefix, encryptionKey, encryptionVariant: 'legacy',
            authorizeRequest: (request) => authorizeMachineRpcRequest(request, {
                machineId: scopePrefix, resolveCustodianAccountId: async () => 'owner',
                resolveInstallationId: () => 'installation', resolveHomeServerIdentityId: async () => 'srv_capabilities_home',
                verifyMachineAdmission: async () => true,
            }) }),
        // The computer's own person asks: these requests read or change this computer.
        callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', role: 'manage',
            machineId: scopePrefix, installationId: 'installation', encryptionMode: 'e2ee' },
        registerHandlers: (manager) => registerSessionHandlers(manager, process.cwd(), {
            filesystemEffectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'srv_capabilities_home' }),
        }),
    });
}

function expectCapabilityData(
    response: CapabilitiesDetectResponse,
    capabilityId: string,
): Readonly<Record<string, unknown>> {
    const entry = response.results[capabilityId as keyof CapabilitiesDetectResponse['results']];
    // A refused read says why in its own error.
    expect(entry?.ok, `${capabilityId}: ${JSON.stringify(entry?.ok ? null : entry)}`).toBe(true);
    if (!entry || !entry.ok || typeof entry.data !== 'object' || entry.data === null) {
        throw new Error(`Expected capability ${capabilityId} to return object data`);
    }
    return entry.data as Readonly<Record<string, unknown>>;
}

describe('registerCommonHandlers capabilities', () => {
    // The daemon always has its plugin runtime applied; the Run list and an Agent's own sign-in check come from it.
    let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    beforeAll(async () => {
        plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [
            'happier.agent.claude', 'happier.agent.codex', 'happier.agent.gemini', 'happier.agent.kiro', 'happier.agent.opencode',
        ] } });
    }, 120_000);
    afterAll(async () => { await plugins?.dispose(); });

    const originalPath = process.env.PATH;
    const originalPathext = process.env.PATHEXT;

    beforeEach(() => {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;

        if (originalPathext === undefined) delete process.env.PATHEXT;
        else process.env.PATHEXT = originalPathext;
    });

    afterEach(() => {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;

        if (originalPathext === undefined) delete process.env.PATHEXT;
        else process.env.PATHEXT = originalPathext;
    });

    it('describes supported capabilities and checklists', async () => {
        const { call } = createTestRpcManager();
        const result = await call<CapabilitiesDescribeResponse, Record<string, never>>(RPC_METHODS.CAPABILITIES_DESCRIBE, {});

        expect(result.protocolVersion).toBe(1);
        expect(result.capabilities.map((c) => c.id)).toEqual(
            expect.arrayContaining(['cli.codex', 'cli.claude', 'cli.gemini', 'cli.opencode', 'tool.tmux', 'tool.windowsTerminal', 'tool.systemTasks', CODEX_ACP_DEP_ID]),
        );
        expect(Object.keys(result.checklists)).toEqual(
            expect.arrayContaining([
                CHECKLIST_IDS.NEW_SESSION,
                CHECKLIST_IDS.MACHINE_DETAILS,
                resumeChecklistId('claude'),
                resumeChecklistId('codex'),
                resumeChecklistId('gemini'),
                resumeChecklistId('opencode'),
            ]),
        );
        expect(result.checklists[resumeChecklistId('codex')].map((r) => r.id)).toEqual(
            expect.arrayContaining(['cli.codex']),
        );
        expect(result.checklists[resumeChecklistId('codex')].map((r) => r.id)).not.toContain(CODEX_ACP_DEP_ID);
        expect(result.capabilities.find((capability) => capability.id === 'tool.plugins')).toMatchObject({
            methods: { create: expect.any(Object), edit: expect.any(Object), changeStatus: expect.any(Object) },
        });
        expect(result.capabilities.find((capability) => capability.id === 'tool.plugins')?.methods).not.toHaveProperty('reload');
    });

    it('detects checklist new-session deterministically from PATH', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-'));
        try {
            const isWindows = process.platform === 'win32';

            const fakeCodex = join(dir, isWindows ? 'codex.cmd' : 'codex');
            const fakeClaude = join(dir, isWindows ? 'claude.cmd' : 'claude');
            const fakeGemini = join(dir, isWindows ? 'gemini.cmd' : 'gemini');
            const fakeOpenCode = join(dir, isWindows ? 'opencode.cmd' : 'opencode');
            const fakeTmux = join(dir, isWindows ? 'tmux.cmd' : 'tmux');
            const fakeWindowsTerminal = join(dir, 'wt.exe');

            await writeFile(
                fakeCodex,
                isWindows
                    ? '@echo off\r\nif "%1"=="--version" (echo codex 1.2.3& exit /b 0)\r\necho ok\r\n'
                    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex 1.2.3"; exit 0; fi\necho ok\n',
                'utf8',
            );
            await writeFile(
                fakeClaude,
                isWindows
                    ? '@echo off\r\nif "%1"=="--version" (echo claude 0.1.0& exit /b 0)\r\necho ok\r\n'
                    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "claude 0.1.0"; exit 0; fi\necho ok\n',
                'utf8',
            );
            await writeFile(
                fakeGemini,
                isWindows
                    ? '@echo off\r\nif "%1"=="--version" (echo gemini 9.9.9& exit /b 0)\r\necho ok\r\n'
                    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gemini 9.9.9"; exit 0; fi\necho ok\n',
                'utf8',
            );
            await writeFile(
                fakeOpenCode,
                isWindows
                    ? '@echo off\r\nif "%1"=="--version" (echo opencode 0.1.48& exit /b 0)\r\necho ok\r\n'
                    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "opencode 0.1.48"; exit 0; fi\necho ok\n',
                'utf8',
            );
            await writeFile(
                fakeTmux,
                isWindows
                    ? '@echo off\r\nif "%1"=="-V" (echo tmux 3.3a& exit /b 0)\r\necho ok\r\n'
                    : '#!/bin/sh\nif [ "$1" = "-V" ]; then echo "tmux 3.3a"; exit 0; fi\necho ok\n',
                'utf8',
            );
            await writeFile(
                fakeWindowsTerminal,
                isWindows ? '@echo off\r\necho ok\r\n' : '#!/bin/sh\necho ok\n',
                'utf8',
            );

            if (!isWindows) {
                await chmod(fakeCodex, 0o755);
                await chmod(fakeClaude, 0o755);
                await chmod(fakeGemini, 0o755);
                await chmod(fakeOpenCode, 0o755);
                await chmod(fakeTmux, 0o755);
                await chmod(fakeWindowsTerminal, 0o755);
            } else {
                process.env.PATHEXT = '.CMD';
            }

            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager();
            const result = await call<CapabilitiesDetectResponse, CapabilitiesDetectRequest>(RPC_METHODS.CAPABILITIES_DETECT, {
                checklistId: CHECKLIST_IDS.NEW_SESSION,
            });

            expect(result.protocolVersion).toBe(1);
            const codexData = expectCapabilityData(result, 'cli.codex');
            expect(codexData.available).toBe(true);
            expect(codexData.resolvedPath).toBe(fakeCodex);

            const claudeData = expectCapabilityData(result, 'cli.claude');
            expect(claudeData.available).toBe(true);
            expect(claudeData.resolvedPath).toBe(fakeClaude);

            const geminiData = expectCapabilityData(result, 'cli.gemini');
            expect(geminiData.available).toBe(true);
            expect(geminiData.resolvedPath).toBe(fakeGemini);

            const openCodeData = expectCapabilityData(result, 'cli.opencode');
            expect(openCodeData.available).toBe(true);
            expect(openCodeData.resolvedPath).toBe(fakeOpenCode);

            const tmuxData = expectCapabilityData(result, 'tool.tmux');
            expect(tmuxData.available).toBe(true);
            expect(tmuxData.resolvedPath).toBe(fakeTmux);

            const windowsTerminalData = expectCapabilityData(result, 'tool.windowsTerminal');
            expect(windowsTerminalData.available).toBe(true);
            expect(windowsTerminalData.resolvedPath).toBe(fakeWindowsTerminal);

            const executionRunsData = expectCapabilityData(result, 'tool.executionRuns');
            expect(executionRunsData.available).toBe(true);
            // voice_agent is gated by build policy + feature decisions; preview policy currently denies voice.agent by default.
            expect(executionRunsData.intents).toEqual(expect.arrayContaining(['review', 'plan', 'delegate', 'memory_hints']));
            expect(executionRunsData.backends).toEqual(
                expect.objectContaining({
                    claude: expect.objectContaining({ available: true }),
                    codex: expect.objectContaining({ available: true }),
                }),
            );
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('supports installing vendor-recipe provider CLIs via capabilities.invoke (dry-run)', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-provider-install-'));
        try {
            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager({ scopePrefix: 'machine-test-provider-install' });
            const result = await call<CapabilitiesInvokeResponse, CapabilitiesInvokeRequest>(RPC_METHODS.CAPABILITIES_INVOKE, {
                id: 'cli.claude',
                method: 'install',
                // Avoid flakiness when the host machine already has Claude installed via any source.
                params: { dryRun: true, skipIfInstalled: false },
            });

            expect(result.ok).toBe(true);
            if (!result.ok) return;

            const okResult = result.result as {
                plan: { agentId: string; binaries: string[] };
                alreadyInstalled: boolean;
                logPath: string | null;
            };
            expect(okResult.plan).toMatchObject({ agentId: 'claude', binaries: ['claude'] });
            expect(typeof okResult.alreadyInstalled).toBe('boolean');
            expect(okResult.logPath).toBeNull();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('preserves explicit update intent through capabilities.invoke and fails when no managed updater exists', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-agent-update-'));
        try {
            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager({ scopePrefix: 'machine-test-agent-update' });
            const result = await call<CapabilitiesInvokeResponse, CapabilitiesInvokeRequest>(RPC_METHODS.CAPABILITIES_INVOKE, {
                id: 'cli.claude',
                method: 'install',
                params: { dryRun: true, intent: 'update', skipIfInstalled: false },
            });

            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect(result.error.code).toBe('update-not-available');
            expect(result.error.message).toContain('No managed update is available');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('leaves changing an Agent\'s software to install jobs, with or without the installer\'s consent flag', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-provider-install-refused-'));
        try {
            // An empty PATH: even an install let through by mistake could not run anything.
            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager({ scopePrefix: 'machine-test-provider-install-refused' });
            for (const params of [{ dryRun: false }, { dryRun: false, allowVendorRecipeExecution: true, skipIfInstalled: false }]) {
                const result = await call<CapabilitiesInvokeResponse, CapabilitiesInvokeRequest>(RPC_METHODS.CAPABILITIES_INVOKE, {
                    id: 'cli.claude', method: 'install', params,
                });
                expect(result).toMatchObject({ ok: false, error: { code: 'unsupported-method' } });
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('returns install-not-available when provider has no auto-install recipe for the selected platform', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-provider-install-missing-recipe-'));
        try {
            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager({ scopePrefix: 'machine-test-provider-install-missing-recipe' });
            const result = await call<CapabilitiesInvokeResponse, CapabilitiesInvokeRequest>(RPC_METHODS.CAPABILITIES_INVOKE, {
                id: 'cli.kiro',
                method: 'install',
                params: { dryRun: true, platform: 'win32' },
            });

            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect(result.error.code).toBe('install-not-available');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('reports declared execution-run backends when requesting only tool.executionRuns', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-execution-runs-'));
        try {
            const isWindows = process.platform === 'win32';

            const fakeCodex = join(dir, isWindows ? 'codex.cmd' : 'codex');
            await writeFile(
                fakeCodex,
                isWindows
                    ? '@echo off\r\nif "%1"=="--version" (echo codex 1.2.3& exit /b 0)\r\necho ok\r\n'
                    : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex 1.2.3"; exit 0; fi\necho ok\n',
                'utf8',
            );

            if (!isWindows) {
                await chmod(fakeCodex, 0o755);
            } else {
                process.env.PATHEXT = '.CMD';
            }

            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager({ scopePrefix: 'machine-test-execution-runs' });
            const result = await call<CapabilitiesDetectResponse, CapabilitiesDetectRequest>(RPC_METHODS.CAPABILITIES_DETECT, {
                requests: [{ id: 'tool.executionRuns' }],
            });

            expect(result.protocolVersion).toBe(1);
            const executionRunsData = expectCapabilityData(result, 'tool.executionRuns');
            expect(executionRunsData.available).toBe(true);
            expect((executionRunsData.backends as any)?.codex?.available).toBe(true);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('supports per-capability params (includeLoginStatus) and skips latest-version checks when onlyIfInstalled=true and not installed', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-cli-capabilities-login-'));
        try {
            const isWindows = process.platform === 'win32';
            const fakeCodex = join(dir, isWindows ? 'codex.cmd' : 'codex');
            await writeFile(
                fakeCodex,
                isWindows
                    ? '@echo off\r\nif \"%1\"==\"login\" if \"%2\"==\"status\" (echo ok& exit /b 0)\r\nif \"%1\"==\"--version\" (echo codex 1.2.3& exit /b 0)\r\necho nope& exit /b 1\r\n'
                    : '#!/bin/sh\nif [ \"$1\" = \"login\" ] && [ \"$2\" = \"status\" ]; then echo ok; exit 0; fi\nif [ \"$1\" = \"--version\" ]; then echo \"codex 1.2.3\"; exit 0; fi\necho nope; exit 1;\n',
                'utf8',
            );
            if (!isWindows) {
                await chmod(fakeCodex, 0o755);
            } else {
                process.env.PATHEXT = '.CMD';
            }
            process.env.PATH = `${dir}`;

            const { call } = createTestRpcManager();
            const result = await call<CapabilitiesDetectResponse, CapabilitiesDetectRequest>(RPC_METHODS.CAPABILITIES_DETECT, {
                requests: [
                    { id: 'cli.codex', params: { includeLoginStatus: true } },
                    { id: CODEX_ACP_DEP_ID, params: { includeLatestVersion: true, onlyIfInstalled: true } },
                ],
            });

            const codexData = expectCapabilityData(result, 'cli.codex');
            expect(codexData).toMatchObject({ isLoggedIn: true });

            const depData = expectCapabilityData(result, CODEX_ACP_DEP_ID);
            expect(depData.installed).toBe(false);
            expect(depData.latestVersionCheck).toBeUndefined();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('exposes systemTasks as a callable daemon capability', async () => {
        const { call } = createTestRpcManager({ scopePrefix: 'machine-test-system-tasks' });

        const detectResult = await call<CapabilitiesDetectResponse, CapabilitiesDetectRequest>(RPC_METHODS.CAPABILITIES_DETECT, {
            requests: [{ id: 'tool.systemTasks' }],
        });
        const systemTasksData = expectCapabilityData(detectResult, 'tool.systemTasks');
        // The whole list is held by toolSystemTasks.test.ts; here the listed kind is started for real.
        expect(systemTasksData).toMatchObject({ available: true,
            kinds: expect.arrayContaining(['relay.runtime.status.v1']), methods: expect.arrayContaining(['start', 'poll']) });

        const startResult = await call<CapabilitiesInvokeResponse, CapabilitiesInvokeRequest>(RPC_METHODS.CAPABILITIES_INVOKE, {
            id: 'tool.systemTasks',
            method: 'start',
            params: {
                spec: {
                    protocolVersion: 1,
                    kind: 'relay.runtime.status.v1',
                    params: {
                        target: { kind: 'local' },
                        mode: 'user',
                        channel: 'stable',
                    },
                },
            },
        });

        expect(startResult.ok).toBe(true);
        if (!startResult.ok) return;

        const startedTaskId = String((startResult.result as { taskId?: unknown }).taskId ?? '');
        expect(startedTaskId).toMatch(/^system-task:/u);

        const expectedStepIds = [
            'relay.status.inspect',
            'relay.status.health',
        ];
        type SystemTasksPollPayload = {
            events: Array<{ stepId?: string }>;
            pendingPrompt: unknown;
            result: null | { ok: boolean; data?: Record<string, unknown> };
        };
        let payload: SystemTasksPollPayload | null = null;
        await vi.waitFor(async () => {
            const pollResult = await call<CapabilitiesInvokeResponse, CapabilitiesInvokeRequest>(RPC_METHODS.CAPABILITIES_INVOKE, {
                id: 'tool.systemTasks',
                method: 'poll',
                params: {
                    taskId: startedTaskId,
                    cursor: 0,
                },
            });
            expect(pollResult.ok).toBe(true);
            if (!pollResult.ok) return;
            payload = pollResult.result as SystemTasksPollPayload;
            expect(payload.pendingPrompt).toBeNull();
            const observedStepIds = payload.events
                .map((event) => event.stepId)
                .filter((stepId): stepId is string => typeof stepId === 'string');
            expect(observedStepIds).toContain('relay.status.inspect');
            expect(observedStepIds.every((stepId) => expectedStepIds.includes(stepId))).toBe(true);
        }, { timeout: 5_000, interval: 50 });

        expect(payload).not.toBeNull();
        const finalResult = (payload as SystemTasksPollPayload | null)?.result;
        if (finalResult) {
            expect(finalResult.ok).toBe(true);
        }
    });

});
