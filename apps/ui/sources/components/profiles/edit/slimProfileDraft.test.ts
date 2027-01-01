import { describe, expect, it } from 'vitest';

import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { StoredLaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { roleEngineToSessionSelectionV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { applyPresetSetupSelection, buildSlimProfileSave, presetSetupDraft, readPresetSetup, rebaseSlimProfileDraft } from './slimProfileDraft';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import { getAllAgentProviderOwnedEnvironmentKeys } from '@/agents/registry/registryCore';

const base = {
    ...createEmptyCustomProfile(), id: 'profile-a', name: 'Profile A', createdAt: 1, updatedAt: 1,
};

describe('buildSlimProfileSave', () => {
    it('edits an admitted Preset body without losing private attachments or row and Artifact revision evidence', () => {
        const profile = { ...base, artifactId: 'shared-profile-document',
            revision: { headerVersion: 3, bodyVersion: 4 }, profileRecordRevision: 7,
            enabled: false, secretBindings: { TOKEN: 'happier:shared-secret:v1:token-resource' },
            promptStack: [{ id: 'private-prompt', ref: { kind: 'doc', artifactId: 'prompt-document' },
                enabled: true, placement: 'system_append' }],
        } satisfies AiLaunchProfile;
        expect(buildSlimProfileSave(profile, {
            name: 'Edited profile', description: '', extraEnvironmentVariables: [],
        }, () => 10)).toMatchObject({ status: 'success', profile: {
            name: 'Edited profile', enabled: false, promptStack: profile.promptStack,
            secretBindings: profile.secretBindings, profileRecordRevision: 7,
            artifactId: profile.artifactId, revision: profile.revision, updatedAt: 10,
        } });
    });

    it('selects and clears the Role a Preset starts as while preserving it on unrelated edits', () => {
        const draft = { name: 'Profile A', description: '', extraEnvironmentVariables: [] };
        const startsAs = { kind: 'role', roleId: 'assistant' } as const;
        const selected = buildSlimProfileSave(base, { ...draft, startsAs });
        expect(selected).toMatchObject({ status: 'success', profile: { startsAs } });
        if (selected.status !== 'success') throw new Error(selected.message);
        expect(buildSlimProfileSave(selected.profile, { ...draft, name: 'Renamed' })).toMatchObject({
            status: 'success', profile: { name: 'Renamed', startsAs },
        });
        const cleared = buildSlimProfileSave(selected.profile, { ...draft, startsAs: undefined });
        if (cleared.status !== 'success') throw new Error(cleared.message);
        expect(cleared.profile.startsAs).toBeUndefined();
    });

    it('persists chosen rules and tools while preserving explicit clears in a Preset', () => {
        const profile = { ...base, approvalProfileId: 'original-approval' };
        const capabilitySelection = { mcp: { v: 1 as const, managedServersEnabled: true, forceIncludeServerIds: ['research'], forceExcludeServerIds: [] } };
        const draft = { name: 'Profile A', description: '', extraEnvironmentVariables: [], capabilitySelection };
        const selected = buildSlimProfileSave(profile, { ...draft, approvalProfileId: 'new-approval' });
        expect(selected).toMatchObject({ status: 'success', profile: { approvalProfileId: 'new-approval', capabilitySelection } });
        const cleared = buildSlimProfileSave(profile, { ...draft, approvalProfileId: null, connectedAccounts: null });
        expect(cleared).toMatchObject({ status: 'success', profile: { approvalProfileId: null, connectedAccounts: null, capabilitySelection } });
    });

    it('persists the selected capability payload and retains it on a later rename', () => {
        const profile = { ...base, capabilitySelection: { skills: {
            v: 1,
            forceIncludeSkillIds: ['lint-id'],
            forceExcludeSkillIds: ['local-id'],
            excludeNativeSkillNames: [],
        } } } satisfies AiLaunchProfile;
        const draft = { name: 'Profile A', description: '', extraEnvironmentVariables: [] };
        const selection = { skills: { ...profile.capabilitySelection.skills, forceIncludeSkillIds: [] } };
        const edited = buildSlimProfileSave(profile, { ...draft, capabilitySelection: selection }, () => 10);
        if (edited.status !== 'success') throw new Error(edited.message);
        expect(edited.profile.capabilitySelection).toEqual(selection);
        expect(buildSlimProfileSave(edited.profile, { ...draft, name: 'Renamed' }, () => 11))
            .toMatchObject({ status: 'success', profile: { capabilitySelection: selection } });
    });

    it('retains admitted stored environment rows beyond the new-profile authoring bound', () => {
        const profile = { ...StoredLaunchProfileV2Schema.parse({ ...base,
            extraEnvironmentVariables: Array.from({ length: 257 }, (_, index) => ({ name: `SAFE_${index}`, value: '1' })),
        }), profileRecordRevision: 7 };
        const result = buildSlimProfileSave(profile, { name: 'Renamed existing profile', description: '',
            extraEnvironmentVariables: profile.extraEnvironmentVariables }, () => 10);
        expect(result.status).toBe('success');
        if (result.status !== 'success') throw new Error(result.message);
        expect(result.profile.extraEnvironmentVariables).toEqual(profile.extraEnvironmentVariables);
        expect(result.profile).toMatchObject({ profileRecordRevision: 7, updatedAt: 10 });
    });

    it('persists sparse coding prompt behavior overrides without copying account defaults', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Profile A',
            description: '',
            extraEnvironmentVariables: [],
            codingPromptBehaviorOverrides: {
                sessionTitleUpdates: 'initial',
                responseOptions: 'disabled',
            },
        })).toMatchObject({
            status: 'success',
            profile: {
                codingPromptBehaviorOverrides: {
                    sessionTitleUpdates: 'initial',
                    responseOptions: 'disabled',
                },
            },
        });
    });

    it('clears inherited coding prompt behavior overrides instead of retaining stored values', () => {
        const saved = buildSlimProfileSave({
            ...base,
            codingPromptBehaviorOverrides: {
                sessionTitleUpdates: 'ongoing' as const,
                responseOptions: 'agent' as const,
            },
        }, {
            name: 'Profile A',
            description: '',
            extraEnvironmentVariables: [],
            codingPromptBehaviorOverrides: undefined,
        });

        expect(saved.status).toBe('success');
        expect(saved.status === 'success' ? saved.profile.codingPromptBehaviorOverrides : 'error').toBeUndefined();
    });

    it('returns a strict slim profile with trimmed identity and safe launch environment', () => {
        expect(buildSlimProfileSave(base, {
            name: '  Focused  ', description: '  Daily setup  ',
            extraEnvironmentVariables: [{ name: 'SAFE_FLAG', value: '1' }],
        })).toEqual({
            status: 'success',
            profile: {
                ...base,
                name: 'Focused',
                description: 'Daily setup',
                extraEnvironmentVariables: [{ name: 'SAFE_FLAG', value: '1' }],
                updatedAt: expect.any(Number),
            },
        });
    });

    it('rejects provider routing/auth environment at the V2 writer boundary', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Unsafe', description: '',
            extraEnvironmentVariables: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://example.test' }],
        })).toMatchObject({ status: 'error', field: 'extraEnvironmentVariables' });
    });

    it('round-trips authored non-provider secret requirements and permits clearing them', () => {
        const draft = { name: 'Deploy', description: '',
            extraEnvironmentVariables: [{ name: 'DEPLOY_TOKEN', value: '', isSecret: true }],
            envVarRequirements: [{ name: 'DEPLOY_TOKEN', kind: 'secret' as const, required: true }] };
        const saved = buildSlimProfileSave(base, draft, () => 10);
        expect(saved).toMatchObject({ status: 'success', profile: { envVarRequirements: draft.envVarRequirements } });
        if (saved.status !== 'success') throw new Error(saved.message);
        expect(buildSlimProfileSave(saved.profile, { ...draft, envVarRequirements: [] }, () => 11))
            .toMatchObject({ status: 'success', profile: { envVarRequirements: [] } });
    });

    it('saves requirement-only changes with bundled reserved keys and no daemon projection', () => {
        const draft = { name: 'Deploy', description: '', extraEnvironmentVariables: [],
            envVarRequirements: [{ name: 'DEPLOY_TOKEN', kind: 'secret' as const, required: true }] };
        expect(buildSlimProfileSave(base, draft, Date.now, getAllAgentProviderOwnedEnvironmentKeys(null)))
            .toMatchObject({ status: 'success', profile: { envVarRequirements: draft.envVarRequirements } });
    });

    it('allows a native Pi credential with the bundled Agent registry', () => {
        const reserved = getAllAgentProviderOwnedEnvironmentKeys(null);
        const draft = { name: 'Pi OpenRouter', description: '', extraEnvironmentVariables: [],
            envVarRequirements: [{ name: 'OPENROUTER_API_KEY', kind: 'secret' as const, required: true }] };
        expect(buildSlimProfileSave(base, draft, Date.now, reserved))
            .toMatchObject({ status: 'success', profile: { envVarRequirements: draft.envVarRequirements } });
    });

    it.each(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'])('saves %s from a saved secret, but not as a written value or a setting of the computer', name => {
        const reserved = getAllAgentProviderOwnedEnvironmentKeys(null);
        const save = (value: string, kind: 'secret' | 'config' | null) => buildSlimProfileSave(base, { name: 'My Claude', description: '',
            extraEnvironmentVariables: [{ name, value, isSecret: true }],
            envVarRequirements: kind ? [{ name, kind, required: true }] : [] }, Date.now, reserved);
        expect(save('', 'secret')).toMatchObject({ status: 'success', profile: { envVarRequirements: [{ name, kind: 'secret' }] } });
        for (const refused of [save('typed-key', 'secret'), save('', 'config'), save('', null)]) {
            expect(refused).toMatchObject({ status: 'error', field: 'extraEnvironmentVariables' });
        }
    });

    it('rejects dynamically projected adapter-owned keys omitted by the static migration minimum', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Unsafe', description: '',
            extraEnvironmentVariables: [{ name: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'secret' }],
        }, Date.now, new Set(['CLAUDE_CODE_OAUTH_TOKEN']))).toMatchObject({
            status: 'error', field: 'extraEnvironmentVariables',
        });
    });

    it.each([null, { external: { providerOwnedEnvironmentKeys: ['EXTERNAL_AUTH'] } }])(
        'retains bundled and available-projection feedback without declaration readiness (%s)', projection => {
            const reserved = getAllAgentProviderOwnedEnvironmentKeys(projection);
            for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', ...(projection ? ['EXTERNAL_AUTH'] : [])]) {
                expect(buildSlimProfileSave(base, {
                    name: 'Profile A', description: '', extraEnvironmentVariables: [{ name, value: '' }],
                }, Date.now, reserved)).toMatchObject({ status: 'error', field: 'extraEnvironmentVariables' });
            }
            expect(buildSlimProfileSave(base, {
                name: 'Profile A', description: '', extraEnvironmentVariables: [{ name: 'SAFE_FLAG', value: '1' }],
            }, Date.now, reserved)).toMatchObject({ status: 'success' });
        },
    );

    it('allows an offline external key to be saved for canonical spawn-time validation', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Profile A', description: '', extraEnvironmentVariables: [{ name: 'EXTERNAL_AUTH', value: '' }],
        }, Date.now, getAllAgentProviderOwnedEnvironmentKeys(null))).toMatchObject({ status: 'success' });
    });

    it('persists exact Agent defaults and structured Provider model preference without flattening them', () => {
        const preferredModelSelection = {
            v: 1 as const,
            updatedAt: 7,
            ref: { agentTargetKey: 'agent:codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'), modelId: 'vendor/model' },
        };
        expect(buildSlimProfileSave(base, {
            name: 'Profile A',
            description: '',
            extraEnvironmentVariables: [],
            defaultPermissionModeByTargetKey: { 'agent:codex': 'plan' },
            defaultPersistenceModeByTargetKey: { 'agent:codex': 'direct' },
            preferredAgentTargetKey: 'agent:codex',
            preferredModelSelection,
        }, () => 10)).toMatchObject({
            status: 'success',
            profile: {
                defaultPermissionModeByTargetKey: { 'agent:happier.agent.codex/codex': 'plan' },
                defaultPersistenceModeByTargetKey: { 'agent:happier.agent.codex/codex': 'direct' },
                preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
                preferredModelSelection: {
                    ...preferredModelSelection,
                    ref: {
                        ...preferredModelSelection.ref,
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                    },
                },
            },
        });
    });
});

