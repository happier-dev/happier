import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readIndexedBundledDeclarationManifest } from '../../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import {
    projectBundledPluginUiDeclaration,
    projectBundledPluginUiTargetDeclarations,
    type BundledPluginUiDeclaration,
} from './uiDeclarations.mjs';
import {
    decodeBundledDeclarationJson, encodeBundledDeclarationJson,
} from '../../../../ui/sources/sync/domains/plugins/availability/bundledDeclarationJsonCodec.mjs';
import { resolveManifestTargetedContributions, type TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { admitPluginListFilterFieldV1 } from '@happier-dev/plugin-sdk/ui';
import { PluginPortableReleaseManifestV1Schema, type PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import {
    DatabaseInsightSourceDescriptorV1ProtocolSchema,
    DATABASE_INSIGHT_SOURCES_POINT_REF_V1 as insights,
    DatabaseInsightSourceOperationSchemasV1 as insightSchemas,
} from '@happier-dev/plugin-sdk/database';

const custody = { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'test' } } as const;
function roundTrip<T>(data: T): T {
    return decodeBundledDeclarationJson(JSON.parse(JSON.stringify(encodeBundledDeclarationJson(data)))) as T;
}
function readShippedManifest(name: string) {
    return PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(new URL(
        `../../../assets/bundled-plugin-manifests/${name}.json`, import.meta.url,
    )));
}
async function project(name: string, manifest: PluginPortableReleaseManifestV1) {
    return projectBundledPluginUiDeclaration({
        packageName: `@happier-dev/plugins-${name}`, packageVersion: manifest.version, manifest, artifactGraphs: [],
    });
}
function admission(manifests: readonly TargetedContributionManifestDeclaration['manifest'][]) {
    const declarations = manifests.map(manifest => ({ manifest, occurrenceId: manifest.id, sourceCustody: custody }));
    return resolveManifestTargetedContributions(declarations);
}
function targetManifests(targetPluginId: string, declarations: readonly BundledPluginUiDeclaration[]) {
    return declarations.flatMap(declaration => projectBundledPluginUiTargetDeclarations(declaration))
        .filter(row => row.targetPluginId === targetPluginId)
        .map(row => roundTrip(row).manifest);
}

const readSurfaces = ['plugin', 'ui', 'cli', 'agent', 'mcp'] as const;
const external = PluginPortableReleaseManifestV1Schema.parse(definePlugin({
    id: 'acme.dbw-insight', version: '0.0.0',
    actions: {
        list: {
            title: 'Find observations', surfaces: readSurfaces,
            inputSchema: insightSchemas.listInput, resultSchema: insightSchemas.listResult,
            run: async () => insightSchemas.listResult.parse({ ok: true, findings: [] }),
        },
        detail: {
            title: 'Read observation', surfaces: readSurfaces,
            inputSchema: insightSchemas.detailInput, resultSchema: insightSchemas.detailResult,
            run: async () => insightSchemas.detailResult.parse({ ok: false, status: 'unavailable', code: 'observation_unavailable' }),
        },
    },
    resources: { changes: { kind: 'asset', path: 'changes.json', contentType: 'application/json' } },
    contributesTo: {
        [insights.pluginId]: {
            [insights.pointId]: {
                observations: {
                    protocol: insights.protocol,
                    descriptor: DatabaseInsightSourceDescriptorV1ProtocolSchema.parse({
                        displayName: 'Observations', evidenceSchema: { type: 'object' },
                        changeResourceRef: { pluginId: 'acme.dbw-insight', localId: 'changes' },
                    }),
                    operations: { list: 'list', detail: 'detail' },
                },
            },
        },
    },
}).manifest);

test('the shipped Workbench target admits a public SDK insight source', async () => {
    const target = readShippedManifest('database-workbench');
    const point = { targetPluginId: insights.pluginId, pointId: insights.pointId, protocol: insights.protocol };
    const source = admission([target, external]).read(point);
    assert.deepEqual(source?.contributions.map(row => row.contributor.pluginId), [external.id], 'source control');
    const bundled = targetManifests(target.id, [await project('database-workbench', target)]);
    const shipped = admission([...bundled, external]).read(point);
    assert.deepEqual(shipped?.contributions.map(row => row.contributor.pluginId), [external.id]);
});

test('the shipped Triage target admits Telemetry and its detail renderer chain', async () => {
    const target = readShippedManifest('triage');
    const contributor = readShippedManifest('telemetry');
    const exceptions = contributor.contributes.targetedPluginContributions.find(row => row.target.pluginId === target.id);
    assert.ok(exceptions?.surfaces);
    const point = { targetPluginId: target.id, pointId: exceptions.target.pointId, protocol: exceptions.protocol };
    const source = admission([target, contributor]).read(point);
    assert.ok(source?.contributions.some(row => row.contributor.pluginId === contributor.id), 'source control');
    const bundled = targetManifests(target.id, [await project('triage', target), await project('telemetry', contributor)]);
    const shipped = admission(bundled);
    const admitted = shipped.read(point)?.contributions.find(row => row.contributor.pluginId === contributor.id);
    const diagnostics = Object.values(shipped.diagnosticsByPluginId).flat().map(row => row.code);
    assert.ok(admitted, `shipped Telemetry contribution must be admitted (${diagnostics.join(', ')})`);
    assert.deepEqual(admitted.operations.map(({ role }) => role).sort(), Object.keys(exceptions.operations).sort());
    assert.deepEqual(admitted.surfaces.map(surface => ({
        role: surface.role, chain: surface.rendererChain.map(renderer => renderer.definition.id),
    })), Object.entries(exceptions.surfaces).map(([role, binding]) => ({
        role, chain: [binding.renderer, ...(binding.fallbackRenderers ?? [])],
    })));
});

test('shipped Telemetry catalog declares admissible Services fields without execution', async () => {
    const contributor = readShippedManifest('telemetry');
    const declaration = await project('telemetry', contributor);
    const shipped = roundTrip(declaration).normalizedManifest;
    const authoredFields = (contributor.contributes.ui.listExtensions ?? []).filter(row => row.entity === 'service').flatMap(row => row.filterFields ?? []);
    const shippedFields = (shipped.contributes.ui.listExtensions ?? [])
        .filter(row => row.entity === 'service').flatMap(row => row.filterFields ?? []);
    assert.deepEqual(authoredFields.map(field => field.id), ['requests-24h', 'http-p95', 'http-error-rate', 'open-issues']);
    assert.deepEqual(shippedFields, authoredFields);
    for (const field of shippedFields) {
        assert.equal(admitPluginListFilterFieldV1({ pluginId: contributor.id, field, factKeys: new Set() }).kind, 'admitted');
    }
});
