import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { accountSettingsParse } from '@happier-dev/protocol';
import { runToolsScript } from './toolsRun';
import { resolveCustomHappierToolsContext } from '@/agent/tools/happierTools/customMcp/resolveCustomHappierToolsContext';
import * as materializeModule from '@/mcp/servers/materializeMcpServerConfigRecord';
import * as executionSourceModule from '@/mcp/runtime/mcpExecutionSource';
import * as secretReadModule from '@/settings/secrets/savedSecretCatalogRead';
import * as resolveSessionCapabilitiesModule from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import * as resolveSkillsModule from '@/agent/skills/resolveAgentSkillsCapability';
import * as capabilityApplyFactsModule from '@/session/runtime/capabilityApplyFacts';
import * as prepareSkillPlanModule from '@/prompts/skills/runtime/prepareSessionSkillPlan';
import * as resolveSessionTransportModule from '@/session/services/resolveSessionTransportContext';
import * as ensureCliActionPolicyModule from '@/session/actions/ensureCliActionPolicySettings';
import * as daemonControlClientModule from '@/daemon/controlClient';
import { callBuiltInHappierTool, openCliHappierToolActionHarness } from '@/agent/tools/happierTools/callBuiltInHappierTool';
import { resolveSessionMcpPreview } from '@/mcp/preview/resolveSessionMcpPreview';

