import {
    createPluginAccountBundledSelectionV1,
    resolvePluginAccountExecutionSelectionV1,
    type PluginAccountExecutionSelectionV1,
} from '@happier-dev/protocol/plugins/availability';

import type { StoredCredentials } from '@/persistence';
import { readCurrentAccountPluginIntent, type AccountReadBinding } from '@/plugins/availability/accountReads';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';

export type AccountBundledSelection = Parameters<typeof resolvePluginAccountExecutionSelectionV1>[0]['bundled'];

/** One strict Account read for provenance consumers; it owns no cache or occurrence. */
export async function readCurrentAccountPluginExecutionSelection(input: AccountReadBinding & Readonly<{
    pluginId: string; bundled?: AccountBundledSelection;
}>): Promise<PluginAccountExecutionSelectionV1> {
    const intentRead = await readCurrentAccountPluginIntent({ ...input, omitDeclarations: true });
    const selection = resolvePluginAccountExecutionSelectionV1({ pluginId: input.pluginId, intentRead,
        ...(input.bundled ? { bundled: input.bundled } : {}) });
    // Only the policy owner's no-selection result needs host bundled facts.
    if (input.bundled || selection.kind === 'available' || selection.code !== 'plugin_account_execution_unavailable') return selection;
    const declaration = loadCurrentBundledPluginLocatorResult({ pluginIds: [input.pluginId] }).loadedPlugins
        .find(plugin => plugin.pluginId === input.pluginId);
    if (!declaration) return selection;
    return resolvePluginAccountExecutionSelectionV1({ pluginId: input.pluginId, intentRead,
        bundled: createPluginAccountBundledSelectionV1({
            packageName: declaration.sourceSpec.locator, manifest: declaration.manifest,
        }) });
}

/** Mounted callers use the authenticated runtime's Account, independently of the Machine plugin source. */
export async function readCurrentMountedAccountPluginExecutionSelection(input: Readonly<{
    pluginId: string;
    runtime: Readonly<{ credentials: StoredCredentials; serverHttpBaseUrl: string; isCurrent(): Promise<boolean> }>;
    signal?: AbortSignal;
}>): Promise<PluginAccountExecutionSelectionV1> {
    const unavailable = { kind: 'unavailable' as const, code: 'plugin_account_execution_unavailable' as const };
    if (!await input.runtime.isCurrent()) return unavailable;
    const selection = await readCurrentAccountPluginExecutionSelection({ pluginId: input.pluginId, credentials: input.runtime.credentials,
        serverUrl: input.runtime.serverHttpBaseUrl, ...(input.signal ? { signal: input.signal } : {}) });
    return await input.runtime.isCurrent() ? selection : unavailable;
}
