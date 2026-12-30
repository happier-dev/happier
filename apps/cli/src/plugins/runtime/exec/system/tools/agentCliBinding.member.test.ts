import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createNativeInactiveGoalAdapter } from '@/agent/catalog/nativeInactiveSessionControlAdapters';
import { commonRouteParams } from '@/agent/catalog/nativeInactiveSessionControlAdapters.testkit';
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { accessSync } from 'node:fs';
import { build } from 'esbuild';
import { PassThrough, Readable } from 'node:stream';
import { userInfo } from 'node:os';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents';
import { resolveAgentCliManagedCommandPathForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime';
import * as processBoundary from '@happier-dev/cli-common/process';
import { managedJavaScriptRuntimeBinPath } from '@happier-dev/cli-common/agents/managedJavaScriptRuntime';
import { withTempDir } from '@/testkit/fs/tempDir';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { observeAgentIsolationMemberLaunchReadiness, type AgentIsolationReadinessSystem } from '@/daemon/agentIsolation/agentIsolationReadiness';
import { executeAgentLaunchPayload } from '@/daemon/agentIsolation/agentLaunchShim';
import { createAgentCliSystemToolService } from './agentCliBinding';
import { createRunnerDaemonPluginServicesHost } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { authorizeRunnerManagedServiceSupervision } from '@/plugins/runtime/invocation/services/runnerManagedServiceSupervisionAuthorization';
import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { resolveSpawnChildEnvironment, validateSpawnAgentCliLaunch } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { projectBuiltInAgents } from '@/plugins/projection/registry/builtIn/agents';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '@/plugins/projection/registry/sources/generatedBundledPlugins';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-codex/manifest';
import { PluginManifestV2Schema } from '@happier-dev/protocol';

let fixtureRoot: string;
let fixtureBinary: string;
const nativeBoundary = vi.hoisted(() => ({ enabled: false, binary: '', deniedHome: '' }));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, accessSync: (...args: Parameters<typeof actual.accessSync>) => {
        const path = args[0];
        // Model the daemon's EACCES at the OS boundary. The real child process
        // has its own filesystem view and does not inherit this boundary mock.
        if (nativeBoundary.enabled && nativeBoundary.deniedHome && typeof path === 'string'
            && (path === nativeBoundary.deniedHome || path.startsWith(nativeBoundary.deniedHome + '/'))) {
            throw Object.assign(new Error('Member home is private'), { code: 'EACCES' });
        }
        return actual.accessSync(...args);
    } };
});
vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    // The test runner can be inside the jobs slice without access to a systemd user bus.
    return { ...actual, readFile: (...args: Parameters<typeof actual.readFile>) => args[0] === '/proc/self/cgroup'
        ? Promise.resolve('0::/user.slice\n') : actual.readFile(...args) };
});
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => {
        if (nativeBoundary.enabled && Array.isArray(args[1])
            && args[1].at(-2) === nativeBoundary.binary && args[1].at(-1) === 'agent-launch') {
            if (args[0] === 'sudo') {
                const child = actual.spawn(nativeBoundary.binary, ['mapped-agent-launch'], args[2]);
                // Expose loader failures from this secret-free fixture child.
                child.stderr?.pipe(process.stderr);
                return child;
            }
            const commandIndex = args[1].indexOf('--') + 1;
            if (args[1][0] === 'serve' && commandIndex > 0 && args[1][commandIndex] === 'sudo') {
                // A stopped Codex control launches its app server through a real Session holder.
                return actual.spawn(args[0], [...args[1].slice(0, commandIndex), nativeBoundary.binary, 'mapped-agent-launch'], args[2]);
            }
        }
        return actual.spawn(...args);
    } };
});
beforeAll(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'member-cli-native-child-'));
    await mkdir(join(fixtureRoot, 'dist'));
    await mkdir(join(fixtureRoot, 'scripts'));
    await copyFile(resolve('scripts/process_tree.cjs'), join(fixtureRoot, 'scripts/process_tree.cjs'));
    // This dependency uses legacy CommonJS escapes that cannot enter an ESM
    // bundle. Keep its real, dependency-free package beside the disposable child.
    await cp(dirname(createRequire(import.meta.url).resolve('qrcode-terminal/package.json')),
        join(fixtureRoot, 'node_modules', 'qrcode-terminal'), { recursive: true });
    fixtureBinary = join(fixtureRoot, 'dist', 'happier.mjs');
    await build({ entryPoints: [resolve('src/testkit/process/agentIsolationRealUidChild.ts')],
        outfile: fixtureBinary, bundle: true, platform: 'node', format: 'esm', target: 'node22',
        external: ['*.node', 'qrcode-terminal'], conditions: ['happier-source'], tsconfig: resolve('tsconfig.json'),
        banner: { js: `#!${process.execPath}\nimport { createRequire as fixtureRequire } from 'node:module'; const require = fixtureRequire(import.meta.url);` }, logLevel: 'silent' });
    await chmod(fixtureBinary, 0o755);
});
afterAll(async () => { await rm(fixtureRoot, { recursive: true, force: true }); });

