import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { defineDeferredDeclarationField } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';

const admissionSpy = vi.hoisted(() => ({
    calls: 0,
    lastProtocolCounts: [] as number[],
    lastActionCounts: [] as number[],
}));

vi.mock('@happier-dev/cli-common/plugins/registration', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/plugins/registration')>();
    return {
        ...actual,
        resolveManifestTargetedContributions: (...args: Parameters<typeof actual.resolveManifestTargetedContributions>) => {
            admissionSpy.calls += 1;
            const [declarations] = args;
            admissionSpy.lastProtocolCounts.push(
                declarations.reduce((sum, row) => sum + row.manifest.contributes.pluginContributionPoints.reduce(
                    (pSum, pt) => pSum + pt.protocols.length, 0,
                ), 0),
            );
            admissionSpy.lastActionCounts.push(
                declarations.reduce((sum, row) => sum + row.manifest.contributes.actions.length, 0),
            );
            return actual.resolveManifestTargetedContributions(...args);
        },
    };
});

const { mergeTargetedContributionManifestDeclarations } = await import('@happier-dev/cli-common/plugins/registration');
const {
    resolveCachedPointTargetedContribution,
    resolveCachedManifestTargetedContributions,
} = await import('./accountTargetedContributionSnapshot');

const sourceCustody = Object.freeze({
    kind: 'bundled_first_party' as const,
    packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-w64-test' },
});

function makeMultiProtocolTargetManifest(pluginId: string) {
    return PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version: '1.0.0',
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            pluginContributionPoints: [{
                id: 'pt-main',
                protocols: [
                    {
                        id: `${pluginId}/proto-a`,
                        version: 1,
                        descriptor: defineProtocolObject({ label: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }).jsonSchema,
                        operations: {
                            run: {
                                required: true,
                                input: { kind: 'contributorDefined' },
                                resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, { policy: 'closed' }).jsonSchema,
                                action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' },
                            },
                        },
                    },
                    {
                        id: `${pluginId}/proto-b`,
                        version: 1,
                        descriptor: defineProtocolObject({ tag: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }).jsonSchema,
                        operations: {
                            exec: {
                                required: true,
                                input: { kind: 'contributorDefined' },
                                resultSchema: defineProtocolObject({ done: defineProtocolLiteral(true) }, { policy: 'closed' }).jsonSchema,
                                action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' },
                            },
                        },
                    },
                ],
            }],
        },
    });
}

function makeContributorManifest(pluginId: string, targetPluginId: string, onUnreferencedActionSchemaRead: () => void) {
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version: '1.0.0',
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            actions: [
                {
                    id: 'op-a',
                    title: 'Op A',
                    scopes: ['global'],
                    surfaces: ['plugin', 'ui'],
                    dangerLevel: 'safe',
                    placementBindings: [],
                    execution: { target: 'account', account: { artifactId: 'main', exportName: 'opA' } },
                    inputSchema: { type: 'object' },
                    resultSchema: { type: 'object', properties: { ok: { const: true } }, required: ['ok'], additionalProperties: false },
                },
                ...Array.from({ length: 12 }, (_, idx) => ({
                    id: `unrelated-${idx}`,
                    title: `Unrelated ${idx}`,
                    scopes: ['global'] as ['global'],
                    surfaces: ['ui'] as ['ui'],
                    dangerLevel: 'safe' as const,
                    placementBindings: [],
                    execution: { target: 'account' as const, account: { artifactId: 'main', exportName: `u${idx}` } },
                    inputSchema: { type: 'object' as const },
                    resultSchema: { type: 'object' as const },
                })),
            ],
            targetedPluginContributions: [
                {
                    id: 'contrib-a',
                    target: { pluginId: targetPluginId, pointId: 'pt-main' },
                    protocol: { id: `${targetPluginId}/proto-a`, version: 1 },
                    descriptor: { label: 'Alpha' },
                    operations: { run: 'op-a' },
                },
                {
                    id: 'contrib-b',
                    target: { pluginId: targetPluginId, pointId: 'pt-main' },
                    protocol: { id: `${targetPluginId}/proto-b`, version: 1 },
                    descriptor: { tag: 'Beta' },
                    operations: { exec: 'unrelated-0' },
                },
            ],
        },
    });
    for (let i = 1; i < manifest.contributes.actions.length; i += 1) {
        defineDeferredDeclarationField(manifest.contributes.actions[i]!, 'inputSchema', () => {
            onUnreferencedActionSchemaRead();
            return { type: 'object' };
        }, { jsonObject: true });
    }
    return manifest;
}

