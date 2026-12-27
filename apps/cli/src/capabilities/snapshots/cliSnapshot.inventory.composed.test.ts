import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PluginManifestV2Schema, projectMachineAgentsDetectResponse, materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import * as processBoundary from '@happier-dev/cli-common/process';

import type { PluginManagedDependencyContributionV2 } from '@happier-dev/protocol';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createProbeTempDir, writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';
import { observeCurrentAgentSessionFactory } from '@/agent/catalog/runtimeEntry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { buildCliCapabilityData } from '@/capabilities/probes/cliBase';
import { detectCliSnapshotOnDaemonPath } from './cliSnapshot';
import { initialMachineMetadata, refreshMachineMetadataForCurrentDaemon } from '@/daemon/machine/metadata';
import { createMachineAgentInventoryPublication, projectMachineAgentInventoryFromCliSnapshot } from './machineAgentInventory';
import { MachinePublishedMetadataV1Schema, StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { SkillRuleV1Schema } from '@happier-dev/protocol/reach/reachRuleV1';
import { projectReachForMachinesV1 } from '@happier-dev/protocol/reach/projectReachV1';
import { readInstalledMachineAgentIds } from '../../../../ui/sources/sync/domains/capabilities/reach/installedMachineAgents';
import { createWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { createDeferred } from '@/testkit/async/deferred';

function publishSnapshot(snapshot: Awaited<ReturnType<typeof detectCliSnapshotOnDaemonPath>>) {
    const current = { ...initialMachineMetadata,
        agentInventory: { checkedAt: 1, installedAgentIds: ['custom-acp', 'antigravity'] } };
    const published = refreshMachineMetadataForCurrentDaemon(current, {
        host: current.host, platform: current.platform, happyCliVersion: current.happyCliVersion,
        homeDir: current.homeDir, happyHomeDir: current.happyHomeDir, happyLibDir: current.happyLibDir,
        agentInventory: projectMachineAgentInventoryFromCliSnapshot({ snapshot, checkedAt: 2, current: current.agentInventory }),
    });
    return StoredMachinePublishedMetadataV1Schema.parse(MachinePublishedMetadataV1Schema.parse(published));
}

/** A plugin whose Agent starts through a tool that Happier installs for it. */
function managedDependencyAgentManifest(pluginId: string, sources: PluginManagedDependencyContributionV2['sources']) {
    const recipe = [{ cmd: 'sh', args: ['install.sh'] }];
    return createPluginManifestV2Fixture({
        schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Acme', engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
        contributes: {
            agents: [{
                id: 'agent', title: 'Acme Agent', primary: 'sessions',
                runtime: { kind: 'acp', transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: 'companion' } },
                    definition: { mcp: { policy: 'pass_through' } } },
                capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                cli: { executable: { binaryName: 'acme-agent', sourcePreference: 'system-first' }, auth: { support: 'unsupported', loginLaunches: [] }, install: { guideUrl: 'https://example.invalid/install',
                    manual: { kind: 'vendor_recipe', recipes: { darwin: recipe, linux: recipe, win32: recipe } } } },
            }],
            managedDependencies: [{ id: 'companion', title: 'Companion', executable: 'companion', sources }],
        },
    });
}

afterEach(() => vi.unstubAllEnvs());

