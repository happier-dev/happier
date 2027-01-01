import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { expect, it } from 'vitest';

import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { readPluginSkills } from '@/prompts/skills/library/readPluginSkills';

import { dispatchDaemonSpawnHookEvent } from '../hooks/execution/dispatchDaemonSpawnHookEvent';
import { resolveExecutablePluginRuntimeRegistry } from '../resolveExecutablePluginRuntimeRegistry';

it.each(['foreground', 'daemon'] as const)('resolves a peer spawn hook and Skill for Claude (%s)', async (mode) => {
    const root = await mkdtemp(join(tmpdir(), 'speed-finish-graph-fixture-'));
    const happyHomeDir = join(root, 'home');
    const peerId = 'acme.graph-peer';
    const unrelatedId = 'acme.graph-background';
    let registry: Awaited<ReturnType<typeof resolveExecutablePluginRuntimeRegistry>> | undefined;
    try {
        const markerSource = (id: string) => [
            "import { writeFileSync } from 'node:fs';",
            `writeFileSync(${JSON.stringify(join(root, id + '.loaded'))}, 'loaded');`,
        ].join('\n');
        const peerSource = markerSource(peerId) + `
export function activate(api) {
    api.hooks.register('augment', async () => ({ GRAPH_SPAWN: 'ready' }));
}
`;
        const unrelatedSource = markerSource(unrelatedId) + '\nexport function activate() {}\n';
        for (const [id, source, overrides] of [
            [peerId, peerSource, {
                contributes: {
                    hooks: [{ id: 'augment', on: 'agent.spawnEnv.augment', category: 'augmentation', scope: 'daemon', executionKind: 'augment' }],
                    skills: [{ id: 'guide', directory: './resources/skills/guide' }],
                },
            }],
            [unrelatedId, unrelatedSource, { activation: { events: [{ kind: 'startup' }] } }],
        ] as const) {
            const pluginRoot = join(root, id);
            await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
            await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(createPluginManifestV2Fixture({ id, ...overrides })));
            await writeFile(join(pluginRoot, 'daemon.mjs'), source);
            if (id === peerId) {
                const skillRoot = join(pluginRoot, 'resources', 'skills', 'guide');
                await mkdir(skillRoot, { recursive: true });
                await writeFile(join(skillRoot, 'SKILL.md'), '---\nname: guide\ndescription: Check the project.\n---\nCheck the project before editing.\n');
            }
            await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId: id, manifestVersion: '1.0.0' });
        }
        const contributes = await resolveMergedContributionRegistry({ happyHomeDir });
        registry = await resolveExecutablePluginRuntimeRegistry({
            happyHomeDir,
            contributes,
            ...(mode === 'foreground' ? { activationMode: 'foreground' as const } : {}),
        });

        expect(registry.contributes.activationTargets).toEqual(expect.arrayContaining([
            expect.objectContaining({ pluginId: unrelatedId, activationEvents: ['startup'] }),
        ]));
        expect(contributes.resourcesById).toBeDefined();
        expect(registry.contributes.resourcesById === contributes.resourcesById).toBe(true);
        expect(registry.contributes.occurrenceIdsByPluginId?.[peerId]).toBeDefined();
        const skills = await readPluginSkills(undefined, [pluginSkillIdV1({ pluginId: peerId, localId: 'guide' })], registry.contributes);
        expect(skills).toEqual([expect.objectContaining({ provenance: expect.objectContaining({ pluginId: peerId }) })]);
        expect(existsSync(join(root, peerId + '.loaded'))).toBe(false);

        const result = await dispatchDaemonSpawnHookEvent({
            happyHomeDir,
            runtimeRegistry: registry,
            event: { eventId: 'agent.spawnEnv.augment', agentId: 'claude', cwd: root, payload: { timestampMs: 1 } },
        });
        expect(result.aggregate).toMatchObject({ executionKind: 'augment', result: { GRAPH_SPAWN: 'ready' } });

        const loaded = [[peerId, peerSource], [unrelatedId, unrelatedSource]].filter(([id]) => existsSync(join(root, id + '.loaded')));
        expect(loaded.map(([id]) => id)).toEqual(mode === 'foreground' ? [peerId] : [peerId, unrelatedId]);
    } finally {
        try {
            await registry?.dispose();
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    }
});
