import { definePlugin } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { describe, expect, it } from 'vitest';

import { TRIAGE_DETAIL_ACTIONS_PANEL_V1 } from '../../v1/bounds.js';
import { TriageSourcesContributionProtocolV1 } from '../../v1/contribution.js';
import {
    TriageSourceConnectedAccountInputsV1,
    TriageListInstancesResultV1Schema,
    TriageScanInputV1Schema,
    TriageGetInputV1Schema,
    TriageDetailSurfaceInputV1Schema,
    TriageListScopeUnitsResultV1Schema,
} from '../../v1/index.js';
import {
    assertTriageSourceContributionV1,
    checkTriageSourceContributionV1,
    createTriageSourceV1Fixture,
} from './index.js';

const sourceOperations = TriageSourcesContributionProtocolV1.operations;
const fixture = createTriageSourceV1Fixture();

const ACTION_IDS = {
    listScopeUnits: 'author/pick-projects',
    listInstances: 'author/discover-scopes',
    scan: 'author/walk-lanes',
    get: 'author/read-item',
    prepareReviewWorkspace: 'author/prepare-worktree',
} as const;

type MutableSourceManifest = {
    contributes: {
        actions: Array<{
            id: string;
            dangerLevel: string;
            surfaces: string[];
            inputSchema?: unknown;
            resultSchema?: unknown;
            confirmation?: { title: string; body: string };
        }>;
        targetedPluginContributions: Array<{
            operations: Record<string, string>;
            protocol: { id: string; version: number };
            descriptor?: unknown;
            surfaces?: Record<string, { renderer?: string; fallbackRenderers?: string[] }>;
        }>;
    };
};

function declareAction(
    role: keyof typeof sourceOperations,
    title: string,
    result: ProtocolJsonValue,
) {
    const declaration = sourceOperations[role].declaration;
    return {
        title,
        // Every Triage source role is a daemon read or write: the source owns
        // the credential materialization, so the handler is a root daemon
        // handler rather than a client artifact export.
        execution: { target: 'daemon' } as const,
        scopes: ['global'] as const,
        // Declared only when the role publishes one, rather than declared as
        // `undefined`: an Action author writes the key or omits it, and the
        // manifest grammar has no "present but absent" arm.
        ...(declaration.input.kind === 'protocolDefined'
            ? { inputSchema: declaration.input.schema.jsonSchema }
            : {}),
        resultSchema: declaration.resultSchema.jsonSchema,
        surfaces: declaration.surfaces,
        dangerLevel: declaration.dangerLevel,
        ...(declaration.dangerLevel === 'safe' ? {} : { confirmation: { title, body: title } }),
        run: async () => result,
    };
}

function createExternalSourceDefinition(listInstancesResult: ProtocolJsonValue = fixture.listInstancesResult) {
    return definePlugin({
        id: 'example.forge-source',
        version: '1.0.0',
        actions: {
            [ACTION_IDS.listScopeUnits]: declareAction('listScopeUnits', 'List selectable projects', {
                kind: 'page', status: 'complete', selection: { kind: 'all' },
                units: [{ id: 'project-1', label: 'Project one', collisionScope: fixture.getInput.localRef.collisionScope }],
            }),
            [ACTION_IDS.listInstances]: declareAction(
                'listInstances',
                'Discover forge scopes',
                listInstancesResult,
            ),
            [ACTION_IDS.scan]: declareAction('scan', 'Walk forge lanes', fixture.scanResult),
            [ACTION_IDS.get]: declareAction('get', 'Read one forge item', fixture.getResult),
            [ACTION_IDS.prepareReviewWorkspace]: declareAction(
                'prepareReviewWorkspace',
                'Prepare review worktree',
                fixture.prepareReviewWorkspaceResult,
            ),
        },
        ui: {
            renderers: [{
                id: 'forge-detail',
                kind: 'declarative',
                root: { kind: 'text', text: 'Forge detail' },
            }],
        },
        contributesTo: {
            'happier.triage': {
                sources: {
                    'example-forge': TriageSourcesContributionProtocolV1.contribute({
                        descriptor: { ...fixture.descriptor, scopeUnit: { singularLabel: 'Project', pluralLabel: 'Projects' } },
                        operations: {
                            listScopeUnits: sourceOperations.listScopeUnits.bind(ACTION_IDS.listScopeUnits),
                            listInstances: sourceOperations.listInstances.bind(ACTION_IDS.listInstances),
                            scan: sourceOperations.scan.bind(ACTION_IDS.scan),
                            get: sourceOperations.get.bind(ACTION_IDS.get),
                            prepareReviewWorkspace: sourceOperations.prepareReviewWorkspace
                                .bind(ACTION_IDS.prepareReviewWorkspace),
                        },
                        surfaces: { detail: { renderer: 'forge-detail' } },
                    }),
                },
            },
        },
    });
}

