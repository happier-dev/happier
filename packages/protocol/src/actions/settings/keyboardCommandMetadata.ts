import { findActionSpec, listUiActionSpecsForPlacement } from '../actionSpecs.js';
import type { ActionId } from '../actionIds.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { SESSION_ACTION_METADATA, type SessionActionMetadataId } from '../../sessions/actions/sessionActionMetadata.js';
import type { QualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';

export type DerivedKeyboardCommandId = `action:${ActionId | QualifiedPluginActionId}` | `session.action:${SessionActionMetadataId}` | `workflow:${string}`;

/** Resolve configured host shortcuts without materializing the full Action catalog at startup. */
export function readCatalogActionKeyboardCommandMetadata(commandId: string): Readonly<{
    id: `action:${ActionId}`;
    actionId: ActionId;
    titleKey: 'settingsKeyboard.groupApp';
    title: string;
    group: 'general';
}> | null {
    if (!commandId.startsWith('action:')) return null;
    const spec = findActionSpec(commandId.slice('action:'.length));
    return spec?.surfaces.ui ? { id: `action:${spec.id}`, actionId: spec.id,
        titleKey: 'settingsKeyboard.groupApp', title: spec.title, group: 'general' } : null;
}

/** Shortcut preferences retain only an exact saved definition identity, never recipe inputs or consent. */
export function readSavedWorkflowKeyboardCommandId(commandId: string): string | null {
    return readEncodedKeyboardCommandIdentity(commandId, 'workflow:');
}

export function readAppDestinationKeyboardCommandId(commandId: string): string | null {
    return readEncodedKeyboardCommandIdentity(commandId, 'app.destination:');
}

function readEncodedKeyboardCommandIdentity(commandId: string, prefix: string): string | null {
    if (!commandId.startsWith(prefix)) return null;
    const encoded = commandId.slice(prefix.length);
    try {
        const id = decodeURIComponent(encoded);
        return id.length > 0 && id.trim() === id && encodeURIComponent(id) === encoded ? id : null;
    } catch { return null; }
}

/** Bindable palette commands share their identity and presentation with their catalog owner. */
export const DERIVED_KEYBOARD_COMMAND_METADATA = lazyActionSpecArray(() => [
    ...listUiActionSpecsForPlacement('command_palette').map(spec => ({
        id: `action:${spec.id}` as const,
        titleKey: 'settingsKeyboard.groupApp' as const,
        title: spec.title,
        group: 'general' as const,
    })),
    ...Object.entries(SESSION_ACTION_METADATA).flatMap(([id, metadata]) => 'menuOnly' in metadata ? [] : [{
        id: `session.action:${id}` as `session.action:${SessionActionMetadataId}`,
        titleKey: metadata.titleKey === 'bots.talk' ? 'settingsKeyboard.commands.voiceToggle' as const : metadata.titleKey,
        group: 'sessions' as const,
    }]),
]);
