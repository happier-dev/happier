import * as React from 'react';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { SessionDestinationBody } from '@/components/sessions/shell/SessionDestinationBody';
import { PhoneRetainedSessionViews, useSessionRouteRetainedAddress } from '@/components/sessions/shell/PhoneRetainedSessionViews';

let cachedSessionRouteBody: React.ReactElement | null = null;

function getSessionRouteBody(): React.ReactElement {
    return (cachedSessionRouteBody ??= <WorkspaceRouteEntry Body={SessionDestinationBody} />);
}

export default function SessionRouteEntry() {
    const retainedAddress = useSessionRouteRetainedAddress();
    const sessionRouteBody = getSessionRouteBody();
    return retainedAddress ? <PhoneRetainedSessionViews address={retainedAddress} body={sessionRouteBody} /> : sessionRouteBody;
}
