import { resolveProfileSecretRequirementSourceV1 } from '@happier-dev/protocol/profiles/profileRequirements';
import type {
    SecretSatisfactionItem,
    SecretSatisfactionParams,
    SecretSatisfactionResult,
} from '@happier-dev/protocol/profiles/secretSatisfaction';

function normalizeReference(value: string | null | undefined): string | undefined {
    return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function resolveStrictProfileSecretSource(input: Readonly<{
    selectedReference?: string | null;
    defaultReference?: string | null;
    machineEnvironmentReady: boolean;
    required: boolean;
}>) {
    const selectedRef = normalizeReference(input.selectedReference);
    const defaultRef = normalizeReference(input.defaultReference);
    const source = resolveProfileSecretRequirementSourceV1({
        savedReference: selectedRef ?? defaultRef,
        machineEnvironmentReady: input.machineEnvironmentReady,
        required: input.required,
    });
    return { selectedRef, defaultRef, source };
}

export function getStrictProfileSecretSatisfaction(params: Omit<SecretSatisfactionParams, 'rememberedSecretIds'>): SecretSatisfactionResult {
    const items: SecretSatisfactionItem[] = [];
    for (const requirement of params.profile?.envVarRequirements ?? []) {
        if ((requirement.kind ?? 'secret') !== 'secret') continue;
        const envVarName = requirement.name;
        const required = requirement.required === true;
        const { selectedRef, source } = resolveStrictProfileSecretSource({
            selectedReference: params.selectedSecretIds?.[envVarName],
            defaultReference: params.defaultBindings?.[envVarName],
            machineEnvironmentReady: params.machineEnvReadyByName?.[envVarName] === true,
            required,
        });
        const hasSessionOnly = (params.sessionOnlyValues?.[envVarName]?.length ?? 0) > 0;
        if (source.kind === 'saved_reference') {
            const isSatisfied = !hasSessionOnly && params.secrets.some(secret => secret.id === source.reference);
            items.push({
                envVarName, required, isSatisfied,
                satisfiedBy: isSatisfied ? selectedRef ? 'selectedSaved' : 'defaultSaved' : 'none',
                savedSecretId: source.reference,
            });
        } else {
            const usesMachine = !hasSessionOnly && source.kind === 'machine_environment';
            items.push({
                envVarName, required, isSatisfied: usesMachine || (!hasSessionOnly && source.kind === 'optional'),
                satisfiedBy: usesMachine ? 'machineEnv' : 'none',
                savedSecretId: null,
            });
        }
    }
    return {
        hasSecretRequirements: items.length > 0,
        isSatisfied: items.every(item => item.isSatisfied),
        items,
    };
}
