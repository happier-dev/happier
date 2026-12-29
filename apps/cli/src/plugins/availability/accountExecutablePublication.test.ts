import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it, vi } from 'vitest';

import {
    normalizePluginReleaseFactsV1,
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentsListActionInputV1Schema,
    PluginAvailabilityUiArtifactPublishActionInputV1Schema,
    type PluginAccountPluginUiArtifactLinkV1,
    type PluginUiReleaseSlotV1,
} from '@happier-dev/protocol/plugins/availability';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import type { PluginUiHostedStaticArtifactV2 } from '@happier-dev/protocol/plugins/ui/uiArtifactsManifest';
import axios from '@/api/client/credentialAxios';
import { GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH } from '@/plugins/install/ui/generatedArtifacts';
import type { PluginAccountExecutableSource } from '@/plugins/store/registry/currentState';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';

import { publishInstalledAccountExecutables } from './accountExecutablePublication';

it('publishes readable siblings and only fills slots still missing on a later read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-account-publication-'));
    const binding = { serverUrl: 'https://publication.example.test', credentials: { token: 'fixture', encryption: null } };
    const [healthy, unreadable] = ['acme.healthy', 'acme.unreadable'] as const;
    const published: PluginAccountPluginUiArtifactLinkV1[] = [];
    let listReads = 0;
    let page: 'malformed' | 'partial' | 'complete' = 'malformed';
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url === binding.serverUrl + '/v1/account/encryption/currentness') {
            return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null,
                contentKeyFingerprint: null, updatedAt: 1 } };
        }
        expect(url).toBe(binding.serverUrl + '/v1/account/encryption');
        return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    try {
        const fixture = async (pluginId: string) => {
            const installedRoot = join(root, pluginId);
            const relativePath = 'hosted-web/hosted/index.html';
            const bytes = Buffer.from('<html>Plugin fixture</html>');
            const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
            const path = join(installedRoot, GENERATED_PLUGIN_UI_ARTIFACTS_ROOT_RELATIVE_PATH, relativePath);
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, bytes);
            const graph: PluginUiHostedStaticArtifactV2 = {
                artifactId: 'hosted', tier: 'hostedWeb', entry: relativePath, digest,
                files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
                builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '^1.0.0',
            };
            const slot: PluginUiReleaseSlotV1 = {
                contributionId: 'panel', artifactId: graph.artifactId, tier: graph.tier, platform: 'web',
                artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange, artifactGraph: graph,
            };
            const manifest = createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0', entrypoints: {} });
            const release = normalizePluginReleaseFactsV1({
                ref: { pluginId, version: manifest.version }, normalizedManifest: manifest,
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                collectionContracts: [], uiSlots: [slot],
                packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
            });
            return { release, source: { installedRoot, release, artifacts: [{ graph, slots: [slot] }] } satisfies PluginAccountExecutableSource };
        };
        const fixtures = await Promise.all([fixture(healthy), fixture(unreadable)]);
        const sources = fixtures.map(({ source }) => source);
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (url === binding.serverUrl + PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                listReads += 1;
                expect(PluginAvailabilityIntentsListActionInputV1Schema.parse(body).pluginIds).toEqual([healthy, unreadable]);
                return { data: {
                    availabilityCursor: 1, pluginIds: [healthy, unreadable],
                    failedPluginIds: page === 'malformed' ? 'invalid' : page === 'partial' ? [unreadable] : [],
                    intentReads: fixtures.filter(({ release }) => page === 'complete' || release.ref.pluginId === healthy)
                        .map(({ release }) => ({ pluginId: release.ref.pluginId, response: {
                            availabilityCursor: 1,
                            hostingCapability: { enabled: true, maxArtifactBytes: 10000, maxAccountBytes: 10000 },
                            intent: { pluginId: release.ref.pluginId, desiredVersion: release.ref.version, enabled: true,
                                offlineUiHosting: 'enabled', writableCollections: [], revision: '1' },
                            release, uiArtifacts: published.filter(link => link.release.pluginId === release.ref.pluginId), packageAssets: [],
                        } })),
                } };
            }
            expect(url).toBe(binding.serverUrl + PluginAvailabilityActionHttpPathsV1['account.plugins.availability.uiArtifact.publish']);
            const { release, accountArtifactId, slot: { artifactGraph: _graph, ...coordinates } } =
                PluginAvailabilityUiArtifactPublishActionInputV1Schema.parse(body);
            const link = { ...coordinates, release, accountArtifactId };
            published.push(link);
            return { data: { outcome: 'created', link } };
        });
        try {
            await expect(publishInstalledAccountExecutables(binding, sources)).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: ['failedPluginIds'] })]) });
            expect(published).toEqual([]);

            page = 'partial';
            await publishInstalledAccountExecutables(binding, sources);
            expect(published.map(link => link.release.pluginId)).toEqual([healthy]);

            page = 'complete';
            await publishInstalledAccountExecutables(binding, sources);
            expect(published.map(link => link.release.pluginId)).toEqual([healthy, unreadable]);
            expect(listReads).toBe(3);
        } finally {
            post.mockRestore();
        }
    } finally {
        get.mockRestore();
        await rm(root, { recursive: true, force: true });
    }
});
