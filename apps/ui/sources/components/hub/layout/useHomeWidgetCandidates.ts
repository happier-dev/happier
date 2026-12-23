import * as React from 'react';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { selectWidgetCandidates, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useAtmosphereMoments } from '@/components/atmosphere/atmosphereMoments';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { usePluginAccountAvailabilityDemand } from '@/sync/domains/plugins/availability/projection';
import type { PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { PluginUiPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy';

const NO_CANDIDATES: readonly WidgetCandidate[] = Object.freeze([]);

/**
 * The installed App-target widgets Home may show. The inventory is recomputed only when the app
 * shell's plugin projection changes, and keeps its previous identity when that change leaves the
 * widgets as they were — so an unrelated plugin update re-renders no hub section. Built-ins follow
 * the atmosphere's moment switches (Your Home), so turning one off withdraws it here at once. A widget's own
 * data never passes through here: each mounted widget subscribes to its placement, so a data change
 * stays inside that widget.
 */
export function useHomeWidgetCandidates(localize?: PluginLocalizedTextResolver, policyContext?: PluginUiPolicyEvaluationContext, enabled = true): readonly WidgetCandidate[] {
    const { projection, scope } = useAppShellPluginUiProjection(value => ({
        projection: value.pluginUiProjection,
        scope: value.accountLifetime?.scope ?? null,
    }), enabled);
    const presented = useLayoutPresentationActive();
    usePluginAccountAvailabilityDemand(scope, enabled && presented);
    const moments = useAtmosphereMoments();
    const previous = React.useRef<readonly WidgetCandidate[] | null>(null);
    return React.useMemo(() => {
        if (!enabled) return NO_CANDIDATES;
        previous.current = selectWidgetCandidates(projection, policyContext, moments, localize, previous.current);
        return previous.current;
    }, [projection, moments, localize, policyContext, enabled]);
}
