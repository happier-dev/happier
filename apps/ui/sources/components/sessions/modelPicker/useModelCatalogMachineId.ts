import { usePresetMachine } from '@/components/settings/machines/managed/usePresetMachine';

/**
 * The computer an Agent's models are chosen from. With a saved cloud computer that is one of its own that is awake, or
 * null, which reads the Account's catalog; never the person's own computer, which won't run the work.
 */
export function useModelCatalogMachineId(serverId: string | null, machineId: string | null, presetId: string | null): string | null {
    const made = usePresetMachine(serverId, presetId);
    if (presetId === null) return machineId;
    return made?.kind === 'machine' && made.awake ? made.machineId : null;
}
