import * as React from 'react';

import { readContributedActionCall } from '@happier-dev/protocol/actions/happierActionToolResult';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

import {
    readCurrentAppShellPluginUiProjection,
    readCurrentAppShellPluginUiTranslationRuntime,
    subscribeCommittedAppShellPluginUiProjection,
} from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginProjectedActionTitleResolver } from '@/sync/domains/plugins/ui/actionPresentation';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { getPreferredLanguage } from '@/text';

/** `shown`: a title the Action's computer already wrote ("Crawl a site: landing"); only the Action's own words in it change. */
function readTitle(identity: PluginContributionIdentityV1, shown?: string): string | null {
    const projection = readCurrentAppShellPluginUiProjection();
    const title = createPluginProjectedActionTitleResolver(projection)(identity);
    if (!title) return null;
    const localized = createPluginLocalizedTextResolver({ projection,
        runtime: readCurrentAppShellPluginUiTranslationRuntime(projection) })(identity.pluginId, title).trim() || null;
    return shown === undefined || localized === null ? localized
        : replaceActionTitle(shown, resolvePluginLocalizedStringV2Text(title), localized);
}

/** A title that names its Action, with an optional subject, reads by that Action's localized name; any other title stays. */
export function replaceActionTitle(shown: string, authored: string, localized: string): string {
    return shown === authored ? localized : shown.startsWith(`${authored}: `) ? localized + shown.slice(authored.length) : shown;
}

/** The title its plugin declared for the Action, or null when this call runs none the App knows. */
export function readContributedActionCallTitle(toolName: string, input: unknown): string | null {
    const identity = readContributedActionCall(toolName, input)?.action;
    return identity ? readTitle(identity) : null;
}

/** The title its plugin declared for an Action named by its id, or null when the App does not know it. */
export function readContributedActionTitle(actionId: string): string | null {
    const identity = parseQualifiedPluginActionId(actionId);
    return identity ? readTitle(identity) : null;
}

/** The same title for a mounted row: it changes when the plugin or its translated words arrive. */
export function useContributedActionCallTitle(toolName: string, input: unknown): string | null {
    const identity = React.useMemo(() => readContributedActionCall(toolName, input)?.action ?? null, [toolName, input]);
    return useContributedActionTitle(identity);
}

/** A plugin Action's title by its identity, or `shown` read by that title; null while the App does not know the Action. */
export function useContributedActionTitle(identity: PluginContributionIdentityV1 | null, shown?: string): string | null {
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
    const read = React.useCallback(() => (identity ? readTitle(identity, shown) : null), [identity, shown]);
    return React.useSyncExternalStore(subscribe, read, read);
}
