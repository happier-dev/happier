import { useProviderConnectionModels } from './useProviderConnectionModels';

/** The name a Provider connection gives one of its models; undefined until it answers, or without a connection. */
export function useProviderConnectionModelName(input: Readonly<{
    connectionId: string | null | undefined;
    modelId: string | null | undefined;
    machineId: string | null;
    serverId: string | null;
}>): string | undefined {
    const model = useProviderConnectionModels({ enabled: Boolean(input.connectionId && input.modelId), machineId: input.machineId,
        serverId: input.serverId, connectionId: input.connectionId ?? '' }).models.find(row => row.id === input.modelId);
    return model?.descriptor?.name ?? model?.name;
}
