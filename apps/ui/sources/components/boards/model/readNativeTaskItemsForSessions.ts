import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { createAppShellClientActionAdmissionSource, type useAppShellPluginUiProjectionSubscription } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { isPluginUiClientExecutableAccountCurrent, waitForPluginUiClientActivation } from '@/components/plugins/reactNative/clientActionAdmission';
import { acquirePluginUiExecutableConsumerDemand } from '@/components/plugins/reactNative/clientExecutableConsumerDemand';
import { resolvePluginUiClientWorkItemsRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';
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
    if (!isCurrent()) return null;
    await wait(() => source.read()?.accountCensusPending === true);
    if (!isCurrent() || signal.aborted) return null;
    const admission = source.read();
    if (!admission?.accountLifetime) return null;
    const { accountLifetime, platform, projection } = admission;
    const native = Object.values(projection?.workItemsById ?? {}).find(item => item.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
        && item.definition.platforms.includes(platform));
    if (!native) return null;
    const { serverId } = lifetime.scope;
    const release = acquirePluginUiExecutableConsumerDemand(lifetime.scope, 'workItems', native.id);
    try {
        await wait(() => {
            if (resolvePluginUiClientWorkItemsRegistration({ source: native, platform })) return false;
            const view = appShell.getSnapshot();
            if (view.pluginUiProjection?.workItemsById[native.id] !== native) return false;
            return !view.clientExecutableActivationDemand?.has(`workItems/${native.id}`)
                || view.clientExecutableActivation.status === 'establishing';
        });
        if (!isCurrent() || signal.aborted || appShell.getSnapshot().pluginUiProjection?.workItemsById[native.id] !== native) return null;
        const items = await readBoardTaskItems({ serverId, refs: [], sources: [native],
            sessions: sessionIds.map(sessionId => ({ serverId, sessionId })), accountLifetime,
            platform, signal, includeNativeTaskFacts: true });
        return items.complete ? items : null;
    } finally {
        release();
    }
}
