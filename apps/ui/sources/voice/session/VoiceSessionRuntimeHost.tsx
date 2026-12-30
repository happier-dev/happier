import * as React from 'react';

import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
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

const isVoicePrivacyRoute = (pathname: string) => pathname === SETTINGS_ROUTES.voicePrivacy;

/** Privacy opens the same runtime that applies diagnostics policy during calls. */
export function VoiceSessionRuntimeHost(): React.ReactElement | null {
    const [activated, setActivated] = React.useState(false);
    const [Runtime, setRuntime] = React.useState<VoiceSessionRuntimeComponent | null>(() => cachedVoiceSessionRuntime);
    const providerDemand = useVoiceProviderRuntimeDemand({ enabled: !activated, includeRetainedAdapter: false });
    const privacyDemanded = useCurrentRoutePathnameSelector(isVoicePrivacyRoute);
    const demanded = providerDemand.size > 0 || privacyDemanded;
    // Retire the observer only when the loaded runtime is ready to mount.
    if (Runtime && demanded && !activated) setActivated(true);
    const shouldMount = activated || demanded;

    React.useEffect(() => {
        if (!shouldMount || Runtime !== null) return;
        let cancelled = false;
        void loadVoiceSessionRuntime().then(
            (LoadedRuntime) => {
                if (!cancelled) setRuntime(() => LoadedRuntime);
            },
            (error) => {
                if (cancelled) return;
                rejectVoiceSessionRuntimeRequest(error);
                rejectVoiceProviderRuntimeDemands(error);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [Runtime, providerDemand, shouldMount]);

    // Keep the one lifecycle owner mounted after activation: turning Voice off or
    // switching Accounts still needs its existing retirement and media cleanup.
    if (!shouldMount || Runtime === null) return null;
    // Global Voice can advertise the Inbox Action before it needs any Inbox rows.
    return <>
        <InboxActionReadHost />
        <Runtime />
    </>;
}