function memberLaunch(home: string) {
    nativeBoundary.deniedHome = home;
    const actual = userInfo();
    return { memberIdentity: { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home', requester: {
        serverId: 'server', accountId: 'member', machineId: 'machine', installationId: 'installation',
    } }), username: actual.username, agentUid: actual.uid, agentGid: actual.gid, home },
    managedHappierBinaryPath: fixtureBinary, runtimeHome: join(home, 'runtime', 'agent-cli') };
}

function mapNativeUserBoundary() {
    // Only the OS RunAs boundary is mapped; the private child and resolver stay real.
    nativeBoundary.enabled = true;
    nativeBoundary.binary = fixtureBinary;
    nativeBoundary.deniedHome = '';
    return { mockRestore() { nativeBoundary.enabled = false; } };
}

it.skipIf(process.platform !== 'linux').each(['owner', 'managed', 'missing', 'javascript', 'javascriptMissingRuntime'] as const)(
    'selects the Agent CLI for its admitted native identity (%s)', async outcome => {
        await withTempDir('member-agent-selection-', async home => {
            const runtimeSpec = getAgentCliRuntimeSpec('codex')!;
            const owner = join(home, 'private', 'codex');
            await mkdir(dirname(owner), { mode: 0o700 });
            await writeFile(owner, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
            const processEnv = { PATH: dirname(owner), HOME: home, HAPPIER_HOME_DIR: join(home, 'private'),
                HAPPIER_JS_RUNTIME_PATH: owner,
                [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: join(home, 'public-install') };
            const managed = resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv });
            const javascript = outcome === 'javascript' || outcome === 'javascriptMissingRuntime';
            const wrapper = managedJavaScriptRuntimeBinPath(processEnv);
            const runner = join(dirname(wrapper), '..', 'runtime', 'bin', 'node');
            if (outcome !== 'missing') {
                await mkdir(dirname(managed), { recursive: true });
                await writeFile(managed, javascript ? '#!/usr/bin/env node\nprocess.exit(0);\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
            }
            if (outcome === 'javascript') {
                await mkdir(dirname(wrapper), { recursive: true });
                await mkdir(dirname(runner), { recursive: true });
                await writeFile(wrapper, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
                await writeFile(runner, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
            }
            // Observe the OS process boundary while the binding and managed
            // resolution stay real: admitted selections require no sudo probe.
            const nativeBoundary = mapNativeUserBoundary();
            const probes = vi.spyOn(processBoundary, 'execFileWithDeadline')
                .mockResolvedValue({ stdout: 'member-native-ready\n', stderr: '' });
            try {
                const service = createAgentCliSystemToolService({ agentId: 'codex', runtimeSpec,
                    binding: { toolId: 'codex-cli' },
                    definition: { toolId: 'codex-cli', displayName: 'Codex', lookupNames: ['codex'] },
                    processEnv, delegate: { async resolve() { throw new Error('No alternate resolution'); } },
                    ...(outcome === 'owner' ? {} : { memberLaunch: memberLaunch(home) }),
                });
                const selection = service.resolve({ toolId: 'codex-cli', purpose: 'Start Codex', signal: new AbortController().signal });
                if (outcome !== 'owner') expect(() => accessSync(managed)).toThrowError(expect.objectContaining({ code: 'EACCES' }));
                if (outcome === 'missing' || outcome === 'javascriptMissingRuntime') {
                    await expect(selection).rejects.toMatchObject({ code: 'agent_cli_not_runnable', retryable: false,
                        details: { agentId: 'codex', remedy: 'install_managed_runtime' },
                        message: expect.stringMatching(/Codex.*[Ii]nstall.*managed/u) });
                } else {
                    await expect(selection).resolves.toMatchObject({ executablePath: outcome === 'owner' ? owner : managed });
                    if (javascript) await expect(selection).resolves.toMatchObject({ launch: { executablePath: runner, args: [managed] } });
                }
                if (outcome === 'managed' || outcome === 'javascript') {
                    await expect(service.resolve({ toolId: 'codex-cli', purpose: 'Start Codex', preferredPath: owner }))
                        .resolves.toMatchObject({ executablePath: managed });
                    const controller = new AbortController();
                    const cancellation = new Error('Tool resolution cancelled');
                    controller.abort(cancellation);
                    await expect(service.resolve({ toolId: 'codex-cli', purpose: 'Start Codex', signal: controller.signal }))
                        .rejects.toBe(cancellation);
                    await unlink(managed);
                    await expect(service.resolve({ toolId: 'codex-cli', purpose: 'Start Codex' }))
                        .rejects.toMatchObject({ code: 'agent_cli_not_runnable' });
                }
                // Only the jobs scope of the finite member worker is looked up; compare names, the arguments hold an environment.
                expect(probes.mock.calls.map(([command]) => command).filter(command => command !== 'systemctl')).toEqual([]);
            } finally { probes.mockRestore(); nativeBoundary.mockRestore(); }
        });
    });

it.skipIf(process.platform !== 'linux').each(['muse', 'claude'] as const)('launches member-installed %s from the same home while ignoring owner overrides', async agentId => {
    await withTempDir('member-vendor-agent-', async home => {
        const runtimeSpec = getAgentCliRuntimeSpec(agentId)!;
        const vendorBin = join(home, '.local', 'bin', runtimeSpec.binaryName);
        const ownerOverride = join(home, 'owner-private', runtimeSpec.binaryName);
        await mkdir(dirname(vendorBin), { recursive: true });
        await mkdir(dirname(ownerOverride), { recursive: true });
        // Execute the real member-scope installer before native launch resolution.
        const { runMemberAgentInstallEffect } = await import('@/capabilities/installJobs/memberInstallEffect');
        const { buildMemberAgentInstallEnvironment } = await import('@/capabilities/installJobs/memberInstallEnvironment');
        const input = new PassThrough(); const output = new PassThrough();
        let records = '';
        output.on('data', chunk => { records += String(chunk); if (records.includes('"t":"outcome"')) input.end(); });
        const installSpec = { ...runtimeSpec, manualInstallRecipes: { linux: [{ cmd: '/bin/sh', args: ['-c',
            'mkdir -p "$HOME/.local/bin"; printf "#!/bin/sh\\necho 2.1.322\\n" > "$HOME/.local/bin/' + runtimeSpec.binaryName + '"; chmod 755 "$HOME/.local/bin/' + runtimeSpec.binaryName + '"'] }] } };
        input.write(JSON.stringify({ kind: 'install', request: { agentId, intent: 'install', consent: { vendorRecipe: true } },
            accountId: 'member', registry: { agents: [{ id: agentId, runtimeSpec: installSpec }] }, targetInUse: false,
            runtimeManagedDependencyId: null }) + '\n');
        try {
            await runMemberAgentInstallEffect(input, output, new AbortController().signal, buildMemberAgentInstallEnvironment(home));
            expect(records).toContain('"kind":"succeeded"');
        } finally { input.destroy(); output.destroy(); }
        await writeFile(ownerOverride, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

        const nativeBoundary = mapNativeUserBoundary();
        const service = createAgentCliSystemToolService({
            agentId, runtimeSpec,
            binding: { toolId: `${agentId}-cli` },
            definition: { toolId: `${agentId}-cli`, displayName: runtimeSpec.title, lookupNames: [runtimeSpec.binaryName] },
            processEnv: {
                PATH: '', HOME: home,
                [resolveAgentCliOverrideEnvKey(agentId)]: ownerOverride,
                [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: join(home, 'public-install'),
            },
            memberLaunch: memberLaunch(home),
            delegate: { async resolve() { throw new Error('No alternate resolution'); } },
        });

        try {
            await expect(service.resolve({ toolId: `${agentId}-cli`, purpose: `Start ${runtimeSpec.title}` }))
                .resolves.toMatchObject({ executablePath: vendorBin });
        } finally { nativeBoundary.mockRestore(); }
    });
});

it.skipIf(process.platform !== 'linux')('resolves explicit OpenCode V2 in the member home without borrowing the daemon program', async () => {
    await withTempDir('member-opencode-v2-', async home => {
        const manifest = PluginManifestV2Schema.parse(OPENCODE_MANIFEST);
        const agent = manifest.contributes.agents[0];
        if (!agent?.cli) throw new Error('Expected the OpenCode CLI declaration');
        const program = join(home, '.opencode', 'bin', 'opencode');
        const daemonProgram = join(home, 'daemon', 'opencode2');
        for (const executable of [program, daemonProgram]) {
            await mkdir(dirname(executable), { recursive: true });
            await writeFile(executable, '#!/bin/sh\nprintf "2.6.7\n"\n', { mode: 0o755 });
        }
        const processEnv = { PATH: dirname(daemonProgram), HAPPIER_OPENCODE_PATH: daemonProgram,
            [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: join(home, 'public-install') };
        const nativeBoundary = mapNativeUserBoundary();
        const member = memberLaunch(home);
        const requester = { serverId: 'server', accountId: 'member', machineId: 'machine', installationId: 'installation' };
        const policy = { enabled: true, memberProvisioning: 'linuxUsersV1',
            status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] } as const;
        const agentIsolation: HostAgentIsolationLaunchContext = {
            requesterIdentity: { kind: 'isolated', separationRequired: true, requester },
            read: () => policy,
            // The Linux fixture supplies a prepared launch in its temporary member home.
            async prepareLaunch() {
                return { read: () => ({ ...policy, memberIdentity: member.memberIdentity, launch: {
                    managedHappierBinaryPath: member.managedHappierBinaryPath, runtimeHome: member.runtimeHome,
                    selectedEnvironmentKeys: [], selectedMaterials: [],
                } }) };
            },
        };
        const services = createUnavailablePluginServices();
        const host = createRunnerDaemonPluginServicesHost({ createInvocation: async () => ({
            services, agentIsolation, resourceDescriptors: {},
            subscriptionCapabilities: { settingsWatch: false, eventSubscriptions: [], resourceWatches: [], notificationPreferencesWatch: false },
            dispose() {}, authorizeOperation: () => true, executeCurrentGlobalAction: async () => null,
            currentGlobalMcp: services.mcp, currentGlobalExternalSessions: services.sessions.external,
        }) });
        const retainedAgent = createAgentSessionRunnerFactoryBinding({
            v: 1, pluginId: manifest.id, pluginVersion: manifest.version, agentId: 'opencode', localAgentId: agent.id,
            sourceCustody: { kind: 'managed', immutableGenerationId: 'generation', installSource: 'localPath' },
            locator: { module: './agent.js', export: 'createRuntime', runtimeApiVersion: 1 },
            normalizedModulePath: 'agent.js', loadMode: 'immutable-js',
        });
        const authority = { sessionId: 'member-session', runner: {
            pid: 123, processStartTimeMs: 1, processCommandHash: '4'.repeat(64), snapshotIdentity: 'snapshot',
        }, retainedAgent };
        const invocationId = 'member-opencode';
        try {
            await host.dispatch({ ...authority, operation: { kind: 'plugin_services.prepare_v1', requestId: 'prepare', invocationId } });
            await expect(host.authorizeManagedAgentServiceSupervision({ ...authority, sessionId: 'other-session', invocationId }))
                .rejects.toMatchObject({ code: 'plugin_services_invocation_unavailable' });
            const launchAuthority = await host.authorizeManagedAgentServiceSupervision({ ...authority, invocationId });
            const authorize = () => authorizeRunnerManagedServiceSupervision({
                attested: { binding: retainedAgent, manifest, sourceKind: 'managed', cacheIdentity: 'generation',
                    manifestAuthority: 'bundled_first_party', declaredAgent: agent, async assertStillAvailable() {} },
                request: { contributionId: `${manifest.id}/agents/${agent.id}`, sourceCustody: retainedAgent.sourceCustody,
                    serverId: 'opencode-server', executable: { kind: 'systemTool', id: 'opencode-cli-v2' },
                    environmentKeys: [] },
                processEnv, ...launchAuthority,
            });
            await expect(authorize()).resolves.toMatchObject({ launch: { kind: 'daemonResolved', value: { command: program } } });
            await unlink(program);
            await expect(authorize()).rejects.toMatchObject({ code: 'agent_cli_not_runnable' });
        } finally {
            await host.dispose();
            nativeBoundary.mockRestore();
        }
    });
});

it.skipIf(process.platform !== 'linux').each([
    { kind: 'Session', toolId: 'opencode-cli-v2', missing: false },
    { kind: 'Session', toolId: 'opencode-cli-v2', missing: true },
    { kind: 'Session', toolId: 'opencode-cli', missing: false },
    { kind: 'Session', toolId: 'opencode-cli', missing: true },
    { kind: 'Run', toolId: 'opencode-cli-v2', missing: false },
    { kind: 'Run', toolId: 'opencode-cli-v2', missing: true },
    { kind: 'Session', toolId: 'opencode-cli-stable', missing: false },
    { kind: 'Session', toolId: 'opencode-cli-v2', missing: true, unreadPolicy: true },
] as const)('resolves retained $kind $toolId only in the member environment (missing: $missing, unread: $unreadPolicy)', async inputs => {
    const { kind, toolId, missing } = inputs;
    const unreadPolicy = 'unreadPolicy' in inputs;
    await withTempDir('retained-member-opencode-', async home => {
        const ownerProgram = join(home, 'daemon', toolId === 'opencode-cli-v2' ? 'opencode2' : 'opencode');
        const memberProgram = join(home, 'requester', '.opencode', 'bin', 'opencode');
        const presetProgram = join(home, 'daemon', 'preset-opencode');
        for (const [executable, marker] of [[ownerProgram, 'owner'], [memberProgram, 'member'], [presetProgram, 'preset']]) {
            await mkdir(dirname(executable), { recursive: true });
            await writeFile(executable, `#!/bin/sh\nprintf "${marker}\n"\n`, { mode: 0o755 });
        }
        vi.stubEnv('PATH', dirname(ownerProgram) + ':' + process.env.PATH);
        vi.stubEnv('HAPPIER_OPENCODE_PATH', ownerProgram);
        const native = mapNativeUserBoundary();
        const member = memberLaunch(join(home, 'requester'));
        const policy = { enabled: true, memberProvisioning: 'linuxUsersV1',
            status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] } as const;
        const prepared: HostAgentIsolationLaunchContext = { read: () => missing ? policy : {
            ...policy, memberIdentity: member.memberIdentity, launch: {
                managedHappierBinaryPath: member.managedHappierBinaryPath, runtimeHome: member.runtimeHome,
                selectedEnvironmentKeys: [], selectedMaterials: [],
            },
        } };
        const requester = { serverId: 'server', accountId: 'member', machineId: 'machine', installationId: 'installation' };
        // Only native preparation is supplied by the fixture. The retained
        // registry, Agent binding and member CLI resolver all run in production code.
        const agentIsolation: HostAgentIsolationLaunchContext = {
            read: () => unreadPolicy ? { enabled: true, status: { kind: 'unavailable', code: 'metadata_unavailable' },
                workspaceRoots: [] } : policy,
            ...(kind === 'Session' ? {
                requesterIdentity: { kind: 'isolated', separationRequired: true, requester },
                async prepareLaunch() { return prepared; },
            } : {}),
        };
        const happyHomeDir = join(home, 'daemon-home');
        await mkdir(happyHomeDir);
        const fixture = await createAdmittedPluginRuntimeFixture({ happyHomeDir, runtimeOptions: {
            pluginIds: [OPENCODE_MANIFEST.id], agentIsolation: { read: () => policy },
        } });
        try {
            const { registry } = fixture;
            const agent = [...registry.contributes.agentDefinitionsById.values()]
                .find(definition => definition.identity?.pluginId === OPENCODE_MANIFEST.id);
            if (!agent?.identity) throw new Error('Missing installed OpenCode declaration');
            await registry.activateContributionsOnDemand([{ ...agent.identity, family: 'agents' }]);
            const binding = registry.agentRuntimesByAgentId.get(agent.id)?.sessionRunnerFactoryBinding;
            if (!binding || !registry.createRetainedRunnerAgentInvocationServices) {
                throw new Error(`Missing retained OpenCode binding: ${JSON.stringify(registry.pluginDiagnosticsByPluginId[OPENCODE_MANIFEST.id])}`);
            }
            const retention = await registry.reserveManagedDependencyRetention?.(binding);
            if (!retention) throw new Error('Missing OpenCode retention');
            try {
                const invocation = {
                    binding, sessionId: 'carrier', correlationId: kind, cwd: home, environment: {},
                    managedDependencyRetention: retention.retention, providerBindingActive: false,
                    signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                    agentIsolation,
                    ...(kind === 'Session' ? {
                        agentCliLaunch: { localAgentId: 'opencode', spec: {
                            source: 'override' as const, resolvedPath: ownerProgram, command: ownerProgram, args: [],
                        } },
                    } : {
                        presetAgentCliEnvironment: { HAPPIER_OPENCODE_PATH: presetProgram },
                        async prepareNativeOperation(signal: AbortSignal) {
                            return { signal, agentIsolation: prepared, workingDirectory: home,
                                requesterIdentity: { kind: 'isolated' as const, separationRequired: true, requester },
                                async dispose() {} };
                        },
                    }),
                };
                const selection = registry.createRetainedRunnerAgentInvocationServices(invocation)
                    .then(retained => retained.services.exec.systemTools.resolve({ toolId, purpose: 'OpenCode startup' }));
                if (missing) {
                    await expect(selection).rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: unreadPolicy });
                } else {
                    const { executablePath } = await selection;
                    await expect(processBoundary.execFileWithDeadline(executablePath, ['--version'],
                        { cwd: home, encoding: 'utf8' })).resolves.toMatchObject({ stdout: 'member\n' });
                }
            } finally { retention.release(); }
        } finally {
            await fixture.dispose();
            native.mockRestore();
            vi.unstubAllEnvs();
        }
    });
});

it.skipIf(process.platform !== 'linux')('returns a closed member refusal before Session commit', async () => {
    await withTempDir('member-agent-preflight-', async home => {
        const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
        const agents = projectBuiltInAgents({ manifestAgents: manifest.contributes.agents.map(definition => ({
            ...projectManifestAgentContribution({ definition, pluginId: manifest.id, provenance: 'first_party',
                source: { kind: 'bundled' }, systemTools: manifest.contributes.systemTools }), hostAccess: manifest.hostAccess,
        })), registrationBindings: BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS.filter(binding => binding.identity.pluginId === manifest.id) });
        const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
            contributes: createResolvedContributionRegistry({ agents, activationTargets: [] }), pluginIds: [],
        } });
        const nativeBoundary = mapNativeUserBoundary();
        try {
            const input = { agentId: 'codex', options: { directory: home },
                pluginRuntimeRegistry: fixture.registry,
                processEnv: { PATH: '', HOME: home, [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: home },
                memberAgentCliLaunch: memberLaunch(home),
            };
            await expect(validateSpawnAgentCliLaunch(input)).resolves.toMatchObject({
                ok: false, errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'agent_cli_not_runnable' });
            await expect(resolveSpawnChildEnvironment({ ...input, resolvedAgentId: 'codex',
                profileEnvironmentVariables: {}, daemonSpawnHooks: null, logDebug() {}, logInfo() {}, logWarn() {},
            })).resolves.toMatchObject({ ok: false, errorCode: 'SPAWN_VALIDATION_FAILED',
                errorMessage: 'agent_cli_not_runnable', agentId: 'codex' });
        } finally { nativeBoundary.mockRestore(); await fixture.dispose(); }
    });
});

