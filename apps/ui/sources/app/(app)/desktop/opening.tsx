import * as React from 'react';
import { FirstOpenOverlayRoute } from '@/components/onboarding/firstOpen/FirstOpenOverlayRoute';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function DesktopOpeningRoute() {
    return <DesktopPresenterRoute><FirstOpenOverlayRoute /></DesktopPresenterRoute>;
}
