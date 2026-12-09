import { describe, expect, it, vi } from 'vitest';
import * as registration from '@happier-dev/cli-common/plugins/registration';
import type { TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import type { PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import * as usageQueryModule from '@happier-dev/protocol/inputs/usageQuery';
import {
    resolveCachedManifestTargetedContributions,
    resolveCachedPointTargetedContribution,
} from './accountTargetedContributionSnapshot';
import { createPluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { prepareProjectionPluginIndex } from '@/sync/domains/plugins/ui/projectionUnionIndex';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { createOperationAccountCurrentnessSource } from '@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope';
import { fetchAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { readUsageQueryActionKey } from '@/components/settings/usage/widgets/useUsageQueryActions';

const DESCRIPTOR_SCHEMA = defineProtocolObject(
    { label: defineProtocolString({ minLength: 1 }) },
    { policy: 'closed' },
).jsonSchema;
const RESULT_SCHEMA = defineProtocolObject(
    { ok: defineProtocolLiteral(true) },
    { policy: 'closed' },
).jsonSchema;

function makeSourceCustody(pluginId: string): PluginSourceCustodyV1 {
    return Object.freeze({
        kind: 'bundled_first_party',
        packagedRuntime: Object.freeze({
            kind: 'source_declaration',
            packageName: `@happier-dev/plugin-${pluginId}`,
        }),
    });
}

function makeTargetDeclaration(pluginId: string, pointIds: readonly string[]): TargetedContributionManifestDeclaration {
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2,
        version: '1.0.0',
        id: pluginId,
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            pluginContributionPoints: pointIds.map((pointId) => ({
                id: pointId,
                protocols: [{
                    id: `${pluginId}/${pointId}`,
                    version: 1,
                    descriptor: DESCRIPTOR_SCHEMA,
                    operations: {
                        run: {
                            required: true,
                            input: { kind: 'contributorDefined' },
                            resultSchema: RESULT_SCHEMA,
                            action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' },
                        },
                    },
                }],
            })),
        },
    });
    return {
        manifest,
        occurrenceId: `occ:${pluginId}`,
        sourceCustody: makeSourceCustody(pluginId),
    };
}

function makeContributorDeclaration(
    pluginId: string,
    targetPluginId: string,
    pointId: string,
    descriptor: Record<string, unknown> = { label: `from-${pluginId}` },
): TargetedContributionManifestDeclaration {
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2,
        version: '1.0.0',
        id: pluginId,
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            actions: [{
                id: 'do-run',
                title: 'Run',
                scopes: ['global'],
                surfaces: ['plugin', 'ui'],
                placementBindings: [],
                dangerLevel: 'safe',
                execution: { target: 'daemon' },
                inputSchema: { type: 'object' },
                resultSchema: RESULT_SCHEMA,
            }],
            targetedPluginContributions: [{
                id: `contrib-${pointId}`,
                target: { pluginId: targetPluginId, pointId },
                protocol: { id: `${targetPluginId}/${pointId}`, version: 1 },
                descriptor,
                operations: { run: 'do-run' },
            }],
        },
    });
    return {
        manifest,
        occurrenceId: `occ:${pluginId}`,
        sourceCustody: makeSourceCustody(pluginId),
    };
}