describe('Tools CLI & Preview cost contracts (CM2-B6, CM2-B9, CM2-B10)', () => {
    it('reads script file before calling connect in runToolsScript (1 -> 0 connect on missing file)', async () => {
        const connect = vi.fn(async () => ({
            execute: async () => ({ ok: true as const, result: null }),
            close: async () => undefined,
        }));
        const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(
            ((_chunk: unknown, encodingOrCb?: unknown, cb?: unknown) => {
                const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
                if (typeof callback === 'function') (callback as () => void)();
                return true;
            }) as typeof process.stdout.write,
        );
        const prevExitCode = process.exitCode;
        try {
            await runToolsScript({
                argv: ['/nonexistent/path/that/does/not/exist/script-perf.js'],
                connect,
            });
            expect(connect).toHaveBeenCalledTimes(0);
        } finally {
            process.exitCode = prevExitCode;
            stdoutSpy.mockRestore();
        }
    });

    it('filters to onlyServerName in resolveCustomHappierToolsContext (5 -> 1 materialized servers)', async () => {
        const now = Date.now();
        const servers = Array.from({ length: 5 }, (_, idx) => ({
            id: `srv_${idx + 1}`,
            name: `server_${idx + 1}`,
            transport: 'stdio' as const,
            stdio: { command: process.execPath, args: ['-v'] },
            env: {},
            createdAt: now,
            updatedAt: now,
        }));
        const bindings = servers.map((srv, idx) => ({
            id: `bind_${idx + 1}`,
            serverId: srv.id,
            enabled: true,
            target: { t: 'allMachines' as const },
            createdAt: now,
            updatedAt: now,
        }));
        const settings = accountSettingsParse({});
        const credentials = {
            token: 'tok-only-server',
            encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(2) },
        };
        const snapshot = {
            source: 'none' as const,
            scopeKey: 'scope-only-server',
            settings,
            settingsVersion: 1,
            loadedAtMs: now,
            settingsSecretsReadKeys: [],
            whenRefreshed: null,
            mcpServerCatalog: {
                status: 'ready' as const,
                authority: 'active' as const,
                revision: 1,
                catalog: { v: 1 as const, strictMode: false, servers, bindings },
                diagnostics: [],
            },
        };
        const operationContext = {
            credentials,
            serverHttpBaseUrl: 'http://127.0.0.1:9999',
            isCurrent: async () => true,
            readSnapshot: () => snapshot,
        };

        const execSourceSpy = vi.spyOn(executionSourceModule, 'assertMcpStdioExecutionSupported')
            .mockImplementation(async (source) => source);
        const secretSpy = vi.spyOn(secretReadModule, 'readSavedSecretMaterializerForOperation').mockResolvedValue({
            materializer: { resolve: () => ({ status: 'missing' as const, reference: '' }) },
            snapshot,
        } as never);
        const materializeSpy = vi.spyOn(materializeModule, 'materializeMcpServerConfigRecord').mockImplementation(
            async (params) => ({
                mcpServers: Object.fromEntries(
                    Object.keys(params.resolved.serversByName).map((name) => [name, { command: process.execPath, args: ['-v'] }]),
                ),
                warnings: [],
                cleanup: () => undefined,
                sanitizeDiagnosticText: (v) => v,
                createDiagnosticStreamingSanitizer: () => ({
                    push: (chunk) => String(chunk),
                    flush: () => '',
                    pushBytes: (chunk) => chunk,
                    flushBytes: () => new Uint8Array(),
                }),
            }),
        );

        try {
            const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
            const realScopeKey = resolveAccountSettingsScopeKey(credentials);
            snapshot.scopeKey = realScopeKey;

            const result = await resolveCustomHappierToolsContext({
                credentials,
                accountSettingsSnapshot: snapshot as never,
                operationContext: operationContext as never,
                machineId: 'mach-1',
                directory: '/workspace',
                onlyServerName: 'server_3',
                readExecutionSource: async () => ({ kind: 'custodian' }) as never,
            });

            expect(materializeSpy).toHaveBeenCalledTimes(1);
            const passedNames = Object.keys(materializeSpy.mock.calls[0]![0].resolved.serversByName);
            expect(passedNames).toEqual(['server_3']);
            expect(Object.keys(result.mcpServers)).toEqual(['server_3']);
        } finally {
            execSourceSpy.mockRestore();
            secretSpy.mockRestore();
            materializeSpy.mockRestore();
        }
    });

    it('overlaps resolveSessionCapabilitiesForDirectory, resolveAgentNativeSkillDirectories, and resolveCapabilityApplyAgentFacts in resolveSessionMcpPreview (3 -> 1)', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        let arrived = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const track = async <T>(value: T): Promise<T> => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            arrived += 1;
            if (arrived === 3) {
                releaseBarrier();
            }
            await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 200))]);
            inFlight -= 1;
            return value;
        };

        const capsSpy = vi.spyOn(resolveSessionCapabilitiesModule, 'resolveSessionCapabilitiesForDirectory').mockImplementation(
            (() => track({
                directory: '/workspace',
                strictMode: false,
                selectedServersByName: {},
                itemsByName: {},
                mcp: { strictMode: false, items: [] },
                skills: { items: [], selected: [] },
            })) as never,
        );
        const dirsSpy = vi.spyOn(resolveSkillsModule, 'resolveAgentNativeSkillDirectories').mockImplementation(
            () => track([]),
        );
        const factsSpy = vi.spyOn(capabilityApplyFactsModule, 'resolveCapabilityApplyAgentFacts').mockImplementation(
            () => track({ supportsRuntimeReload: false, supportsMcpReload: false, supportsSkillsReload: false } as never),
        );
        const planSpy = vi.spyOn(prepareSkillPlanModule, 'prepareSessionSkillPlan').mockResolvedValue({
            plan: { plan: 'none', items: [], nativeDisables: [], diagnostics: [] },
        } as never);

        try {
            const res = await resolveSessionMcpPreview({
                settings: { v: 1, strictMode: false, servers: [], bindings: [] },
                machineId: 'mach-1',
                directory: '/workspace',
                agentId: 'claude',
                detectedServers: [],
                skillLibrary: {
                    inventory: [],
                    artifacts: {} as never,
                    rules: [],
                },
            });

            expect(res.ok).toBe(true);
            expect(maxInFlight).toBe(3);
        } finally {
            capsSpy.mockRestore();
            dirsSpy.mockRestore();
            factsSpy.mockRestore();
            planSpy.mockRestore();
        }
    });

    it('dynamically imports ./toolsSessionMcp in tools.ts instead of statically importing it (CM2-B10)', async () => {
        const source = await readFile(resolve(__dirname, 'tools.ts'), 'utf8');
        // Must not have a runtime static value import from './toolsSessionMcp' (type-only import is fine).
        const staticValueImport = /^\s*import\s+(?!type\b)[^;]*from\s+['"]\.\/toolsSessionMcp['"]/m;
        expect(staticValueImport.test(source)).toBe(false);
        expect(source).toContain("import('./toolsSessionMcp')");
    });

    it('skips redundant ensureCliActionPolicySettings when openCliHappierToolActionHarness receives pre-bootstrapped accountSettings (2 -> 1)', async () => {
        const ensurePolicySpy = vi.spyOn(ensureCliActionPolicyModule, 'ensureCliActionPolicySettings').mockResolvedValue(undefined);
        const catalogSpy = vi.spyOn(daemonControlClientModule, 'readDaemonPluginCatalog').mockResolvedValue({
            kind: 'unavailable',
            code: 'daemon_unavailable',
        });
        try {
            const harness = await openCliHappierToolActionHarness({
                credentials: {
                    token: 'tok-dedupe',
                    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(5) },
                },
                rawSession: { machineId: 'm1', path: '/workspace' },
                accountSettings: accountSettingsParse({}),
            } as never);
            expect(harness.ok).toBe(true);
            expect(ensurePolicySpy).toHaveBeenCalledTimes(0);
        } finally {
            ensurePolicySpy.mockRestore();
            catalogSpy.mockRestore();
        }
    });

    it('overlaps resolveSessionTransportContext, ensureCliActionPolicySettings, and readDaemonPluginCatalog in callBuiltInHappierTool (3 -> 1)', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        let arrived = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const track = async <T>(value: T): Promise<T> => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            arrived += 1;
            if (arrived === 3) {
                releaseBarrier();
            }
            await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 200))]);
            inFlight -= 1;
            return value;
        };

        const transportSpy = vi.spyOn(resolveSessionTransportModule, 'resolveSessionTransportContext').mockImplementation(
            () => track({
                ok: true as const,
                sessionId: 'sess-parallel-1',
                mode: 'plain' as const,
                ctx: null,
                rawSession: { id: 'sess-parallel-1', machineId: 'm1', path: '/workspace' },
                accountEncryptionCurrentness: { mode: 'plain' as const },
            } as never),
        );
        const policySpy = vi.spyOn(ensureCliActionPolicyModule, 'ensureCliActionPolicySettings').mockImplementation(
            () => track(undefined),
        );
        const catalogSpy = vi.spyOn(daemonControlClientModule, 'readDaemonPluginCatalog').mockImplementation(
            () => track({ kind: 'unavailable' as const, code: 'daemon_unavailable' }),
        );

        try {
            const res = await callBuiltInHappierTool({
                credentials: {
                    token: 'tok-parallel',
                    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(6) },
                },
                sessionId: 'sess-parallel-1',
                toolName: 'action_spec_search',
                args: {},
                surface: 'cli',
            });
            expect(maxInFlight).toBe(3);
            expect(res).toBeDefined();
        } finally {
            transportSpy.mockRestore();
            policySpy.mockRestore();
            catalogSpy.mockRestore();
        }
    });
});
