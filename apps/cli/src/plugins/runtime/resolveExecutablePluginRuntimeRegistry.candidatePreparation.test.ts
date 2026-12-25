import { renderBundledDeclarationAsset } from '../projection/registry/builtIn/declarationAssets.ts';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import {
    compilePluginJsonSchema,
    encodePluginCollectionLogicalValueV1,
    isValidPluginJsonSchemaValue,
    normalizePluginAccountCollectionContractsV1,
    PluginAccountCollectionContributionV1Schema,
    PluginManifestV2Schema,
    PluginUiArtifactDigestV1Schema,
    type NormalizedPluginAccountCollectionContractV1,
    type PluginAccountCollectionContributionV1,
} from '@happier-dev/protocol';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    PluginUiArtifactsManifestV2Schema,
} from '@happier-dev/protocol/plugins/ui';
import { PLUGIN_MANIFEST as channelsManifest } from '@happier-dev/plugins-channels/manifest';
import type { StoredCredentials } from '@/persistence';

import type {
    AccountPluginDataStorageHostDependencies,
} from './context/accountPluginDataStorage';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createBundledPluginPublicationFsFixture } from '@/plugins/projection/registry/builtIn/locators.testkit';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import {
    collectResolvedGeneratedReactNativeCollectionMigrationArtifactOwners,
    findGeneratedReactNativeCollectionMigrationsModule,
} from '../projection/registry/ui/generatedUiArtifactOwners';
import { resolveLocalPathPluginSource } from '@/plugins/discovery/sources/localPath';
import { readInstalledPluginCatalog } from '@/plugins/projection/catalog/installed';
import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { joinInstalledCatalogRuntimeIntrospection } from '@/plugins/projection/introspection/catalogSnapshot';
import { evaluateManifestPluginDevelopmentCandidate } from '@/plugins/authoring/sourceModule';
import { compactActionSchemas } from '../../../scripts/build-owned/bundledPlugins/actionSchemas';
import { bindPluginRuntimeSourceAuthority } from './sourceAuthority';
import { createDaemonPluginCollectionCandidatePreparationHandler } from '@/rpc/handlers/daemonPluginCollectionCandidatePreparation';
import { PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/data/collectionsV1';

import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from './resolveExecutablePluginRuntimeRegistry';

const pluginId = 'acme.collection-candidate';
const collectionId = 'tasks';
const targetVersion = '2.0.0';
const migrationArtifact = { artifactId: 'candidate-migrations-artifact', exportName: 'collectionMigrations' as const };
const migrationArtifactEntry = `react-native/${migrationArtifact.artifactId}/entry.cjs.bundle`;
const migrationArtifactBytes = Buffer.from('exports.collectionMigrations = {};');
const artifactFiles = [{ relativePath: migrationArtifactEntry, bytes: migrationArtifactBytes }];
const currentArtifactDigest = computePluginUiArtifactFileSetSha256DigestV1(artifactFiles);
const forgedArtifactDigest = PluginUiArtifactDigestV1Schema.parse(`sha256:${'b'.repeat(64)}`);
const moduleLoadMarker = '__happier_collection_candidate_module_loads__';

const sourceCollection: PluginAccountCollectionContributionV1 = {
    id: collectionId,
    schemaVersion: 1,
    schema: {
        type: 'object',
        properties: {
            id: { type: 'string', maxLength: 256 },
        },
        required: ['id'],
        additionalProperties: false,
    },
    rowIdField: 'id',
    serverReadable: ['id'],
    indexes: [],
    uiQueries: [],
    relations: [],
    identityFields: [],
    migrations: [],
};

const targetCollection = Object.freeze({
    id: collectionId,
    migrationArtifact,
    schemaVersion: 2,
    readableSchemaVersions: [1],
    schema: {
        type: 'object',
        properties: {
            id: { type: 'string', maxLength: 256 },
            status: { type: 'string', maxLength: 256 },
        },
        required: ['id', 'status'],
        additionalProperties: false,
    },
    rowIdField: 'id',
    serverReadable: ['id', 'status'],
    indexes: [],
    uiQueries: [],
    relations: [],
    identityFields: [],
    migrations: [{
        id: 'tasks-v1-to-v2',
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
    }],
} satisfies PluginAccountCollectionContributionV1);

function accountStorageDependencies(postCalls: unknown[]): AccountPluginDataStorageHostDependencies {
    const credentials = { token: 'candidate-account-token', encryption: null } satisfies StoredCredentials;
    return Object.freeze({
        readCredentials: async () => credentials,
        isCurrentAccount: (current) => current.token === credentials.token,
        resolveAccountScopeKey: () => 'candidate-account-scope',
        resolveBaseUrl: () => 'https://data.example.test',
        resolveAccountEncryptionCurrentness: async () => ({
            mode: 'plain' as const,
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const },
        }),
        http: {
            async get(url: string) {
                if (url.endsWith('/v1/account/encryption')) {
                    return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                }
                throw new Error(`Unexpected candidate-preparation GET: ${url}`);
            },
            async post(url: string, body: string) {
                postCalls.push({ url, body: JSON.parse(body) });
                throw new Error(`Forged candidate digest must not prepare Account Data: ${url}`);
            },
        },
    });
}