it.skipIf(process.platform !== 'linux')('launches the admitted member program for stopped Codex Goal controls and refuses missing material', async () => {
    await withTempDir('stopped-member-codex-', async root => {
        const home = join(root, 'member');
        const ownerProgram = join(root, 'owner-codex');
        const memberProgram = resolveAgentCliManagedCommandPathForRuntime(getAgentCliRuntimeSpec('codex')!, { processEnv: { HOME: home } });
        const appServerStarts = join(root, 'app-server-starts');
        await mkdir(dirname(memberProgram), { recursive: true });
        await writeFile(appServerStarts, '');
        for (const [program, identity] of [[ownerProgram, 'owner'], [memberProgram, 'member']]) {
            // Model the vendor's probes and observe which executable starts the app server.
            await writeFile(program, `#!/bin/sh
if [ "$1" = "--version" ]; then printf 'codex-cli 0.162.1\\n'; exit 0; fi
if [ "$1" = "features" ]; then exit 0; fi
printf '%s\\n' "${identity}" >> "${appServerStarts}"
`, { mode: 0o755 });
        }
        vi.stubEnv('HAPPIER_CODEX_PATH', ownerProgram);
        vi.stubEnv('HAPPIER_EXPERIMENTAL_CODEX_APP_SERVER', '1');
        const policy = { enabled: true, memberProvisioning: 'linuxUsersV1',
            status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [root] } as const;
        const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
            pluginIds: [PLUGIN_MANIFEST.id], agentIsolation: { read: () => policy },
        } });
        const native = mapNativeUserBoundary();
        try {
            const { memberIdentity, managedHappierBinaryPath, runtimeHome } = memberLaunch(home);
            // The stopped Session's admission owner has already captured this member operation.
            const nativeOperation: HostAgentIsolationLaunchContext = {
                requesterIdentity: { kind: 'isolated', separationRequired: true, requester: {
                    serverId: 'server', accountId: 'member', machineId: 'machine', installationId: 'installation',
                } },
                read: () => ({
                    ...policy, memberIdentity: { ...memberIdentity, workspaceRoot: root },
                    localTransport: { agentUid: memberIdentity.agentUid, agentGid: memberIdentity.agentGid },
                    launch: { managedHappierBinaryPath, runtimeHome, environment: {}, selectedEnvironmentKeys: [], selectedMaterials: [] },
                }),
            };
            const adapter = (admitted: boolean) => createNativeInactiveGoalAdapter({
                agentId: 'codex', native: { get: true, set: false, clear: false },
                dependencies: {
                    async acquireRuntimeRegistryLease() {
                        const lease = fixture.controller.tryAcquireRuntimeRegistry();
                        if (!lease) throw new Error('Fixture runtime retired');
                        return lease;
                    },
                    async resolveLaunchScope() {
                        return { environment: { HAPPIER_CODEX_PATH: ownerProgram }, connectedAccounts: [],
                            ...(admitted ? { nativeOperation } : {}), async assertCurrent() {}, async dispose() {} };
                    },
                },
            });
            const input = (sessionId: string) => ({ ...commonRouteParams(sessionId), cwd: root, sessionMachineId: null });
            await expect(adapter(false).getGoal!(input('missing-member'))).resolves.toMatchObject({
                ok: false, errorCode: 'codex_goal_read_failed', details: { stage: 'client_creation' },
            });
            expect(await readFile(appServerStarts, 'utf8')).toBe('');
            await adapter(true).getGoal!(input('stopped-member'));
            expect(await readFile(appServerStarts, 'utf8')).toBe('member\n');
        } finally {
            native.mockRestore();
            vi.unstubAllEnvs();
            await fixture.dispose();
        }
    }, '/tmp');
});

