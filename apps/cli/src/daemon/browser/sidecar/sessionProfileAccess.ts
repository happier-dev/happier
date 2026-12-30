import { readBrowserSurfaceSessionAccountIdV1 } from '@happier-dev/protocol/browser/session/surfaceId';

import { browserCommandDispatchFailure, isBrowserDaemonControlAdapterKind, managesBrowserMachine } from '../control/types';
import type { BrowserCommandScope, BrowserExistingProfile } from '../control/types';
import type { BrowserProfileStore } from '../profiles/store';

export function createBrowserSessionProfileAccess(input: Readonly<{
    profileStore: Pick<BrowserProfileStore, 'getProfile'>;
    readSessionAccountId?: (sessionId: string) => string | null;
    readActiveProfileId?: (browserSessionId: string) => string | undefined;
}>) {
    function canAccessSessionProfile(sessionId: string, scope?: BrowserCommandScope, requestedProfileId?: string, existingProfile?: BrowserExistingProfile): boolean {
        const requester = scope?.requester;
        const shared = scope?.sessionBrowserAccess;
        if (shared && (shared.sessionId !== sessionId || !shared.effectiveAccess.capabilities.readTranscript)) return false;
        if (!requester || managesBrowserMachine(requester)) return true;
        // Mounted UI records belong to their adapter, outside the native profile store.
        if (existingProfile && !isBrowserDaemonControlAdapterKind(existingProfile.adapterKind)) return true;
        const ownerAccountId = input.readSessionAccountId?.(sessionId) ?? readBrowserSurfaceSessionAccountIdV1(sessionId);
        if (!shared && (!requester.actorAccountId || ownerAccountId !== requester.actorAccountId)) return false;
        if (existingProfile && !existingProfile.profileId) return false;
        // Admission reuses only a running/starting engine. Terminal discovery
        // supplies its retained profile provenance through existingProfile instead.
        const profileId = existingProfile?.profileId ?? input.readActiveProfileId?.(sessionId);
        // Persistent profiles may contain owner logins. Commands and discovery
        // share this decision, including reusing an already-running engine.
        return !requestedProfileId && (!profileId || input.profileStore.getProfile(profileId)?.storageMode === 'ephemeral');
    }
    function getCommandAccessFailure(command: Readonly<{ commandId: string; browserSessionId: string; profileId?: string; existingProfile?: BrowserExistingProfile }>, scope?: BrowserCommandScope) {
        if (scope?.sessionBrowserAccess && !scope.sessionBrowserAccess.effectiveAccess.capabilities.submitAgentInput) {
            return browserCommandDispatchFailure({ commandId: command.commandId, adapterKind: 'chromiumSidecar',
                code: 'permission_denied', message: 'This Session share permits viewing the Browser.', completion: 'known', retryable: false });
        }
        return canAccessSessionProfile(command.browserSessionId, scope, command.profileId, command.existingProfile) ? undefined
            : browserCommandDispatchFailure({ commandId: command.commandId, adapterKind: 'chromiumSidecar',
                code: 'profile_policy_denied', message: 'This Browser profile is unavailable to this Session.', completion: 'known', retryable: false });
    }
    return { canAccessSessionProfile, getCommandAccessFailure };
}