async function seedCandidateFixture(input: Readonly<{
    happyHomeDir: string;
    pluginRoot: string;
    readCollection?: boolean;
}>): Promise<void> {
    const manifest = {
        schemaVersion: 2,
        id: pluginId,
        version: targetVersion,
        displayName: 'Candidate preparation fixture',
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' },
        hostAccess: { required: input.readCollection ? [{ id: 'account-state', capability: 'storage.account', reason: 'Read retained tasks.', scope: { enabled: true } }] : [], optional: [] },
        contributes: {
            actions: [{
                id: 'candidate-action',
                title: 'Candidate action',
                scopes: ['global'],
                surfaces: ['cli'],
                execution: { target: 'daemon' },
                placementBindings: ['primary'],
                dangerLevel: 'safe',
                ...(input.readCollection ? { hostAccess: ['account-state'] } : {}),
            }],
            accountCollections: [targetCollection],
            ui: {
                renderers: [{
                    id: 'candidate-migrations',
                    kind: 'reactNative',
                    artifact: 'candidate-migrations-artifact',
                    requiredHostMethods: [],
                }],
            },
        },
    };
    const artifactManifest = PluginUiArtifactsManifestV2Schema.parse({
        version: 2,
        entries: [{
            artifactId: migrationArtifact.artifactId,
            tier: 'reactNative',
            entry: migrationArtifactEntry,
            files: [{
                relativePath: migrationArtifactEntry,
                digest: computePluginUiArtifactSha256DigestV1(migrationArtifactBytes),
                byteSize: migrationArtifactBytes.length,
            }],
            digest: currentArtifactDigest,
            builtWith: { bundler: 'esbuild', version: '0.27.2' },
            executable: { exports: [migrationArtifact.exportName, 'renderSurface'] },
            hostUiApiRange: '^1.0.0',
        }],
    });
    await mkdir(join(input.pluginRoot, '.happier-plugin'), { recursive: true });
    const artifactRoot = join(input.pluginRoot, 'dist', 'happier-plugin-ui');
    await mkdir(join(artifactRoot, 'react-native', migrationArtifact.artifactId), { recursive: true });
    await writeFile(join(artifactRoot, migrationArtifactEntry), migrationArtifactBytes);
    await writeFile(
        join(input.pluginRoot, '.happier-plugin', 'plugin.json'),
        JSON.stringify(manifest),
        'utf8',
    );
    await writeFile(
        join(artifactRoot, 'ui-artifacts.json'),
        JSON.stringify(artifactManifest),
        'utf8',
    );
    await writeFile(join(input.pluginRoot, 'daemon.mjs'), [
        `globalThis[${JSON.stringify(moduleLoadMarker)}] = (globalThis[${JSON.stringify(moduleLoadMarker)}] ?? 0) + 1;`,
        `export const manifest = ${JSON.stringify(manifest)};`,
        'export function activate(api) {',
        input.readCollection
            ? `  api.actions.register('candidate-action', async (_input, context) => { const row = await context.services.storage.account.collection({ ...manifest.contributes.accountCollections[0], migrations: collectionMigrations.tasks }).get('task-1'); return { status: row?.value.status ?? null }; });`
            : "  api.actions.register('candidate-action', async () => ({ ok: true }));",
        '}',
        'export const collectionMigrations = {',
        `  ${JSON.stringify(collectionId)}: [{`,
        "    id: 'tasks-v1-to-v2',",
        '    fromSchemaVersion: 1,',
        '    toSchemaVersion: 2,',
        "    migrate: (value) => ({ ...value, status: 'open' }),",
        '  }],',
        '};',
        '',
    ].join('\n'), 'utf8');
    await seedCurrentLocalPathPluginFixture({
        happyHomeDir: input.happyHomeDir,
        pluginRoot: input.pluginRoot,
        pluginId,
        manifestVersion: targetVersion,
    });
}