function createExternalSourceManifest(listInstancesResult: ProtocolJsonValue = fixture.listInstancesResult) {
    return createExternalSourceDefinition(listInstancesResult).manifest;
}

function mutableManifest(): MutableSourceManifest {
    return JSON.parse(JSON.stringify(createExternalSourceManifest())) as MutableSourceManifest;
}

describe('Triage sources V1 contribution conformance', () => {
    it('invokes a separately authored scope-listing Action through real public registration and agent admission', async () => {
        const definition = createExternalSourceDefinition();
        const plugin = await createPluginTestkit({ manifest: definition.manifest, module: { activate: definition.activate } });
        try {
            const result = TriageListScopeUnitsResultV1Schema.parse(await plugin.invokeAction(ACTION_IDS.listScopeUnits, {
                v: 1, draft: fixture.listInstancesResult.candidates[0], mode: 'configured',
            }, { surface: 'agent', sessionId: 'external-source-selection' }));
            expect(result).toMatchObject({ kind: 'page', status: 'complete', selection: { kind: 'all' },
                units: [{ id: 'project-1', label: 'Project one' }] });
        } finally { await plugin.dispose(); }
    });
    it('accepts a public, external-style source with arbitrary local Action ids', () => {
        expect(() => assertTriageSourceContributionV1(createExternalSourceManifest())).not.toThrow();
    });

    it('admits a public Account-data source and its discovery-to-read values through the declared role schemas', () => {
        const candidate = fixture.listInstancesResult.candidates[0]!;
        const listInstancesResult = TriageListInstancesResultV1Schema.parse({
            ...fixture.listInstancesResult,
            candidates: [{ ...candidate, binding: { purpose: fixture.descriptor.purpose, source: 'accountData' } }],
        });
        const manifest = createExternalSourceManifest(listInstancesResult);
        expect(() => assertTriageSourceContributionV1(manifest)).not.toThrow();
        const discovered = listInstancesResult.candidates[0]!;
        const configured = { ...fixture.configuredInstance, binding: discovered.binding };
        const scan = TriageScanInputV1Schema.parse({ ...fixture.scanInput, instance: configured });
        const get = TriageGetInputV1Schema.parse({ ...fixture.getInput, instance: scan.instance });
        expect(get.instance.binding).toEqual({ purpose: fixture.descriptor.purpose, source: 'accountData' });
    });

    it('preserves the host-projected Review skip in a source detail input', () => {
        const { reviewRevision } = fixture.detailInput.observation.snapshot;
        if (reviewRevision === undefined) throw new Error('Expected the fixture to describe an exact PR revision');
        const reviewSkip = {
            headSha: reviewRevision.headSha,
            reason: 'authorKind',
            rules: { baseRevision: reviewRevision.baseSha, authorKinds: ['human'], provenance: { authorKinds: 'baseCommit' } },
            occurrence: { authorKind: 'bot' },
            automationId: 'review-automation',
        };
        const input = TriageDetailSurfaceInputV1Schema.parse(JSON.parse(JSON.stringify({
            ...fixture.detailInput,
            reviewSkip,
        })));
        expect(input.reviewSkip).toEqual(reviewSkip);
        expect(input.linkedSessions).toEqual(fixture.detailInput.linkedSessions);
    });

    it('admits optional source-owned Session relationship roles with their declared danger levels', () => {
        expect(sourceOperations).toHaveProperty('linkSession');
        expect(sourceOperations).toHaveProperty('readSessionLinks');
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        for (const role of ['linkSession', 'readSessionLinks'] as const) {
            const declaration = sourceOperations[role].declaration;
            const id = `author/${role.toLowerCase()}`;
            manifest.contributes.actions.push({
                ...manifest.contributes.actions[0]!,
                id, dangerLevel: declaration.dangerLevel, surfaces: [...declaration.surfaces],
                inputSchema: declaration.input.kind === 'protocolDefined' ? declaration.input.schema.jsonSchema : undefined,
                resultSchema: declaration.resultSchema.jsonSchema,
                ...(declaration.dangerLevel === 'safe' ? {} : {
                    confirmation: { title: 'Change task link', body: 'Change the task Session relationship.' },
                }),
            });
            contribution.operations[role] = id;
        }
        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok, result.ok ? undefined : result.errors.join('\n')).toBe(true);
        const action = manifest.contributes.actions.find((item) => item.id === 'author/linksession')!;
        action.dangerLevel = 'writesRemote';
        action.confirmation = { title: 'Change task link', body: 'Change the task Session relationship.' };
        const incompatible = checkTriageSourceContributionV1(manifest);
        expect(incompatible.ok).toBe(false);
        expect(!incompatible.ok && incompatible.errors.join(' ')).toContain('incompatible danger level');
    });

    it('accepts the canonical account-only specialization without widening a source to native credentials', () => {
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        for (const role of Object.keys(sourceOperations) as Array<keyof typeof sourceOperations>) {
            const declaration = sourceOperations[role].declaration;
            const id = contribution.operations[role] ?? `author/${role.toLowerCase()}`;
            let action = manifest.contributes.actions.find((candidate) => candidate.id === id);
            if (!action) {
                action = {
                    ...manifest.contributes.actions[0]!,
                    id,
                    dangerLevel: declaration.dangerLevel,
                    surfaces: [...declaration.surfaces],
                    resultSchema: declaration.resultSchema.jsonSchema,
                };
                manifest.contributes.actions.push(action);
                contribution.operations[role] = id;
            }
            action.inputSchema = TriageSourceConnectedAccountInputsV1[role].jsonSchema;
            if (declaration.dangerLevel !== 'safe') {
                action.confirmation = { title: 'Confirm source operation', body: 'This changes the configured source.' };
            }
        }

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok, result.ok ? undefined : result.errors.join('\n')).toBe(true);
    });

    it('accepts a source that omits every optional operation role', () => {
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        for (const [role, operation] of Object.entries(sourceOperations)) {
            if (!operation.declaration.required) delete contribution.operations[role];
        }
        manifest.contributes.actions = manifest.contributes.actions
            .filter((action) => Object.values(contribution.operations).includes(action.id));

        expect(checkTriageSourceContributionV1(manifest).ok).toBe(true);
    });

    it('rejects a source that omits a required read role', () => {
        const manifest = mutableManifest();
        delete manifest.contributes.targetedPluginContributions[0]!.operations.scan;

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain("'scan'");
    });

    it('rejects a review-workspace role bound to a safe Action', () => {
        const manifest = mutableManifest();
        const action = manifest.contributes.actions
            .find((candidate) => candidate.id === ACTION_IDS.prepareReviewWorkspace)!;
        action.dangerLevel = 'safe';

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('danger level');
    });

    it('rejects a role bound to an Action declaring a different input schema', () => {
        const manifest = mutableManifest();
        const action = manifest.contributes.actions
            .find((candidate) => candidate.id === ACTION_IDS.get)!;
        action.inputSchema = { type: 'object' };

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('input schema');
    });

    /**
     * `CONTRACT.md` §9 publishes one success member: the parsed manifest. The
     * checked contribution is the input the caller already holds, and a second
     * published member is a permanent name for a value nobody asked for.
     */
    it('returns only the parsed manifest on its success arm', () => {
        const result = checkTriageSourceContributionV1(createExternalSourceManifest());

        expect(Object.keys(result).sort()).toEqual(['manifest', 'ok']);
    });

    it('rejects a descriptor with duplicate kind ids', () => {
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        contribution.descriptor = {
            ...fixture.descriptor,
            kinds: [
                { id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' },
                { id: 'pull-request', workflowSubject: 'issue', displayName: 'Issue' },
            ],
        };

        expect(() => assertTriageSourceContributionV1(manifest)).toThrow('duplicateKindId');
    });

    it('reports an unknown Session relation kind in the manifest assertion', () => {
        const manifest = mutableManifest();
        manifest.contributes.targetedPluginContributions[0]!.descriptor = {
            ...fixture.descriptor,
            sessionRelations: { kindIds: ['unknown-kind'] },
        };

        expect(() => assertTriageSourceContributionV1(manifest)).toThrow('invalidSessionRelationKindIds');
    });

    it('reports a reserved detail tab id in the manifest assertion', () => {
        const manifest = mutableManifest();
        manifest.contributes.targetedPluginContributions[0]!.descriptor = {
            ...fixture.descriptor,
            kinds: [{
                ...fixture.descriptor.kinds[0]!,
                detailTabs: [{ kind: 'source', id: TRIAGE_DETAIL_ACTIONS_PANEL_V1, title: 'Source tab' }],
            }],
        };

        expect(() => assertTriageSourceContributionV1(manifest)).toThrow('duplicateDetailTabId');
    });

    it('rejects a source that declares no descriptor at all', () => {
        const manifest = mutableManifest();
        delete manifest.contributes.targetedPluginContributions[0]!.descriptor;

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('descriptor');
    });

    it('rejects a source that binds no detail renderer', () => {
        const manifest = mutableManifest();
        delete manifest.contributes.targetedPluginContributions[0]!.surfaces;

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain("'detail' surface binding");
    });

    it('rejects a manifest with no Triage sources contribution', () => {
        const manifest = mutableManifest();
        manifest.contributes.targetedPluginContributions = [];

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('contribution');
    });

    it('accepts multiple Triage sources and checks the second source independently', () => {
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        // The canonical parser already rejects a duplicated local id, so the
        // reachable case is a second, differently named source contribution
        // aimed at the same target point.
        const second = JSON.parse(JSON.stringify(contribution)) as typeof contribution & { id?: string };
        second.id = 'example-forge-mirror';
        manifest.contributes.targetedPluginContributions.push(second);

        expect(checkTriageSourceContributionV1(manifest).ok).toBe(true);

        delete second.surfaces;
        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain("'detail' surface binding");
    });

    it('rejects a contribution declaring a different protocol wire epoch', () => {
        const manifest = mutableManifest();
        manifest.contributes.targetedPluginContributions[0]!.protocol.version = 2;

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('version 1');
    });

    it('rejects a contribution declaring a different protocol id', () => {
        const manifest = mutableManifest();
        manifest.contributes.targetedPluginContributions[0]!.protocol.id = 'happier.triage/other';

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('happier.triage/sources');
    });

    it('rejects a source role this protocol does not define', () => {
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        contribution.operations.rescan = ACTION_IDS.scan;

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain("'rescan'");
    });

    it.each(['get', 'readPullRequestStatus'] as const)(
        'rejects %s when bound to an Action that is not declared at all',
        (role) => {
            const manifest = mutableManifest();
            manifest.contributes.targetedPluginContributions[0]!.operations[role] = 'author/absent';

            const result = checkTriageSourceContributionV1(manifest);
            expect(result.ok).toBe(false);
            expect(result.ok === false && result.errors.join(' ')).toContain('undeclared Action');
        },
    );

    it('rejects a role bound to an Action declaring a different result schema', () => {
        const manifest = mutableManifest();
        const action = manifest.contributes.actions
            .find((candidate) => candidate.id === ACTION_IDS.scan)!;
        action.resultSchema = { type: 'object' };

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('result schema');
    });

    it('rejects a role bound to an Action that omits the required surface', () => {
        const manifest = mutableManifest();
        const action = manifest.contributes.actions
            .find((candidate) => candidate.id === ACTION_IDS.get)!;
        // A non-empty but different surface: the canonical parser accepts the
        // declaration, so only the Triage role contract can reject it.
        action.surfaces = ['cli'];

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain('incompatible surface');
    });

    it('reports the path of a missing detail fallback renderer', () => {
        const manifest = mutableManifest();
        manifest.contributes.targetedPluginContributions[0]!.surfaces!.detail!.fallbackRenderers = ['missing'];

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain(
            'contributes.targetedPluginContributions.0.surfaces.detail.fallbackRenderers.0',
        );
    });

    it('rejects a surface role this protocol does not define', () => {
        const manifest = mutableManifest();
        const contribution = manifest.contributes.targetedPluginContributions[0]!;
        contribution.surfaces = {
            ...contribution.surfaces,
            sidebar: { renderer: 'forge-detail' },
        };

        const result = checkTriageSourceContributionV1(manifest);
        expect(result.ok).toBe(false);
        expect(result.ok === false && result.errors.join(' ')).toContain("'sidebar'");
    });
});
