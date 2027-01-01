import { isAuthenticationError } from '@/api/client/httpStatusError';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import type { SelectedForkDraft } from '@/session/fork/resolveForkCutoffSeqInclusive';
import type { ForkBirthReadContext } from '@/session/creation/readForkSessionBirthSettings';
import { dispatchProviderNativeFork } from '@/session/fork/providerNativeForkDispatch';

import { spawnForkResultChild } from './finalizeNativeForkChild';
import { isForkRequestCancellation } from './forkCancellation';
import type {
    ForkBackendResolution,
    ForkBridgeSurface,
    ForkInheritedOverrides,
    ForkLifecycleCredentials,
    ForkLifecycleMetadata,
    ForkPoint,
    ForkSpawnSession,
    ForkStopSession,
    ForkStrategyAttemptResult,
} from './forkLifecycleTypes';

export async function attemptSurfaceNativeFork(params: Readonly<{
    route: 'surface' | 'acp_latest';
    credentials: ForkLifecycleCredentials;
    birthContext?: ForkBirthReadContext;
    parentSessionId: string;
    parentMetadata: ForkLifecycleMetadata;
    directory: string;
    forkPoint: ForkPoint;
    effectiveCutoffSeqInclusive: number;
    draftPrompt?: SelectedForkDraft;
    signal?: AbortSignal;
    requestId?: string | null;
    spawnNonce: string;
    forkBackendResolution: ForkBackendResolution;
    inheritedForkOverrides: ForkInheritedOverrides;
    forkSurface: ForkBridgeSurface;
    spawnSession: ForkSpawnSession;
    stopSession: ForkStopSession;
}>): Promise<ForkStrategyAttemptResult> {
    try {
        const forked = await dispatchProviderNativeFork(params);
        if (!forked) return null;
        return await spawnForkResultChild({
            ...params,
            forked,
            strategy: params.route === 'acp_latest' ? 'acp_fork_latest' : 'provider_native',
        });
    } catch (error) {
        if (isForkRequestCancellation(params.signal, error)) {
            throw error;
        }
        if (isAuthenticationError(error)) throw error;
        if (params.route === 'acp_latest') return null;
        return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: 'Provider-native fork outcome is unknown. Check the existing child session before retrying.',
        };
    }
}