async function prepareFixtureDevelopmentGraph(happyHomeDir: string, pluginRoot: string) {
    const contributes = await resolvePluginContributes({ happyHomeDir, existingAgentIds: new Set() });
    const target = contributes.activationTargets?.find((entry) => entry.pluginId === pluginId);
    if (!target?.daemonEntryPath) throw new Error('Expected the fixture daemon entry');
    const sourceRoot = target.sourceSpec?.resolvedPath ?? pluginRoot;
    if (typeof sourceRoot !== 'string') throw new Error('Expected the resolved fixture source root');
    const physicalSource = await resolveLocalPathPluginSource({ locator: sourceRoot });
    if (!physicalSource.ok) throw new Error('Expected the physical fixture source');
    const authority = bindPluginRuntimeSourceAuthority({
        custody: { kind: 'development', registeredRootId: physicalSource.pluginRootPath },
        resolvedRoot: physicalSource.pluginRootPath,
        observedRevision: 1,
    });
    if (authority.kind !== 'development') throw new Error('Expected development source custody');
    const { graph } = await evaluateManifestPluginDevelopmentCandidate({ source: physicalSource, sourceAuthority: authority });
    return {
        contributes: createResolvedContributionRegistry(contributes),
        preparedDevelopmentActivationGraphsByPluginId: new Map([[pluginId, graph]]),
    };
}

