import * as React from 'react';

import { InboxActionReadHost } from '@/hooks/inbox/InboxActionReadHost';

import { useVoiceProviderRuntimeDemand } from './useVoiceProviderRuntimeDemand';
import { rejectVoiceSessionRuntimeRequest } from './voiceSessionLifecycleControllerStore';
import { rejectVoiceProviderRuntimeDemands } from './voiceProviderRuntimeDemand';

type VoiceSessionRuntimeComponent = React.ComponentType;
let cachedVoiceSessionRuntime: VoiceSessionRuntimeComponent | null = null;
let voiceSessionRuntimeLoadPromise: Promise<VoiceSessionRuntimeComponent> | null = null;

function loadVoiceSessionRuntime(): Promise<VoiceSessionRuntimeComponent> {
    if (cachedVoiceSessionRuntime) return Promise.resolve(cachedVoiceSessionRuntime);
    if (!voiceSessionRuntimeLoadPromise) {
        voiceSessionRuntimeLoadPromise = Promise.all([
            import('./VoiceSessionRuntime'),
            import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort'),
        ])
            .then(([module, toolPortModule]) => {
                module.primeCreateCurrentUiContextVoiceToolPort(toolPortModule.createCurrentUiContextVoiceToolPort);
                cachedVoiceSessionRuntime = module.VoiceSessionRuntime;
                return module.VoiceSessionRuntime;
            })
            .catch((error) => {
                voiceSessionRuntimeLoadPromise = null;
                throw error;
            });
    }
    return voiceSessionRuntimeLoadPromise;
}

/** Discovery stays synchronous; an admitted call or Settings operation loads the runtime. */
export function VoiceSessionRuntimeHost(): React.ReactElement | null {
    const [activated, setActivated] = React.useState(false);
    const [Runtime, setRuntime] = React.useState<VoiceSessionRuntimeComponent | null>(() => cachedVoiceSessionRuntime);
    const demanded = useVoiceProviderRuntimeDemand({ enabled: !activated }).size > 0;
    // Adjust our own state during render so the admitting commit already owns
    // the activation, with the observer retired once Voice has been demanded.
    if (demanded && !activated) setActivated(true);
    const shouldMount = activated || demanded;

    React.useEffect(() => {
        if (!shouldMount || Runtime !== null) return;
        let cancelled = false;
        void loadVoiceSessionRuntime().then(
            (LoadedRuntime) => {
                if (!cancelled) setRuntime(() => LoadedRuntime);
            },
            (error) => {
                rejectVoiceSessionRuntimeRequest(error);
                rejectVoiceProviderRuntimeDemands(error);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [Runtime, shouldMount]);

    // Keep the one lifecycle owner mounted after activation: turning Voice off or
    // switching Accounts still needs its existing retirement and media cleanup.
    if (!shouldMount || Runtime === null) return null;
    // Global Voice can advertise the Inbox Action before it needs any Inbox rows.
    return <>
        <InboxActionReadHost />
        <Runtime />
    </>;
}