describe('W54-E Web A9 flames cost & parity contracts', () => {
    it('scopes J2a point & target admission strictly to the requested target with 100% fail-closed parity', () => {
        const declarations: TargetedContributionManifestDeclaration[] = [
            makeTargetDeclaration('acme.target-a', ['point-1', 'point-2']),
            makeContributorDeclaration('acme.contrib-a1', 'acme.target-a', 'point-1'),
            makeContributorDeclaration('acme.contrib-a1-bad', 'acme.target-a', 'point-1', { label: '' }),
            makeContributorDeclaration('acme.contrib-a2', 'acme.target-a', 'point-2'),
        ];
        for (let i = 0; i < 20; i += 1) {
            const targetId = `acme.unrelated-target-${i}`;
            declarations.push(makeTargetDeclaration(targetId, [`u-point-${i}`]));
            declarations.push(makeContributorDeclaration(`acme.unrelated-contrib-${i}`, targetId, `u-point-${i}`));
        }

        const point1Protocol = { id: 'acme.target-a/point-1', version: 1 };
        const point2Protocol = { id: 'acme.target-a/point-2', version: 1 };

        const expected = registration.resolveManifestTargetedContributions(declarations).read({
            targetPluginId: 'acme.target-a',
            pointId: 'point-1',
            protocol: point1Protocol,
        });
        expect(expected?.contributions.map((c) => c.contributor.pluginId)).toEqual(['acme.contrib-a1']);

        const spy = vi.spyOn(registration, 'resolveManifestTargetedContributions');
        try {
            const actual = resolveCachedPointTargetedContribution(
                declarations,
                { targetPluginId: 'acme.target-a', pointId: 'point-1', protocol: point1Protocol },
            );
            expect(actual).toEqual(expected);
            expect(spy).toHaveBeenCalledTimes(1);
            const passedDeclarations = spy.mock.calls[0]![0];
            // Only acme.target-a (narrowed to point-1) + its 2 point-1 contributors (NOT point-2 or 20 unrelated targets/contributors)
            expect(passedDeclarations.length).toBe(3);
            expect(passedDeclarations.reduce((acc, row) => acc + row.manifest.contributes.pluginContributionPoints.length, 0)).toBe(1);
            expect(passedDeclarations.reduce((acc, row) => acc + row.manifest.contributes.targetedPluginContributions.length, 0)).toBe(2);

            // Second identical call hits the cache with 0 extra admissions
            const cachedAgain = resolveCachedPointTargetedContribution(
                declarations,
                { targetPluginId: 'acme.target-a', pointId: 'point-1', protocol: point1Protocol },
            );
            expect(cachedAgain).toBe(actual);
            expect(spy).toHaveBeenCalledTimes(1);

            // Target-scoped resolution passes only acme.target-a + its 3 contributors (4 rows vs 44)
            const targetAdmitted = resolveCachedManifestTargetedContributions(
                declarations,
                undefined,
                { targetPluginId: 'acme.target-a' },
            );
            expect(targetAdmitted.read({
                targetPluginId: 'acme.target-a',
                pointId: 'point-2',
                protocol: point2Protocol,
            })?.contributions.map((c) => c.contributor.pluginId)).toEqual(['acme.contrib-a2']);
            expect(spy).toHaveBeenCalledTimes(2);
            expect(spy.mock.calls[1]![0].length).toBe(4);
        } finally {
            spy.mockRestore();
        }
    });

    it('filters reader.readCurrentAccountTargetedDeclarations(targetPluginId) to target + contributors only', () => {
        const scope = { serverId: 'srv-1', accountId: 'acc-1' } as const;
        const makeBundle = (decl: TargetedContributionManifestDeclaration) => ({
            pluginId: decl.manifest.id,
            pluginVersion: '1.0.0',
            packageName: `@happier-dev/plugin-${decl.manifest.id}`,
            displayName: decl.manifest.id,
            entriesById: Object.freeze({}),
            artifactGraphs: Object.freeze([]),
            normalizedManifest: decl.manifest,
        });
        const hostBundledUi = [
            makeBundle(makeTargetDeclaration('acme.target-a', ['point-1'])),
            makeBundle(makeContributorDeclaration('acme.contrib-a1', 'acme.target-a', 'point-1')),
            makeBundle(makeTargetDeclaration('acme.unrelated-b', ['point-b'])),
            makeBundle(makeContributorDeclaration('acme.unrelated-b-c', 'acme.unrelated-b', 'point-b')),
        ];
        const reader = createPluginAccountAvailabilityReader({
            scope,
            hostBundledUi: hostBundledUi as any,
            snapshot: {
                availabilityCursor: 1,
                inventoryComplete: true,
                snapshots: [],
                materializations: [],
                releases: [],
                intentReads: [],
            },
        });
        const scoped = reader.readCurrentAccountTargetedDeclarations('acme.target-a');
        expect(scoped.map((row) => row.manifest.id).sort()).toEqual(['acme.contrib-a1', 'acme.target-a']);
    });

    it('retains untouched plugin slice identities on incremental prepareProjectionPluginIndex updates', () => {
        const actionsA: Record<string, any> = {};
        for (let i = 0; i < 60; i += 1) {
            actionsA[`plugin-${i}:act`] = Object.freeze({ id: 'act', pluginId: `plugin-${i}` });
        }
        const modelA: PluginUiProjectionModel = Object.freeze({
            ...EMPTY_PLUGIN_UI_PROJECTION,
            actionsById: Object.freeze(actionsA),
        });
        const indexA = prepareProjectionPluginIndex(modelA);
        const actionsB = Object.freeze({
            ...actionsA,
            'plugin-0:act': Object.freeze({ id: 'act', pluginId: 'plugin-0', updated: true }),
        });
        const modelB = Object.freeze({
            ...EMPTY_PLUGIN_UI_PROJECTION,
            actionsById: actionsB,
        }) as unknown as PluginUiProjectionModel;
        const indexB = prepareProjectionPluginIndex(modelB, indexA, modelA);
        expect(indexB.slices['plugin-0']).not.toBe(indexA.slices['plugin-0']);
        for (let i = 1; i < 60; i += 1) {
            expect(indexB.slices[`plugin-${i}`]).toBe(indexA.slices[`plugin-${i}`]);
        }
        expect(prepareProjectionPluginIndex(modelB, indexB, modelB)).toBe(indexB);
    });

    it('coalesces concurrent J1 currentness reads sharing a readTransport into 1 HTTP call', async () => {
        let httpCalls = 0;
        let releaseResponse!: () => void;
        const gate = new Promise<void>((resolve) => { releaseResponse = resolve; });

        const sharedTransport: CapturedServerReadTransport = {
            serverId: 'srv-w54e',
            key: 'transport:srv-w54e:w54e-test',
            scope: { serverId: 'srv-w54e', accountId: 'acc-w54e' },
            read: async (_path: string, _init: RequestInit | undefined, _options: unknown, consume: (res: Response) => Promise<unknown>) => {
                httpCalls += 1;
                await gate;
                return await consume(new Response(JSON.stringify(createPlainAccountEncryptionCurrentnessFixture()), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                }));
            },
        } as unknown as CapturedServerReadTransport;

        const credentials = { token: 'tok-w54e-1' } as any;
        const opaqueRequestA = async () => { throw new Error('must use readTransport'); };
        const opaqueRequestB = async () => { throw new Error('must use readTransport'); };

        const opSource = createOperationAccountCurrentnessSource({
            credentials,
            request: opaqueRequestA,
            readTransport: sharedTransport,
            serverId: 'srv-w54e',
        });

        const p1 = opSource.read();
        const p2 = fetchAccountEncryptionIdentity(credentials, {
            request: opaqueRequestB,
            readTransport: sharedTransport,
            usage: 'identity',
        });

        releaseResponse();
        const [r1, r2] = await Promise.all([p1, p2]);
        opSource.dispose();

        expect(httpCalls).toBe(1);
        expect(r1.mode).toBe('plain');
        expect(r2.mode).toBe('plain');
    });

    it('caches normalized J5e usage query action key per object reference (1 parse vs 50)', () => {
        const query = usageQueryModule.normalizeUsageQuery({
            period: { relative: '7days' },
            includeAccounting: true,
        });
        const expected = JSON.stringify(usageQueryModule.normalizeUsageQuery(query));
        const spy = vi.spyOn(usageQueryModule, 'normalizeUsageQuery');
        try {
            const first = readUsageQueryActionKey(query);
            expect(first).toBe(expected);
            for (let i = 0; i < 50; i += 1) {
                expect(readUsageQueryActionKey(query)).toBe(expected);
            }
            expect(spy).toHaveBeenCalledTimes(1);

            const other = { ...query, period: { relative: '30days' as const } };
            const otherKey = readUsageQueryActionKey(other);
            expect(otherKey).toBe(JSON.stringify(usageQueryModule.normalizeUsageQuery(other)));
            expect(spy).toHaveBeenCalledTimes(3);
        } finally {
            spy.mockRestore();
        }
    });
});
