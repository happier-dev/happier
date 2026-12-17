import React from 'react';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { UsageWidgetPage } from '@/components/settings/usage/UsageWidgetPage';
import { buildUsageRouteParams, resolveUsagePageInitialFilters } from '@/components/settings/usage/usageRouteParams';
import { useSessionCockpitPageBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

export function UsageSettingsScreen() {
    const params = useLocalSearchParams() as Record<string, string | string[] | undefined>;
    const router = useRouter();
    const contentBottomInset = useSessionCockpitPageBottomClearance();
    const initialFilters = React.useMemo(() => resolveUsagePageInitialFilters(params), [
        params.period,
        params.metric,
        params.costMode,
        params.focusDimension,
        params.focusKey,
        params.focusLabel,
        params.scope,
        params.layoutId,
        params.queryOverrides,
        params.allowance,
    ]);
    // Each writer sets only the params it owns: filters never clear the selected view or its allowance, and back.
    const handleFiltersChange = React.useCallback((filters: Parameters<typeof buildUsageRouteParams>[0]) => {
        const { layoutId: _layoutId, allowance: _allowance, ...owned } = buildUsageRouteParams(filters);
        router.setParams(owned);
    }, [router]);
    const handleLayoutChange = React.useCallback((layoutId: string) => {
        // Choosing a view ends the notice's visit, so coming back to Plans opens it plain.
        router.setParams({ layoutId, allowance: undefined });
    }, [router]);

    return (
        <UsageWidgetPage
            initialFilters={initialFilters}
            onFiltersChange={handleFiltersChange}
            onLayoutChange={handleLayoutChange}
            contentBottomInset={contentBottomInset}
        />
    );
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { UsageSettingsScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={UsageSettingsScreen} />; }
