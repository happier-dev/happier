import * as React from 'react';

import { DesktopActivityOverlayRoute } from '@/activity/adapters/desktop/ui/DesktopActivityOverlayRoute';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function ActivityOverlayScreen(): React.ReactElement {
    return <DesktopPresenterRoute><DesktopActivityOverlayRoute /></DesktopPresenterRoute>;
}