describe('a Preset and the Setup inside it', () => {
    it.each([
        { shown: 'read-only', kept: undefined, expected: 'read-only' },
        { shown: 'read-only', kept: 'yolo', expected: 'read-only' },
        { shown: 'yolo', kept: 'read-only', expected: 'read-only' },
        { shown: undefined, kept: 'read-only', expected: 'read-only' },
        { shown: undefined, kept: undefined, expected: undefined },
    ] as const)('never loosens the permission when the Agent changes: $shown here, $kept kept for the new Agent', ({ shown, kept, expected }) => {
        const codex = 'agent:happier.agent.codex/codex';
        const claude = 'agent:happier.agent.claude/claude';
        const setup = readPresetSetup({ ...base, preferredAgentTargetKey: codex,
            defaultPermissionModeByTargetKey: { ...(shown ? { [codex]: shown } : {}), ...(kept ? { [claude]: kept } : {}) } });
        const changed = applyPresetSetupSelection(setup, { agentTarget: roleEngineToSessionSelectionV1({ agentTargetKey: claude }).agentTarget }, 7);
        expect(changed.preferredAgentTargetKey).toBe(claude);
        expect(changed.defaultPermissionModeByTargetKey).toEqual({
            ...(shown ? { [codex]: shown } : {}), ...(expected ? { [claude]: expected } : {}) });
    });

    it('saves only what the person changed onto a version changed elsewhere, an Agent together with its model', () => {
        const codex = 'agent:happier.agent.codex/codex';
        const claude = 'agent:happier.agent.claude/claude';
        const opened = { name: base.name, description: '', extraEnvironmentVariables: [],
            ...presetSetupDraft(readPresetSetup({ ...base, preferredAgentTargetKey: codex, placement: 'ask' })) };
        const elsewhere = { ...base, name: 'Renamed elsewhere', preferredAgentTargetKey: codex, placement: { kind: 'managed' as const },
            defaultPermissionModeByTargetKey: { [codex]: 'plan' as const } };
        // The place changed elsewhere stays; the Agent chosen here brings its own permission with it.
        const kept = buildSlimProfileSave(elsewhere, rebaseSlimProfileDraft(opened, {
            ...opened, preferredAgentTargetKey: claude, defaultPermissionModeByTargetKey: { [claude]: 'read-only' } }, elsewhere));
        expect(kept).toMatchObject({ status: 'success', profile: { name: 'Renamed elsewhere', placement: { kind: 'managed' }, preferredAgentTargetKey: claude } });
        expect(kept.status === 'success' && kept.profile.defaultPermissionModeByTargetKey).toEqual({ [claude]: 'read-only' });
        // Nothing changed here keeps the other version whole.
        expect(rebaseSlimProfileDraft(opened, opened, elsewhere)).toEqual({ name: 'Renamed elsewhere', description: '', extraEnvironmentVariables: [] });
    });

    it('keeps a newer approval choice on a storage-only retry and applies an explicit approval clear', () => {
        const agent = 'agent:happier.agent.codex/codex';
        const profile = { ...base, preferredAgentTargetKey: agent, approvalProfileId: 'original-approval' };
        const opened = { name: profile.name, description: '', extraEnvironmentVariables: [],
            ...presetSetupDraft(readPresetSetup(profile)) };
        const latest = { ...profile, approvalProfileId: 'newer-approval' };
        const storage = { [agent]: 'direct' } as const;
        const storageEdit = { ...opened, defaultPersistenceModeByTargetKey: storage };

        expect(buildSlimProfileSave(latest, rebaseSlimProfileDraft(opened, storageEdit, latest))).toMatchObject({
            status: 'success', profile: { approvalProfileId: 'newer-approval', defaultPersistenceModeByTargetKey: storage },
        });
        expect(buildSlimProfileSave(latest, rebaseSlimProfileDraft(opened, { ...storageEdit, approvalProfileId: null }, latest)))
            .toMatchObject({ status: 'success', profile: { approvalProfileId: null, defaultPersistenceModeByTargetKey: storage } });
    });

    it('keeps work settings added elsewhere when the person only chose another Agent', () => {
        const opened = { name: base.name, description: '', extraEnvironmentVariables: [], ...presetSetupDraft(readPresetSetup(base)) };
        const elsewhere = { ...base, settings: { coordinationHelperQuietReport: { afterMinutes: 30 }, sessionMessageCollect: { afterMinutes: null } } };
        const agentEdit = { ...opened, preferredAgentTargetKey: 'agent:happier.agent.claude/claude' };

        expect(buildSlimProfileSave(elsewhere, rebaseSlimProfileDraft(opened, agentEdit, elsewhere)))
            .toMatchObject({ status: 'success', profile: { settings: elsewhere.settings } });
    });

    it('edits one Preset setting on retry and keeps raw choices for plugins and Agents that are away', () => {
        const digest = 'example.newsletter/settings/account/news/fields/digest';
        const away = 'example.reviewer/settings/account/work/fields/summaries';
        const other = 'example.other/settings/account/work/fields/locale';
        const clear = 'example.newsletter/settings/account/news/fields/quiet';
        const profile = { ...base, settings: { [digest]: 'weekly', [away]: 'raw', [clear]: true } };
        const latest = { ...profile, settings: { ...profile.settings, [away]: 'changed elsewhere', [other]: 'new' } };
        const opened = { name: base.name, description: '', extraEnvironmentVariables: [], ...presetSetupDraft(readPresetSetup(profile)) };
        const draft = { ...opened, ...presetSetupDraft({ ...readPresetSetup(profile),
            settings: { [digest]: 'daily', [away]: 'raw' },
        }) };

        const saved = buildSlimProfileSave(latest, rebaseSlimProfileDraft(opened, draft, latest));
        if (saved.status !== 'success') throw new Error(saved.message);
        expect(saved.profile.settings).toEqual({ [digest]: 'daily', [away]: 'changed elsewhere', [other]: 'new' });
    });

    it('removes a choice from the saved Preset once the edited Setup no longer has it', () => {
        const profile = { ...base, preferredAgentTargetKey: 'agent:happier.agent.codex/codex', approvalProfileId: 'careful',
            defaultPermissionModeByTargetKey: { 'agent:happier.agent.codex/codex': 'plan' } } satisfies AiLaunchProfile;
        const { approvalProfileId, preferredAgentTargetKey, ...setup } = readPresetSetup(profile);
        expect({ approvalProfileId, preferredAgentTargetKey }).toEqual({
            approvalProfileId: 'careful', preferredAgentTargetKey: 'agent:happier.agent.codex/codex' });
        const saved = buildSlimProfileSave(profile, { name: 'Profile A', description: '', extraEnvironmentVariables: [], ...presetSetupDraft(setup) });
        if (saved.status !== 'success') throw new Error(saved.message);
        expect(saved.profile.approvalProfileId).toBeUndefined();
        expect(saved.profile.preferredAgentTargetKey).toBeUndefined();
        expect(saved.profile.defaultPermissionModeByTargetKey).toEqual(profile.defaultPermissionModeByTargetKey);
    });
});

