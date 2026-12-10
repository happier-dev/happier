import * as React from 'react';

import { CaptureWindowRoute } from '@/components/screenCapture/window/CaptureWindowRoute';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function CaptureWindowScreen(): React.ReactElement {
    return <DesktopPresenterRoute><CaptureWindowRoute /></DesktopPresenterRoute>;
}
