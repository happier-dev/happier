import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createBundledActivationSourceResolver } from './bundledActivationSource';
import { resolveAccountPluginActivationSources, setCurrentAccountPluginEnabled } from './accountPluginActivationSource';

describe('Account revalidation HTTP cost', () => {
    it('changes enablement using only the named plugin intent, without Machine declaration bytes', async () => {
        const app = fastify();
        const pluginId = 'happier.channels';
        const intent = { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'enabled',
            writableCollections: [], revision: '1' } as const;
        const response = { availabilityCursor: 1, hostingCapability: { enabled: false },
            intent, release: null, uiArtifacts: [], packageAssets: [] };
        // The current Home projects declaration identities unless bodies are requested by digest.
        const declarations = Array.from({ length: 490 }, (_, index) => ({
            machineId: 'machine-' + index, machineInstallationId: 'installation-' + index,
            declaration: { declarationDigestSha256: 'sha256:' + 'a'.repeat(64) },
        }));
        const readBodies: unknown[] = [];
        const setBodies: unknown[] = [];
        let readBytes = 0;
        app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async (request, reply) => {
            readBodies.push(request.body);
            const omit = (request.body as { omitDeclarations?: true }).omitDeclarations;
            const body = JSON.stringify(omit ? response : { ...response, machineDeclarations: declarations });
            readBytes += Buffer.byteLength(body);
            return reply.type('application/json').send(body);
        });
        app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.set'], async request => {
            setBodies.push(request.body);
            return { intent: { ...intent, enabled: false, revision: '2' } };
        });
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await expect(setCurrentAccountPluginEnabled({
                credentials: { token: 'fixture', encryption: null }, serverUrl, pluginId, enabled: false,
            })).resolves.toMatchObject({ intent: { enabled: false, revision: '2' } });
            expect(setBodies).toEqual([{ pluginId, desiredVersion: null, enabled: false, offlineUiHosting: 'enabled',
                writableCollections: [], expectedRevision: '1' }]);
            expect.soft(readBodies).toEqual([{ pluginId, omitDeclarations: true }]);
            expect(readBytes).toBe(Buffer.byteLength(JSON.stringify(response)));
        } finally {
            await app.close();
        }
    });

    it('revalidates Account custody without transferring unconsumed Machine declarations per detail open', async () => {
        const home = await mkdtemp(join(tmpdir(), 'account-http-bytes-'));
        const app = fastify();
        const pluginId = 'happier.channels';
        const declaration = loadCurrentBundledPluginLocatorResult({ pluginIds: [pluginId] }).loadedPlugins[0]!;
        // The retained Account census has 490 Machine declarations of about 128 KiB each.
        // Keep this source-shaped workload at the HTTP boundary; selection and parsing are real.
        const manifest = normalizePluginManifestV2({ schemaVersion: 2, id: pluginId, version: declaration.manifest.version,
            displayName: 'Scale-shaped declaration', engines: { happier: '^1.0.0' }, contributes: {},
            metadata: { body: 'x'.repeat(128 * 1024) } });
        let enabled = true;
        let reads = 0;
        let declarationBodies = 0;
        let bytes = 0;
        const response = () => ({ availabilityCursor: 1, hostingCapability: { enabled: false },
            intent: { pluginId, desiredVersion: null, enabled, offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
            release: null, uiArtifacts: [], packageAssets: [] });
        app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async () => ({
            availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId, response: response() }] }));
        app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async (request, reply) => {
            const omit = typeof request.body === 'object' && request.body !== null && Reflect.get(request.body, 'omitDeclarations') === true;
            reads++;
            const body = JSON.stringify({ ...response(), ...(omit ? {} : { machineDeclarations: Array.from({ length: 490 }, (_, i) => ({
                machineId: 'machine-' + i, machineInstallationId: 'installation-' + i,
                declaration: { declarationDigestSha256: 'sha256:' + 'a'.repeat(64), manifest },
            })) }) });
            declarationBodies += omit ? 0 : 490;
            bytes += Buffer.byteLength(body);
            return reply.type('application/json').send(body);
        });
        const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            const source = await resolveAccountPluginActivationSources({
                contributes: createResolvedContributionRegistry(projectLoadedPluginContributes({ provenance: 'first_party',
                    loadResult: { loadedPlugins: [declaration], diagnosticsByPluginId: {} } })),
                paths: resolvePluginStorePaths({ happyHomeDir: home }), credentials: { token: 'fixture', encryption: null },
                serverUrl, isCurrent: () => true,
                resolveBundledActivationSource: createBundledActivationSourceResolver({ bundledDeclarations: [declaration],
                    bundledPackageNames: [declaration.sourceSpec.locator] }),
            });
            expect(source.readSelection(pluginId)).toMatchObject({ kind: 'available' });
            for (let i = 0; i < 4; i++) expect(await source.revalidate(pluginId)).toBe(true);
            console.info('ACCOUNT_REVALIDATION_HTTP_BYTES', JSON.stringify({ reads, declarationBodies, bytes }));
            expect(reads).toBe(4);
            expect(declarationBodies).toBe(0);
            expect(bytes).toBe(4 * Buffer.byteLength(JSON.stringify(response())));
            enabled = false;
            expect(await source.revalidate(pluginId)).toBe(false);
        } finally { await app.close(); await rm(home, { recursive: true, force: true }); }
    });
});
