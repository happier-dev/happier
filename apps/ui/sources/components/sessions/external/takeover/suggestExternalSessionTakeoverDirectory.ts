import { resolveMachineHomeDirectory } from '@/utils/sessions/machineDefaultDirectory';
import type { Machine } from '@/sync/domains/state/storageTypes';

export type ExternalSessionTakeoverDirectorySuggestion = Readonly<{
    directory: string;
    machineHomeDir: string;
    /** The suggestion is the folder the conversation itself ran in, not the computer's home folder. */
    isConversationDirectory: boolean;
}>;

/**
 * The folder a takeover starts with, still changeable: the conversation's own on the computer that takes it over.
 * A folder recorded on another computer, or on one nobody can name, says nothing here, so the home folder stands in.
 */
export function suggestExternalSessionTakeoverDirectory(input: Readonly<{
    metadata: Readonly<{ machineId?: string | null; path?: string | null; homeDir?: string | null }> | null | undefined;
    targetMachineId: string;
    targetMachine: Machine | null;
}>): ExternalSessionTakeoverDirectorySuggestion {
    const own = input.metadata?.machineId === input.targetMachineId ? input.metadata : null;
    const machineHomeDir = own?.homeDir?.trim()
        ? own.homeDir : resolveMachineHomeDirectory({ machine: input.targetMachine });
    return own?.path?.trim()
        ? { directory: own.path, machineHomeDir, isConversationDirectory: true }
        : { directory: machineHomeDir, machineHomeDir, isConversationDirectory: false };
}