const current = userInfo();
it.skipIf(process.platform !== 'linux' || current.uid <= 0 || current.gid <= 0
    || process.getgroups?.().some(group => group !== current.gid)).each(['native', 'javascript', 'unreadableEntry'] as const)(
    'qualifies actual member filesystem access for %s', async kind => {
        await withTempDir('member-agent-access-', async home => {
            const payload = join(home, 'happier');
            const command = join(home, 'runner');
            const entry = kind === 'native' ? command : join(home, 'agent.js');
            await writeFile(payload, '#!/bin/sh\nexit 0\n', { mode: 0o555 });
            await copyFile('/bin/true', command);
            await chmod(command, 0o111);
            if (entry !== command) await writeFile(entry, 'process.exit(0)', { mode: kind === 'unreadableEntry' ? 0o000 : 0o444 });
            const identity = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home', requester: {
                serverId: 'server', accountId: 'member', machineId: 'machine', installationId: 'installation',
            } }), username: current.username, agentUid: current.uid, agentGid: current.gid, home };
            // Replace sudo with this process's actual UID. The fixed check
            // program, frame decoder, shim and filesystem permissions are real.
            const system: AgentIsolationReadinessSystem = { run: async (_command, _args, options) => {
                const frame = await readAgentLaunchFrame(Readable.from([options!.inputBytes!], { objectMode: false }));
                const stdout = new PassThrough();
                const chunks: Buffer[] = [];
                stdout.on('data', chunk => chunks.push(Buffer.from(chunk)));
                const result = await executeAgentLaunchPayload(frame, { agentHome: home, input: Readable.from([]),
                    stdout, stderr: new PassThrough(), signal: options?.signal });
                if (result.code !== 0) throw Object.assign(new Error('Native access denied'), { code: result.code });
                return { stdout: Buffer.concat(chunks), stderr: '' };
            } };
            const result = await observeAgentIsolationMemberLaunchReadiness({ installedCli: payload,
                memberIdentity: identity, agentCliLaunch: { command, resolvedPath: entry }, system });
            expect(result).toMatchObject(kind === 'unreadableEntry'
                ? { kind: 'unavailable', code: 'payload_not_accessible' } : { kind: 'member_native_ready' });
        });
    });

