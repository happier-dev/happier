import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { createAppShellClientActionAdmissionSource, type useAppShellPluginUiProjectionSubscription } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readCurrentAppShellDeclarationsPending, readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { isPluginUiClientExecutableAccountCurrent, waitForPluginUiClientActivation } from '@/components/plugins/reactNative/clientActionAdmission';
import { acquirePluginUiExecutableConsumerDemand } from '@/components/plugins/reactNative/clientExecutableConsumerDemand';
import { resolvePluginUiClientWorkItemsRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { sync } from '@/sync/sync';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readBoardTaskItems, type BoardTaskItems } from './boardTaskItems';

/** A one-shot read through the Board's native Task owner for an explicit list of Sessions. */
export async function readNativeTaskItemsForSessions(input: Readonly<{
    appShell: ReturnType<typeof useAppShellPluginUiProjectionSubscription>;
    lifetime: ServerAccountScopeLifetime;
    sessionIds: readonly string[];
    signal: AbortSignal;
}>): Promise<BoardTaskItems | null> {
    const { appShell, lifetime, sessionIds, signal } = input;
    const source = createAppShellClientActionAdmissionSource(appShell);
    const isCurrent = () => isPluginUiClientExecutableAccountCurrent(source.read()?.accountLifetime, lifetime);
    const wait = (isPending: () => boolean) => waitForPluginUiClientActivation({
        source, lifetimes: [lifetime], isCurrent, isPending, signal,
    });
    if (!isCurrent() || signal.aborted) return null;
    const admission = source.read();
    if (!admission?.accountLifetime) return null;
    const { accountLifetime, platform } = admission;
    const selectNative = (projection: PluginUiProjectionModel | null | undefined) =>
        Object.values(projection?.workItemsById ?? {}).find(item => item.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
            && item.definition.platforms.includes(platform));
    let native = selectNative(admission.projection);
    if (!native) {
        try {
            await sync?.ensureNamedPluginAccountAvailability(lifetime, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, { signal });
        } catch {
            return null;
        }
        if (!isCurrent() || signal.aborted) return null;
        const availability = readPluginAccountAvailability(lifetime.scope);
        const scope = { scope: lifetime.scope, declarationsOnly: true } as const;
        await wait(() => {
            if (selectNative(source.read()?.projection)) return false;
            const accountProjection = availability.readAccountUiProjection();
            if (!accountProjection || !selectNative(accountProjection)) return false;
            // Availability publishes before AppShell commits the declaration to the mounted consumer.
            return readCurrentAppShellDeclarationsPending(scope, accountProjection)
                || selectNative(readCurrentAppShellPluginUiProjection(scope)) !== undefined;
        });
        if (!isCurrent() || signal.aborted) return null;
        native = selectNative(source.read()?.projection);
    }
    if (!native) return null;
    const taskSource = native;
    const { serverId } = lifetime.scope;
    const release = acquirePluginUiExecutableConsumerDemand(lifetime.scope, 'workItems', taskSource.id);
    try {
        await wait(() => {
            if (resolvePluginUiClientWorkItemsRegistration({ source: taskSource, platform })) return false;
            const view = appShell.getSnapshot();
            if (view.pluginUiProjection?.workItemsById[taskSource.id] !== taskSource) return false;
            return view.isClientExecutableDemandPending?.(`workItems/${taskSource.id}`) === true;
        });
        if (!isCurrent() || signal.aborted || appShell.getSnapshot().pluginUiProjection?.workItemsById[taskSource.id] !== taskSource) return null;
        const items = await readBoardTaskItems({ serverId, refs: [], sources: [taskSource],
            sessions: sessionIds.map(sessionId => ({ serverId, sessionId })), accountLifetime,
            platform, signal, includeNativeTaskFacts: true });
        return items.complete ? items : null;
    } finally {
        release();
    }
}
