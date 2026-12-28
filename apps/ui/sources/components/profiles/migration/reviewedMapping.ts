import { LegacyProfileReviewedMappingV1Schema, isLegacyAiLaunchEndpointLikeEnvironmentNameV1, isLegacyAiLaunchReferencedModelV1, type LegacyProfileReviewedMappingV1 } from '@happier-dev/protocol/providers/migrations/legacyProfilesV1';
import { resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { compareProviderCanonicalStringsV1 } from '@happier-dev/protocol/providers/canonicalOrderV1';
import { parseProviderManualModelInput } from '@happier-dev/protocol/providers/manualModelInput';
import { normalizeCustomProviderTemplateV1, type CustomProviderCredentialStyleV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import type { AIBackendProfile } from '@happier-dev/protocol/profiles/backendProfileSchema';
import type { ProviderWireProtocol } from '@happier-dev/protocol/providers/capabilities/v1';

type SupportedMigrationProtocol = Extract<ProviderWireProtocol, 'openai-responses' | 'openai-chat' | 'anthropic'>;
export type SupportedMigrationCredentialStyle = Extract<CustomProviderCredentialStyleV1, 'bearer' | 'x-api-key'>;

export type LegacyProfileMigrationDraft = Readonly<{
    name: string;
    protocol: SupportedMigrationProtocol;
    baseUrl: string;
    credentialEnvVarName: string | null;
    credentialStyle: SupportedMigrationCredentialStyle | null;
    credentialSelectionReviewed: boolean;
    credentialCandidateEnvVarNames: readonly string[];
    manualModelsText: string;
    endpointEnvVarName: string | null;
    primaryModel: Readonly<{ environmentVariableName: string; modelId: string }> | null;
}>;

export function inferLegacyProfileCredentialStyle(
    environmentVariableName: string | null,
): SupportedMigrationCredentialStyle | null {
    if (environmentVariableName === 'ANTHROPIC_API_KEY') return 'x-api-key';
    if (environmentVariableName === 'ANTHROPIC_AUTH_TOKEN'
        || environmentVariableName === 'ANTHROPIC_OAUTH_TOKEN'
        || environmentVariableName === 'OPENAI_API_KEY'
        || environmentVariableName === 'CODEX_API_KEY') return 'bearer';
    return null;
}

function inferProtocol(profile: AIBackendProfile): SupportedMigrationProtocol {
    const names = [
        ...profile.environmentVariables.map((entry) => entry.name),
        ...profile.envVarRequirements.map((entry) => entry.name),
    ];
    return names.some((name) => name.includes('ANTHROPIC')) ? 'anthropic' : 'openai-responses';
}

function isModelRoutingName(name: string): boolean {
    return /(?:^|_)MODEL(?:_|$)/u.test(name);
}

export function buildLegacyProfileMigrationDraft(input: Readonly<{
    profile: AIBackendProfile;
    secretBindings: Readonly<Record<string, string>>;
}>): LegacyProfileMigrationDraft {
    const endpoint = input.profile.environmentVariables.find((entry) =>
        isLegacyAiLaunchEndpointLikeEnvironmentNameV1(entry.name));
    const modelEntries = input.profile.environmentVariables.filter((entry) =>
        isModelRoutingName(entry.name) && entry.value.trim().length > 0 && !isLegacyAiLaunchReferencedModelV1(entry));
    const protocol = inferProtocol(input.profile);
    const primaryModel = modelEntries.find(entry => entry.name === (protocol === 'anthropic' ? 'ANTHROPIC_MODEL' : 'OPENAI_MODEL'));
    const secretNames = [
        ...input.profile.envVarRequirements
            .filter((entry) => entry.kind === 'secret')
            .map((entry) => entry.name),
        ...input.profile.environmentVariables
            .filter((entry) => entry.isSecret === true)
            .map((entry) => entry.name),
    ];
    const credentialCandidateEnvVarNames = [...new Set(secretNames
        .filter((name) => Boolean(input.secretBindings[name])))]
        .sort(compareProviderCanonicalStringsV1);
    const credentialEnvVarName = credentialCandidateEnvVarNames.length === 1
        ? credentialCandidateEnvVarNames[0]!
        : null;
    return {
        name: input.profile.name,
        protocol,
        baseUrl: endpoint?.value.trim() ?? '',
        credentialEnvVarName,
        credentialStyle: inferLegacyProfileCredentialStyle(credentialEnvVarName),
        credentialSelectionReviewed: credentialCandidateEnvVarNames.length <= 1,
        credentialCandidateEnvVarNames,
        manualModelsText: [...new Set(modelEntries.map((entry) => entry.value.trim()))].join('\n'),
        endpointEnvVarName: endpoint?.name ?? null,
        primaryModel: primaryModel ? { environmentVariableName: primaryModel.name, modelId: primaryModel.value.trim() } : null,
    };
}

export function readLegacyProfileReviewedRouting(draft: LegacyProfileMigrationDraft, manualModelIds: readonly string[]) {
    const isAnthropic = draft.protocol === 'anthropic';
    const model = draft.primaryModel;
    const selectedModel = model && model.environmentVariableName === (isAnthropic ? 'ANTHROPIC_MODEL' : 'OPENAI_MODEL')
        && manualModelIds.includes(model.modelId)
        ? { agentTargetKey: resolveBackendTargetKeyV2(isAnthropic ? 'agent:claude' : 'agent:codex'), modelId: model.modelId }
        : undefined;
    return {
        selectedModel,
        routingEnvironmentVariableNames: [
            ...(draft.endpointEnvVarName && draft.baseUrl.trim() ? [draft.endpointEnvVarName] : []),
            ...(model && selectedModel ? [model.environmentVariableName] : []),
        ],
    };
}

export function buildLegacyProfileReviewedMapping(input: Readonly<{
    draft: LegacyProfileMigrationDraft;
    connectionId: string;
    now: number;
}>): LegacyProfileReviewedMappingV1 {
    if (!input.draft.credentialSelectionReviewed) {
        throw new Error('Select the credential to move before previewing migration');
    }
    if (input.draft.credentialEnvVarName
        && !input.draft.credentialCandidateEnvVarNames.includes(input.draft.credentialEnvVarName)) {
        throw new Error('Selected migration credential is not bound to this profile');
    }
    if (input.draft.credentialEnvVarName && !input.draft.credentialStyle) {
        throw new Error('Select the credential format before previewing migration');
    }
    if (!input.draft.credentialEnvVarName && input.draft.credentialStyle) {
        throw new Error('A credential format requires a selected migration credential');
    }
    const manualModels = parseProviderManualModelInput(input.draft.manualModelsText);
    if (manualModels.rejected.length > 0) {
        throw new Error(`Review invalid manual model ids on lines: ${manualModels.rejected.map((entry) => entry.line).join(', ')}`);
    }
    const template = normalizeCustomProviderTemplateV1({
        name: input.draft.name,
        protocol: input.draft.protocol,
        baseUrl: input.draft.baseUrl,
        ...(input.draft.credentialStyle ? { credentialStyle: input.draft.credentialStyle } : {}),
        catalog: 'manual',
    });
    return LegacyProfileReviewedMappingV1Schema.parse({
        connection: {
            v: 1,
            id: input.connectionId,
            source: { kind: 'custom', template },
            role: 'named',
            displayName: input.draft.name,
            displayNameMode: 'custom',
            revision: 0,
            createdAt: input.now,
            updatedAt: input.now,
        },
        credentialMoves: input.draft.credentialEnvVarName
            ? [{
                legacyEnvVarName: input.draft.credentialEnvVarName,
                credentialSlotId: 'apiKey',
                credentialStyle: input.draft.credentialStyle!,
            }]
            : [],
        ...readLegacyProfileReviewedRouting(input.draft, manualModels.accepted),
        manualModelIds: [...manualModels.accepted],
    });
}