it('publishes zero membership changes for repeated native inventory observations before daemon runtime admission', async () => {
    expect(pluginReloadController.getState().activeRegistry).toBeNull();
    const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['custom-acp'], bypassCache: true });
    const publish = createMachineAgentInventoryPublication();
    const admitted = { checkedAt: 1, installedAgentIds: ['claude', 'custom-acp'] };
    let published = admitted;
    let membershipChanges = 0;
    for (let arrival = 0; arrival < 128; arrival++) {
        const next = publish({ snapshot, checkedAt: arrival + 2, observedAgentIds: ['custom-acp'] }, published)!;
        if (next !== published) membershipChanges++;
        published = next;
    }
    expect(membershipChanges).toBe(0);
    expect(published).toBe(admitted);
    expect(snapshot.clis['custom-acp']).toMatchObject({
        detectionError: { code: 'cli-detection-failed' },
    });
    expect(snapshot.clis['custom-acp']?.installed).toBeUndefined();
    expect(() => buildCliCapabilityData({ request: { id: 'cli.custom-acp' }, entry: snapshot.clis['custom-acp'] }))
        .toThrow(expect.objectContaining({ code: 'cli-detection-failed' }));

    const fixture = await createProbeTempDir('happier-agent-inventory-cold-runtime');
    try {
        vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
        vi.stubEnv('HOME', fixture.dir);
        vi.stubEnv('USERPROFILE', fixture.dir);
        vi.stubEnv('PATH', '');
        vi.stubEnv('HAPPIER_CODEX_PATH', join(fixture.dir, 'missing-codex'));
        vi.stubEnv('HAPPIER_CLAUDE_PATH', join(fixture.dir, 'missing-claude'));
        const absent = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['claude', 'codex', 'custom-acp'], bypassCache: true });
        expect(absent.clis.claude).toMatchObject({ installed: false, available: false });
        expect(absent.clis.claude?.detectionError).toBeUndefined();
        expect(absent.clis.codex).toMatchObject({ installed: false, available: false });
        expect(absent.clis.codex?.detectionError).toBeUndefined();
        expect(absent.clis['custom-acp']).toMatchObject({ detectionError: { code: 'cli-detection-failed' } });
        const cliPath = join(fixture.dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
        await writeExecutableScript(cliPath, process.platform === 'win32' ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
        vi.stubEnv('HAPPIER_CODEX_PATH', cliPath);
        const mixed = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['claude', 'codex', 'custom-acp'], bypassCache: true });
        expect(mixed.clis.claude).toMatchObject({ installed: false, available: false });
        expect(mixed.clis.codex).toMatchObject({ installed: true, version: '1.2.3' });
        expect(mixed.clis['custom-acp']).toMatchObject({ detectionError: { code: 'cli-detection-failed' } });
    } finally {
        await fixture.cleanup();
    }
});

it('says which Agents can run in a sandbox or a server folder, from their declaration or the program found here', async () => {
    const fixture = await createProbeTempDir('happier-agent-inventory-session-target');
    try {
        vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
        vi.stubEnv('HOME', fixture.dir);
        vi.stubEnv('USERPROFILE', fixture.dir);
        vi.stubEnv('PATH', '');
        const missing = join(fixture.dir, 'missing');
        for (const name of ['CODEX', 'CLAUDE', 'KILO']) vi.stubEnv(`HAPPIER_${name}_PATH`, missing);
        const read = async () => {
            const { clis } = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['claude', 'codex', 'kilo'], includeVersion: false });
            const agents = ['claude', 'codex', 'kilo'].map(agentId => ({ agentId, title: agentId }));
            const items = projectMachineAgentsDetectResponse({ agents, response: { protocolVersion: 1, results: Object.fromEntries(agents.map(({ agentId }) =>
                [`cli.${agentId}`, { ok: true, data: buildCliCapabilityData({ request: { id: `cli.${agentId}` }, entry: clis[agentId] }) }])) } }).items;
            return Object.fromEntries(items.map(item => [item.agentId, item.runsInSessionTarget]));
        };
        expect(await read()).toEqual({ claude: true, codex: true, kilo: false });
        const cliPath = join(fixture.dir, process.platform === 'win32' ? 'kilo.cmd' : 'kilo');
        await writeExecutableScript(cliPath, process.platform === 'win32' ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
        vi.stubEnv('HAPPIER_KILO_PATH', cliPath);
        expect((await read()).kilo).toBe(false);
        // The same path now holds a native program, which could be copied there.
        const elf = Buffer.alloc(64);
        elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
        elf.writeUInt16LE(62, 18);
        await writeFile(cliPath, elf);
        expect((await read()).kilo).toBe(true);
    } finally {
        await fixture.cleanup();
    }
});