it.skipIf(process.platform !== 'linux')('admits a member Copilot launch when the daemon has a signed-out native account', async () => {
    await withTempDir('member-copilot-auth-launch-', async (root) => {
        const home = join(root, 'member');
        const owner = join(root, 'owner');
        const binary = join(home, '.local', 'bin', 'copilot');
        await mkdir(dirname(binary), { recursive: true });
        await mkdir(join(owner, '.copilot'), { recursive: true });
        await mkdir(join(home, '.copilot'));
        await copyFile('/usr/bin/true', binary);
        await writeFile(join(owner, '.copilot', 'config.json'), '{"loggedInUsers":[]}');
        await writeFile(join(home, '.copilot', 'config.json'), '{"loggedInUsers":[{"login":"member"}]}');
        const { PLUGIN_MANIFEST: copilot } = await import('@happier-dev/plugins-copilot/manifest');
        const manifest = PluginManifestV2Schema.parse(copilot);
        const agents = projectBuiltInAgents({ manifestAgents: manifest.contributes.agents.map(definition => ({
            ...projectManifestAgentContribution({ definition, pluginId: manifest.id, provenance: 'first_party',
                source: { kind: 'bundled' }, systemTools: manifest.contributes.systemTools }), hostAccess: manifest.hostAccess,
        })), registrationBindings: BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS.filter(binding => binding.identity.pluginId === manifest.id) });
        const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
            contributes: createResolvedContributionRegistry({ agents, activationTargets: [] }), pluginIds: [],
        } });
        try {
            const child = await resolveSpawnChildEnvironment({ resolvedAgentId: 'copilot',
                options: { directory: home }, pluginRuntimeRegistry: fixture.registry,
                processEnv: { PATH: '', HOME: owner }, memberAgentCliLaunch: memberLaunch(home),
                admittedAgentCliLaunch: { ok: true, launchSpec: { source: 'managed', resolvedPath: binary, command: binary, args: [] } },
                profileEnvironmentVariables: {}, daemonSpawnHooks: null, logDebug() {}, logInfo() {}, logWarn() {},
            });
            expect(child, child.ok ? undefined : JSON.stringify(child)).toMatchObject({ ok: true,
                agentCliLaunchSpec: { resolvedPath: binary },
            });
        } finally { await fixture.dispose(); }
    });
});
