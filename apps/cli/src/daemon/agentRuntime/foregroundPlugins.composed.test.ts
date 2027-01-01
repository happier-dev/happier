import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { expect, it } from 'vitest';

import { configuration } from '@/configuration';
import { readCurrentDaemonPluginCatalog } from '@/plugins/daemon/currentCatalog';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { dispatchDaemonSpawnHookEvent } from '@/plugins/runtime/hooks/execution/dispatchDaemonSpawnHookEvent';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { readPluginSkills } from '@/prompts/skills/library/readPluginSkills';

import {
    createAgentStartConnectedAccountPurposes,
    createAgentStartPluginRegistryInputs,
    createAgentStartRequiredPluginInstaller,
} from './foregroundPlugins';

it('opens the service registry for Agent start with the published required plugin, peer Skill, replacement and refusal diagnostics', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-agent-start-plugins-'));
    const happyHomeDir = join(directory, 'home');
    const policy = configuration.organizationPolicy;
    const controller = createPluginReloadController({ happyHomeDir });
    let runtime: ReturnType<typeof createDaemonPluginRuntimeOwner> | undefined;
    const credentials = { token: 'test-token', encryption: null };
    const peer = 'acme.agent-start-peer';
    const blocked = 'acme.agent-start-blocked';
    const disabled = 'acme.agent-start-disabled';
    const background = 'acme.agent-start-background';
    const missing = 'acme.agent-start-missing';
    const replacement = 'happier.channels';
    const fixture = async (id: string, override: Parameters<typeof createPluginManifestV2Fixture>[0], code: string) => {
        const pluginRoot = join(directory, id);
        await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
        const manifest = createPluginManifestV2Fixture({ ...override, id });
        await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(manifest));
        await writeFile(join(pluginRoot, 'daemon.mjs'), code);
        if (id === peer) {
            const skillDirectory = join(pluginRoot, 'resources', 'skills', 'guide');
            await mkdir(skillDirectory, { recursive: true });
            await writeFile(join(skillDirectory, 'SKILL.md'), '---\nname: guide\ndescription: Check the project.\n---\nCheck the project before editing.\n');
        }
        await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId: id, manifestVersion: manifest.version });
    };
    const loadedSource = (id: string) => [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(join(directory, id + '.loaded'))}, 'loaded');`,
    ].join('\n');
    try {
        await fixture(peer, {
            contributes: {
                hooks: [{ id: 'augment', on: 'agent.spawnEnv.augment', category: 'augmentation', scope: 'daemon', executionKind: 'augment' }],
                skills: [{ id: 'guide', directory: './resources/skills/guide' }],
            },
        }, `${loadedSource(peer)}\nexport function activate(api) {
            api.hooks.register('augment', async () => ({ AGENT_START_PEER: 'ready' }));
        }`);
        await fixture(replacement, {
            version: '2.0.0',
            contributes: {
                actions: [{ id: 'replacement', title: 'Replacement', scopes: ['global'], surfaces: ['ui'],
                    execution: { target: 'daemon' }, dangerLevel: 'safe', placementBindings: [] }],
            },
        }, 'export function activate() {}');
        const startup = { activation: { events: [{ kind: 'startup' as const }] } };
        for (const id of [blocked, disabled]) {
            await fixture(id, startup, `${loadedSource(id)}\nexport function activate() {}`);
        }
        await fixture(background, startup, `${loadedSource(background)}\nexport function activate() {
            throw new Error('Unrelated startup failed');
        }`);
        const store = createPluginRegistryStateStore({
            happyHomeDir,
            // Prepare durable fixture state before attaching the daemon's real runtime lifecycle.
            runtimeLifecycle: { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) },
        });
        await store.setEnabled(peer, false);
        await store.setEnabled(disabled, false);
        Object.assign(configuration, { organizationPolicy: parseOrganizationPolicyV1(JSON.stringify({
            schemaVersion: 4, organization: 'Example', plugins: { required: [missing, peer], blocked: [blocked] },
        })) });

        const readRegistrySourceHome = () => 'http://127.0.0.1:1';
        const connectedAccountPurposes = createAgentStartConnectedAccountPurposes({
            credentials,
            reloadController: controller,
            establishedRuntimeOwner: {
                invokeWithReceipt: async () => { throw new Error('Unexpected Account materialization'); },
                invokeDirectMaterial: async () => { throw new Error('Unexpected Account materialization'); },
            },
            resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
        });
        runtime = createDaemonPluginRuntimeOwner({
            ...createAgentStartPluginRegistryInputs({
                happyHomeDir, credentials, readRegistrySourceHome, reloadController: controller,
                connectedAccountPurposes,
                accountStorageDependencies: { readCredentials: async () => null },
                awaitAccountSettingsReadiness: async () => {},
            }),
            staleCandidateCleanup: 'disabled',
        });
        await runtime.initialize();
        expect((await store.read()).plugins[peer]?.state.enabled).toBe(false);

        const install = createAgentStartRequiredPluginInstaller({
            happyHomeDir, readRegistrySourceHome, changeService: runtime.changeService,
        });
        await expect(install()).resolves.toEqual(new Map([[missing, expect.objectContaining({ code: 'no_organization_catalog' })]]));
        expect((await store.read()).plugins[peer]?.state.enabled).toBe(true);
        const catalog = await readCurrentDaemonPluginCatalog({
            happyHomeDir, reloadController: controller, includeRequiredRefusals: true,
        });
        expect(catalog.find(({ pluginId }) => pluginId === missing)).toMatchObject({
            enabled: false,
            diagnostics: expect.arrayContaining([expect.objectContaining({ details: { reason: 'no_organization_catalog' } })]),
        });

        const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ controller });
        try {
            const { registry } = lease;
            const declarations = registry.contributes;
            expect(declarations.pluginDeclarations?.filter(({ pluginId }) => pluginId === replacement)
                .map(({ manifest }) => manifest.version)).toEqual(['2.0.0']);
            expect(declarations.actions.filter(({ pluginId }) => pluginId === replacement)
                .map(({ definition }) => definition.id)).toEqual(['replacement']);
            expect(declarations.activationTargets.map(({ pluginId }) => pluginId)).toContain(peer);
            expect(registry.pluginDiagnosticsByPluginId[background]).toContainEqual(
                expect.objectContaining({ code: 'plugin_activation_failed' }),
            );
            expect(declarations.activationTargets.map(({ pluginId }) => pluginId)).not.toContain(disabled);
            expect(declarations.activationTargets.map(({ pluginId }) => pluginId)).not.toContain(blocked);
            const skills = await readPluginSkills(undefined, [pluginSkillIdV1({ pluginId: peer, localId: 'guide' })], declarations);
            expect(skills).toEqual([expect.objectContaining({ provenance: expect.objectContaining({ pluginId: peer }) })]);
            const hook = await dispatchDaemonSpawnHookEvent({
                happyHomeDir, runtimeRegistry: registry,
                event: { eventId: 'agent.spawnEnv.augment', agentId: 'claude', cwd: directory, payload: { timestampMs: 1 } },
            });
            expect(hook.aggregate).toMatchObject({ executionKind: 'augment', result: { AGENT_START_PEER: 'ready' } });
            expect(existsSync(join(directory, peer + '.loaded'))).toBe(true);
            expect(existsSync(join(directory, background + '.loaded'))).toBe(true);
            expect(existsSync(join(directory, blocked + '.loaded'))).toBe(false);
            expect(existsSync(join(directory, disabled + '.loaded'))).toBe(false);
        } finally {
            await lease.release();
        }
    } finally {
        Object.assign(configuration, { organizationPolicy: policy });
        try {
            await runtime?.changeService.shutdown();
            await controller.shutdown();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }
});
