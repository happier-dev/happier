import {
    createPluginAccountBundledSelectionV1,
    resolvePluginAccountExecutionSelectionV1,
    type PluginAvailabilityIntentReadActionOutputV1,
    type PluginAccountExecutionSelectionV1,
} from '@happier-dev/protocol/plugins/availability';

import type { StoredCredentials } from '@/persistence';
import { readCurrentAccountPluginIntent, type AccountReadBinding } from '@/plugins/availability/accountReads';
import { resolveBundledPluginEnablement } from '@/plugins/projection/registry/builtIn/enablement';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';

export type AccountBundledSelection = Parameters<typeof resolvePluginAccountExecutionSelectionV1>[0]['bundled'];

export function resolveLocalAccountPluginExecutionSelection(
    input: Parameters<typeof resolvePluginAccountExecutionSelectionV1>[0],
    enabled: boolean,
): PluginAccountExecutionSelectionV1 {
    if (!enabled) return { kind: 'unavailable', code: 'plugin_disabled' };
    const read = input.intentRead;
    // Apply host enablement to release selection while preserving the saved Account intent.
    return resolvePluginAccountExecutionSelectionV1(read?.intent?.enabled === false
        ? { ...input, intentRead: { ...read, intent: { ...read.intent, enabled: true } } }
        : input);
}

async function readCurrentAccountPluginExecutionSelectionWithIntent(input: AccountReadBinding & Readonly<{
    pluginId: string; bundled?: AccountBundledSelection;
}>, mode?: 'local-action-placement'): Promise<Readonly<{ selection: PluginAccountExecutionSelectionV1; intent: PluginAvailabilityIntentReadActionOutputV1['intent'] }>> {
    const intentRead = await readCurrentAccountPluginIntent({ ...input, omitDeclarations: true });
    const { pluginId } = input;
    // Placement must be able to inspect a required release with its Account switch off.
    // The destination runtime owns admission for the selected Action.
    const enabled = mode === 'local-action-placement' && intentRead.intent?.enabled === false
        ? resolveBundledPluginEnablement({ pluginIds: [pluginId], accountEnabledById: new Map([[pluginId, false]]) })[pluginId].enabled
        : undefined;
    const select = (bundled?: AccountBundledSelection) => {
        const facts = { pluginId, intentRead, ...(bundled ? { bundled } : {}) };
        return enabled === undefined ? resolvePluginAccountExecutionSelectionV1(facts)
            : resolveLocalAccountPluginExecutionSelection(facts, enabled);
    };
    const selection = select(input.bundled);
    // Only the policy owner's no-selection result needs host bundled facts.
    if (input.bundled || selection.kind === 'available' || selection.code !== 'plugin_account_execution_unavailable') {
        return { selection, intent: intentRead.intent };
    }
    const declaration = loadCurrentBundledPluginLocatorResult({ pluginIds: [input.pluginId] }).loadedPlugins
        .find(plugin => plugin.pluginId === input.pluginId);
    if (!declaration) return { selection, intent: intentRead.intent };
    return {
        selection: select(createPluginAccountBundledSelectionV1({
            packageName: declaration.sourceSpec.locator, manifest: declaration.manifest,
        })),
        intent: intentRead.intent,
    };
}

/** One strict Account read for provenance consumers; it owns no cache or occurrence. */
export async function readCurrentAccountPluginExecutionSelection(input: AccountReadBinding & Readonly<{
    pluginId: string; bundled?: AccountBundledSelection;
}>): Promise<PluginAccountExecutionSelectionV1> {
    return (await readCurrentAccountPluginExecutionSelectionWithIntent(input)).selection;
}

/** Mounted callers use the authenticated runtime's Account, independently of the Machine plugin source. */
export async function readCurrentMountedAccountPluginExecutionSelectionWithIntent(input: Readonly<{
    pluginId: string;
    runtime: Readonly<{ credentials: StoredCredentials; serverHttpBaseUrl: string; isCurrent(): Promise<boolean> }>;
    signal?: AbortSignal;
}>, mode?: 'local-action-placement'): Promise<Readonly<{ selection: PluginAccountExecutionSelectionV1; intent: PluginAvailabilityIntentReadActionOutputV1['intent'] }>> {
    const unavailable = { kind: 'unavailable' as const, code: 'plugin_account_execution_unavailable' as const };
    if (!await input.runtime.isCurrent()) return { selection: unavailable, intent: null };
    const read = await readCurrentAccountPluginExecutionSelectionWithIntent({ pluginId: input.pluginId, credentials: input.runtime.credentials,
        serverUrl: input.runtime.serverHttpBaseUrl, ...(input.signal ? { signal: input.signal } : {}) }, mode);
    return await input.runtime.isCurrent() ? read : { selection: unavailable, intent: null };
}

export async function readCurrentMountedAccountPluginExecutionSelection(input: Parameters<typeof readCurrentMountedAccountPluginExecutionSelectionWithIntent>[0]): Promise<PluginAccountExecutionSelectionV1> {
    return (await readCurrentMountedAccountPluginExecutionSelectionWithIntent(input)).selection;
}
