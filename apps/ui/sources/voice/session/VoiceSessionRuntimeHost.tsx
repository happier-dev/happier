import * as React from 'react';

import { InboxModelProvider } from '@/hooks/inbox/useInboxModel';

import { useVoiceProviderRuntimeDemand } from './useVoiceProviderRuntimeDemand';
import { rejectVoiceSessionRuntimeRequest } from './voiceSessionLifecycleControllerStore';
import { rejectVoiceProviderRuntimeDemands } from './voiceProviderRuntimeDemand';

/** Discovery stays synchronous; an admitted call or Settings operation loads the runtime. */
export function VoiceSessionRuntimeHost(): React.ReactElement | null {
    const [activated, setActivated] = React.useState(false);
    const demanded = useVoiceProviderRuntimeDemand({ enabled: !activated }).size > 0;
    // Adjust our own state during render so the admitting commit already owns
    // the runtime, with the observer retired and no effect-delayed second mount.
    if (demanded && !activated) setActivated(true);
    // Keep the one lifecycle owner mounted after activation: turning Voice off or
    // switching Accounts still needs its existing retirement and media cleanup.
    if (!activated && !demanded) return null;
    try {
        // The bundled module stays deferred until admission. A synchronous load
        // keeps its first mount in the admitting update instead of a Suspense retry.
        const { VoiceSessionRuntime } = require('./VoiceSessionRuntime') as typeof import('./VoiceSessionRuntime');
        // Global Voice has no visible Inbox route, but its agent Action must read
        // through the same mounted Inbox owner as Home. Keep the owner as a
        // sibling so Inbox projection readiness never blocks Voice startup.
        return <>
            <InboxModelProvider>{null}</InboxModelProvider>
            <VoiceSessionRuntime />
        </>;
    } catch (error) {
        rejectVoiceSessionRuntimeRequest(error);
        rejectVoiceProviderRuntimeDemands(error);
        throw error;
    }
}
