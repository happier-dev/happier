import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';

import axios from '@/api/client/credentialAxios';
import { readWithCommandHomeWait } from '@/api/client/silentHomeWait';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import {
    PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema,
    PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE, snapshotPluginReleaseFactsV1,
    type PluginAvailabilityIntentReadActionOutputV1,
} from '@happier-dev/protocol/plugins/availability';

export const accountPluginIntentReadAnswer = answerReader(PluginAvailabilityIntentReadActionOutputV1Schema);
export const accountPluginIntentsListAnswer = answerReader(PluginAvailabilityIntentsListActionOutputV1Schema);

export type AccountReadBinding = Readonly<{ credentials: StoredCredentials; serverUrl: string; signal?: AbortSignal }>;

/** Existing intent-list evidence for publishing this daemon's declaration set. */
export type AccountPluginDeclarationCensus = Readonly<{
    accountScopeKey: string;
    serverUrl: string;
    reads: ReadonlyMap<string, Pick<PluginAvailabilityIntentReadActionOutputV1,
        'intent' | 'machineDeclarations' | 'currentDeclaration'>>;
}>;

async function sendAvailability(input: AccountReadBinding, path: string, body: unknown, timeout: number): Promise<unknown> {
    input.signal?.throwIfAborted();
    // The Home answers a Restricted computer only with this installation's signature too.
    const installationProof = readRestrictedMachineCredentialScope(input.credentials.token)
        ? await (await import('@/plugins/installations/publisherProof'))
            .createDefaultPluginInstallationPublisherHeader({ method: 'POST', path, body })
        : null;
    const response = await axios.post(`${input.serverUrl.replace(/\/+$/, '')}${path}`, body, {
        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.credentials.token}`,
            ...(installationProof ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: installationProof } : {}) },
        timeout, ...(input.signal ? { signal: input.signal } : {}),
    });
    input.signal?.throwIfAborted();
    return response.data;
}

export async function postAvailability(input: AccountReadBinding, path: string, body: unknown): Promise<unknown> {
    return await sendAvailability(input, path, body, 0);
}

export async function readAvailability(input: AccountReadBinding, path: string, body: unknown): Promise<unknown> {
    return await readWithCommandHomeWait(input.serverUrl, input, timeout => sendAvailability(input, path, body, timeout ?? 0));
}

export function snapshotIntentRead(pluginId: string, response: PluginAvailabilityIntentReadActionOutputV1): PluginAvailabilityIntentReadActionOutputV1 {
    if ((response.intent && response.intent.pluginId !== pluginId)
        || (response.release && response.release.ref.pluginId !== pluginId)
        || response.uiArtifacts.some(link => link.release.pluginId !== pluginId)
        || response.packageAssets.some(link => link.release.pluginId !== pluginId)) {
        throw new Error('plugin_account_execution_identity_mismatch');
    }
    return Object.freeze({ ...response,
        release: response.release ? snapshotPluginReleaseFactsV1(response.release) : null,
    });
}

export async function readCurrentAccountPluginIntent(input: AccountReadBinding & Readonly<{ pluginId: string; omitDeclarations?: true }>) {
    const response = accountPluginIntentReadAnswer.parse(await readAvailability(input,
        PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], { pluginId: input.pluginId,
            ...(input.omitDeclarations ? { omitDeclarations: true } : {}) }));
    return snapshotIntentRead(input.pluginId, response);
}

/** Exact named intent reads: one request per Availability page of the named set, never the Account census. */
export async function readNamedAccountPluginIntentReads(input: AccountReadBinding & Readonly<{
    pluginIds: readonly string[];
    includeDeclarationIdentities?: boolean;
    omitUiArchivesWithoutOwnerSeal?: true;
    /** The same Account lifetime fence used by the availability census. */
    isCurrent?: () => boolean;
    /** Declaration admission can retain verified siblings of a failed read. */
    failedPluginIds?: Set<string>;
}>) {
    const pluginIds = [...new Set(input.pluginIds)].sort();
    const reads = new Map<string, PluginAvailabilityIntentReadActionOutputV1>();
    for (let start = 0; start < pluginIds.length; start += PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE) {
        const named = pluginIds.slice(start, start + PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE);
        const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
        const response = await readAvailability(input, path, {
            pluginIds: named,
            ...(input.includeDeclarationIdentities ? {} : { omitDeclarations: true }),
            ...(input.omitUiArchivesWithoutOwnerSeal ? { omitUiArchivesWithoutOwnerSeal: true } : {}),
        });
        const page = accountPluginIntentsListAnswer.parse(response);
        const pageIds = new Set(named);
        if (page.intentReads.some(({ pluginId }) => !pageIds.has(pluginId))
            || page.failedPluginIds.some(pluginId => !pageIds.has(pluginId))) {
            throw new Error('plugin_account_execution_identity_mismatch');
        }
        assertIntentPage(input, page, reads);
    }
    if (pluginIds.some(pluginId => !reads.has(pluginId) && !input.failedPluginIds?.has(pluginId))) {
        throw new Error('plugin_account_execution_unavailable');
    }
    return reads;
}

/** Exact admitted intent facts for Machine and Session contribution availability. */
export async function readCurrentAccountPluginEnablementIntents(input: AccountReadBinding & Readonly<{
    pluginIds: readonly string[];
    onDeclarationCensus?: (census: AccountPluginDeclarationCensus) => void;
    failedPluginIds?: Set<string>;
}>) {
    const reads = await readNamedAccountPluginIntentReads({ ...input,
        includeDeclarationIdentities: input.onDeclarationCensus !== undefined });
    input.onDeclarationCensus?.({
        accountScopeKey: resolveAccountSettingsScopeKey(input.credentials),
        serverUrl: input.serverUrl,
        reads,
    });
    return new Map([...reads].map(([pluginId, read]) => [pluginId, read.intent]));
}

/** Admits one validated page; callers that require a complete result refuse any failed read. */
export function assertIntentPage(input: Readonly<{ isCurrent?: () => boolean; failedPluginIds?: Set<string> }>,
    page: ReturnType<typeof PluginAvailabilityIntentsListActionOutputV1Schema.parse>,
    reads: Map<string, PluginAvailabilityIntentReadActionOutputV1>): void {
    if (input.isCurrent?.() === false) throw new Error('plugin_account_execution_retired');
    if (!input.failedPluginIds && page.failedPluginIds.length > 0) throw new Error('plugin_account_execution_unavailable');
    for (const pluginId of page.failedPluginIds) {
        if (reads.has(pluginId) || input.failedPluginIds?.has(pluginId)) throw new Error('plugin_account_execution_duplicate_read');
        input.failedPluginIds?.add(pluginId);
    }
    for (const entry of page.intentReads) {
        const response = snapshotIntentRead(entry.pluginId, entry.response);
        if (reads.has(entry.pluginId) || input.failedPluginIds?.has(entry.pluginId)) throw new Error('plugin_account_execution_duplicate_read');
        reads.set(entry.pluginId, response);
    }
}