describe('buildSlimProfileSave placement and checkout preferences', () => {
    it('sets Hidden and clears it when the person switches back to Default', () => {
        const draft = { name: 'Focused', description: '', extraEnvironmentVariables: [] };
        const hidden = buildSlimProfileSave(base, { ...draft, toolCalls: 'hidden' });
        expect(hidden).toMatchObject({ status: 'success', profile: { toolCalls: 'hidden' } });
        if (hidden.status !== 'success') throw new Error('Expected to save a Preset');
        expect(buildSlimProfileSave(hidden.profile, { ...draft, toolCalls: undefined })).toMatchObject({
            status: 'success', profile: { toolCalls: undefined },
        });
    });
    /**
     * `LaunchProfileV2` has owned `placement` and `checkout` since the launch
     * placement work landed, and `resolveTriageActionPlacementV1` reads them on
     * every press — but nothing could WRITE one. A preference with a reader and
     * no author is a schema a person cannot reach, which is the dormant-member
     * shape this program keeps producing; these are the writer's tests.
     */
    it('writes the placement and checkout a person authored', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Focused',
            description: '',
            extraEnvironmentVariables: [],
            placement: 'ask',
            checkout: 'create_worktree',
        })).toMatchObject({
            status: 'success',
            profile: { placement: 'ask', checkout: 'create_worktree' },
        });
    });

    it('writes a pinned placement with its directory', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Focused',
            description: '',
            extraEnvironmentVariables: [],
            placement: { fixed: { serverId: 'server-1', machineId: 'machine-1' }, directory: '/work' },
        })).toMatchObject({
            status: 'success',
            profile: { placement: { fixed: { serverId: 'server-1', machineId: 'machine-1' }, directory: '/work' } },
        });
    });

    it('clears a preference the person removed rather than retaining the stored one', () => {
        // The editor names every field it shows: naming one without a value removes it, leaving one out keeps it.
        const pinned = {
            ...base,
            placement: 'ask' as const,
            checkout: 'reuse_workspace' as const,
        };
        const draft = { name: 'Focused', description: '', extraEnvironmentVariables: [] };
        expect(buildSlimProfileSave(pinned, draft)).toMatchObject({ status: 'success', profile: { placement: 'ask', checkout: 'reuse_workspace' } });
        const saved = buildSlimProfileSave(pinned, { ...draft, placement: undefined, checkout: undefined });
        expect(saved.status).toBe('success');
        expect(saved.status === 'success' ? saved.profile.placement : 'unset').toBeUndefined();
        expect(saved.status === 'success' ? saved.profile.checkout : 'unset').toBeUndefined();
    });

    it('refuses a pinned placement that names half a machine', () => {
        expect(buildSlimProfileSave(base, {
            name: 'Focused',
            description: '',
            extraEnvironmentVariables: [],
            // A pin with no machine is not a weaker pin; it is a target nothing
            // can run on, and the profile owner is what refuses it.
            placement: { fixed: { serverId: 'server-1', machineId: '' } },
            // The name is fine, so the refusal must not ask for one.
        })).toMatchObject({ status: 'error', field: 'setup' });
    });
});