describe('Collection candidate preparation runtime owner', () => {
    it('reports exact Collection candidate retirement when Home confirms it after the daemon target changes', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-candidate-retirement-home-'));
        let runtime: ResolvedExecutablePluginRuntimeRegistry | undefined;
        try {
            const [source] = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: [sourceCollection] });
            const [target] = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: [targetCollection] });
            if (!source || !target) throw new Error('Expected the persisted candidate Collection contracts');
            const contractRef = ({ pluginId, collectionId, schemaVersion, contractDigest }: NormalizedPluginAccountCollectionContractV1) => ({
                pluginId, collectionId, schemaVersion, contractDigest,
            });
            const binding = {
                source: contractRef(source),
                target: contractRef(target),
                candidate: { releaseVersion: targetVersion, artifactDigest: currentArtifactDigest },
            };
            const daemonTarget = { serverIdentityId: 'srv_candidate_fixture', machineId: 'candidate-machine' };
            const otherTarget = { ...daemonTarget, machineId: 'other-machine' };
            let currentTarget = otherTarget;
            const postCalls: unknown[] = [];
            const dependencies = accountStorageDependencies(postCalls);
            const registry = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                pluginIds: [],
                accountStorageDependencies: {
                    ...dependencies,
                    http: {
                        ...dependencies.http!,
                        async post(url, body) {
                            postCalls.push({ url, body: JSON.parse(body) });
                            currentTarget = otherTarget;
                            return { status: 200, data: { status: 'retired' } };
                        },
                    },
                },
            });
            runtime = registry;
            const handler = createDaemonPluginCollectionCandidatePreparationHandler({
                resolveCurrentTarget: async () => currentTarget,
                acquireRuntimeRegistryLease: async () => ({ registry, release: async () => {} }),
            });
            const request = { version: 1, daemonTarget, operation: 'retire', bindings: [binding] };

            await expect(handler(request)).resolves.toEqual({ version: 1, kind: 'unavailable', code: 'daemon_target_mismatch' });
            expect(postCalls).toEqual([]);

            currentTarget = daemonTarget;
            const result = await handler(request);
            expect(postCalls).toEqual([{
                url: `https://data.example.test${PLUGIN_COLLECTION_CANDIDATE_PREPARATION_RETIRE_HTTP_PATH_V1}`,
                body: { binding },
            }]);
            expect(result).toEqual({ version: 1, kind: 'retired' });
        } finally {
            await runtime?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('promotes a retained Channels writer using the bundled declaration and real daemon migrations', async () => {
        const authorManifest = PluginManifestV2Schema.parse(channelsManifest);
        const publishedManifest = PluginManifestV2Schema.parse(compactActionSchemas(authorManifest));
        expect(computePluginManifestDigestV2(authorManifest)).not.toBe(computePluginManifestDigestV2(publishedManifest));
        const pluginId = authorManifest.id;
        const collectionId = 'channel-state';
        const sourceFixture = JSON.parse(await readFile(new URL(
            '../../../../../packages/plugins/channels/src/testkit/fixtures/channelStateV23.json', import.meta.url,
        ), 'utf8'));
        const source = PluginAccountCollectionContributionV1Schema.parse(sourceFixture.collection);
        const current = PluginAccountCollectionContributionV1Schema.parse(
            authorManifest.contributes.accountCollections.find(entry => entry.id === collectionId),
        );
        const contractFor = (contribution: PluginAccountCollectionContributionV1) => {
            const [contract] = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: [contribution] });
            return contract!;
        };
        const ref = (contract: NormalizedPluginAccountCollectionContractV1) => ({
            pluginId, collectionId, schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest,
        });
        const sourceContract = contractFor(source);
        const targetContract = contractFor(current);
        const retainedWriter = ref(sourceContract);
        const intent = { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [retainedWriter], revision: '0' };
        const rowId = 'checkpoint-1';
        const checkpoint = { id: rowId, 'record-kind': 'checkpoint', v: 1, 'connection-id': 'connection-1', 'created-at': 0, 'updated-at': 1, payload: {
            authorityEpoch: 1, opaqueToken: { offset: 1 }, lastOccurrenceId: null, revision: 1, nextPollNotBeforeMs: null,
        } };
        const encodeCheckpoint = (contract: NormalizedPluginAccountCollectionContractV1) => {
            const validator = compilePluginJsonSchema(contract.schema);
            const result = encodePluginCollectionLogicalValueV1({ writePolicy: null, contract, value: checkpoint,
                isValidLogicalValue: value => isValidPluginJsonSchemaValue(validator, value),
                encryptionMode: 'plain', material: null, randomBytes,
            });
            if (result.status !== 'encoded') throw new Error(`Invalid retained Channels checkpoint: ${result.reason}`);
            return { content: result.content, projection: result.projection };
        };
        const retainedCheckpoint = encodeCheckpoint(sourceContract);
        const migratedCheckpoint = encodeCheckpoint(targetContract);
        let staged = false;
        let promotedWriter: typeof retainedWriter | undefined;
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bundled-writer-preparation-'));
        const declaration = join(happyHomeDir, 'channels.declaration.json');
        await writeFile(declaration, renderBundledDeclarationAsset(JSON.stringify(publishedManifest)));
        const openSync = fs.openSync;
        const declarationOpen = vi.spyOn(fs, 'openSync').mockImplementation((path, ...args) =>
            openSync(String(path).replaceAll('\\', '/').endsWith('/assets/bundled-plugin-manifests/channels.json')
                ? declaration : path, ...args));
        const publication = createBundledPluginPublicationFsFixture({ ...fs });
        const readFileSync = vi.spyOn(fs, 'readFileSync').mockImplementation(publication.readFileSync);
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        try {
            const dependencies = accountStorageDependencies([]);
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir, pluginIds: [pluginId],
                contributes: createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds: [pluginId] })),
                resolveDevelopmentSourceAuthority: ({ pluginId: sourcePluginId, rootPath }) => sourcePluginId === pluginId
                    ? { kind: 'development', registeredRootId: rootPath, canonicalRoot: rootPath, observedRevision: 1 }
                    : null,
                accountStorageDependencies: {
                    ...dependencies,
                    http: {
                        ...dependencies.http!,
                        async post(url, body) {
                            const request = JSON.parse(body);
                            if (url.endsWith('/candidate-preparation/source-page')) {
                                return { status: 200, data: { rows: [{ rowId, revision: 1, ...retainedCheckpoint, alreadyStaged: false }] } };
                            }
                            if (url.endsWith('/candidate-preparation/stage')) {
                                expect(request.items).toEqual([{ source: { rowId, revision: 1 }, target: migratedCheckpoint }]);
                                staged = true;
                                return { status: 200, data: { results: [{ status: 'staged' }] } };
                            }
                            if (!url.endsWith('/collection-writers/claim')) throw new Error(`Unexpected POST: ${url}`);
                            if (!request.manifest) return { status: 404, data: { error: 'plugin_declaration_not_found' } };
                            const manifest = PluginManifestV2Schema.parse(request.manifest);
                            const targetCollection = manifest.contributes.accountCollections.find(entry => entry.id === collectionId);
                            if (!targetCollection) throw new Error('The bundled claim must declare channel-state');
                            const target = ref(contractFor(targetCollection));
                            if (request.prepare) {
                                return { status: 200, data: { intent, preparation: [{ source, binding: {
                                    source: retainedWriter, target,
                                    candidate: { releaseVersion: manifest.version, artifactDigest: computePluginManifestDigestV2(manifest), releaseLessManifest: manifest },
                                } }] } };
                            }
                            if (!staged) return { status: 400, data: { error: 'plugin_intent_writable_collections_not_ready' } };
                            promotedWriter = target;
                            return { status: 200, data: { intent: { ...intent, writableCollections: [target], revision: '1' } } };
                        },
                    },
                },
            });
            const materialization = runtime.readReleaseLessMaterializations?.().find(entry => entry.pluginId === pluginId);
            expect(materialization?.trustState).toBe('trusted');
            await runtime.claimReleaseLessDeclarations().catch((error: unknown) => {
                if (!(error instanceof AggregateError)) throw error;
                expect(error.errors).toEqual([]);
            });
            expect(promotedWriter).toEqual(ref(targetContract));
        } finally {
            await runtime?.dispose();
            declarationOpen.mockRestore();
            readFileSync.mockRestore();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, 60_000);

    it('loads the declaring release-less module and migrates retained rows before an Action reads them', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-release-less-preparation-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-release-less-preparation-plugin-'));
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;
        const [source] = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: [sourceCollection] });
        const ref = (contract: NonNullable<typeof source>) => ({ pluginId, collectionId, schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest });
        let staged = false;
        let promoted = false;
        let acceptsPromotion = false;
        const requests: string[] = [];
        try {
            await seedCandidateFixture({ happyHomeDir, pluginRoot, readCollection: true });
            const development = await prepareFixtureDevelopmentGraph(happyHomeDir, pluginRoot);
            const dependencies = accountStorageDependencies([]);
            const openActionRuntime = (scopeKey = dependencies.resolveAccountScopeKey!(),
                baseUrl = dependencies.resolveBaseUrl!()) => resolveExecutablePluginRuntimeRegistry({
                happyHomeDir, pluginIds: [pluginId],
                ...development,
                resolveCurrentMachineId: () => 'candidate-machine',
                resolveCurrentMachineExecutionOriginContext: async () => ({
                    serverIdentityId: 'srv_candidate_fixture',
                    machineId: 'candidate-machine',
                }),
                accountStorageDependencies: {
                    ...dependencies,
                    resolveAccountScopeKey: () => scopeKey,
                    resolveBaseUrl: () => baseUrl,
                    http: {
                        ...dependencies.http!,
                        async post(url, body) {
                            requests.push(url);
                            // Genuine HTTP boundary fixture; schemas below own the real host path.
                            const request = JSON.parse(body);
                            const [target] = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: [targetCollection] });
                            if (url.endsWith('/collection-writers/claim')) {
                                const intent = { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [ref(source!)], revision: '0' };
                                if (request.prepare) return { status: 200, data: { intent, preparation: [{ source: sourceCollection, binding: { source: ref(source!), target: ref(target!), candidate: { releaseVersion: targetVersion, artifactDigest: currentArtifactDigest, releaseLessManifest: request.manifest } } }] } };
                                if (!staged) return { status: 409, data: { error: 'plugin_intent_writable_collections_not_ready' } };
                                if (!acceptsPromotion) return { status: 503, data: {
                                    error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back',
                                } };
                                promoted = true;
                                return { status: 200, data: { intent: { ...intent, writableCollections: [ref(target!)], revision: '1' } } };
                            }
                            if (url.endsWith('/candidate-preparation/source-page')) return { status: 200, data: { rows: [{ rowId: 'task-1', revision: 1, content: { t: 'plain', v: {} }, projection: { id: 'task-1' }, alreadyStaged: false }] } };
                            if (url.endsWith('/candidate-preparation/stage')) {
                                expect(request.items[0].target).toEqual({ content: { t: 'plain', v: {} }, projection: { id: 'task-1', status: 'open' } });
                                expect(promoted).toBe(false);
                                staged = true;
                                return { status: 200, data: { results: [{ status: 'staged' }] } };
                            }
                            return { status: 200, data: { row: promoted ? { rowId: 'task-1', revision: 2, content: { t: 'plain', v: {} }, projection: { id: 'task-1', status: 'open' } } : null, absenceEpoch: 0 } };
                        },
                    },
                },
            });
            const runAction = async (registry: ResolvedExecutablePluginRuntimeRegistry) => {
                await registry.activateContributionsOnDemand([{ pluginId, family: 'actions', localId: 'candidate-action' }]);
                expect(registry.pluginDiagnosticsByPluginId[pluginId] ?? []).toEqual([]);
                return await registry.targetActionInvocations?.invoke({ pluginId, localId: 'candidate-action', input: {}, surface: 'cli' });
            };
            runtime = await openActionRuntime();
            await runAction(runtime);
            const entries = await readInstalledPluginCatalog({ happyHomeDir });
            const catalogEntry = (registry: ResolvedExecutablePluginRuntimeRegistry) =>
                joinInstalledCatalogRuntimeIntrospection(entries, registry).find(entry => entry.pluginId === pluginId);
            expect(catalogEntry(runtime)).toMatchObject({
                enabled: true,
                contributionIntrospection: {
                    diagnostics: expect.arrayContaining([expect.objectContaining({
                        data: expect.objectContaining({ code: 'database_transaction_timeout' }),
                    })]),
                },
            });
            // The App's plugin page reads this projection, not the CLI catalog.
            expect(buildPluginProjectionV2({ registry: runtime.contributes, generation: 1, installedPackages: entries,
                pluginDiagnosticsByPluginId: runtime.pluginDiagnosticsByPluginId }).diagnostics)
                .toEqual(expect.arrayContaining([expect.objectContaining({ plugin: expect.objectContaining({ id: pluginId }),
                    data: expect.objectContaining({ code: 'database_transaction_timeout' }) })]));
            await runtime.dispose();
            acceptsPromotion = true;
            runtime = await openActionRuntime();
            const result = await runAction(runtime);
            expect(staged, JSON.stringify(requests)).toBe(true);
            expect(result).toEqual({ status: 'executed', value: { status: 'open' } });
            expect(promoted).toBe(true);
            expect(catalogEntry(runtime)?.contributionIntrospection.diagnostics)
                .not.toEqual(expect.arrayContaining([expect.objectContaining({
                    data: expect.objectContaining({ code: 'database_transaction_timeout' }),
                })]));

            await runtime.dispose();
            runtime = await openActionRuntime();
            requests.length = 0;
            await expect(runAction(runtime)).resolves.toEqual(result);
            expect(requests.filter(url => url.endsWith('/collection-writers/claim'))).toHaveLength(0);

            for (const [scopeKey, baseUrl] of [
                ['another-candidate-account', dependencies.resolveBaseUrl!()],
                [dependencies.resolveAccountScopeKey!(), 'https://other-candidate.example.test'],
            ] as const) {
                await runtime.dispose();
                runtime = await openActionRuntime(scopeKey, baseUrl);
                requests.length = 0;
                await expect(runAction(runtime)).resolves.toEqual(result);
                expect(requests.filter(url => url === `${baseUrl}/v1/plugins/availability/collection-writers/claim`)).toHaveLength(1);
            }
        } finally {
            await runtime?.dispose();
            Reflect.deleteProperty(globalThis, moduleLoadMarker);
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);
    it('rejects a caller-forged artifact digest before loading candidate code or preparing Account Data', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-candidate-preparation-home-'));
        const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-candidate-preparation-plugin-'));
        const postCalls: unknown[] = [];
        let runtime: ResolvedExecutablePluginRuntimeRegistry | null = null;

        try {
            await seedCandidateFixture({ happyHomeDir, pluginRoot });
            const development = await prepareFixtureDevelopmentGraph(happyHomeDir, pluginRoot);
            const [writable] = normalizePluginAccountCollectionContractsV1({
                pluginId,
                contributions: [targetCollection],
            });
            if (!writable) throw new Error('Expected the declared fixture Collection');
            const dependencies = accountStorageDependencies(postCalls);
            let admitted = false;
            runtime = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                pluginIds: [pluginId],
                ...development,
                resolveCurrentMachineId: () => 'candidate-machine',
                resolveCurrentMachineExecutionOriginContext: async () => ({
                    serverIdentityId: 'srv_candidate_fixture',
                    machineId: 'candidate-machine',
                }),
                accountStorageDependencies: {
                    ...dependencies,
                    http: {
                        ...dependencies.http!,
                        async post(url, body, config) {
                            if (admitted || !url.endsWith('/collection-writers/claim')) {
                                return await dependencies.http!.post(url, body, config);
                            }
                            return { status: 200, data: { intent: { pluginId, desiredVersion: null, enabled: true,
                                offlineUiHosting: 'disabled', writableCollections: [{ pluginId, collectionId, schemaVersion: writable.schemaVersion, contractDigest: writable.contractDigest }], revision: '1' },
                                ...(JSON.parse(body).prepare ? { preparation: [] } : {}) } };
                        },
                    },
                },
            });
            await expect(runtime.activateContributionsOnDemand([{
                pluginId,
                family: 'actions',
                localId: 'candidate-action',
            }])).resolves.toEqual([expect.objectContaining({ pluginId, diagnostics: [] })]);
            admitted = true;
            Reflect.set(globalThis, moduleLoadMarker, 0);

            const owner = collectResolvedGeneratedReactNativeCollectionMigrationArtifactOwners(runtime.contributes)
                .find((entry) => entry.pluginId === pluginId && entry.pluginVersion === targetVersion);
            if (!owner) throw new Error('Expected the current Collection migration artifact owner');
            expect(findGeneratedReactNativeCollectionMigrationsModule({ owner, platform: 'web' }).entry?.digest)
                .toBe(currentArtifactDigest);

            const sourceContract = normalizePluginAccountCollectionContractsV1({
                pluginId,
                contributions: [sourceCollection],
            })[0];
            const targetContract = runtime.contributes.accountCollections?.find((contract) => (
                contract.pluginId === pluginId && contract.definition.collectionId === collectionId
            ))?.definition;
            const origin = await runtime.resolveCurrentPluginExecutionOrigin?.(pluginId);
            if (!sourceContract || !targetContract || !origin || !runtime.prepareCollectionMigrationCandidates) {
                throw new Error('Expected exact current candidate-preparation runtime facts');
            }

            await expect(runtime.prepareCollectionMigrationCandidates({
                source: {
                    release: { pluginId, version: '1.0.0' },
                    collectionContracts: [sourceContract],
                },
                candidate: {
                    release: { pluginId, version: targetVersion },
                    artifactDigest: forgedArtifactDigest,
                    origin,
                    collectionContracts: [{
                        pluginId: targetContract.pluginId,
                        collectionId: targetContract.collectionId,
                        schemaVersion: targetContract.schemaVersion,
                        contractDigest: targetContract.contractDigest,
                    }],
                },
                signal: new AbortController().signal,
                isRequestCurrent: () => true,
            })).resolves.toEqual({
                kind: 'unavailable',
                code: 'candidate_contract_mismatch',
            });
            expect(Reflect.get(globalThis, moduleLoadMarker)).toBe(0);
            expect(postCalls).toEqual([]);
        } finally {
            await runtime?.dispose();
            Reflect.deleteProperty(globalThis, moduleLoadMarker);
            await rm(happyHomeDir, { recursive: true, force: true });
            await rm(pluginRoot, { recursive: true, force: true });
        }
    }, 60_000);
});
