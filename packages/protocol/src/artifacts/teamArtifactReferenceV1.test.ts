import { describe, expect, it, vi } from 'vitest';

import { CREW_ARTIFACT_KIND_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1 } from './artifactKindV1.js';
import { applyTeamArtifactReferenceChoicesV1, collectCrewTeamReferencesV1, collectPresetTeamReferencesV1, collectRoleTeamReferencesV1, collectWorkflowTeamReferencesV1, reviewTeamArtifactReferencesV1, type TeamArtifactReferenceV1 } from './teamArtifactReferenceV1.js';

describe('Team artifact reference review', () => {
    const rowTitles = { session: 'Session', subagent: 'Subagent' };

    it('uses the exact kind and logical Preset ID from the whole-Team Home list', async () => {
        const references: TeamArtifactReferenceV1[] = [
            { path: ['roleId'], what: 'role', document: { kind: ROLE_ARTIFACT_KIND_V1, id: 'group-role' } },
            { path: ['profileId'], what: 'preset', document: { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, id: 'preset-logical-id' } },
            { path: ['lockedRole'], what: 'role', document: { kind: ROLE_ARTIFACT_KIND_V1, id: 'locked-role' } },
            { path: ['connection'], what: 'model' },
            { path: ['crewId'], what: 'crew', document: { kind: CREW_ARTIFACT_KIND_V1, id: 'crew-id' } },
        ];
        const list = vi.fn(async ({ sharedWithTeamId, cursor }: { sharedWithTeamId?: string; cursor?: string }) => {
            // The maker's own list only names what is asked about.
            if (sharedWithTeamId === undefined) return { nextCursor: 'unused', items: [
                { artifactId: 'group-role', header: { kind: ROLE_ARTIFACT_KIND_V1, name: 'Private reviewer' } },
                { artifactId: 'locked-role', header: { kind: ROLE_ARTIFACT_KIND_V1, name: 'Locked reviewer' } },
                { artifactId: 'crew-id', header: { kind: CREW_ARTIFACT_KIND_V1, title: 'Private crew' } },
            ] };
            if (sharedWithTeamId !== 'team-release') throw new Error('addressed wrong Team');
            if (!cursor) return { nextCursor: 'next', items: [
                { artifactId: 'group-role', header: { kind: ROLE_ARTIFACT_KIND_V1 }, sharedWithTeamScope: 'group' as const },
                { artifactId: 'locked-role', header: { kind: ROLE_ARTIFACT_KIND_V1 }, sharedWithTeamScope: 'team' as const,
                    availability: { kind: 'locked' as const, reason: 'encryption_material_unavailable' as const } },
                { artifactId: 'crew-id', header: { kind: ROLE_ARTIFACT_KIND_V1, name: 'Release reviewer' }, sharedWithTeamScope: 'team' as const },
            ] };
            return { items: [
                { artifactId: 'preset-artifact-id', header: { kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profileId: 'preset-logical-id' },
                    sharedWithTeamScope: 'team_and_group' as const },
                { artifactId: 'new-crew', header: { kind: CREW_ARTIFACT_KIND_V1, title: 'Release crew', startable: true }, sharedWithTeamScope: 'team' as const },
            ] };
        });
        const review = await reviewTeamArtifactReferencesV1({ teamId: 'team-release', references, list });
        expect(review).toEqual([
            { ...references[0], title: 'Private reviewer', replacements: [{ id: 'crew-id', title: 'Release reviewer' }] },
            { ...references[2], title: 'Locked reviewer', replacements: [{ id: 'crew-id', title: 'Release reviewer' }] },
            { ...references[3], replacements: [] },
            { ...references[4], title: 'Private crew', replacements: [{ id: 'new-crew', title: 'Release crew' }] },
        ]);
        expect(list.mock.calls.map(([input]) => [input.sharedWithTeamId, input.cursor]))
            .toEqual([['team-release', undefined], ['team-release', 'next'], [undefined, undefined]]);
    });

    it('replaces a qualified Prompt reference and omits another without changing the source Role', async () => {
        const { RoleArtifactV1Schema } = await import('../prompts/roles/roleArtifactV1.js');
        const role = RoleArtifactV1Schema.parse({
            name: 'Release reviewer', runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true,
            instructions: [
                { kind: 'reference', id: 'release-notes', scope: 'user_prompt', enabled: true, required: true,
                    ref: { kind: 'doc', artifactId: 'old-notes', serverId: 'other-home' } },
                { kind: 'inline', id: 'inline', scope: 'session', text: 'Use plain language.' },
                { kind: 'reference', id: 'private', scope: 'user_prompt', enabled: false,
                    ref: { kind: 'bundle', artifactId: 'private-skill' } },
            ],
        });
        const references = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', serverId: 'home', references: collectRoleTeamReferencesV1(role, 'team-release'),
            list: async () => ({ items: [{ artifactId: 'old-notes', sharedWithTeamScope: 'team',
                header: { kind: 'prompt_doc.v2', title: 'Release notes on this Home' } }] }),
        });
        expect(references).toHaveLength(2);
        const copy = RoleArtifactV1Schema.parse(applyTeamArtifactReferenceChoicesV1(role, references, [
            references[0]!.replacements[0]!, null,
        ], rowTitles));
        expect(copy.instructions).toEqual([
            { kind: 'reference', id: 'release-notes', scope: 'user_prompt', enabled: true, required: true,
                ref: { kind: 'doc', artifactId: 'old-notes' } },
            role.instructions[1],
        ]);
        expect(role.instructions).toHaveLength(3);
        expect(role.instructions[0]).toMatchObject({ ref: { serverId: 'other-home' } });
    });

    it.each([
        'agent:happier.agent.custom-acp/custom-acp:definition:private-agent',
        'backend:private-agent:configured:local',
    ])('starts a copied Role with the recipient defaults after leaving out %s', async (agentTargetKey) => {
        const { RoleArtifactV1Schema } = await import('../prompts/roles/roleArtifactV1.js');
        const { buildBackendTargetKeyV2 } = await import('../backends/targets/backendTargetRefV2.js');
        const { resolveSessionStartV1 } = await import('../sessions/creation/resolveSessionStartV1.js');
        const role = RoleArtifactV1Schema.parse({
            name: 'Release reviewer', runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true,
            instructions: [], engine: { agentTargetKey, modelId: 'private-model', providerConnectionId: 'private-connection' },
        });
        const references = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectRoleTeamReferencesV1(role, 'team-release'),
            list: async () => ({ items: [] }),
        });
        expect(references.map(({ what }) => what)).toEqual(['agent', 'model']);
        const copy = RoleArtifactV1Schema.parse(applyTeamArtifactReferenceChoicesV1(role, references, [null, null], rowTitles));
        expect(copy.engine).toBeUndefined();
        expect(role.engine?.agentTargetKey).toBe(agentTargetKey);

        const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const routing = { target, key: buildBackendTargetKeyV2(target) };
        const started = resolveSessionStartV1({
            composer: {}, managed: {}, account: { target: routing },
            role: { ok: true, selection: { ...copy, roleId: 'team-reviewer' } },
            routingFor: key => key === routing.key ? routing : undefined,
        });
        expect(started).toMatchObject({ ok: true, provenance: { target: 'account' }, fields: { agentTarget: target } });
    });

    it('keeps the Role Agent and native model when only a private connection is left out', async () => {
        const { RoleArtifactV1Schema } = await import('../prompts/roles/roleArtifactV1.js');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const role = RoleArtifactV1Schema.parse({
            name: 'Release reviewer', runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true,
            instructions: [], engine: { agentTargetKey, modelId: 'review-model', providerConnectionId: 'private-connection' },
        });
        const references = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectRoleTeamReferencesV1(role, 'team-release'),
            list: async () => ({ items: [] }),
        });
        expect(references.map(({ what }) => what)).toEqual(['model']);
        const copy = RoleArtifactV1Schema.parse(applyTeamArtifactReferenceChoicesV1(role, references, [null], rowTitles));
        expect(copy.engine).toEqual({ agentTargetKey, modelId: 'review-model' });
    });

    it('keeps no name of a Role left out of a Crew', async () => {
        const { CrewArtifactV1Schema } = await import('../sessions/crews/crewArtifactV1.js');
        const crew = CrewArtifactV1Schema.parse({ name: 'Release crew', members: [
            { rowId: 'a', as: 'session', roleId: 'private-role', job: '' },
            { rowId: 'b', as: 'session', roleId: 'private-role', job: '', label: 'Checks the notes' },
            { rowId: 'c', as: 'subagent', roleId: 'private-role', job: '' },
        ] });
        const review = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectCrewTeamReferencesV1(crew, 'team-release'),
            list: async ({ sharedWithTeamId }) => ({ items: sharedWithTeamId ? [] : [
                { artifactId: 'private-role', header: { kind: ROLE_ARTIFACT_KIND_V1, name: 'Acquisition lawyer' } }] }),
        });
        expect(review.map(({ title }) => title)).toEqual(['Acquisition lawyer', 'Acquisition lawyer', 'Acquisition lawyer']);
        const copy = CrewArtifactV1Schema.parse(applyTeamArtifactReferenceChoicesV1(crew, review, [null, null, null], rowTitles));
        expect(copy.members.map(({ label }) => label)).toEqual(['Session', 'Checks the notes', 'Subagent']);
        expect(JSON.stringify(copy)).not.toContain('Acquisition lawyer');
    });

    it('leaves out only the Workflow maker’s private connection and secret bindings', async () => {
        const { WorkflowDefinitionV1Schema } = await import('../workflows/workflowV1.js');
        const sharedSecret = { ref: 'happier:shared-secret:v1:shared-1', revision: 7 };
        const definition = WorkflowDefinitionV1Schema.parse({
            version: 1,
            defaults: {
                connectedServices: { v: 2, bindingsByServiceId: {
                    'external.auth/private': { source: 'connected', selection: 'profile', profileId: 'private' },
                    'external.auth/native': { source: 'native' },
                } },
                secretReferenceOverlay: { v: 1, bindings: { PRIVATE_TOKEN: { ref: 'private-id' }, SHARED_TOKEN: sharedSecret } },
                environmentVariables: { RELEASE_TOKEN: 'private fixture value' },
                teamCredentialBindings: [
                    { v: 1, slot: { kind: 'provider_model' }, resourceId: 'target', expectedResourceRevision: 1,
                        deliveryMode: 'brokered', teamId: 'team-release' },
                    { v: 1, slot: { kind: 'connected_service_purpose', purpose: { consumer: { pluginId: 'external.auth', localId: 'subscription' }, purpose: 'launch' } },
                        resourceId: 'unportable', expectedResourceRevision: 1,
                        deliveryMode: 'brokered', teamId: 'team-other' },
                ],
            },
            blocks: [{ kind: 'step', id: 'check', document: { text: 'Check the release.', references: [], attachments: [] },
                execution: { secretReferenceOverlay: { v: 1, bindings: { ONLY_PRIVATE: { ref: 'private-id' } } } } }],
        });
        const list = vi.fn(async () => ({ items: [] }));
        const review = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectWorkflowTeamReferencesV1(definition, 'team-release'), list,
        });
        expect(review).toHaveLength(5);
        expect(list).not.toHaveBeenCalled();
        const copy = WorkflowDefinitionV1Schema.parse(applyTeamArtifactReferenceChoicesV1(definition, review, review.map(() => null), rowTitles));
        expect(copy.defaults.connectedServices?.bindingsByServiceId).toEqual({ 'external.auth/native': { source: 'native' } });
        expect(copy.defaults.secretReferenceOverlay).toEqual({ v: 1, bindings: { SHARED_TOKEN: sharedSecret } });
        expect(copy.defaults.environmentVariables).toEqual({});
        expect(copy.defaults.teamCredentialBindings?.map(binding => binding.resourceId)).toEqual(['target']);
        expect(copy.blocks[0]).toMatchObject({ execution: {} });
        expect(copy.blocks[0]).not.toHaveProperty('execution.secretReferenceOverlay');
        expect(definition.defaults.secretReferenceOverlay?.bindings).toHaveProperty('PRIVATE_TOKEN');
    });

    it('leaves a Preset’s local environment value out but retains the requirement', async () => {
        const { LaunchProfileV2Schema } = await import('../profiles/v2/schema.js');
        const preset = LaunchProfileV2Schema.parse({
            v: 3, id: 'release', name: 'Release', createdAt: 0, updatedAt: 0,
            extraEnvironmentVariables: [{ name: 'RELEASE_TOKEN', value: 'local fixture value' }],
            envVarRequirements: [{ name: 'ISSUE_TRACKER_TOKEN' }],
        });
        const review = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectPresetTeamReferencesV1(preset, 'team-release'),
            list: async () => ({ items: [] }),
        });
        expect(review).toHaveLength(1);
        const copy = LaunchProfileV2Schema.parse(applyTeamArtifactReferenceChoicesV1(preset, review, [null], rowTitles));
        expect(copy.extraEnvironmentVariables).toEqual([]);
        expect(copy.envVarRequirements).toEqual(preset.envVarRequirements);
        expect(preset.extraEnvironmentVariables).toHaveLength(1);
    });

    it('offers only startable Crews when replacing what a Preset starts as', async () => {
        const { LaunchProfileV2Schema } = await import('../profiles/v2/schema.js');
        const { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } = await import('../sessions/crews/crewArtifactV1.js');
        const { openCrewStartDocumentsV1 } = await import('../sessions/crews/openCrewStartDocumentsV1.js');
        const preset = LaunchProfileV2Schema.parse({
            v: 3, id: 'release', name: 'Release', createdAt: 0, updatedAt: 0,
            startsAs: { kind: 'crew', crewId: 'private-crew' },
        });
        const draft = CrewArtifactV1Schema.parse({ name: 'Draft crew', members: [] });
        const ready = CrewArtifactV1Schema.parse({
            name: 'Release crew', lead: { rowId: 'release-lead', label: 'Lead', as: 'session', job: '' }, members: [],
        });
        const list = async () => ({ items: [
            { artifactId: 'draft', header: buildCrewArtifactHeaderV1(draft), sharedWithTeamScope: 'team' as const },
            { artifactId: 'ready', header: buildCrewArtifactHeaderV1(ready), sharedWithTeamScope: 'team' as const },
        ] });
        const review = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectPresetTeamReferencesV1(preset, 'team-release'), list,
        });
        expect(review.map(({ replacements }) => replacements)).toEqual([[{ id: 'ready', title: 'Release crew' }]]);
        const copy = LaunchProfileV2Schema.parse(applyTeamArtifactReferenceChoicesV1(preset, review, [review[0]!.replacements[0]!], rowTitles));
        expect(copy.startsAs).toEqual({ kind: 'crew', crewId: 'ready' });
        await expect(openCrewStartDocumentsV1({
            kind: 'session', crewId: copy.startsAs?.kind === 'crew' ? copy.startsAs.crewId : undefined,
        }, {
            roles: {},
            openCrew: async crewId => ({ ok: true, crew: crewId === 'ready' ? ready : draft, revision: { headerVersion: 1, bodyVersion: 1 } }),
            openPreset: async () => { throw new Error('Unexpected nested Preset'); },
        })).resolves.toMatchObject({ ok: true, startedCrewRow: { rowId: 'release-lead' } });

        const editedCrew = CrewArtifactV1Schema.parse({ ...draft, members: [{
            rowId: 'member', label: 'Member', as: 'session', job: '', setup: { kind: 'crew', crewId: 'private-crew', crewName: 'Private crew' },
        }] });
        const editReview = await reviewTeamArtifactReferencesV1({
            teamId: 'team-release', references: collectCrewTeamReferencesV1(editedCrew, 'team-release'), list,
        });
        expect(editReview.map(({ replacements }) => replacements.map(({ id }) => id))).toEqual([['draft', 'ready']]);
    });

    it('opens no catalog when a draft has no references', async () => {
        const list = vi.fn(async () => ({ items: [] }));
        expect(await reviewTeamArtifactReferencesV1({ teamId: 'team-release', references: [], list })).toEqual([]);
        expect(list).not.toHaveBeenCalled();
    });
});
