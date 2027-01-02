import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PLUGIN_PROJECT_SCOPE_SET_ACTION_ID } from '@happier-dev/protocol/actions/pluginAccountAdministrationActionIds';
import { PluginAccountAdministrationActionInputSchemas as inputs } from '@happier-dev/protocol/actions/pluginAccountAdministrationActionFamily';
import { createActivePluginAccountAvailabilityIntentSetter } from '@/sync/api/plugins/availability/setActivePluginAccountAvailabilityIntent';
import { createPluginAccountReleaseAdministration } from '@/components/settings/plugins/pluginAccountReleaseSelectionController';
import { loadDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { ManagedResourceDispositionV1Schema, type ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { LazyActionAccountContext } from './actionAccountContext';

type AccountPluginEnable = Readonly<{ pluginId: string; managedResourceDispositions?: ManagedResourceDispositionV1[] }>;

/** The Account-wide enable among the plugin lifecycle Actions; null for every other one, which a computer carries out. */
export function readAccountPluginEnable({ actionId, input }: Readonly<{ actionId: string; input: unknown }>): AccountPluginEnable | null {
    if (actionId !== 'plugins.enable' || !input || typeof input !== 'object') return null;
    const { scope, pluginId, managedResourceDispositions: dispositions } = input as Readonly<Record<string, unknown>>;
    if (scope !== 'account' || typeof pluginId !== 'string') return null;
    return { pluginId, ...(Array.isArray(dispositions)
        ? { managedResourceDispositions: dispositions.map(value => ManagedResourceDispositionV1Schema.parse(value)) } : {}) };
}

/**
 * Turns a plugin on for the whole Account at its Home, keeping every other choice of the Account as it is. The answer is
 * the one a computer gives for the same Action, so each surface reads it alike.
 */
export async function enablePluginForAccount(
    account: Pick<LazyActionAccountContext, 'serverId' | 'accountId' | 'accountLifetime' | 'assertCurrent'>,
    { pluginId, managedResourceDispositions }: AccountPluginEnable,
    signal?: AbortSignal,
): Promise<unknown> {
    account.assertCurrent();
    signal?.throwIfAborted();
    const active = getActiveServerAccountScope();
    const isActive = active !== null && active.accountId === account.accountId
        && areServerProfileIdentifiersEquivalent(active.serverId, account.serverId);
    const scope = isActive ? active : account.accountLifetime.scope;
    const lifetime = { ...account.accountLifetime, scope,
        isCurrent: () => account.accountLifetime.isCurrent() && !signal?.aborted
            && (!isActive || areServerAccountScopesEqual(scope, getActiveServerAccountScope())) };
    const refused = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
    const readIntent = () => readPluginAccountAvailability(scope).readCurrentAccountIntent(pluginId);
    // The choice already held is enough: the write names its revision, and the Home refuses an older one. Reading it again
    // would also need every computer's plugin list, which this change doesn't depend on.
    let intent = readIntent();
    if (intent === undefined) {
        try {
            await ensureAddressedPluginAccountAvailability(lifetime, pluginId, { refresh: true, ...(signal ? { signal } : {}) });
        } catch {
            signal?.throwIfAborted();
            return refused('transport_unavailable');
        }
        intent = readIntent();
    }
    if (intent === undefined) return refused('transport_unavailable');
    const result = await createActivePluginAccountAvailabilityIntentSetter({
        captureLifetime: () => lifetime,
        // Another Home than the one on screen has its own availability read, and no active projection to retire.
        ...(isActive ? {} : {
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 0 }),
            retirePluginAuthority: () => {},
            refreshAvailability: id => ensureAddressedPluginAccountAvailability(lifetime, id, { refresh: true }),
        }),
    }).set({
        pluginId, enabled: true,
        desiredVersion: intent?.desiredVersion ?? null,
        offlineUiHosting: intent?.offlineUiHosting ?? 'disabled',
        writableCollections: intent?.writableCollections ?? [],
        expectedRevision: intent?.revision ?? null,
        ...(managedResourceDispositions ? { managedResourceDispositions } : {}),
    });
    if (result.kind === 'updated') return { ok: true, kind: 'plugins_enable', pluginId, scope: 'account',
        enabled: result.intent.enabled, intent: result.intent };
    return refused(result.kind === 'preparationRequired' ? 'plugin_intent_writable_collections_not_ready' : result.code);
}

