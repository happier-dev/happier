import type { SessionForkPoint } from '@happier-dev/protocol/sessions/fork';
import { resolveSelectedForkMessageBoundary } from '@happier-dev/protocol/sessions/forkPoint';
import type { ImperativeRouter } from 'expo-router';

import type { CurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import { openNewSessionSourceContextNavigation } from '@/components/sessions/new/navigation/newSessionSourceContextNavigation';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import {
    forksSessionByRecap,
    offersAnySessionForkRoute,
    resolveSessionForkStrategyAvailability,
    type SessionForkSupportSource,
} from '@/sync/domains/sessionFork/forkUiSupport';
import {
    resolveSessionForkReplayOptions,
    type SessionForkReplaySettingsSource,
} from '@/sync/domains/sessionFork/resolveSessionForkReplayOptions';

import {
    openSessionForkStrategyModal,
    type OpenSessionForkStrategyModalParams,
} from './openSessionForkStrategyModal';

export type OpenSessionForkStrategyFlowParams = Readonly<{
    commandBridge?: OpenSessionForkStrategyModalParams['commandBridge'];
    sessionId: string;
    /** The interaction-derived fork source; a read-only transcript supplies null. */
    forkSupportSource: SessionForkSupportSource | null | undefined;
    serverId: string | null;
    machineId: string | null;
    forkPoint: SessionForkPoint;
    sourceMessageRole?: 'user' | 'agent';
    sourceMessageLocalId?: string | null;
    firstUserSequence?: number;
    settings: SessionForkReplaySettingsSource | null | undefined;
    replayEnabled: boolean | null | undefined;
    /** Exact current external Agent declaration, when this Session has one. */
    currentAgentCapabilities?: CurrentProjectedAgentCapabilities | null;
    executionRunsEnabled: boolean;
    /**
     * The caller's already-resolved `sessions.agentSwitching` decision for THIS
     * Session's server. Required, not optional: source-context continuation is
     * the switching capability reached from the fork surface, and an omitted
     * decision is how the second entry point escaped the gate in the first place.
     */
    agentSwitchingEnabled: boolean;
    restoredDraftText?: string | null;
    restoredDraftAccountLifetime?: ServerAccountScopeLifetime;
    sourceMessageId?: string | null;
    sourcePreview?: string | null;
    navigateToSession: (childSessionId: string, options?: Readonly<{ serverId?: string }>) => void | Promise<void>;
    navigation: Pick<ImperativeRouter, 'push'>;
    navigateToNewSession: (
        route: Readonly<{ pathname: '/new'; params: Readonly<Record<string, string>> }>,
    ) => void;
}>;

/**
 * The single UI entry into forking. Every fork surface — the Session header, the
 * Session info screen and a transcript message — routes through here, so no
 * surface can commit a fork before the user has chosen a strategy.
 *
 * Returns the modal id, or `null` when this Session/cutoff offers no route at
 * all — not merely no *usable* one. A route the user cannot take today is still
 * a route the modal explains: an Agent without native fork opens the modal with
 * the Native card disabled and its reason shown, rather than leaving the reader
 * with an affordance that does nothing or no affordance at all.
 */
export function openSessionForkStrategyFlow(params: OpenSessionForkStrategyFlowParams): string | null {
    const state = storage.getState();
    const machine = params.machineId ? resolveServerScopedMachine(state, params.serverId, params.machineId) : null;
    const availability = resolveSessionForkStrategyAvailability({
        byRecap: forksSessionByRecap({ session: state.sessions[params.sessionId], machine }),
        session: params.forkSupportSource,
        forkPoint: params.forkPoint,
        sourceMessageRole: params.sourceMessageRole,
        sourceMessageLocalId: params.sourceMessageLocalId,
        firstUserSequence: params.firstUserSequence,
        replayEnabled: params.replayEnabled,
        agentSwitchingEnabled: params.agentSwitchingEnabled,
        currentAgentCapabilities: params.currentAgentCapabilities,
    });
    if (!offersAnySessionForkRoute(availability)) return null;

    const replayOptions = resolveSessionForkReplayOptions({
        settings: params.settings,
        executionRunsEnabled: params.executionRunsEnabled,
    });

    const modalParams: OpenSessionForkStrategyModalParams = {
        commandBridge: params.commandBridge,
        availability,
        machineName: machine ? getMachineSentenceName(machine) : null,
        sourcePreview: params.sourcePreview ?? null,
        request: {
            parentSessionId: params.sessionId,
            serverId: params.serverId,
            machineId: params.machineId,
            forkPoint: params.forkPoint,
            restoredDraftText: params.restoredDraftText ?? null,
            restoredDraftAccountLifetime: params.restoredDraftAccountLifetime,
            sourceMessageId: params.sourceMessageId ?? null,
            ...replayOptions,
        },
        navigate: params.navigateToSession,
        navigation: params.navigation,
        // Configure new Session is the one route here that continues this
        // conversation with another Agent. The decision is not re-derived here:
        // `availability.configure` IS the caller's `sessions.agentSwitching`
        // decision, resolved beside Native and Replay so this flow and the entry
        // points that decide whether to render an affordance at all can never
        // disagree about how many routes exist.
        configureNewSession: !availability.configure ? null : () => {
            fireAndForget((async () => {
                let account: LazyActionAccountContext | null = null;
                try {
                    if (!params.serverId) throw new Error('Session Home is unavailable');
                    let forkPoint = params.forkPoint;
                    if (forkPoint.type === 'seq') {
                        if (!params.sourceMessageRole) throw new Error('Selected transcript message is unavailable');
                        const { cutoffSeqInclusive } = resolveSelectedForkMessageBoundary({
                            sequence: forkPoint.upToSeqInclusive,
                            role: params.sourceMessageRole,
                            firstUserSequence: params.firstUserSequence,
                        });
                        // Authoring accepts the admitted history bound. Native Fork still needs the selected row above.
                        forkPoint = { type: 'seq', upToSeqInclusive: cutoffSeqInclusive };
                    }
                    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                    // Configure is a new gesture: its exact Home's current
                    // credential owner supplies the lifetime; the Action owns the source read.
                    account = await captureLazyActionAccountContext(params.serverId);
                    const lifetime = account.accountLifetime;
                    const outcome = await openNewSessionSourceContextNavigation({
                        sourceSessionId: params.sessionId, forkPoint,
                        serverId: account.serverId,
                        accountLifetime: lifetime,
                        restoredDraftText: !params.restoredDraftAccountLifetime
                            || (params.restoredDraftAccountLifetime.isCurrent()
                                && areServerAccountScopesEqual(params.restoredDraftAccountLifetime.scope, lifetime.scope))
                            ? params.restoredDraftText ?? null : null,
                        navigateToNewSession: params.navigateToNewSession,
                    });
                    // The shared authoring opener presents every refusal.
                    if (outcome.kind !== 'opened') return;
                } catch {
                    Modal.alert(t('common.error'), t('common.unavailable'));
                } finally {
                    account?.dispose();
                }
            })(), { tag: 'SessionFork.configureNewSession' });
        },
    };

    return openSessionForkStrategyModal(modalParams);
}
