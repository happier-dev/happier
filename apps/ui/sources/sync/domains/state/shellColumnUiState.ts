import { z } from 'zod/mini';
import { createPersistentUiState, usePersistentUiStateValue } from './persistentUiState';

type ShellColumnKey = 'workflow-list:fits' | 'workflow-list:compact';

const visibility = createPersistentUiState('shell-column-visibility-v1', value => z.boolean().parse(value));

/** An absent choice leaves visibility to the shell's responsive placement. */
export function useShellColumnVisibility(key: ShellColumnKey): boolean | undefined {
    return usePersistentUiStateValue(visibility, key);
}

export function writeShellColumnVisibility(key: ShellColumnKey, shown: boolean): void {
    visibility.set(key, shown);
}