describe('W64-WEB-FLAMES-A P0-W64-3 targeted contribution snapshot cache & protocol scoping cost contracts', () => {
    afterEach(() => {
        admissionSpy.calls = 0;
        admissionSpy.lastProtocolCounts = [];
        admissionSpy.lastActionCounts = [];
    });

    it('T8a: hits cache across repeated mergeTargetedContributionManifestDeclarations calls even when machine declarations produce fresh manifest wrappers', () => {
        let unreferencedReads = 0;
        const targetManifest = makeMultiProtocolTargetManifest('acme.w64.target');
        const contribManifest = makeContributorManifest('acme.w64.contrib', 'acme.w64.target', () => {
            unreferencedReads += 1;
        });

        const accountDeclarations = [{
            manifest: targetManifest,
            occurrenceId: 'occ-target-1',
            sourceCustody,
        }];
        const machineDeclarations = [{
            manifest: contribManifest,
            occurrenceId: 'occ-contrib-1',
            sourceCustody,
        }];

        // Each call to mergeTargetedContributionManifestDeclarations creates a brand-new `{ ...machine.manifest, contributes: { ... } }` wrapper!
        const merged1 = mergeTargetedContributionManifestDeclarations({
            targetPluginId: 'acme.w64.target',
            accountDeclarations,
            machineDeclarations,
        });
        const merged2 = mergeTargetedContributionManifestDeclarations({
            targetPluginId: 'acme.w64.target',
            accountDeclarations,
            machineDeclarations,
        });
        expect(merged1[1]!.manifest).not.toBe(merged2[1]!.manifest);

        const query = {
            targetPluginId: 'acme.w64.target',
            pointId: 'pt-main',
            protocol: { id: 'acme.w64.target/proto-a', version: 1 },
        };

        const first = resolveCachedPointTargetedContribution(merged1, query);
        expect(first?.contributions).toHaveLength(1);
        expect(first?.contributions[0]!.contributor.contributionId).toBe('contrib-a');
        expect(admissionSpy.calls).toBe(1);
        // Cost contract: scoping by protocol + referenced actions passes ONLY 1 protocol (not 2) and ONLY 1 referenced action (not 13)!
        expect(admissionSpy.lastProtocolCounts[0]).toBe(1);
        expect(admissionSpy.lastActionCounts[0]).toBe(1);
        expect(unreferencedReads).toBe(0);

        // Second call with freshly merged machine wrapper MUST HIT CACHE (0 extra resolveManifestTargetedContributions calls!).
        const second = resolveCachedPointTargetedContribution(merged2, query);
        expect(second).toBe(first);
        expect(admissionSpy.calls).toBe(1);

        // Control: changing occurrenceId MUST invalidate and re-admit.
        const merged3 = mergeTargetedContributionManifestDeclarations({
            targetPluginId: 'acme.w64.target',
            accountDeclarations,
            machineDeclarations: [{
                manifest: contribManifest,
                occurrenceId: 'occ-contrib-2',
                sourceCustody,
            }],
        });
        const third = resolveCachedPointTargetedContribution(merged3, query);
        expect(third?.contributions[0]!.contributor.occurrenceId).toBe('occ-contrib-2');
        expect(admissionSpy.calls).toBe(2);
    });

    it('T8b: respects actionResultContractIds invalidation and preserves maxContributionsPerContributor diagnostics across protocols', () => {
        const targetManifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2,
            id: 'acme.w64.capped',
            version: '1.0.0',
            displayName: 'Capped',
            runtime: { apiVersion: 1 },
            contributes: {
                pluginContributionPoints: [{
                    id: 'pt-capped',
                    maxContributionsPerContributor: 1,
                    protocols: [
                        {
                            id: 'acme.w64.capped/p1',
                            version: 1,
                            descriptor: defineProtocolObject({ label: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }).jsonSchema,
                            operations: {},
                        },
                        {
                            id: 'acme.w64.capped/p2',
                            version: 1,
                            descriptor: defineProtocolObject({ label: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }).jsonSchema,
                            operations: {},
                        },
                    ],
                }],
            },
        });
        const overLimitContrib = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2,
            id: 'acme.w64.over',
            version: '1.0.0',
            displayName: 'Over',
            runtime: { apiVersion: 1 },
            contributes: {
                targetedPluginContributions: [
                    { id: 'c1', target: { pluginId: 'acme.w64.capped', pointId: 'pt-capped' }, protocol: { id: 'acme.w64.capped/p1', version: 1 }, descriptor: { label: 'one' }, operations: {} },
                    { id: 'c2', target: { pluginId: 'acme.w64.capped', pointId: 'pt-capped' }, protocol: { id: 'acme.w64.capped/p2', version: 1 }, descriptor: { label: 'two' }, operations: {} },
                ],
            },
        });
        const declarations = [
            { manifest: targetManifest, occurrenceId: 'occ-t', sourceCustody },
            { manifest: overLimitContrib, occurrenceId: 'occ-c', sourceCustody },
        ];
        // Both contributions from acme.w64.over exceed maxContributionsPerContributor=1 across protocols -> 0 admitted for p1!
        const snapshot = resolveCachedPointTargetedContribution(declarations, {
            targetPluginId: 'acme.w64.capped',
            pointId: 'pt-capped',
            protocol: { id: 'acme.w64.capped/p1', version: 1 },
        });
        expect(snapshot?.contributions).toHaveLength(0);

        // Changing actionResultContractIds MUST NOT hit a stale cache entry!
        const res1 = resolveCachedManifestTargetedContributions([
            { manifest: targetManifest, occurrenceId: 'occ-t', sourceCustody, actionResultContractIds: ['a1'] },
        ]);
        const callsBefore = admissionSpy.calls;
        const res2 = resolveCachedManifestTargetedContributions([
            { manifest: targetManifest, occurrenceId: 'occ-t', sourceCustody, actionResultContractIds: ['a2'] },
        ]);
        expect(res2).not.toBe(res1);
        expect(admissionSpy.calls).toBe(callsBefore + 1);
    });
});
