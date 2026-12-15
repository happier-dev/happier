import { useNewSessionAgentInputPresentation } from '@/components/sessions/new/hooks/screenModel/useNewSessionAgentInputPresentation';

type UseNewSessionAgentInputPresentationParams = Parameters<typeof useNewSessionAgentInputPresentation>[0];
type UseNewSessionAgentInputPresentationResult = ReturnType<typeof useNewSessionAgentInputPresentation>;

type UseNewSessionScreenAgentInputPresentationParams = Readonly<
    Omit<UseNewSessionAgentInputPresentationParams, 'effectiveWindowsRemoteSessionLaunchMode'> & {
        effectiveWindowsRemoteSessionLaunchMode:
            UseNewSessionAgentInputPresentationParams['effectiveWindowsRemoteSessionLaunchMode'] | undefined;
    }
>;

export function useNewSessionScreenAgentInputPresentation(
    params: UseNewSessionScreenAgentInputPresentationParams,
): UseNewSessionAgentInputPresentationResult {
    const {
        effectiveWindowsRemoteSessionLaunchMode,
        ...agentInputPresentationParams
    } = params;

    return useNewSessionAgentInputPresentation({
        ...agentInputPresentationParams,
        effectiveWindowsRemoteSessionLaunchMode: effectiveWindowsRemoteSessionLaunchMode ?? null,
    });
}
