import * as React from 'react';

import { CaptureSelectionRoute } from '@/components/screenCapture/selection/CaptureSelectionRoute';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function CaptureSelectionScreen(): React.ReactElement {
    return <DesktopPresenterRoute><CaptureSelectionRoute /></DesktopPresenterRoute>;
}
