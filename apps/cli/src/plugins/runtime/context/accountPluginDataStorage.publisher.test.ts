import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol';
import {
    PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
    PluginAvailabilityCollectionWritersClaimActionInputV1Schema,
    PluginAvailabilityCollectionWritersClaimBatchInputV1Schema,
    type PluginAvailabilityCollectionWritersClaimActionInputV1,
} from '@happier-dev/protocol/plugins/availability/actions';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import {
    COLLECTION_WRITER_CLAIM_FORMAT_HEADER, COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1,
    unpackCollectionWriterClaimBodyV1,
} from '@happier-dev/protocol/plugins/availability/collectionWriterClaimWire';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import {
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    PluginInstallationManifestPublisherHeaderV1Schema,
    createPluginInstallationManifestPublisherSigningInputV1,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from '@happier-dev/protocol/plugins/installations/manifests';
import { deriveMachineInstallationMlDsa65PublicKey, verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';

import { reloadConfiguration } from '@/configuration';
import { readCurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import type { AccountPluginDeclarationCensus } from '@/plugins/availability/accountReads';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createAccountPluginDataStorageHost } from './accountPluginDataStorage';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { readIndexedBundledDeclarationManifest, SCHEMA_SECTIONS, withIndexedBundledDeclaration } from '@/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { ingestBundledPluginManifest, readBundledPluginManifest } from '@/plugins/projection/registry/builtIn/manifestFile';
import { projectManagedRuntimePublicationManifest } from '@/plugins/projection/registry/builtIn/locators';

describe('release-less declaration installation publisher', () => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
    const machineId = 'declaration-machine';
    const credentials = { token: 'synthetic-declaration-account', encryption: null };

    function census(reads: AccountPluginDeclarationCensus['reads']): AccountPluginDeclarationCensus {
        return { accountScopeKey: resolveAccountSettingsScopeKey(credentials), serverUrl: baseUrl, reads };
    }
    const requests: Array<{ path: string; body: unknown; wireBytes: number; publisher: string | undefined; authorization: string | undefined }> = [];
    const storedDigests = new Set<string>();
    let supportsSharedSchemas = false;
    let newerHome = false;
    const server = createServer(async (request, response) => {
        request.setEncoding('utf8');
        let raw = '';
        for await (const chunk of request) raw += String(chunk);
        const batch = request.url === PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1;
        const json: unknown = JSON.parse(raw);
        const decoded = supportsSharedSchemas ? unpackCollectionWriterClaimBodyV1(json, {
            batch, bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1, utf8Bytes: Buffer.byteLength,
        }) : { body: json };
        if ('error' in decoded) {
            response.statusCode = 400;
            response.end(JSON.stringify(decoded));
            return;
        }
        requests.push({
            path: request.url ?? '',
            body: decoded.body,
            wireBytes: Buffer.byteLength(raw),
            publisher: request.headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1] as string | undefined,
            authorization: request.headers.authorization,
        });
        response.setHeader('content-type', 'application/json');
        if (supportsSharedSchemas) response.setHeader(COLLECTION_WRITER_CLAIM_FORMAT_HEADER, COLLECTION_WRITER_SHARED_ACTION_SCHEMAS_V1);
        const claim = (input: PluginAvailabilityCollectionWritersClaimActionInputV1) => {
            if ('manifest' in input) {
                storedDigests.add(computePluginManifestDigestV2(PluginManifestV2Schema.parse(input.manifest)));
                return { pluginId: input.manifest.id };
            }
            return storedDigests.has(input.manifestDigestSha256)
                ? { pluginId: input.pluginId }
                : { pluginId: input.pluginId, error: 'plugin_declaration_not_found' };
        };
        if (batch) {
            const { claims } = PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(decoded.body);
            const results = claims.map(claim);
            response.end(JSON.stringify(newerHome
                ? { results: results.map(result => ({ ...result, zzNewField: true })), zzNewField: true }
                : { results }));
            return;
        }
        const result = claim(PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse(decoded.body));
        if ('error' in result) {
            response.statusCode = 404;
            response.end(JSON.stringify({ error: result.error }));
            return;
        }
        response.end('{}');
    });
    let home: string;
    let baseUrl: string;

    beforeEach(async () => {
        requests.length = 0;
        supportsSharedSchemas = false;
        newerHome = false;
        storedDigests.clear();
        home = await createTempDir('happier-declaration-publisher-');
        env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'https://declaration-home.invalid',
            HAPPIER_LOCAL_SERVER_URL: '', HAPPIER_ACTIVE_SERVER_ID: '' });
        reloadConfiguration();
        await updateMachineRegistration(() => ({ machineId }));
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing declaration test listener');
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        env.restore();
        reloadConfiguration();
        await removeTempDir(home);
    });

    it('claims an admitted bundled summary without decoding its Action schemas and preserves root edits', async () => {
        const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(value => value.pluginId === 'happier.scm.forge.github')!;
        const manifestPath = resolveCliRuntimeAssetPath(locator.manifestRelativePath);
        const full = readIndexedBundledDeclarationManifest(manifestPath);
        const expectedDigest = computePluginManifestDigestV2(PluginManifestV2Schema.parse(full));
        storedDigests.add(expectedDigest);
        const schemaTexts = withIndexedBundledDeclaration(manifestPath, (_header, readSection) =>
            SCHEMA_SECTIONS.map(section => JSON.stringify(readSection(section))));
        const admitted = ingestBundledPluginManifest(locator, readBundledPluginManifest(locator));
        if (!admitted.ok) throw new Error('Bundled fixture was not admitted');
        let manifest = admitted.manifest;
        const makeHost = () => createAccountPluginDataStorageHost({ contracts: [],
            readCredentials: async () => ({ token: 'synthetic-declaration-account', encryption: null }),
            isCurrentAccount: () => true, resolveAccountScopeKey: () => 'bundled-summary-account',
            resolveBaseUrl: () => baseUrl, resolveReleaseLessDeclaration: () => manifest });
        const binding = { pluginId: manifest.id, occurrenceId: 'bundled-summary',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true };
        const decode = vi.spyOn(JSON, 'parse');
        try {
            await makeHost().claimReleaseLessDeclaration(binding);
            expect(decode.mock.calls.filter(([input]) => typeof input === 'string' && schemaTexts.includes(input)).length).toBe(0);
        } finally { decode.mockRestore(); }
        expect(requests.map(request => request.body)).toEqual([{ pluginId: manifest.id, manifestDigestSha256: expectedDigest }]);
        manifest = Object.freeze({ ...manifest, displayName: 'Edited bundled declaration' });
        await makeHost().claimReleaseLessDeclaration(binding);
        expect(requests).toHaveLength(3);
        expect(requests[2]!.body).toMatchObject({ manifest: { displayName: 'Edited bundled declaration' } });
        const providerLocator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(value => value.pluginId === 'happier.provider.cliproxyapi')!;
        const originalProvider = readIndexedBundledDeclarationManifest(
            resolveCliRuntimeAssetPath(providerLocator.manifestRelativePath)) as {
            contributes: { providers: { managedRuntime?: unknown }[] };
        };
        storedDigests.add(computePluginManifestDigestV2(PluginManifestV2Schema.parse(originalProvider)));
        const projected = ingestBundledPluginManifest(providerLocator, projectManagedRuntimePublicationManifest(
            providerLocator, new Set([providerLocator.pluginId + '\u0000cliproxyapi']), new Set(),
        ));
        if (!projected.ok) throw new Error('Projected bundled fixture was not admitted');
        manifest = projected.manifest;
        await makeHost().claimReleaseLessDeclaration({ ...binding, pluginId: manifest.id });
        expect(requests).toHaveLength(5);
        delete originalProvider.contributes.providers[0]!.managedRuntime;
        expect(requests[3]!.body).toEqual({ pluginId: manifest.id,
            manifestDigestSha256: computePluginManifestDigestV2(PluginManifestV2Schema.parse(originalProvider)) });
        const claimed = requests[4]!.body as { manifest: { contributes: { providers: object[] } } };
        expect(claimed.manifest.contributes.providers[0]).not.toHaveProperty('managedRuntime');
    });

    it.each([false, true])('publishes the startup set with additive Home fields = %s', async additive => {
        newerHome = additive;
        const manifests = new Map(Array.from({ length: 3 }, (_, index) => {
            const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.batch-' + index,
                version: '1.0.0', displayName: 'Batch declaration ' + index,
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {} });
            return [manifest.id, manifest] as const;
        }));
        const [held, raced, unseen] = [...manifests.values()];
        if (!held || !raced || !unseen) throw new Error('Missing publication fixtures');
        const identity = (manifest: typeof held) => ({ pluginId: manifest.id,
            manifestDigestSha256: computePluginManifestDigestV2(manifest) });
        const host = createAccountPluginDataStorageHost({ contracts: [],
            readCredentials: async () => ({ token: 'synthetic-declaration-account', encryption: null }),
            isCurrentAccount: () => true, resolveAccountScopeKey: () => 'bulk-publication-account',
            resolveBaseUrl: () => baseUrl, resolveReleaseLessDeclaration: id => manifests.get(id) ?? null });
        const bindings = [...manifests.keys()].map(pluginId => ({ pluginId,
            occurrenceId: 'bulk-publication', signal: new AbortController().signal, isOccurrenceCurrent: () => true }));
        const heldIdentity = identity(held);
        const racedIdentity = identity(raced);
        const unseenIdentity = identity(unseen);
        storedDigests.add(heldIdentity.manifestDigestSha256);
        const known = census(new Map([heldIdentity, racedIdentity].map(entry => [entry.pluginId, {
            intent: null, currentDeclaration: { declarationDigestSha256: entry.manifestDigestSha256 },
        }])));
        const results = await host.claimReleaseLessDeclarations(bindings, known);
        expect(results.map(result => result.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
        expect(requests.map(({ body, path, publisher }) => ({ body, path, publisher }))).toEqual([
            { body: { claims: [heldIdentity, racedIdentity, unseenIdentity] },
                path: PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1, publisher: expect.any(String) },
            { body: { claims: [{ manifest: JSON.parse(JSON.stringify(raced)) }, { manifest: JSON.parse(JSON.stringify(unseen)) }] },
                path: PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1, publisher: expect.any(String) },
        ]);
        await host.claimReleaseLessDeclarations(bindings, known);
        expect(requests).toHaveLength(2);
    });

    it.each(['batch', 'single'] as const)('sends shared Action definitions once on a cold %s claim', async mode => {
        supportsSharedSchemas = true;
        const pluginIds = mode === 'batch' ? ['happier.scm.forge.github', 'happier.triage'] : ['happier.triage'];
        const manifests = new Map(pluginIds.map(pluginId => {
            const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(value => value.pluginId === pluginId);
            if (!locator) throw new Error(`Missing bundled declaration fixture ${pluginId}`);
            const admitted = ingestBundledPluginManifest(locator, readBundledPluginManifest(locator));
            if (!admitted.ok) throw new Error(`Could not admit bundled declaration fixture ${pluginId}`);
            return [pluginId, admitted.manifest] as const;
        }));
        const makeHost = () => createAccountPluginDataStorageHost({ contracts: [],
            readCredentials: async () => credentials, isCurrentAccount: () => true,
            resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(credentials),
            resolveBaseUrl: () => baseUrl, resolveReleaseLessDeclaration: pluginId => manifests.get(pluginId) ?? null });
        const bindings = pluginIds.map(pluginId => ({ pluginId, occurrenceId: 'bundled-cold-publication',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true }));
        const publish = async () => {
            const host = makeHost();
            if (mode === 'single') {
                await host.claimReleaseLessDeclaration(bindings[0]!);
            } else {
                expect(await host.claimReleaseLessDeclarations(bindings)).toEqual(
                    bindings.map(() => ({ status: 'fulfilled', value: undefined })));
            }
        };
        await publish();
        // One small question by digest; what the Home doesn't hold follows, split by its request size limit.
        const [probe, ...publications] = [...requests];
        expect(publications.length).toBeGreaterThan(0);
        expect(publications.length).toBeLessThanOrEqual(pluginIds.length);
        const asClaims = (body: unknown) => mode === 'batch'
            ? PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(body).claims
            : [PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse(body)];
        const digestClaims = asClaims(probe!.body);
        expect(digestClaims).toEqual(pluginIds.map(pluginId => ({ pluginId, manifestDigestSha256: expect.any(String) })));
        for (const publication of publications) {
            const expandedBytes = Buffer.byteLength(JSON.stringify(publication.body));
            console.info('WRITER_CLAIM_WIRE_MEASUREMENT', JSON.stringify({ mode, requests: requests.length,
                digestBytes: probe!.wireBytes, fullWireBytes: publication.wireBytes, expandedBytes }));
            expect(publication.wireBytes).toBeLessThan(expandedBytes);
            const { proof } = PluginInstallationManifestPublisherHeaderV1Schema.parse(
                JSON.parse(Buffer.from(publication.publisher!, 'base64url').toString('utf8')),
            );
            expect(proof.bodySha256Base64Url).toBe(createHash('sha256')
                .update(stringifyPluginInstallationManifestCanonicalJsonV1(publication.body)).digest('base64url'));
        }
        expect(digestClaims.every(claim => 'manifestDigestSha256' in claim
            && storedDigests.has(claim.manifestDigestSha256))).toBe(true);
        await publish();
        expect(requests).toHaveLength(publications.length + 2);
        expect(asClaims(requests.at(-1)!.body)).toEqual(digestClaims);
    });

    it('publishes background claims in signed UTF-8 bounded chunks and preserves a large individual declaration', async () => {
        const manifests = new Map(Array.from({ length: 4 }, (_, index) => {
            const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.chunk-' + index,
                version: '1.0.0', displayName: 'Chunk declaration ' + index,
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {},
                metadata: { description: 'é'.repeat(index === 3 ? 2_800_000 : 1_200_000) } });
            return [manifest.id, manifest] as const;
        }));
        const host = createAccountPluginDataStorageHost({ contracts: [],
            readCredentials: async () => credentials, isCurrentAccount: () => true,
            resolveAccountScopeKey: () => 'chunked-publication-account',
            resolveBaseUrl: () => baseUrl, resolveReleaseLessDeclaration: id => manifests.get(id) ?? null });
        const bindings = [...manifests.keys()].map(pluginId => ({ pluginId,
            occurrenceId: 'chunked-publication', signal: new AbortController().signal, isOccurrenceCurrent: () => true }));
        const receipts = await host.claimReleaseLessDeclarations(bindings);
        expect(receipts.map(result => result.status)).toEqual(bindings.map(() => 'fulfilled'));
        const chunks = requests.map(({ body, publisher }) => {
            const { proof } = PluginInstallationManifestPublisherHeaderV1Schema.parse(
                JSON.parse(Buffer.from(publisher ?? '', 'base64url').toString('utf8')),
            );
            expect(proof.bodySha256Base64Url).toBe(createHash('sha256')
                .update(stringifyPluginInstallationManifestCanonicalJsonV1(body)).digest('base64url'));
            const claims = PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(body).claims;
            return claims.flatMap(claim => 'manifest' in claim ? [claim.manifest.id] : []);
        });
        expect(chunks).toEqual([
            [], ['example.chunk-0', 'example.chunk-1'], ['example.chunk-2'], ['example.chunk-3'],
        ]);
        await host.claimReleaseLessDeclarations(bindings);
        expect(requests).toHaveLength(4);
    });

    it('reuses the exact installation receipt after restart and publishes missing writer coverage', async () => {
        const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.acknowledged',
            version: '1.0.0', displayName: 'Acknowledged declaration',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { accountCollections: [{
                id: 'items', schemaVersion: 1, rowIdField: 'id',
                schema: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } }, required: ['id'], additionalProperties: false },
                serverReadable: ['id'], indexes: [], relations: [],
            }] } });
        const contract = normalizePluginAccountCollectionContractV1({
            pluginId: manifest.id, contribution: manifest.contributes.accountCollections![0]!,
        });
        const { pluginId, collectionId, schemaVersion, contractDigest } = contract;
        const digest = computePluginManifestDigestV2(manifest);
        const binding = { pluginId, occurrenceId: 'startup',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true };
        const makeHost = () => createAccountPluginDataStorageHost({ contracts: [contract],
            readCredentials: async () => credentials,
            isCurrentAccount: () => true, resolveAccountScopeKey: () => resolveAccountSettingsScopeKey(credentials),
            resolveBaseUrl: () => baseUrl, resolveReleaseLessDeclaration: () => manifest });
        expect(await makeHost().claimReleaseLessDeclarations([binding])).toEqual([{ status: 'fulfilled', value: undefined }]);
        expect(requests).toHaveLength(2);
        const publisher = PluginInstallationManifestPublisherHeaderV1Schema.parse(
            JSON.parse(Buffer.from(requests[0]!.publisher!, 'base64url').toString('utf8')),
        ).proof;
        const read = {
            intent: { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled' as const, revision: '1',
                writableCollections: [{ pluginId, collectionId, schemaVersion, contractDigest }] },
            machineDeclarations: [{ machineId, machineInstallationId: publisher.installationId,
                declaration: { declarationDigestSha256: digest } }],
        };
        const known = census(new Map([[pluginId, read]]));
        const restarted = makeHost();
        expect(await restarted.claimReleaseLessDeclarations([binding], known)).toEqual([{ status: 'fulfilled', value: undefined }]);
        await restarted.claimReleaseLessDeclaration(binding);
        expect(requests).toHaveLength(2);

        // A digest held by another installation, or this installation with
        // unresolved writer coverage, is only a body-reuse hint.
        await makeHost().claimReleaseLessDeclarations([binding], census(new Map([[pluginId, {
            ...read, machineDeclarations: [{ ...read.machineDeclarations[0]!, machineInstallationId: 'another-installation' }],
        }]])));
        await makeHost().claimReleaseLessDeclarations([binding], census(new Map([[pluginId, {
            ...read, intent: { ...read.intent, writableCollections: [] },
        }]])));
        expect(requests.slice(2).map(request => request.body)).toEqual([
            { claims: [{ pluginId, manifestDigestSha256: digest }] },
            { claims: [{ pluginId, manifestDigestSha256: digest }] },
        ]);
    });

    it('sends zero manifest bytes after an unchanged 30-plugin restart without a census', async () => {
        const manifests = new Map(Array.from({ length: 30 }, (_, index) => {
            const manifest = PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.restart-' + index,
                version: '1.0.0', displayName: 'Restart declaration ' + index,
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {} });
            return [manifest.id, manifest] as const;
        }));
        const makeHost = () => createAccountPluginDataStorageHost({ contracts: [],
            readCredentials: async () => ({ token: 'synthetic-declaration-account', encryption: null }),
            isCurrentAccount: () => true, resolveAccountScopeKey: () => 'restart-census-account',
            resolveBaseUrl: () => baseUrl, resolveReleaseLessDeclaration: id => manifests.get(id) ?? null });
        const publish = async (host: ReturnType<typeof makeHost>) => expect(await host.claimReleaseLessDeclarations(
            [...manifests.keys()].map(pluginId => ({ pluginId, occurrenceId: 'restart',
                signal: new AbortController().signal, isOccurrenceCurrent: () => true })),
        )).toEqual([...manifests.keys()].map(() => ({ status: 'fulfilled', value: undefined })));
        const readClaims = (request: (typeof requests)[number]) =>
            PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(request.body).claims;
        await publish(makeHost());
        expect(requests.flatMap(readClaims).filter(claim => 'manifest' in claim)).toHaveLength(30);
        const beforeRestart = requests.length;
        await publish(makeHost());
        const restarted = requests.slice(beforeRestart);
        expect(restarted).toHaveLength(1);
        expect(readClaims(restarted[0]!).filter(claim => 'manifest' in claim)).toHaveLength(0);
        expect(readClaims(restarted[0]!)).toHaveLength(30);
        // A real declaration edit still reaches the full declaration path once.
        const changed = manifests.values().next().value!;
        manifests.set(changed.id, PluginManifestV2Schema.parse({ ...changed, displayName: 'Edited after restart' }));
        const beforeChange = requests.length;
        await publish(makeHost());
        expect(requests.slice(beforeChange).flatMap(readClaims).filter(claim => 'manifest' in claim))
            .toEqual([{ manifest: manifests.get(changed.id) }]);
    });

    it('authenticates real claim HTTP bodies with the persisted installation and republishes same-version edits', async () => {
        let manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: 'example.declaration-publisher',
            version: '0.0.0',
            displayName: 'Development declaration',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {},
        });
        const makeHost = () => createAccountPluginDataStorageHost({
            contracts: [],
            readCredentials: async () => ({ token: 'synthetic-declaration-account', encryption: null }),
            isCurrentAccount: () => true,
            resolveAccountScopeKey: () => 'declaration-test-account',
            resolveBaseUrl: () => baseUrl,
            resolveReleaseLessDeclaration: () => manifest,
        });
        const binding = { pluginId: manifest.id, occurrenceId: 'local-path-occurrence',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true };
        const host = makeHost();
        await host.claimReleaseLessDeclaration(binding);
        await host.claimReleaseLessDeclaration(binding);
        const restartedHost = makeHost();
        const beforeRestart = requests.length;
        await restartedHost.claimReleaseLessDeclaration(binding);
        const restartRequests = requests.slice(beforeRestart);
        expect(restartRequests).toHaveLength(1);
        expect(restartRequests.reduce((bytes, request) => bytes + ('manifest' in (request.body as object) ? JSON.stringify(request.body).length : 0), 0)).toBe(0);
        const initialManifest = manifest;
        manifest = PluginManifestV2Schema.parse({ ...manifest, displayName: 'Edited development declaration' });
        await host.claimReleaseLessDeclaration(binding);

        expect(requests).toHaveLength(5);
        const identity = (value: typeof manifest) => ({ pluginId: value.id,
            manifestDigestSha256: computePluginManifestDigestV2(value) });
        expect(requests.map(request => request.body)).toEqual([
            identity(initialManifest),
            { manifest: JSON.parse(JSON.stringify(initialManifest)) },
            identity(initialManifest),
            identity(manifest),
            { manifest: JSON.parse(JSON.stringify(manifest)) },
        ]);
        const installation = await readCurrentMachineInstallation();
        if (!installation) throw new Error('Missing isolated publisher installation');
        for (const request of requests) {
            expect(request.path).toBe('/v1/plugins/availability/collection-writers/claim');
            expect(request.authorization).toBe('Bearer synthetic-declaration-account');
            expect(request.publisher).toEqual(expect.any(String));
            const { proof } = PluginInstallationManifestPublisherHeaderV1Schema.parse(
                JSON.parse(Buffer.from(request.publisher ?? '', 'base64url').toString('utf8')),
            );
            expect(proof).toMatchObject({ method: 'POST', path: request.path, machineId,
                installationId: installation.identity.installationId,
                bodySha256Base64Url: createHash('sha256')
                    .update(stringifyPluginInstallationManifestCanonicalJsonV1(request.body)).digest('base64url') });
            const { signatureBase64Url, ...signedProof } = proof;
            expect(verifyMachineInstallationStatement(
                createPluginInstallationManifestPublisherSigningInputV1({ proof: signedProof }),
                signatureBase64Url,
                deriveMachineInstallationMlDsa65PublicKey(Buffer.from(installation.identity.privateKey, 'base64url')),
            )).toBe(true);
        }
    });
});
