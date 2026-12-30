import * as React from 'react';

import {
    SessionCockpitChromeRegistryProvider,
    useReportSessionCockpitFloatingBottomChromeHeight,
    useSessionCockpitBottomChromeHeightSetter,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

function FloatingChrome(props: Readonly<{ bar: number; voice: number }>): null {
    const setBar = useSessionCockpitBottomChromeHeightSetter();
    const reportVoice = useReportSessionCockpitFloatingBottomChromeHeight(props.voice > 0);
    React.useEffect(() => { setBar(props.bar); reportVoice(props.voice); }, [props.bar, props.voice, reportVoice, setBar]);
    return null;
}

/** What a phone's shell floats over a page: the tab bar and, above it, the Voice bar (0 while Voice shows none). */
export function PhoneFloatingChromeFixture(props: Readonly<{ bar: number; voice: number; children: React.ReactNode }>): React.ReactElement {
    return <SessionCockpitChromeRegistryProvider>
        <FloatingChrome bar={props.bar} voice={props.voice} />
        {props.children}
    </SessionCockpitChromeRegistryProvider>;
}
