import * as React from 'react';

import { readHappierActionExecuteActionId } from '@happier-dev/protocol/actions/happierActionToolResult';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

import {
    readCurrentAppShellPluginUiProjection,
    readCurrentAppShellPluginUiTranslationRuntime,
    subscribeCommittedAppShellPluginUiProjection,
} from '@/components/appShell/plugins/committedPluginUiProjection';
import { readHappierActionCallId, readHappierActionCallInput } from '@/components/sessions/transcript/references/happierActionToolResult';
import { createPluginProjectedActionTitleResolver } from '@/sync/domains/plugins/ui/actionPresentation';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { getPreferredLanguage } from '@/text';

/** The plugin Action a call runs: named to `action_execute` directly, or inside `action.invoke`. */
function readContributedActionCall(toolName: string, input: unknown): PluginContributionIdentityV1 | null {
    let actionId: unknown = readHappierActionExecuteActionId(toolName, input, (id): id is string => parseQualifiedPluginActionId(id) !== null);
    if (!actionId && readHappierActionCallId(toolName, input) === 'action.invoke') {
        const invoked = readHappierActionCallInput(toolName, input);
        actionId = invoked && typeof invoked === 'object' && 'actionId' in invoked ? invoked.actionId : null;
    }
    return parseQualifiedPluginActionId(actionId);
}

function readTitle(identity: PluginContributionIdentityV1): string | null {
    const projection = readCurrentAppShellPluginUiProjection();
    const title = createPluginProjectedActionTitleResolver(projection)(identity);
    if (!title) return null;
    return createPluginLocalizedTextResolver({ projection,
        runtime: readCurrentAppShellPluginUiTranslationRuntime(projection) })(identity.pluginId, title).trim() || null;
}

/** The title its plugin declared for the Action, or null when this call runs none the App knows. */
export function readContributedActionCallTitle(toolName: string, input: unknown): string | null {
    const identity = readContributedActionCall(toolName, input);
    return identity ? readTitle(identity) : null;
}

/** The same title for a mounted row: it changes when the plugin or its translated words arrive. */
export function useContributedActionCallTitle(toolName: string, input: unknown): string | null {
    const identity = React.useMemo(() => readContributedActionCall(toolName, input), [toolName, input]);
    const subscribe = React.useCallback((notify: () => void) => {
        if (!identity) return () => {};
        let stopWords: (() => void) | undefined;
        const follow = () => {
            stopWords?.();
            const words = readCurrentAppShellPluginUiTranslationRuntime(readCurrentAppShellPluginUiProjection());
            stopWords = words?.subscribe(pluginId => { if (pluginId === identity.pluginId) notify(); });
            void words?.demand(identity.pluginId, getPreferredLanguage(), { retryUnavailable: false });
        };
        const stop = subscribeCommittedAppShellPluginUiProjection(() => { follow(); notify(); });
        follow();
        return () => { stop(); stopWords?.(); };
    }, [identity]);
    const read = React.useCallback(() => (identity ? readTitle(identity) : null), [identity]);
    return React.useSyncExternalStore(subscribe, read, read);
}
