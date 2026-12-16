import type { AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { requestExplicitRunnerStop } from '@/agent/runtime/session/loop/runnerRuntimeDisposal';
import type { NativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createSessionClientMaterializationRuntime } from '@/api/session/client/lifecycle/createSessionClientMaterializationRuntime';
import type { AgentState } from '@/api/types';
import type { AgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';

import { selectPendingProviderInvocation } from '../../../../server/sources/app/session/pending/selectPendingProviderInvocation';

/** Use the native host's observed lifecycle and publication as the inputs to the Pending claim owners. */
export function bindNativeSessionSteerClaim(params: Readonly<{
    session: AgentSessionRuntime;
    sessionId: string;
    cwd: string;
    context: AgentSessionRuntimeContext;
    capabilities: AgentSessionCapabilities;
    publications: NativeAgentSessionPublications;
    readAgentState: () => AgentState | null;
    abortSessionScope?: () => void;
}>) {
    const materialization = createSessionClientMaterializationRuntime({ onKeepAliveStateMayHaveChanged() {} });
    const session = params.session;
    const cancel = session.cancel;
    const host = createNativeAgentSessionOperations(session, params.sessionId,
        undefined, undefined, undefined, undefined, params.abortSessionScope,
        { context: params.context, cwd: params.cwd, capabilities: params.capabilities, connectedAccounts: [],
            cancellation: params.capabilities.cancel && cancel && session.explicitTurnCancellationSupported !== false
                ? { declared: true, cancel: request => cancel.call(session, request) }
                : { declared: false },
            configuration: { declared: false }, compaction: { capability: null } },
        params.publications);
    host.subscribeRuntimeEvents(event => {
        if (event.kind === 'turn-start') materialization.observeSessionTurnMutationAction('begin');
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') {
            materialization.observeSessionTurnMutationAction('complete');
        }
    });
    return {
        host,
        async stop(retireUndispatchedInput: () => void) {
            if (!params.abortSessionScope) throw new Error('Expected the native Session scope to be owned by this host');
            await requestExplicitRunnerStop({
                retireUndispatchedInput,
                abortActiveTurn: () => host.cancelTurn('sessionDispose'),
                disposeRuntime: reason => host.resetOrDisposeRuntime(reason),
                requestTermination() {},
                whenTerminated: Promise.resolve(),
            });
        },
        select(localId: string, requestedAction: PendingRequestedActionV1) {
            return selectPendingProviderInvocation({
                rows: [{ localId, requestedAction, position: 0 }],
                foregroundState: materialization.getPendingClaimForegroundState(
                    params.readAgentState()?.capabilities?.inFlightSteerAvailable === true,
                ),
                deliveryTiming: 'after_foreground_ready',
                readRuntimeActivity: () => 'idle',
            });
        },
    };
}
