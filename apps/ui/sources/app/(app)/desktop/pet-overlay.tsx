import * as React from 'react';

import { DesktopPetOverlayRoute } from '@/components/pets/desktop/route/DesktopPetOverlayRoute';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function PetOverlayScreen(): React.ReactElement {
    return <DesktopPresenterRoute><DesktopPetOverlayRoute activitySource="native" /></DesktopPresenterRoute>;
}
