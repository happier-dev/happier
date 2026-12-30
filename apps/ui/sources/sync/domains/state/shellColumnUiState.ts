import { z } from 'zod/mini';
import { createPersistentUiState, usePersistentUiStateValue } from './persistentUiState';

type ShellColumnKey = 'navigation' | 'workflow-list:fits' | 'workflow-list:compact';

const VisibilitySchema = z.boolean();
const visibility = createPersistentUiState('shell-column-visibility-v1', value => VisibilitySchema.parse(value));

/** An absent choice leaves visibility to the shell's responsive placement. */
export function useShellColumnVisibility(key: ShellColumnKey): boolean | undefined {
    return usePersistentUiStateValue(visibility, key);
}

export function writeShellColumnVisibility(key: ShellColumnKey, shown: boolean): void {
    visibility.set(key, shown);
}

export function readShellColumnVisibility(key: ShellColumnKey): boolean | undefined {
    return visibility.read(key);
}

/** Import the released 0.2 choice before the LocalSettings owner retires its source. */
export function migrateShellColumnUiStateFromSettings(settings: unknown): unknown {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
    const record = settings as Record<string, unknown>;
    if (!Object.hasOwn(record, 'sidebarCollapsed')) return settings;
    const collapsed = record.sidebarCollapsed;
    if (typeof collapsed !== 'boolean' && collapsed !== null) return settings;
    if (typeof collapsed === 'boolean' && visibility.readStrict('navigation', value => VisibilitySchema.parse(value)) === undefined) {
        visibility.setStrict('navigation', !collapsed);
    }
    const { sidebarCollapsed: _legacy, ...retained } = record;
    return retained;
}
