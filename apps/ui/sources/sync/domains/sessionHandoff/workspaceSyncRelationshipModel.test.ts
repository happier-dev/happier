import { describe, expect, it } from 'vitest';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

import {
    projectWorkspaceSyncRelationships,
    projectWorkspaceSyncRelationshipSummaries,
    resolveWorkspaceSyncEndpointRefs,
    resolveWorkspaceSyncSetAttention,
    projectWorkspaceSyncSetAttentionByWorkspaceRefId,
    selectWorkspaceSyncRelationshipSummariesForHandoff,
    isWorkspaceSyncHandoffAgainstOneWayLink,
    projectWorkspaceSyncLinkedHandoffChoice,
    resolveWorkspaceSyncHandoffChoice,
    selectWorkspaceSyncAddMachineHub,
} from './workspaceSyncRelationshipModel';

const policyFields = {
    v: 1 as const,
    selection: 'git_worktree' as const,
    extraIgnorePatterns: [],
    extraIncludePatterns: [],
};
const policy = {
    ...policyFields,
    policyDigest: computeWorkspaceSyncPolicyDigest(policyFields),
};

function projectSummaries(input: Omit<Parameters<typeof projectWorkspaceSyncRelationshipSummaries>[0], 'endpointRefs'> & {
    workspaceRefs: readonly WorkspaceRefV1[];
}) {
    const { workspaceRefs, ...summaryInput } = input;
    return projectWorkspaceSyncRelationshipSummaries({
        ...summaryInput,
        endpointRefs: resolveWorkspaceSyncEndpointRefs(summaryInput.relationships, workspaceRefs, summaryInput.serverId),
    });
}