/** Account lifetime and Availability remain authoritative. Action input never
 * supplies a reader, release facts, preparation callbacks or artifact bytes. */
export function createPluginAccountAdministrationActionDeps(account: Pick<LazyActionAccountContext,
    'serverId' | 'accountId' | 'accountLifetime' | 'assertCurrent'>,
    intentIsCurrent: () => boolean = () => true,
    readProjection?: () => PluginProjectionV2 | null,
): Pick<ActionExecutorDeps, 'pluginAccountAdministrationAction'> {
    return { pluginAccountAdministrationAction: async ({ actionId, input, context }) => {
        account.assertCurrent();
        context.signal?.throwIfAborted();
        const scope = getActiveServerAccountScope();
        const current = () => scope !== null && account.accountLifetime.isCurrent() && !context.signal?.aborted
            && intentIsCurrent() && scope.accountId === account.accountId
            && areServerProfileIdentifiersEquivalent(scope.serverId, account.serverId)
            && areServerAccountScopesEqual(scope, getActiveServerAccountScope());
        const unavailable = () => actionId === 'plugins.account.release.select'
            ? { kind: 'unavailable' as const, code: 'target_release_unavailable' as const }
            : { kind: 'unavailable' as const };
        if (!scope || !current()) return unavailable();
        const lifetime = { ...account.accountLifetime, isCurrent: current };
        const reader = readPluginAccountAvailability(scope);
        if (actionId === PLUGIN_PROJECT_SCOPE_SET_ACTION_ID) {
            const edit = inputs[actionId].parse(input);
            const intent = reader.readCurrentAccountIntent(edit.pluginId);
            if (intent === undefined) return { kind: 'unavailable' as const };
            // The unedited fields must come from the same revision as the submitted edit.
            if ((intent?.revision ?? null) !== edit.expectedRevision) {
                return { kind: 'conflict' as const };
            }
            const setter = createActivePluginAccountAvailabilityIntentSetter({ captureLifetime: () => lifetime });
            // Preserve the unedited fields and forward the revision of the editor's original selection to the CAS.
            const result = await setter.set({
                ...edit,
                enabled: intent?.enabled ?? true,
                desiredVersion: intent?.desiredVersion ?? null,
                offlineUiHosting: intent?.offlineUiHosting ?? 'disabled',
                writableCollections: intent?.writableCollections ?? [],
            });
            return { kind: result.kind === 'preparationRequired' ? 'rejected' as const : result.kind };
        }
        const controller = createPluginAccountReleaseAdministration({ captureLifetime: () => lifetime });
        const retire = () => controller.retire();
        context.signal?.addEventListener('abort', retire, { once: true });
        try {
            if (!current()) return unavailable();
            switch (actionId) {
                case 'plugins.account.release.select': {
                    const parsed = inputs[actionId].parse(input);
                    const daemon = parsed.daemon;
                    const loaded = !readProjection && daemon?.machineId && daemon.serverId
                        && areServerProfileIdentifiersEquivalent(daemon.serverId, account.serverId)
                        ? await loadDaemonMergedProjectionCacheEntry({ machineId: daemon.machineId,
                            serverId: account.serverId, accountLifetime: lifetime, reuseFreshReady: true, signal: context.signal,
                            // Release execution matches the plugin UI bundle entries only.
                            sections: ['familiesById.pluginUi'] }) : null;
                    if (!current()) return unavailable();
                    return await controller.select({ ...parsed, reader,
                        projection: readProjection ? readProjection() : loaded?.kind === 'ready' ? loaded.inputs.pluginProjectionV2 : null,
                        daemon: parsed.daemon ?? { serverId: null, serverIdentityId: null, machineId: null }, isCurrent: current });
                }
                case 'plugins.account.hosting.set':
                    return await controller.setHostedArtifactsEnabled({ ...inputs[actionId].parse(input), reader });
                case 'plugins.account.hosting.remove':
                    return await controller.disableAndRemoveHostedArtifacts({ ...inputs[actionId].parse(input), reader });
                case 'plugins.account.cache.clear':
                    return await controller.clearHostedArtifactCache({ ...inputs[actionId].parse(input), reader });
            }
        } finally {
            context.signal?.removeEventListener('abort', retire);
            controller.retire();
        }
    } };
}
