import { createCliActionInventoryDeps } from '@/session/actions/cliActionDeps/createCliActionInventoryDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import axios from 'axios';

import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { CODEX_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/codex/src/agent/lifecycle/preflight/sessionControls';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { invokeCliPreflightMethod } from './agentPreflight';
import { preflightCatalogEntryFixture } from './preflightSessionControlsProbeAdapter.testkit';
import { createExternalConnectedAccountForegroundFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { reloadConfiguration } from '@/configuration';
import type { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { AgentInventoryProbeInputSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { createCapabilitiesService } from '@/capabilities/service';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, rm: vi.fn(actual.rm) };
});

afterAll(async () => { await pluginReloadController.shutdown(); });

describe('native Agent preflight home directory intent', () => {
    it('never returns native models for a Cursor Cloud descriptor without an admitted Cloud catalog', async () => {
        const projected = projectAgentPreflightSessionControlsCatalogEntry({
            agentId: 'cursor', systemTools: [],
            preflightSessionControls: { probeModels: async () => ({ source: 'dynamic', availableModels: [
                { id: 'native-only-fixture', name: 'Native fixture' },
            ] }) },
            retirementSignal: new AbortController().signal, isCurrent: () => true,
        });
        const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
        if (!adapter) throw new Error('Missing real model preflight adapter');
        const result = await invokeCliPreflightMethod('cursor', 'probeModels', {
            bypassCache: true,
            runtimeDescriptorV1: { v: 1, agentId: 'cursor', agent: { source: 'cloud', savedEnvironmentId: 'fixture-environment' } },
        }, {
            agentCatalogEntry: preflightCatalogEntryFixture('cursor', adapter),
            accountContext: { credentials: null, accountSettings: null },
        }, {});
        expect(result).toMatchObject({ ok: false, error: { code: 'cloud_model_catalog_unavailable' } });
        expect(JSON.stringify(result)).not.toContain('native-only-fixture');
    });

    it('returns a typed sign-in refusal from the Codex app-server model probe', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-codex-model-auth-')));
        try {
            const script = join(root, 'codex-models.mjs');
            await writeFile(script, `
                import { createInterface } from 'node:readline';
                import { existsSync } from 'node:fs';
                for await (const line of createInterface({ input: process.stdin })) {
                    const { id, method } = JSON.parse(line);
                    if (id === undefined) continue;
                    const error = method === 'model/list' && existsSync(new URL('./signed-out', import.meta.url))
                        ? { code: -32000, message: 'Private native detail', data: { code: 'authentication_required' } }
                        : undefined;
                    const result = method === 'model/list' ? { data: [{ id: 'fixture-model', displayName: 'Fixture model' }] }
                        : method === 'config/read' ? { config: { model: 'configured-model', privateSetting: 'Private configuration' } }
                            : { data: [] };
                    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\\n');
                }
            `);
            const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
            const executable = writeExecutableShimSync({
                dir: root,
                fileName: process.platform === 'win32' ? 'codex-fixture.cmd' : 'codex-fixture',
                contents: process.platform === 'win32'
                    ? `@echo off\r\n"${process.execPath}" "${script}"\r\n`
                    : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)}\n`,
            });
            vi.stubEnv('HAPPIER_CODEX_PATH', executable);
            const projected = projectAgentPreflightSessionControlsCatalogEntry({
                agentId: 'codex', systemTools: [{ id: 'codex-cli', title: 'Codex fixture', executableNames: [executable] }],
                preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS,
                retirementSignal: new AbortController().signal, isCurrent: () => true,
            });
            const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
            if (!adapter) throw new Error('Missing Codex preflight adapter');
            const probe = async (cwd: string, params: Record<string, unknown> = { bypassCache: true }) =>
                await invokeCliPreflightMethod('codex', 'probeModels', { cwd, ...params }, {
                agentCatalogEntry: preflightCatalogEntryFixture('codex', adapter),
                accountContext: { credentials: null, accountSettings: null },
            }, {});
            expect(await probe(root)).toMatchObject({ ok: true, result: { source: 'dynamic',
                availableModels: expect.arrayContaining([expect.objectContaining({ id: 'fixture-model' })]),
            } });
            // The ordinary cache above knows the catalog, but it has no project configuration observation.
            const inspected = await probe(root, { includeConfiguredDefaultModel: true });
            expect(inspected).toMatchObject({ ok: true, result: { source: 'dynamic',
                configuredDefaultModel: { cwd: root, modelId: 'configured-model' },
            } });
            expect(JSON.stringify(inspected)).not.toContain('Private configuration');
            expect(await probe(root, {})).not.toHaveProperty('result.configuredDefaultModel');
            expect(await probe(join(root, 'missing-folder'), { includeConfiguredDefaultModel: true }))
                .not.toHaveProperty('result.configuredDefaultModel');
            await writeFile(join(root, 'signed-out'), '');
            const coldWorkspace = join(root, 'cold-workspace');
            await mkdir(coldWorkspace);
            const response = await probe(coldWorkspace);
            expect(response.ok).toBe(true);
            if (!response.ok) throw new Error('Missing model observation');
            expect(AgentModelsProbeObservationSchema.parse(response.result)).toMatchObject({
                source: 'unavailable', availableModels: [], refreshError: true, failureCause: {
                    phase: 'authentication', code: 'agent_signed_out', failureReason: 'authentication_required',
                    actionCause: { phase: 'codex.models.list' },
                },
            });
            expect(JSON.stringify(response)).not.toContain('Private native detail');
        } finally {
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    }, 60_000);

    it('retains a declared native model diagnostic through the Session observation owner', async () => {
        const projected = projectAgentPreflightSessionControlsCatalogEntry({ agentId: 'opencode', systemTools: [],
            preflightSessionControls: { probeModels: async () => ({ availableModels: [], source: 'unavailable', refreshError: true,
                failureCause: { phase: 'codex.models.list', errorClass: 'TypeError', errorCode: null, httpStatus: 429 },
            }) }, retirementSignal: new AbortController().signal, isCurrent: () => true,
        });
        const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
        if (!adapter) throw new Error('Missing real model preflight adapter');
        const result = await invokeCliPreflightMethod('opencode', 'probeModels', { bypassCache: true }, {
            agentCatalogEntry: preflightCatalogEntryFixture('opencode', adapter),
            accountContext: { credentials: null, accountSettings: null },
        }, {});
        expect(result).toMatchObject({ ok: true, result: { source: 'unavailable', failureCause: {
            phase: 'client_start', httpStatus: 429,
            actionCause: { phase: 'codex.models.list', errorClass: 'TypeError', errorCode: null, httpStatus: 429 },
        } } });
    });

    it('expands the default home in the executing process and preserves an explicit directory', async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-home-')));
        const nativeHome = join(root, 'native-home');
        const explicitDirectory = join(root, 'explicit-project');
        await mkdir(nativeHome);
        await mkdir(explicitDirectory);
        const script = join(root, 'probe.cjs');
        await writeFile(script, 'process.stdout.write(process.cwd());');
        const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
        const executable = writeExecutableShimSync({
            dir: root,
            fileName: process.platform === 'win32' ? 'native.cmd' : 'native',
            contents: process.platform === 'win32'
                ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
        });
        // HOME is the OS boundary already selected by the native worker. The
        // real preflight dispatcher, catalog, Exec owner and process stay live.
        vi.stubEnv('HOME', nativeHome);
        vi.stubEnv('USERPROFILE', nativeHome);
        try {
            const projected = projectAgentPreflightSessionControlsCatalogEntry({
                agentId: 'opencode',
                systemTools: [{ id: 'native-cwd', title: 'Native cwd', executableNames: [executable] }],
                preflightSessionControls: {
                    models: {
                        command: { toolId: 'native-cwd', args: [] },
                        parseOutput: (result) => [{ id: 'observed-cwd', name: result.stdout.trim() }],
                    },
                },
                retirementSignal: new AbortController().signal,
                isCurrent: () => true,
            });
            const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
            if (!adapter) throw new Error('Missing real native preflight adapter');
            const catalogEntry = preflightCatalogEntryFixture('opencode', adapter);
            const probe = async (cwd: string) => await invokeCliPreflightMethod(
                'opencode', 'probeModels', { cwd, bypassCache: true },
                { agentCatalogEntry: catalogEntry, accountContext: { credentials: null, accountSettings: null } }, {},
            );
            // Discriminates home expansion from blindly replacing every cwd.
            expect(await probe(explicitDirectory)).toMatchObject({ ok: true, result: {
                source: 'dynamic', availableModels: expect.arrayContaining([{ id: 'observed-cwd', name: explicitDirectory }]),
            } });
            expect(await probe('~')).toMatchObject({ ok: true, result: {
                source: 'dynamic', availableModels: expect.arrayContaining([{ id: 'observed-cwd', name: nativeHome }]),
            } });
        } finally {
            vi.unstubAllEnvs();
            await rm(root, { recursive: true, force: true });
        }
    }, 60_000);
    it.each(['files_ambient', 'files_explicit', 'files_models', 'environment', 'native', 'prepared', 'refused', 'passive'] as const)(
        'uses the selected materialization environment in native preflight (%s)', async (mode) => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-preflight-account-env-')));
        const observed = join(root, 'observed.json');
        const nativeHome = join(root, 'native-home');
        await mkdir(nativeHome);
        vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'home'));
        vi.stubEnv('HAPPIER_SERVER_URL', 'https://preflight-account.example.test');
        vi.stubEnv('ACME_NATIVE_HOME', nativeHome);
        vi.stubEnv('ACME_TOKEN', 'fake-ambient-token');
        reloadConfiguration();
        const accountHttp = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            if (new URL(url).pathname.endsWith('/qualified/accounts')) return { status: 200, data: {
                service: { pluginId: 'acme.preflight-account', localId: 'credential' },
                accounts: [{ ref: { service: { pluginId: 'acme.preflight-account', localId: 'credential' }, accountId: 'selected-account' },
                    status: 'connected', authenticationModeId: 'fixture', revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_abcdefghijklmnopqrstuv', configurationRevision: null, configurationReady: true,
                    displayName: 'Selected Account', scopes: [] }],
            } };
            throw new Error(`Unexpected preflight HTTP GET ${new URL(url).pathname}`);
        });
        let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
        const auth = new Uint8Array([0, 255, 17, 99]);
        try {
            const account = createExternalConnectedAccountForegroundFixture({
                service: { pluginId: 'acme.preflight-account', localId: 'credential' },
                materializationKinds: mode === 'prepared' ? ['httpHeaders'] : ['files', 'environment'],
                launch: mode === 'prepared' ? undefined : {
                    stateSharingDescriptor: { providerSupportStatus: 'supported',
                        config: { supported: false, modes: [], entries: [] },
                        state: { supported: false, modes: [], entries: [], symlinkUnavailableDegradePolicy: 'degrade_to_isolated' },
                        authIsolation: { mode: 'materialized_home', secretEntries: ['auth.json'] },
                        nativeHome: { environmentKey: 'ACME_NATIVE_HOME', defaultRelativePath: '.acme-native-home', fallbackEnvironmentKeys: ['ACME_TOKEN'] } },
                    environmentUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
                    environmentUnsetUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
                },
                materializeAccount: async ({ request }) => {
                    if (mode === 'refused') throw new TypeError('credential-bearing materialization error');
                    return request.kind === 'httpHeaders'
                    ? { kind: 'httpHeaders', headers: { authorization: 'Bearer fake-selected-token' } }
                    : request.kind === 'environment'
                    ? { kind: 'environment', env: mode === 'environment' || mode === 'passive' ? { ACME_TOKEN: 'fake-selected-token' } : {} }
                    : { kind: 'files', files: mode.startsWith('files_') ? { 'auth.json': auth } : {},
                        ...(mode === 'files_models' ? { modelContextWindows: { 'selected-account-model': 128000, 'not-in-native-catalog': 64000 } } : {}) };
                },
            });
            // A catalog probe selects only the Agent Account. An unrelated gh
            // launch purpose must not join this finite operation's authority.
            const declaredPlugins = account.plugins.map(plugin => mode !== 'environment' || !plugin.manifest.contributes.agents?.length ? plugin : {
                ...plugin, manifest: { ...plugin.manifest, contributes: { ...plugin.manifest.contributes,
                    systemTools: [{ id: 'unselected-gh', title: 'Unselected GitHub CLI', executableNames: ['gh'],
                        connectedAccountLaunch: { purpose: 'github.cli',
                            service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
                            environmentKey: 'GH_TOKEN' } }],
                } },
            });
            const plugins = declaredPlugins.map(plugin => mode !== 'prepared' ? plugin : {
                ...plugin, files: { ...plugin.files,
                'daemon.mjs': String(plugin.files['daemon.mjs']).replace('sessionRunnerFactory:', `preflightSessionControls: {
                    prepareLaunchEnvironment: async ({ environment, connectedAccounts, signal, modelId }) => {
                        if (modelId === undefined) throw Object.assign(new Error('credential-bearing native preparation error'), {
                            code: 'agent_startup_model_reconciliation_failed',
                            details: { failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } },
                        });
                        const binding = await connectedAccounts.getBinding('primary', { signal });
                        const materialized = await connectedAccounts.materialize('primary', {
                            kind: 'httpHeaders', origin: 'https://preflight-account.example.test', headerNames: ['authorization'],
                        }, { signal, expectedAccount: binding.account });
                        return { environment: { ...environment, ACME_TOKEN: materialized.headers.authorization.slice(7) }, commandArgsSuffix: ['--selected-upstream', 'https://native.example.test/v1', '--model', String(modelId)], catalogConfidence: 'account_unverified', dispose() {} };
                    },
                }, sessionRunnerFactory:`) },
            });
            runtime = await createAuthoredAdmittedPluginRuntimeFixture({ plugins,
                happyHomeDir: join(root, 'home'), controller: pluginReloadController, runtimeOptions: { connectedAccounts: account.owner },
                resolveContributes: async happyHomeDir => createResolvedContributionRegistry(await resolvePluginContributes({ happyHomeDir })),
            });
            const { agentId } = account.requestFor(runtime.registry);
            const entry = runtime.registry.contributes.agentDefinitionsById.get(agentId)?.catalogEntry;
            if (!entry) throw new Error('Missing admitted preflight Agent');
            if (mode === 'prepared') expect(entry.preparePreflightLaunchEnvironment).toBeTypeOf('function');
            const script = join(root, 'probe.cjs');
            await writeFile(script, `const fs = require('node:fs'); const home = process.env.ACME_NATIVE_HOME; const auth = home && require('node:path').join(home, 'auth.json'); fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify({ key: process.env.ACME_TOKEN ?? null, home: home ?? null, cwd: process.cwd(), args: process.argv.slice(2), auth: auth && fs.existsSync(auth) ? [...fs.readFileSync(auth)] : null }));`);
            const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
            const executable = writeExecutableShimSync({ dir: root,
                fileName: process.platform === 'win32' ? 'catalog.cmd' : 'catalog',
                contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                    : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
            });
            const projected = projectAgentPreflightSessionControlsCatalogEntry({ agentId,
                systemTools: [{ id: 'native-env', title: 'Native environment', executableNames: [executable] }],
                preflightSessionControls: { catalogs: { command: { toolId: 'native-env', args: [] },
                    parseOutput: () => ({ commands: [], skills: [] }) },
                    ...(mode === 'environment' || mode === 'files_models' ? { models: { command: { toolId: 'native-env', args: [] },
                        parseOutput: () => [{ id: 'selected-account-model', name: 'Selected Account model' },
                            ...(mode === 'files_models' ? [{ id: 'native-only-model', name: 'Native-only model' }] : [])] } } : {}),
                    ...(mode === 'passive' ? { probePassiveRealtimeSetup: async () => { throw new TypeError('private native setup failure'); } } : {}),
                },
                retirementSignal: new AbortController().signal, isCurrent: () => true,
            });
            if (mode === 'prepared') expect.soft(AgentInventoryProbeInputSchema.safeParse({ modelId: 'chosen-native-model' }).success).toBe(true);
            const method = mode === 'passive' ? 'probePassiveRealtimeSetup' : mode === 'environment' || mode === 'files_models' ? 'probeModels' : 'probeCatalogs';
            const probe = (
                additionalBindings: ConnectedServiceBindingsV2['bindingsByServiceId'] = {},
                modelId = mode === 'prepared' ? 'chosen-native-model' : '',
            ) => runWithServerHttpBaseUrl('https://preflight-account.example.test', () => invokeCliPreflightMethod(agentId, method, {
                cwd: root, bypassCache: true,
                ...(modelId ? { modelId } : {}),
                ...(mode === 'files_ambient' ? {} : { environmentVariables: { ACME_TOKEN: 'fake-explicit-token' } }),
                ...(mode === 'native' ? {} : { connectedServices: { v: 2, bindingsByServiceId: {
                    'acme.preflight-account/credential': { source: 'connected', selection: 'profile', profileId: 'selected-account' },
                    ...additionalBindings,
                } } }),
            }, {
                agentCatalogEntry: { ...entry, ...projected }, agentRegistrySnapshot: runtime.registry.contributes,
                accountContext: { credentials: { token: 'fake-account-token', encryption: null }, accountSettings: null },
                // The API is an external transport; the real purpose owner supplies the selected Account.
                createApiClient: async () => ({} as ApiClient), connectedAccountsOwner: account.owner,
                activatePurposeBindings: account.owner.activatePurposeBindings, isAgentRegistryCurrent: () => true,
                createAgentInvocationServices: runtime.registry.createAgentInvocationServices,
                agentRuntimeCacheKey: runtime.registry.readPluginOccurrenceId?.('acme.foreground') ?? undefined,
            }, {}));
            const invokeProbe = (additionalBindings: ConnectedServiceBindingsV2['bindingsByServiceId'] = {}) => {
            const service = createCapabilitiesService({ capabilities: [{
                descriptor: { id: `cli.${agentId}`, kind: 'cli', methods: { [method]: {} } },
                detect: async () => ({}), invoke: () => probe(additionalBindings),
            }], checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
                buildContext: async () => ({ cliSnapshot: null }) });
            return service.invoke({ id: `cli.${agentId}`, method });
            };
            const response = await invokeProbe();
            if (mode === 'files_explicit' || mode === 'prepared') {
                const { rm: realRemove } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
                const materialized = join(root, 'home', 'daemon', 'connected-services', 'materialized');
                const failRemoval = vi.mocked(rm).mockImplementation(async (path, options) => {
                    const [key, ...agentPath] = relative(materialized, String(path)).split(sep);
                    if (options?.recursive && key && key !== '..' && agentPath.join('/') === agentId) {
                        throw Object.assign(new Error('Fixture removal denied'), { code: 'EACCES' });
                    }
                    return await realRemove(path, options);
                });
                try {
                    if (mode === 'files_explicit') {
                        await expect(probe()).resolves.toEqual(response);
                    } else {
                        await expect(probe({}, '')).rejects.toMatchObject({ code: 'agent_startup_model_reconciliation_failed' });
                    }
                } finally {
                    failRemoval.mockImplementation(realRemove);
                }
            }
            if (mode === 'passive') {
                expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { v: 1, status: 'unavailable', failureCause: {
                    phase: 'capabilities.preflight.passive_realtime_setup', errorClass: 'TypeError', errorCode: null, httpStatus: null,
                } } });
                expect(JSON.stringify(response)).not.toContain('private native setup failure');
                return;
            }
            if (mode === 'refused') {
                expect(response).toMatchObject({ ok: false, error: { failureCause: { phase: 'client_start', actionCause: {
                    phase: 'capabilities.preflight.credentials', errorClass: 'TypeError',
                } } } });
                expect(JSON.stringify(response)).not.toContain('credential-bearing');
                return;
            }
            expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
            if (mode === 'files_models') {
                expect(response).toMatchObject({ ok: true, result: {
                    source: 'dynamic',
                    availableModels: expect.arrayContaining([
                        expect.objectContaining({ id: 'selected-account-model', contextWindowTokens: 128000 }),
                        expect.objectContaining({ id: 'native-only-model', name: 'Native-only model' }),
                    ]),
                } });
                expect(response).not.toMatchObject({ result: { availableModels: expect.arrayContaining([
                    expect.objectContaining({ id: 'native-only-model', contextWindowTokens: expect.anything() }),
                ]) } });
                expect(response).not.toMatchObject({ result: { availableModels: expect.arrayContaining([
                    expect.objectContaining({ id: 'not-in-native-catalog' }),
                ]) } });
            }
            if (mode === 'environment') expect(response).toMatchObject({ ok: true, result: {
                source: 'dynamic', availableModels: expect.arrayContaining([{ id: 'selected-account-model', name: 'Selected Account model' }]),
            } });
            if (mode === 'environment') {
                // The same successful Agent model probe must not demand an
                // unrelated saved CLI Account, including brokered Team auth.
                for (const selection of [
                    { source: 'connected', selection: 'profile', profileId: 'unavailable-github-account' },
                    { source: 'team_resource', resourceId: 'github-broker', deliveryMode: 'brokered' },
                ] satisfies ConnectedServiceBindingsV2['bindingsByServiceId'][string][]) {
                    const withUnrelatedTool = await invokeProbe({ 'happier.scm.forge.github/github-account': selection });
                    expect.soft(withUnrelatedTool, JSON.stringify({ selection, response: withUnrelatedTool })).toMatchObject({
                        ok: true, result: { source: 'dynamic', availableModels: expect.arrayContaining([
                            { id: 'selected-account-model', name: 'Selected Account model' },
                        ]) },
                    });
                }
            }
            const environment = JSON.parse(await readFile(observed, 'utf8')) as { key: string | null; home: string | null; cwd: string; args: string[]; auth: number[] | null };
            expect(environment.cwd).toBe(root);
            expect.soft(environment.args).toEqual(mode === 'prepared' ? ['--selected-upstream', 'https://native.example.test/v1', '--model', 'chosen-native-model'] : []);
            if (mode.startsWith('files_')) {
                expect(environment.key).toBeNull();
                expect(environment.home).not.toBe(nativeHome);
                expect(environment.auth).toEqual([...auth]);
            } else {
                expect(environment.key).toBe(mode === 'environment' || mode === 'prepared' ? 'fake-selected-token' : 'fake-explicit-token');
                expect(environment.home).toBe(mode === 'prepared' ? null : nativeHome);
            }
            if (mode === 'prepared') {
                const modelProjection = projectAgentPreflightSessionControlsCatalogEntry({ agentId,
                    systemTools: [{ id: 'native-models', title: 'Native models', executableNames: [executable] }],
                    preflightSessionControls: { models: { command: { toolId: 'native-models', args: [] },
                        parseOutput: () => [{ id: 'ambient-native-model', name: 'Ambient native model' }] } },
                    retirementSignal: new AbortController().signal, isCurrent: () => true,
                });
                for (const modelId of [undefined, 'chosen-native-model']) {
                    const models = await runWithServerHttpBaseUrl('https://preflight-account.example.test', () => invokeCliPreflightMethod(agentId, 'probeModels', {
                        ...(modelId === undefined ? {} : { modelId }),
                        cwd: root, bypassCache: true, connectedServices: { v: 2, bindingsByServiceId: {
                            'acme.preflight-account/credential': { source: 'connected', selection: 'profile', profileId: 'selected-account' },
                        } },
                    }, {
                        agentCatalogEntry: { ...entry, ...modelProjection }, agentRegistrySnapshot: runtime.registry.contributes,
                        accountContext: { credentials: { token: 'fake-account-token', encryption: null }, accountSettings: null },
                        createApiClient: async () => ({} as ApiClient), connectedAccountsOwner: account.owner,
                        activatePurposeBindings: account.owner.activatePurposeBindings, isAgentRegistryCurrent: () => true,
                        createAgentInvocationServices: runtime.registry.createAgentInvocationServices,
                        agentRuntimeCacheKey: runtime.registry.readPluginOccurrenceId?.('acme.foreground') ?? undefined,
                    }, {}));
                    if (modelId === undefined) {
                        expect(models).toMatchObject({ ok: false, error: { failureCause: {
                            phase: 'client_start', failureReason: 'model_selection_required', retryable: false,
                        } } });
                        // The Machine transport carries the real preparation result;
                        // no internal catalog or Action logic is replaced.
                        const inventory = createCliActionInventoryDeps({ token: 'fake-account-token', sessionId: '', mode: 'plain', ctx: null,
                            callMachineAction: async input => input.method === RPC_METHODS.CAPABILITIES_INVOKE ? models
                                : { status: 'error', error: { code: 'provider_catalog_unavailable', retryable: false } },
                        });
                        const actions = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...inventory });
                        expect(await actions.execute('agents.models.list', { machineId: 'fixture-machine', agentId,
                            probe: { connectedServices: { v: 2, bindingsByServiceId: {
                                'acme.preflight-account/credential': { source: 'connected', profileId: 'selected-account' },
                            } } } }, { surface: 'cli', authority: 'present_user' })).toMatchObject({
                            ok: false, errorCode: 'model_selection_required', details: { retryable: false, failureCause: {
                                phase: 'client_start', failureReason: 'model_selection_required', retryable: false,
                            } },
                        });
                    } else {
                        expect(models).toMatchObject({ ok: true, result: { availableModels: [], source: 'unavailable',
                            refreshError: true, cacheable: false, refreshErrorMessage: expect.stringContaining('account_unverified'),
                        } });
                    }
                    expect(JSON.stringify(models)).not.toContain('credential-bearing');
                }
            }
        } finally {
            await runtime?.dispose();
            accountHttp.mockRestore();
            vi.unstubAllEnvs();
            reloadConfiguration();
            await rm(root, { recursive: true, force: true });
        }
    }, 60_000);


});
