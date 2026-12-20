import * as React from 'react';

import { DesktopVoiceGuidanceOverlay } from '@/components/voice/guidance/DesktopVoiceGuidanceOverlay';
import { DesktopPresenterRoute } from '@/desktop/window/DesktopPresenterRoute';

export default function VoiceGuidanceScreen(): React.ReactElement {
    return <DesktopPresenterRoute><DesktopVoiceGuidanceOverlay /></DesktopPresenterRoute>;
}
