import * as React from 'react';

import { Redirect, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { SETTING_ANCHOR_QUERY_PARAM } from '@/components/settings/catalog/settingDeclarations';
import { movedSettingsRouteHref } from '@/components/settings/navigation/movedSettingsRouteHref';
import { REVIEWS_SETTINGS } from '@/components/settings/reviews/reviewsSettings';
import { SourceControlSettingsView } from '@/components/settings/sourceControl/SourceControlSettingsView';

/**
 * `/settings/source-control`. The Review settings have a page of their own now (Reviews); a link saved
 * before that still names one of them here, and opens it there.
 */
export const WorkspaceRouteBody = React.memo(function SourceControlSettingsRoute() {
    const params = useLocalSearchParams();
    const setting = params[SETTING_ANCHOR_QUERY_PARAM];
    if (Object.values(REVIEWS_SETTINGS.settings).some(ref => ref.anchor === setting)) {
        return <Redirect href={movedSettingsRouteHref(SETTINGS_ROUTES.reviews, params, []) as never} />;
    }
    return <SourceControlSettingsView />;
});
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