describe('machine agent inventory on the daemon', () => {
    const runtimeFixtures: Array<Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>> = [];
    beforeAll(async () => {
        runtimeFixtures.push(await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.antigravity', 'happier.agent.codex', 'happier.agent.custom-acp'] },
        }));
    });
    afterAll(async () => {
        for (const fixture of runtimeFixtures) await fixture.lease.release();
        for (const fixture of runtimeFixtures) await fixture.dispose();
    });

    it('uses the admitted parent factory observation in a requester effect instead of reacquiring daemon authority', async () => {
        const observed = await observeCurrentAgentSessionFactory('custom-acp');
        expect(observed).not.toBeNull();
        const source = { observations: { 'custom-acp': observed && {
            nativeAuthenticationRequired: observed.nativeAuthenticationRequired,
        } }, isCurrent: () => true };
        expect(await observeCurrentAgentSessionFactory('custom-acp', source)).toMatchObject({
            nativeAuthenticationRequired: observed!.nativeAuthenticationRequired,
        });
        // An admitted absence must not borrow a different factory from this
        // process, even when that process happens to host an active daemon.
        expect(await observeCurrentAgentSessionFactory('custom-acp', {
            observations: { 'custom-acp': null }, isCurrent: () => true,
        })).toBeNull();
        await expect(observeCurrentAgentSessionFactory('custom-acp', {
            observations: {}, isCurrent: () => true,
        })).rejects.toThrow('Parent factory observation is unavailable');
        const retired = await observeCurrentAgentSessionFactory('custom-acp', {
            ...source, isCurrent: () => false,
        });
        expect(retired?.isCurrent()).toBe(false);
    });

    it('keeps native install membership when its factory retires during a sibling CLI probe', async () => {
        const fixture = await createProbeTempDir('happier-agent-inventory-retirement');
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const execFile = processBoundary.execFileWithDeadline;
        let probe: ReturnType<typeof detectCliSnapshotOnDaemonPath> | undefined;
        // Pause only the OS process boundary; native factory acquisition,
        // retirement, snapshot classification and publication remain real.
        const spy = vi.spyOn(processBoundary, 'execFileWithDeadline').mockImplementation(async (...args) => {
            entered.resolve();
            await release.promise;
            return execFile(...args);
        });
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
            vi.stubEnv('HOME', fixture.dir);
            vi.stubEnv('USERPROFILE', fixture.dir);
            vi.stubEnv('PATH', '');
            const cliPath = join(fixture.dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
            await writeExecutableScript(cliPath, process.platform === 'win32' ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
            vi.stubEnv('HAPPIER_CODEX_PATH', cliPath);
            probe = detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex', 'custom-acp'], bypassCache: true });
            await entered.promise;
            runtimeFixtures[0]!.registry.retireConsumers();
            release.resolve();
            const observed = await probe;
            const current = { checkedAt: 1, installedAgentIds: ['codex', 'custom-acp'] };
            expect(projectMachineAgentInventoryFromCliSnapshot({ snapshot: observed, current, checkedAt: 2,
                observedAgentIds: ['codex', 'custom-acp'] })).toBe(current);
            expect(observed.clis['custom-acp']).toMatchObject({ detectionError: { code: 'cli-detection-failed' } });
        } finally {
            release.resolve();
            await probe?.catch(() => {});
            spy.mockRestore();
            await fixture.cleanup();
            // Restore the daemon's admitted factory for subsequent observations.
            runtimeFixtures.push(await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.agent.antigravity', 'happier.agent.codex', 'happier.agent.custom-acp'] } }));
        }
        const recovered = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['custom-acp'] });
        expect(recovered.clis['custom-acp']).toMatchObject({ installed: true });
    });

    it.each([true, false])('uses the same observed Codex installation for Session and detached Workflow admission: %s', async (installed) => {
        const fixture = await createProbeTempDir('happier-workflow-agent-installation');
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
            vi.stubEnv('HOME', fixture.dir);
            vi.stubEnv('USERPROFILE', fixture.dir);
            vi.stubEnv('PATH', '');
            const cliPath = join(fixture.dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
            if (installed) await writeExecutableScript(cliPath, process.platform === 'win32'
                ? '@echo off\r\necho 1.2.3\r\n'
                : '#!/bin/sh\necho 1.2.3\n');
            vi.stubEnv('HAPPIER_CODEX_PATH', cliPath);
            const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex'], bypassCache: true });
            const response = { protocolVersion: 1, results: {
                'cli.codex': { ok: true, data: buildCliCapabilityData({ request: { id: 'cli.codex' }, entry: snapshot.clis.codex }) },
                // Native Run support is a declaration, not proof of installation.
                'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true }, backends: { codex: { available: true } } } },
            } };
            const inventory = projectMachineAgentsDetectResponse({ agents: [{ agentId: 'codex', title: 'Codex' }], response });
            expect(inventory.items[0]?.installed).toBe(installed);
            const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
            // The Machine RPC is the boundary; detection, strict inventory projection,
            // Workflow availability and accepted-snapshot materialization stay real.
            const host = createWorkflowMaterializationHostV1({
                credentials: { token: 'workflow-installation', encryption: null },
                readRoleSelection: async () => ({}), readLaunchProfile: async () => null, readWorkflowDefinition: async () => null,
                callMachineAction: async ({ method }) => {
                    if (method === RPC_METHODS.CAPABILITIES_DETECT) return response;
                    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
                        protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { codex: {
                            id: 'codex', identity: agentTarget.identity,
                            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                        } } },
                    };
                    throw new Error('Unexpected Workflow Machine read');
                },
            });
            for (const kind of ['session', 'detached_run'] as const) {
                const result = await materializeWorkflowAcceptedSnapshotV1({
                    ...await host({ machineId: 'machine', directory: fixture.dir }), admission: { kind: 'user' },
                    definition: { version: 1, defaults: { agentTarget }, blocks: [{ kind: 'step', id: 'reply',
                        document: { text: 'Reply', references: [], attachments: [] } }] },
                    context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind },
                        workspaceTarget: { project: { machineId: 'machine', directory: fixture.dir, checkoutRootPath: fixture.dir } },
                        authorization: { principal: { kind: 'host' } } },
                });
                expect(result, `${kind}: ${JSON.stringify(result)}`).toMatchObject(installed ? { ok: true } : { ok: false, error: {
                    code: 'target_unavailable', reason: 'agent_not_installed', agentId: 'codex', blockId: 'reply',
                } });
            }
        } finally {
            await fixture.cleanup();
        }
    });

    it('keeps healthy native CLI facts when a sibling Agent has no native CLI probe', async () => {
        const fixture = await createProbeTempDir('happier-agent-inventory-sibling');
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
            vi.stubEnv('HOME', fixture.dir);
            vi.stubEnv('USERPROFILE', fixture.dir);
            vi.stubEnv('PATH', '');
            const cliPath = join(fixture.dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
            await writeExecutableScript(cliPath, process.platform === 'win32' ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
            vi.stubEnv('HAPPIER_CODEX_PATH', cliPath);
            const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['codex', 'custom-acp', 'antigravity'],
                includeLoginStatus: true, bypassCache: true });
            const data = buildCliCapabilityData({ request: { id: 'cli.codex' }, entry: snapshot.clis.codex });
            expect(projectMachineAgentsDetectResponse({
                agents: [{ agentId: 'codex', title: 'Codex' }],
                response: { protocolVersion: 1, results: { 'cli.codex': { ok: true, data } } },
            }).items).toMatchObject([{ agentId: 'codex', installed: true, version: '1.2.3' }]);
            expect(snapshot.clis['custom-acp']).toMatchObject({
                available: true, installed: true,
                signIn: { status: 'unknown', loginSupport: 'unsupported', required: true },
            });
            const publication = publishSnapshot(snapshot);
            expect(publication.agentInventory).toEqual({ checkedAt: 2,
                installedAgentIds: ['codex', 'custom-acp'] });
            // Real detection → metadata publication → strict stored reader → exact UI install reader → reach.
            const projection = projectReachForMachinesV1([SkillRuleV1Schema.parse({ id: 'on', skillId: 'skill',
                target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 1 })], {
                machines: [{ machineId: 'qa', platform: process.platform === 'win32' ? 'win32' : 'posix',
                    agentIds: readInstalledMachineAgentIds(publication.agentInventory, undefined) }],
            });
            expect(projection[0]?.agents.map(({ agentId, enabled }) => ({ agentId, enabled }))).toEqual([
                { agentId: 'codex', enabled: true },
            ]);
            expect(projectMachineAgentInventoryFromCliSnapshot({
                snapshot: { ...snapshot, clis: { ...snapshot.clis, codex: { available: true } } },
                checkedAt: 3, current: { checkedAt: 2, installedAgentIds: ['codex'] }, observedAgentIds: ['codex'],
            }).installedAgentIds).toEqual(['codex']);
        } finally {
            await fixture.cleanup();
        }
    });

    it.each([true, false])('offers a missing Antigravity through the vendor installer, without other dependencies (includeVersion=%s)', async includeVersion => {
        const fixture = await createProbeTempDir('happier-agent-inventory');
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
            vi.stubEnv('HOME', fixture.dir);
            vi.stubEnv('USERPROFILE', fixture.dir);
            vi.stubEnv('PATH', '');
            vi.stubEnv('HAPPIER_ANTIGRAVITY_PATH', join(fixture.dir, 'missing-agy'));
            const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['antigravity'], includeVersion, includeLoginStatus: true, bypassCache: true });
            const data = buildCliCapabilityData({
                request: { id: 'cli.antigravity', params: { includeLoginStatus: true } }, entry: snapshot.clis.antigravity,
            });
            const inventory = projectMachineAgentsDetectResponse({
                agents: [{ agentId: 'antigravity', title: 'Antigravity' }],
                response: { protocolVersion: 1, results: { 'cli.antigravity': { ok: true, data } } },
            });
            expect(inventory.items[0]).toMatchObject({
                installed: false,
                update: { supported: false, command: null },
                dependencies: [],
                platform: { supported: true },
                install: { available: true, mode: 'vendor_recipe' },
                signIn: { status: 'unknown', loginSupport: 'login_terminal' },
            });
            expect(publishSnapshot(snapshot).agentInventory).toEqual({ checkedAt: 2, installedAgentIds: ['custom-acp'] });
        } finally {
            await fixture.cleanup();
        }
    });

    it('refreshes native sign-in when a manifest-declared credential changes', async () => {
        const fixture = await createProbeTempDir('happier-agent-inventory-auth');
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', fixture.dir);
            vi.stubEnv('HOME', fixture.dir);
            vi.stubEnv('USERPROFILE', fixture.dir);
            vi.stubEnv('PATH', '');
            vi.stubEnv('CODEX_API_KEY', '');
            vi.stubEnv('OPENAI_API_KEY', '');
            const cliPath = join(fixture.dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
            await writeExecutableScript(cliPath, process.platform === 'win32' ? '@echo off\r\necho 1.2.3\r\n' : '#!/bin/sh\necho 1.2.3\n');
            vi.stubEnv('HAPPIER_CODEX_PATH', cliPath);
            const request = { requestedCliNames: ['codex'], includeLoginStatus: true };
            // The real Codex callback probes `login status`; version success
            // must not impersonate an authenticated external executable.
            await writeExecutableScript(cliPath, process.platform === 'win32'
                ? '@echo off\r\nif "%1"=="login" exit /b 1\r\necho 1.2.3\r\n'
                : '#!/bin/sh\nif [ "$1" = "login" ]; then exit 1; fi\necho 1.2.3\n');
            const before = await detectCliSnapshotOnDaemonPath(request);
            expect(before.clis.codex).toMatchObject({ installed: true, signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, dependencies: [] });
            vi.stubEnv('CODEX_API_KEY', 'fixture-key');
            const after = await detectCliSnapshotOnDaemonPath(request);
            expect(after.clis.codex).toMatchObject({ installed: true, signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, dependencies: [] });
        } finally {
            await fixture.cleanup();
        }
    });

    it('observes the real CLI-less Session factory and never reuses its retired readiness', async () => {
        const fixtureRoot = new URL('../../../../../packages/tests/fixtures/plugin-platform/agent-runtime-conformance/', import.meta.url);
        const sourceManifest = PluginManifestV2Schema.parse(JSON.parse(await readFile(new URL('.happier-plugin/plugin.json', fixtureRoot), 'utf8')));
        const nativeManifest = { ...sourceManifest, activation: { events: [] }, hostAccess: { required: [], optional: [] },
            contributes: { agents: sourceManifest.contributes.agents.map(({ cli: _cli, ...agent }) => agent) } };
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            plugins: [{ manifest: nativeManifest,
                // An authored activation variant, not a host mock: reuse the
                // incumbent deterministic factory without declaring native auth.
                files: { 'daemon.mjs': `import { createRuntime } from './agent-runtime.mjs';
export function activate(api) { api.agents.register('novel-native-agent', createRuntime, {
  sessionRunnerFactory: { module: './agent-runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 }
}); }`,
                    'agent-runtime.mjs': await readFile(new URL('agent-runtime.mjs', fixtureRoot), 'utf8') } }],
            runtimeOptions: { pluginIds: ['acme.native-runtime-proof'] },
        });
        runtimeFixtures.push(fixture);
        let connectedFixture: typeof fixture | null = null;
        try {
            const agentId = 'acme.native-runtime-proof/novel-native-agent';
            const request = { requestedCliNames: [agentId], includeLoginStatus: true };
            const snapshot = await detectCliSnapshotOnDaemonPath(request);
            expect(snapshot.clis[agentId]).toMatchObject({ available: true, installed: true,
                signIn: { status: 'unknown', loginSupport: 'unsupported', required: false } });
            expect(fixture.registry.agentRuntimesByAgentId.get(agentId)?.sessionRunnerFactoryBinding).toBeDefined();
            const data = buildCliCapabilityData({ request: { id: `cli.${agentId}` }, entry: snapshot.clis[agentId] });
            expect(projectMachineAgentsDetectResponse({ agents: [{ agentId, title: 'Native fixture' }],
                response: { protocolVersion: 1, results: { [`cli.${agentId}`]: { ok: true, data } } },
            }).items).toMatchObject([{ agentId, installed: true,
                signIn: { status: 'unknown', loginSupport: 'unsupported', required: false } }]);
            fixture.registry.retireConsumers();
            const retired = await detectCliSnapshotOnDaemonPath(request);
            expect(retired.clis[agentId]).not.toMatchObject({ available: true, installed: true });
            expect(retired.clis[agentId]?.signIn?.required).not.toBe(false);
            const absent = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['acme.absent/agent'], includeLoginStatus: true });
            expect(absent.clis['acme.absent/agent']).not.toMatchObject({ available: true, installed: true });
            expect(absent.clis['acme.absent/agent']?.signIn?.required).not.toBe(false);
            // The incumbent registration actually declares connected native
            // launch custody. No CLI does not remove that authentication fact.
            connectedFixture = await createAuthoredAdmittedPluginRuntimeFixture({
                controller: pluginReloadController,
                plugins: [{ manifest: { ...sourceManifest, activation: { events: [] },
                    contributes: { ...sourceManifest.contributes, agents: nativeManifest.contributes.agents } },
                    files: { 'daemon.mjs': await readFile(new URL('daemon.mjs', fixtureRoot), 'utf8'),
                        'agent-runtime.mjs': await readFile(new URL('agent-runtime.mjs', fixtureRoot), 'utf8') } }],
                runtimeOptions: { pluginIds: [sourceManifest.id] },
            });
            runtimeFixtures.push(connectedFixture);
            const connected = await detectCliSnapshotOnDaemonPath(request);
            expect(connected.clis[agentId]).toMatchObject({ available: true, installed: true,
                signIn: { status: 'unknown', loginSupport: 'unsupported', required: true } });
            expect(connectedFixture.registry.agentRuntimesByAgentId.get(agentId)?.connectedAccountLaunch).toBeDefined();
        } finally {
            // Suite cleanup joins the owner after every retained lease drains.
            await connectedFixture?.lease.release();
            await fixture.lease.release();
        }
    });

    it('offers an Agent its required tool only from the plugin that owns the shared install key', async () => {
        const home = await createProbeTempDir('happier-agent-inventory-shared-key');
        const pluginIds = ['acme.second', 'acme.first'];
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            plugins: pluginIds.map(pluginId => ({ files: { 'daemon.mjs': 'export function activate() {}' }, manifest: managedDependencyAgentManifest(pluginId, [{
                kind: 'pinnedArchive', installId: 'dep.acme.shared', version: '2.0.0',
                assetsByPlatform: { [`${process.platform}-${process.arch}`]: {
                    archiveUrl: `https://example.invalid/${pluginId}.tar.gz`, sha256: 'a'.repeat(64), executableSubpath: 'companion',
                } },
            }]) })),
            runtimeOptions: { pluginIds },
        });
        runtimeFixtures.push(fixture);
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', home.dir);
            vi.stubEnv('HOME', home.dir);
            vi.stubEnv('PATH', '');
            const agentIds = pluginIds.map(pluginId => `${pluginId}/agent`);
            const { clis } = await detectCliSnapshotOnDaemonPath({ requestedCliNames: agentIds, includeVersion: false });
            expect(clis['acme.first/agent']).toMatchObject({ install: { available: true, mode: 'vendor_recipe' },
                dependencies: [{ key: 'dep.acme.shared', installed: false }] });
            expect(clis['acme.second/agent']).toMatchObject({ install: { available: false, mode: 'manual', guideUrl: 'https://example.invalid/install' },
                dependencies: [{ key: 'acme.second/companion', installed: false }] });
        } finally {
            await fixture.lease.release();
            await home.cleanup();
        }
    });

    it.each([
        ['a JavaScript package', { kind: 'managedJavaScriptPackage', installId: 'dep.acme.kind', packageName: '@acme/companion', version: '1.2.3' }, true],
        ['a release for this computer', { kind: 'githubReleaseBinary', installId: 'dep.acme.kind', repo: 'acme/companion', assetNamePrefix: 'companion',
            targetByPlatform: Object.fromEntries(['', '-gnu', '-musl'].map(libc => [`${process.platform}-${process.arch}${libc}`, 'here'])) }, true],
        ['a release for other computers', { kind: 'githubReleaseBinary', installId: 'dep.acme.kind', repo: 'acme/companion', assetNamePrefix: 'companion',
            targetByPlatform: { 'freebsd-x64': 'elsewhere' } }, false],
    ] as const)('offers setup when the required tool comes from %s', async (_label, source, available) => {
        const home = await createProbeTempDir('happier-agent-inventory-source-kind');
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            controller: pluginReloadController,
            plugins: [{ files: { 'daemon.mjs': 'export function activate() {}' }, manifest: managedDependencyAgentManifest('acme.kind', [source]) }],
            runtimeOptions: { pluginIds: ['acme.kind'] },
        });
        runtimeFixtures.push(fixture);
        try {
            vi.stubEnv('HAPPIER_HOME_DIR', home.dir);
            vi.stubEnv('HOME', home.dir);
            vi.stubEnv('PATH', '');
            const { clis } = await detectCliSnapshotOnDaemonPath({ requestedCliNames: ['acme.kind/agent'], includeVersion: false });
            expect(clis['acme.kind/agent']).toMatchObject({ platform: { supported: available }, install: { available } });
        } finally {
            await fixture.lease.release();
            await home.cleanup();
        }
    });
});
