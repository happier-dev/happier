import { describe, expect, it } from 'vitest';
import {
    LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION} from '@happier-dev/protocol/profiles/v2/schema';
import {
    ProviderBoundModelRefSchema} from '@happier-dev/protocol/providers/selection/v1';
import {
    ProviderSettingsMigrationStateV1Schema,
    type ProviderSettingsMigrationStateV1,
} from '@happier-dev/protocol/providers/settings/v1';

import { resolveLaunchProfileAuthoringIntent } from './resolveLaunchProfileAuthoringIntent';

const providerRef = ProviderBoundModelRefSchema.parse({
    agentTargetKey: 'agent:claude',
    providerConnectionId: 'pc_deepseek',
    modelId: 'deepseek-chat',
});

function migration(completedSources: ProviderSettingsMigrationStateV1['completedSources']): ProviderSettingsMigrationStateV1 {
    return ProviderSettingsMigrationStateV1Schema.parse({
        v: 1, completedSources, pendingCustomProfileIds: [], migratedAt: 20,
    });
}

describe('resolveLaunchProfileAuthoringIntent', () => {
    it('uses a retained predecessor default through the same authoring preference owner', async () => {
        const { AIBackendProfileSchema} = await import('@happier-dev/protocol/profiles/backendProfileSchema');
        const profile = AIBackendProfileSchema.parse({ id: 'work', name: 'Work', defaultBackendTargetKey: 'acpBackend:review' });
        expect(resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [profile], migration: undefined }))
            .toEqual({ profileId: 'work', preferredAgentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:review', modelSelection: null });
    });

    it('keeps a retained default edited after migration and recovers the model when its Agent is selected again', async () => {
        const { AIBackendProfileSchema} = await import('@happier-dev/protocol/profiles/backendProfileSchema');
        const legacy = AIBackendProfileSchema.parse({ id: 'work', name: 'Work', defaultBackendTargetKey: 'agent:codex' });
        const completed = migration([{ sourceProfileId: 'work', kind: 'connection', connectionId: providerRef.providerConnectionId!,
            sourceRevision: 2, modelSelectionOrigin: 'implicit_default', modelSelection: providerRef }]);
        expect(resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [legacy], migration: completed }))
            .toEqual({ profileId: 'work', preferredAgentTargetKey: 'agent:happier.agent.codex/codex', modelSelection: null });
        const recovered = resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [{ ...legacy, defaultBackendTargetKey: 'agent:claude' }], migration: completed });
        expect(recovered.profileId).toBe('work');
        expect(recovered.modelSelection?.ref.modelId).toBe(providerRef.modelId);
        expect(completed.completedSources[0]).toMatchObject({ modelSelection: providerRef });
    });

    it('keeps the current native model preference ahead of its historical migration default', () => {
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'work', name: 'Work', createdAt: 1, updatedAt: 30,
            preferredAgentTargetKey: 'agent:claude', preferredModelSelection: { v: 1, updatedAt: 30,
                ref: { ...providerRef, modelId: 'current-model' } } });
        const result = resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [profile],
            migration: migration([{ sourceProfileId: 'work', kind: 'connection', connectionId: providerRef.providerConnectionId!,
                sourceRevision: 2, modelSelectionOrigin: 'implicit_default', modelSelection: providerRef }]) });
        expect(result.modelSelection?.ref.modelId).toBe('current-model');
    });

    it('does not resurrect migration preferences after both current native fields are cleared', () => {
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'work', name: 'Work', createdAt: 1, updatedAt: 30 });
        const completed = migration([{ sourceProfileId: 'work', kind: 'connection', connectionId: providerRef.providerConnectionId!,
            sourceRevision: 2, modelSelectionOrigin: 'implicit_default', modelSelection: providerRef }]);
        expect(resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [profile], migration: completed }))
            .toEqual({ profileId: 'work', preferredAgentTargetKey: null, modelSelection: null });
        expect(completed.completedSources[0]).toMatchObject({ modelSelection: providerRef });
    });

    it('applies a slim profile preferred agent and exact provider-bound model selection', () => {
        const profile = LaunchProfileV2Schema.parse({
            v: SESSION_PRESET_BODY_VERSION, id: 'work', name: 'Work', createdAt: 1, updatedAt: 2,
            preferredAgentTargetKey: 'agent:claude',
            preferredModelSelection: { v: 1, updatedAt: 2, ref: providerRef },
        });
        expect(resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [profile], migration: undefined }))
            .toEqual({
                profileId: 'work',
                preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
                modelSelection: {
                    ...profile.preferredModelSelection,
                    ref: { ...profile.preferredModelSelection!.ref, agentTargetKey: 'agent:happier.agent.claude/claude' },
                },
            });
    });

    it('applies a slim profile’s exact brokered Team model selection', () => {
        const profile = LaunchProfileV2Schema.parse({
            v: SESSION_PRESET_BODY_VERSION, id: 'work', name: 'Work', createdAt: 1, updatedAt: 2,
            preferredAgentTargetKey: 'agent:claude',
            preferredModelSelection: { v: 2, updatedAt: 2, ref: {
                source: 'team_resource', teamId: 'team', resourceId: 'resource', expectedResourceRevision: 3,
                deliveryMode: 'brokered', agentTargetKey: 'agent:claude', modelId: 'model-a',
            } },
        });
        expect(resolveLaunchProfileAuthoringIntent({ profileId: 'work', profiles: [profile], migration: undefined }))
            .toEqual({
                profileId: 'work',
                preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
                modelSelection: profile.preferredModelSelection,
            });
    });

    it('normalizes placeholders to Default Environment and completed providers to their exact model ref', () => {
        expect(resolveLaunchProfileAuthoringIntent({
            profileId: 'anthropic', profiles: [],
            migration: migration([{ sourceProfileId: 'anthropic', kind: 'default_environment' }]),
        })).toEqual({ profileId: null, preferredAgentTargetKey: null, modelSelection: null });

        expect(resolveLaunchProfileAuthoringIntent({
            profileId: 'deepseek', profiles: [],
            migration: migration([{
                sourceProfileId: 'deepseek', kind: 'connection',
                connectionId: providerRef.providerConnectionId!, sourceRevision: 2,
                modelSelectionOrigin: 'implicit_default', modelSelection: providerRef,
            }]),
        })).toEqual({
            profileId: null,
            preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
            modelSelection: {
                v: 1,
                updatedAt: 20,
                ref: { ...providerRef, agentTargetKey: 'agent:happier.agent.claude/claude' },
            },
        });
    });

    it('keeps retained legacy profiles unchanged and does not recreate a deleted completed connection', () => {
        expect(resolveLaunchProfileAuthoringIntent({ profileId: 'azure-openai', profiles: [], migration: undefined }))
            .toEqual({ profileId: 'azure-openai', preferredAgentTargetKey: null, modelSelection: null });
        const result = resolveLaunchProfileAuthoringIntent({
            profileId: 'deepseek', profiles: [],
            migration: migration([{
                sourceProfileId: 'deepseek', kind: 'connection',
                connectionId: providerRef.providerConnectionId!, sourceRevision: 2,
                modelSelectionOrigin: 'implicit_default', modelSelection: providerRef,
            }]),
        });
        expect(result.modelSelection?.ref).toMatchObject({ providerConnectionId: 'pc_deepseek' });
    });

    it('does not promote a pre-provenance DeepSeek outcome into executable authoring intent', () => {
        expect(resolveLaunchProfileAuthoringIntent({
            profileId: 'deepseek', profiles: [],
            migration: migration([{
                sourceProfileId: 'deepseek', kind: 'connection',
                connectionId: providerRef.providerConnectionId!, modelSelection: providerRef,
            }]),
        })).toEqual({
            profileId: 'deepseek',
            preferredAgentTargetKey: null,
            modelSelection: null,
        });
    });

    it('uses the reviewed winner model when a converted DeepSeek preset is still referenced', () => {
        const retained = LaunchProfileV2Schema.parse({
            v: SESSION_PRESET_BODY_VERSION, id: 'deepseek', name: 'DeepSeek',
            preferredModelSelection: { v: 1, updatedAt: 2, ref: providerRef },
            createdAt: 1, updatedAt: 2,
        });
        expect(resolveLaunchProfileAuthoringIntent({
            profileId: retained.id, profiles: [retained],
            migration: migration([{
                sourceProfileId: retained.id, kind: 'connection',
                connectionId: providerRef.providerConnectionId!, sourceRevision: 2, modelSelection: providerRef,
            }]),
        })).toMatchObject({ profileId: retained.id, modelSelection: { ref: {
            ...providerRef, agentTargetKey: 'agent:happier.agent.claude/claude',
        } } });
    });

    it('does not recover a pre-provenance DeepSeek selection from a retained slim profile', () => {
        const retained = LaunchProfileV2Schema.parse({
            v: SESSION_PRESET_BODY_VERSION,
            id: 'deepseek',
            name: 'DeepSeek',
            preferredAgentTargetKey: 'agent:claude',
            preferredModelSelection: { v: 1, updatedAt: 2, ref: providerRef },
            createdAt: 1,
            updatedAt: 2,
        });

        expect(resolveLaunchProfileAuthoringIntent({
            profileId: 'deepseek',
            profiles: [retained],
            migration: migration([{
                sourceProfileId: 'deepseek',
                kind: 'connection',
                connectionId: providerRef.providerConnectionId!,
                modelSelection: providerRef,
            }]),
        })).toEqual({
            profileId: 'deepseek',
            preferredAgentTargetKey: 'agent:happier.agent.claude/claude',
            modelSelection: null,
        });
    });
});
