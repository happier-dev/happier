import type { ImperativeRouter } from 'expo-router';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { useCurrentProjectedAgentCapabilities } from '@/agents/hooks/useCurrentProjectedAgentCapabilities';
import { openSessionForkStrategyFlow } from '@/components/sessions/fork/openSessionForkStrategyFlow';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { SessionForkSupportSource } from '@/sync/domains/sessionFork/forkUiSupport';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage } from '@/sync/domains/state/storage';
import type { CurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/**
 * Opens the existing fork strategy modal on this Session's latest state. The same modal owns
 * the strategy choice, progress, approval, failure and unknown-outcome state. Every
 * fact it passes is the same one the other fork entry points resolve (header menu, transcript rows).
 * An external Session's footer uses it for its one-step "continue with this history". A Session of
 * its own whose conversation is gone continues through the composer's continuation instead, which
 * carries its "allow for this Session" approvals.
 */
export function useSessionReplayForkLauncher(params: Readonly<{
    sessionId: string;
    session: SessionForkSupportSource | null;
    serverId: string | null;
    machineId: string | null;
    /** Whether this surface can launch it now; otherwise the capability read is skipped. */
    enabled: boolean;
    currentAgentCapabilities?: CurrentProjectedAgentCapabilities | null;
    executionRunsEnabled: boolean;
    readDraftText: () => string;
    draftAccountLifetime?: ServerAccountScopeLifetime | null;
    router: Pick<ImperativeRouter, 'push'>;
}>): () => void {
    const commandBridge = useCurrentUiContextCommandBridge();
    const ownerMetadata = params.session ? readSessionOwnerMetadataView(params.session) : null;
    const agentId = resolveAgentIdFromSessionMetadata(ownerMetadata);
    const currentAgentCapabilities = useCurrentProjectedAgentCapabilities({
        agentId,
        machineId: params.machineId,
        serverId: params.serverId,
        enabled: params.enabled && params.currentAgentCapabilities === undefined,
    });
    // Scoped to THIS Session's server, like every other fork launcher.
    const agentSwitchingEnabled = useFeatureEnabled('sessions.agentSwitching', {
        scopeKind: 'spawn',
        serverId: params.serverId,
    });
    return useEventCallback(() => {
        const settings = storage.getState().settings;
        openSessionForkStrategyFlow({
            commandBridge,
            navigation: params.router,
            sessionId: params.sessionId,
            forkSupportSource: params.session,
            serverId: params.serverId,
            machineId: params.machineId,
            forkPoint: { type: 'latest' },
            settings,
            replayEnabled: settings.sessionReplayEnabled,
            currentAgentCapabilities: params.currentAgentCapabilities === undefined ? currentAgentCapabilities : params.currentAgentCapabilities,
            executionRunsEnabled: params.executionRunsEnabled,
            agentSwitchingEnabled,
            ...(params.draftAccountLifetime?.isCurrent() ? {
                restoredDraftText: params.readDraftText(),
                restoredDraftAccountLifetime: params.draftAccountLifetime,
            } : {}),
            navigateToSession: (childSessionId, options) => {
                params.router.push(buildScopedSessionRouteHref({
                    sessionId: childSessionId,
                    serverId: options?.serverId ?? params.serverId,
                }) as never);
            },
            navigateToNewSession: (route) => {
                params.router.push(route as never);
            },
        });
    });
}