describe('projectWorkspaceSyncRelationships', () => {
    it('reads retained relationship fields while enforcing policy digests and provenance endpoints', () => {
        const relationship = { v: 1, relationshipId: 'retained-link', controllerMachineId: 'machine-a',
            alphaWorkspaceRefId: 'alpha', betaWorkspaceRefId: 'beta', mode: 'keep_synced', contentPolicy: policy,
            provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: 'alpha', targetWorkspaceRefId: 'beta' },
            enabled: true, createdAtMs: 1, updatedAtMs: 1 };
        const retained = { ...relationship, retired: true,
            contentPolicy: { ...policy, retired: { enabled: true } },
            provenance: { ...relationship.provenance, retired: true } };
        const projected = projectWorkspaceSyncRelationships([
            retained,
            { ...retained, relationshipId: 'wrong-digest', contentPolicy: { ...retained.contentPolicy, policyDigest: '0'.repeat(64) } },
            { ...retained, relationshipId: 'wrong-endpoint', provenance: { ...retained.provenance, targetWorkspaceRefId: 'elsewhere' } },
        ]);

        expect(projected.all).toEqual([relationship]);
        expect(projected.enabled).toEqual([relationship]);
        expect(projected.invalidCount).toBe(2);
    });
    it('does not collapse duplicate endpoint IDs from different Homes', () => {
        const alpha = { id: 'alpha', serverId: 'home-a', machineId: 'machine-a', rootPath: '/repo', createdAtMs: 1 };
        const beta = { id: 'beta', serverId: 'home-a', machineId: 'machine-b', rootPath: '/target', createdAtMs: 1 };
        const relationship = { v: 1 as const, relationshipId: 'link', controllerMachineId: 'machine-a',
            alphaWorkspaceRefId: 'alpha', betaWorkspaceRefId: 'beta', mode: 'keep_synced' as const,
            contentPolicy: policy, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
        const input = { relationships: projectWorkspaceSyncRelationships([relationship]), statuses: [],
            workspaceRefs: [alpha, beta, { ...alpha, serverId: 'home-b' }] };
        expect(projectSummaries(input)[0]?.alpha.workspaceRef).toBeNull();
        expect(projectSummaries({ ...input, serverId: 'home-a' })[0]?.alpha.workspaceRef).toEqual(alpha);
        expect(projectSummaries({ ...input, serverId: 'home-a', workspaceRefs: [{ ...alpha, label: 'Renamed' }] })[0])
            .toMatchObject({ alpha: { name: 'Renamed' }, beta: { workspaceRef: null, name: 'beta' } });
    });
    it('keeps a Managed Workspace label without assigning the direct Machine name', () => {
        const direct: WorkspaceRefV1 = { id: 'alpha', serverId: 'home', machineId: 'undefined', rootPath: '/repo', createdAtMs: 1 };
        const managed: WorkspaceRefV1 = {
            v: 2, kind: 'managed', id: 'beta', serverId: 'home', managedId: 'guest',
            controller: { machineId: direct.machineId, installationId: 'installed' }, rootPath: '/guest',
            label: 'Guest checkout', createdAtMs: 1,
        };
        const relationship = { v: 1, relationshipId: 'link', controllerMachineId: direct.machineId,
            alphaWorkspaceRefId: direct.id, betaWorkspaceRefId: managed.id, mode: 'keep_synced',
            contentPolicy: policy, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
        const summaries = projectSummaries({
            relationships: projectWorkspaceSyncRelationships([relationship]), workspaceRefs: [direct, managed],
            statuses: [], machineNamesById: { [direct.machineId]: 'Direct Machine' }, serverId: 'home',
        });
        expect(summaries[0]).toMatchObject({
            alpha: { machineName: 'Direct Machine' },
            beta: { workspaceRef: managed, name: 'Guest checkout', machineName: null },
        });
    });
    it('selects the actual controller hub when Add machine starts from a beta-controlled editable spoke', () => {
        const refs = [
            { id: 'spoke', serverId: 'server-1', machineId: 'machine-c', rootPath: '/spoke', createdAtMs: 1 },
            { id: 'hub', serverId: 'server-1', machineId: 'machine-a', rootPath: '/hub', createdAtMs: 1 },
        ];
        const relationship = {
            v: 1 as const, relationshipId: 'a-c', controllerMachineId: 'machine-a',
            alphaWorkspaceRefId: 'spoke', betaWorkspaceRefId: 'hub',
            mode: 'keep_both_in_sync' as const, contentPolicy: policy, enabled: true,
            createdAtMs: 1, updatedAtMs: 1,
        };
        const summaries = projectSummaries({
            relationships: projectWorkspaceSyncRelationships([relationship]),
            workspaceRefs: refs, statuses: [],
        });
        expect(selectWorkspaceSyncAddMachineHub(summaries, 'spoke')).toEqual(refs[1]);
    });

    it('offers the existing destination through its hub only for a directional two-link route', () => {
        const refs = [
            { id: 'hub', serverId: 'server-1', machineId: 'machine-a', rootPath: '/hub', createdAtMs: 1 },
            { id: 'source', serverId: 'server-1', machineId: 'machine-c', rootPath: '/source', createdAtMs: 1 },
            { id: 'target', serverId: 'server-1', machineId: 'machine-b', rootPath: '/target', createdAtMs: 1 },
        ];
        const sourceLink = { v: 1 as const, relationshipId: 'a-c', controllerMachineId: 'machine-a', alphaWorkspaceRefId: 'hub', betaWorkspaceRefId: 'source', mode: 'keep_both_in_sync' as const, contentPolicy: policy, enabled: true, createdAtMs: 1, updatedAtMs: 1 };
        const targetLink = { ...sourceLink, relationshipId: 'a-b', betaWorkspaceRefId: 'target', mode: 'keep_synced' as const };
        const summaries = projectSummaries({
            relationships: projectWorkspaceSyncRelationships([sourceLink, targetLink]),
            workspaceRefs: refs,
            statuses: [],
            machineNamesById: { 'machine-a': 'Mac Studio' },
        });
        const choice = projectWorkspaceSyncLinkedHandoffChoice(summaries, resolveWorkspaceSyncHandoffChoice(summaries, {
            serverId: 'server-1',
            sourceMachineId: 'machine-c',
            sourceSessionPath: '/source/packages/app',
            targetMachineId: 'machine-b',
            targetRootPath: '/target',
        }));
        expect(choice).toMatchObject({
            sourceWorkspaceRefId: 'source', targetWorkspaceRefId: 'target',
            hubMachineName: 'Mac Studio', relationshipIds: ['a-c', 'a-b'],
        });
        const receiveOnlySource = projectSummaries({
            relationships: projectWorkspaceSyncRelationships([{ ...sourceLink, mode: 'keep_synced' }, targetLink]),
            workspaceRefs: refs, statuses: [],
        });
        expect(projectWorkspaceSyncLinkedHandoffChoice(receiveOnlySource, resolveWorkspaceSyncHandoffChoice(receiveOnlySource, {
            serverId: 'server-1',
            sourceMachineId: 'machine-c',
            sourceSessionPath: '/source/packages/app',
            targetMachineId: 'machine-b',
            targetRootPath: '/target',
        }))).toBeNull();
    });

    it('keeps one strict enabled relationship model and reports malformed entries without defaulting them', () => {
        const result = projectWorkspaceSyncRelationships([
            {
                v: 1,
                relationshipId: ' relationship-1 ',
                controllerMachineId: 'machine-1',
                alphaWorkspaceRefId: 'workspace-alpha',
                betaWorkspaceRefId: 'workspace-beta',
                mode: 'keep_both_in_sync',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
            {
                v: 1,
                relationshipId: 'relationship-invalid',
                controllerMachineId: 'machine-1',
                alphaWorkspaceRefId: 'same',
                betaWorkspaceRefId: 'same',
                mode: 'unknown_mode',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
        ]);

        expect(result.enabled).toEqual([
            expect.objectContaining({
                relationshipId: 'relationship-1',
                mode: 'keep_both_in_sync',
            }),
        ]);
        expect(result.byId.get('relationship-1')?.alphaWorkspaceRefId).toBe('workspace-alpha');
        expect(result.invalidCount).toBe(1);
    });

    it('keeps disabled relationships manageable without exposing them as selectable', () => {
        const result = projectWorkspaceSyncRelationships([{
            v: 1,
            relationshipId: 'relationship-disabled',
            controllerMachineId: 'machine-1',
            alphaWorkspaceRefId: 'workspace-alpha',
            betaWorkspaceRefId: 'workspace-beta',
            mode: 'keep_synced',
            contentPolicy: policy,
            enabled: false,
            createdAtMs: 1,
            updatedAtMs: 2,
        }]);

        expect(result.enabled).toEqual([]);
        expect(result.all).toEqual([expect.objectContaining({ relationshipId: 'relationship-disabled', enabled: false })]);
        expect(result.byId.size).toBe(1);
        expect(result.invalidCount).toBe(0);
    });

    it('resolves endpoint identities once and deduplicates conflict counts by relationship', () => {
        const relationships = projectWorkspaceSyncRelationships([
            {
                v: 1,
                relationshipId: 'relationship-1',
                controllerMachineId: 'machine-alpha',
                alphaWorkspaceRefId: 'workspace-alpha',
                betaWorkspaceRefId: 'workspace-beta',
                mode: 'keep_both_in_sync',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
            {
                v: 1,
                relationshipId: 'relationship-2',
                controllerMachineId: 'machine-alpha',
                alphaWorkspaceRefId: 'workspace-alpha',
                betaWorkspaceRefId: 'workspace-gamma',
                mode: 'keep_synced',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
        ]);
        const summaries = projectSummaries({
            relationships,
            workspaceRefs: [
                { id: 'workspace-alpha', serverId: 'server-1', machineId: 'machine-alpha', rootPath: '/alpha', label: 'Alpha', createdAtMs: 1 },
                { id: 'workspace-beta', serverId: 'server-1', machineId: 'machine-beta', rootPath: '/beta', label: 'Beta', createdAtMs: 1 },
                { id: 'workspace-gamma', serverId: 'server-1', machineId: 'machine-gamma', rootPath: '/home/me/gamma/', label: null, createdAtMs: 1 },
            ],
            statuses: [
                { relationshipId: 'relationship-1', controllerMachineId: 'machine-alpha', state: 'conflicted', alphaPath: '/alpha', betaPath: '/beta', mode: 'keep_both_in_sync', endpointStates: { alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 }, beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } }, conflictCount: 3, lastCycleObservedAtMs: 4 },
                // A repeated status observation must never double the session-header count.
                { relationshipId: 'relationship-1', controllerMachineId: 'machine-alpha', state: 'conflicted', alphaPath: '/alpha', betaPath: '/beta', mode: 'keep_both_in_sync', endpointStates: { alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 }, beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } }, conflictCount: 3, lastCycleObservedAtMs: 4 },
            ],
            machineNamesById: {
                'machine-alpha': 'Alpha Mac',
                'machine-beta': 'Beta workstation',
            },
        });

        expect(summaries.map((summary) => [summary.relationshipId, summary.alpha.label, summary.beta.label])).toEqual([
            ['relationship-1', 'Alpha', 'Beta'],
            ['relationship-2', 'Alpha', '/home/me/gamma/'],
        ]);
        // A title names the folder by its own name; the full path stays on `label` for destructive choices.
        expect(summaries[1]?.beta.name).toBe('gamma');
        expect(summaries[0]).toMatchObject({
            alpha: { machineName: 'Alpha Mac' },
            beta: { machineName: 'Beta workstation' },
        });
        expect(summaries[1]?.beta.machineName).toBeNull();
        const attention = { conflictedLinkCount: 1, unknownLinkCount: 1 };
        expect(resolveWorkspaceSyncSetAttention(summaries, 'workspace-alpha')).toEqual(attention);
        expect(resolveWorkspaceSyncSetAttention(summaries, 'workspace-beta')).toEqual(attention);
        expect(resolveWorkspaceSyncSetAttention(summaries, 'workspace-gamma')).toEqual(attention);
        expect(projectWorkspaceSyncSetAttentionByWorkspaceRefId(summaries)).toEqual(new Map([
            ['workspace-alpha', attention], ['workspace-beta', attention], ['workspace-gamma', attention],
        ]));
    });

    it('selects only enabled relationships that safely match the current handoff endpoint direction', () => {
        const relationships = projectWorkspaceSyncRelationships([
            {
                v: 1,
                relationshipId: 'forward-one-way',
                controllerMachineId: 'machine-source',
                alphaWorkspaceRefId: 'workspace-source',
                betaWorkspaceRefId: 'workspace-target',
                mode: 'keep_synced',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
            {
                v: 1,
                relationshipId: 'reverse-one-way',
                controllerMachineId: 'machine-target',
                alphaWorkspaceRefId: 'workspace-target',
                betaWorkspaceRefId: 'workspace-source',
                mode: 'mirror_exactly',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
            {
                v: 1,
                relationshipId: 'reverse-two-way',
                controllerMachineId: 'machine-target',
                alphaWorkspaceRefId: 'workspace-target',
                betaWorkspaceRefId: 'workspace-source',
                mode: 'keep_both_in_sync',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
            {
                v: 1,
                relationshipId: 'disabled-match',
                controllerMachineId: 'machine-source',
                alphaWorkspaceRefId: 'workspace-source',
                betaWorkspaceRefId: 'workspace-target',
                mode: 'keep_synced',
                contentPolicy: policy,
                enabled: false,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
            {
                v: 1,
                relationshipId: 'wrong-source',
                controllerMachineId: 'machine-other',
                alphaWorkspaceRefId: 'workspace-other-source',
                betaWorkspaceRefId: 'workspace-target',
                mode: 'keep_synced',
                contentPolicy: policy,
                enabled: true,
                createdAtMs: 1,
                updatedAtMs: 2,
            },
        ]);
        const summaries = projectSummaries({
            relationships,
            workspaceRefs: [
                { id: 'workspace-source', serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo/', label: 'Source project', createdAtMs: 1 },
                { id: 'workspace-other-source', serverId: 'server-2', machineId: 'machine-other', rootPath: '/Users/tester/repo/', label: 'Other source', createdAtMs: 1 },
                { id: 'workspace-target', serverId: 'server-1', machineId: 'machine-target', rootPath: 'C:\\Repos\\Target\\', label: 'Destination project', createdAtMs: 1 },
            ],
            statuses: [],
        });

        expect(selectWorkspaceSyncRelationshipSummariesForHandoff(summaries, {
            source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo' },
            target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
        }).map((summary) => summary.relationshipId)).toEqual([
            'forward-one-way',
            'reverse-two-way',
        ]);

        expect(selectWorkspaceSyncRelationshipSummariesForHandoff(summaries, {
            source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo/packages/app' },
            target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
        }).map((summary) => summary.relationshipId)).toEqual([
            'forward-one-way',
            'reverse-two-way',
        ]);

        expect(selectWorkspaceSyncRelationshipSummariesForHandoff(summaries, {
            source: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'C:\\Repos\\Target\\packages\\app' },
            target: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo' },
        }).map((summary) => summary.relationshipId)).toEqual([
            'reverse-one-way',
            'reverse-two-way',
        ]);

        // A one-way link brings files from its first folder; a move from its second folder back to the first goes against it.
        const oneWay = summaries.filter((summary) => summary.relationshipId === 'reverse-one-way');
        const toItsFirstFolder = {
            source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo/packages/app' },
            target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
        };
        expect(isWorkspaceSyncHandoffAgainstOneWayLink(oneWay, toItsFirstFolder)).toBe(true);
        expect(isWorkspaceSyncHandoffAgainstOneWayLink(oneWay, { source: toItsFirstFolder.target, target: toItsFirstFolder.source })).toBe(false);
        expect(isWorkspaceSyncHandoffAgainstOneWayLink(oneWay, { ...toItsFirstFolder,
            target: { ...toItsFirstFolder.target, rootPath: 'c:/repos/another' } })).toBe(false);
        expect(isWorkspaceSyncHandoffAgainstOneWayLink(oneWay.map((summary) => ({ ...summary,
            relationship: { ...summary.relationship, enabled: false } })), toItsFirstFolder)).toBe(false);
        expect(isWorkspaceSyncHandoffAgainstOneWayLink(summaries.filter((summary) => summary.relationshipId === 'reverse-two-way'), toItsFirstFolder)).toBe(false);

        const nonMatchingScopes = [
            {
                source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repository' },
                target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
            },
            {
                source: { serverId: 'server-2', machineId: 'machine-source', rootPath: '/Users/tester/repo/packages/app' },
                target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
            },
            {
                source: { serverId: 'server-1', machineId: 'machine-other', rootPath: '/Users/tester/repo/packages/app' },
                target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
            },
            {
                source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester' },
                target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
            },
            {
                source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo/packages/app' },
                target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target/nested' },
            },
        ];

        for (const scopes of nonMatchingScopes) {
            expect(selectWorkspaceSyncRelationshipSummariesForHandoff(summaries, scopes)).toEqual([]);
        }

        const allFilesPolicyFields = { ...policyFields, selection: 'all_files' as const };
        const allFilesSummaries = summaries.map((summary) => ({
            ...summary,
            relationship: {
                ...summary.relationship,
                contentPolicy: {
                    ...allFilesPolicyFields,
                    policyDigest: computeWorkspaceSyncPolicyDigest(allFilesPolicyFields),
                },
            },
        }));
        expect(selectWorkspaceSyncRelationshipSummariesForHandoff(allFilesSummaries, {
            source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo' },
            target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
        }).map((summary) => summary.relationshipId)).toEqual(['forward-one-way', 'reverse-two-way']);
        expect(selectWorkspaceSyncRelationshipSummariesForHandoff(allFilesSummaries, {
            source: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo/packages/app' },
            target: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'c:/repos/target' },
        }).map((summary) => summary.relationshipId)).toEqual(['forward-one-way', 'reverse-two-way']);
        expect(selectWorkspaceSyncRelationshipSummariesForHandoff(allFilesSummaries, {
            source: { serverId: 'server-1', machineId: 'machine-target', rootPath: 'C:\\Repos\\Target\\packages\\app' },
            target: { serverId: 'server-1', machineId: 'machine-source', rootPath: '/Users/tester/repo' },
        }).map((summary) => summary.relationshipId)).toEqual(['reverse-one-way', 'reverse-two-way']);
        for (const scopes of nonMatchingScopes) {
            expect(selectWorkspaceSyncRelationshipSummariesForHandoff(allFilesSummaries, scopes)).toEqual([]);
        }
    });
});
