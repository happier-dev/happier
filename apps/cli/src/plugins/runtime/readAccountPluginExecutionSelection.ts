import {
    createPluginAccountBundledSelectionV1,
    resolvePluginAccountExecutionSelectionV1,
    type PluginAvailabilityIntentReadActionOutputV1,
    type PluginAccountExecutionSelectionV1,
} from '@happier-dev/protocol/plugins/availability';

import type { StoredCredentials } from '@/persistence';
import { readCurrentAccountPluginIntent, type AccountReadBinding } from '@/plugins/availability/accountReads';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';

export type AccountBundledSelection = Parameters<typeof resolvePluginAccountExecutionSelectionV1>[0]['bundled'];

async function readCurrentAccountPluginExecutionSelectionWithIntent(input: AccountReadBinding & Readonly<{
    pluginId: string; bundled?: AccountBundledSelection;
}>): Promise<Readonly<{ selection: PluginAccountExecutionSelectionV1; intent: PluginAvailabilityIntentReadActionOutputV1['intent'] }>> {
    const intentRead = await readCurrentAccountPluginIntent({ ...input, omitDeclarations: true });
    const selection = resolvePluginAccountExecutionSelectionV1({ pluginId: input.pluginId, intentRead,
        ...(input.bundled ? { bundled: input.bundled } : {}) });
    // Only the policy owner's no-selection result needs host bundled facts.
    if (input.bundled || selection.kind === 'available' || selection.code !== 'plugin_account_execution_unavailable') {
        return { selection, intent: intentRead.intent };
    }
    const declaration = loadCurrentBundledPluginLocatorResult({ pluginIds: [input.pluginId] }).loadedPlugins
        .find(plugin => plugin.pluginId === input.pluginId);
    if (!declaration) return { selection, intent: intentRead.intent };
    return {
        selection: resolvePluginAccountExecutionSelectionV1({ pluginId: input.pluginId, intentRead,
            bundled: createPluginAccountBundledSelectionV1({
                packageName: declaration.sourceSpec.locator, manifest: declaration.manifest,
            }) }),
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
}>): Promise<Readonly<{ selection: PluginAccountExecutionSelectionV1; intent: PluginAvailabilityIntentReadActionOutputV1['intent'] }>> {
    const unavailable = { kind: 'unavailable' as const, code: 'plugin_account_execution_unavailable' as const };
    if (!await input.runtime.isCurrent()) return { selection: unavailable, intent: null };
    const read = await readCurrentAccountPluginExecutionSelectionWithIntent({ pluginId: input.pluginId, credentials: input.runtime.credentials,
        serverUrl: input.runtime.serverHttpBaseUrl, ...(input.signal ? { signal: input.signal } : {}) });
    return await input.runtime.isCurrent() ? read : { selection: unavailable, intent: null };
}

export async function readCurrentMountedAccountPluginExecutionSelection(input: Parameters<typeof readCurrentMountedAccountPluginExecutionSelectionWithIntent>[0]): Promise<PluginAccountExecutionSelectionV1> {
    return (await readCurrentMountedAccountPluginExecutionSelectionWithIntent(input)).selection;
}
