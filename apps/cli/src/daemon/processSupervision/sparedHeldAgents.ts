import type { OwnerRemainderPort } from '@/daemon/processes/endOwnerRemainder';
import type { TrackedSession } from '@/daemon/types';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { resolveTrackedSessionExitSettlementEvidence } from '@/daemon/sessions/resolveTrackedSessionExitSettlementEvidence';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { probeAdoptableSessionHolder, stopDetachedLocalSessionHolder, type SessionHeldAgentV1 } from '@/subprocess/supervision/sessionHolder';
import { logger } from '@/ui/logger';

/**
 * One runner exit's spare decision. The exit observation either hands the Agent
 * to the respawn owner (`handOff`, right before it asks for a respawn) or, on any
 * other way out of that observation (an early return, a thrown failure), the
 * spared tree is ended (`abandon`). No timer: the observation's own end settles it.
 */
export type HeldAgentOwner = Pick<TrackedSession, 'happySessionId' | 'spawnOptions' | 'controllerWorkspaceRelaySocketPath'>;

/** Unmarked managed occurrences predate controller placement and have a guest Agent. */
export function sessionAgentRunsInManagedTarget(owner: HeldAgentOwner): boolean {
    return owner.spawnOptions?.managedTargetPlacement !== undefined && !owner.controllerWorkspaceRelaySocketPath;
}

/** A Connected Account model is reached through an address of the daemon that launched the runner. */
export function usesConnectedAccountModel(owner: Pick<TrackedSession, 'spawnOptions'>): boolean {
    const selection = owner.spawnOptions?.modelSelection;
    return selection?.v === 2 && selection.ref.source === 'connected_account';
}

/** Whether the Session's model runs through a brokered Team tunnel of this Machine's daemon. */
export function usesBrokeredTeamModel(owner: Pick<TrackedSession, 'spawnOptions' | 'reattachedFromDiskMarker'>): boolean {
    const binding = owner.spawnOptions?.teamCredentialBindings?.find(candidate => candidate.slot.kind === 'provider_model');
    if (binding) return binding.resourceId !== null && binding.deliveryMode === 'brokered';
    // Markers retain the qualified model selection without the launch binding sidecar.
    const selection = owner.reattachedFromDiskMarker === true ? owner.spawnOptions?.modelSelection : undefined;
    return selection?.v === 2 && selection.ref.source === 'team_resource' && selection.ref.deliveryMode === 'brokered';
}

/**
 * A held Agent keeps the model address of its launch. For a Connected Account, a brokered Team
 * account and a saved gateway that address is a listener which closes with the runner.
 */
function modelAddressEndsWithRunner(owner: Pick<TrackedSession, 'spawnOptions' | 'reattachedFromDiskMarker'>): boolean {
    return usesConnectedAccountModel(owner)
        || owner.spawnOptions?.providerBindingMetadataV1?.runtimeBindingBasis?.deployment.kind === 'managedLocal'
        || usesBrokeredTeamModel(owner);
}

export type SessionTargetRelayRecovery =
    | Readonly<{ kind: 'controller'; socketPath: string }>
    | Readonly<{ kind: 'workspace'; socketPath: string; held: SessionHeldAgentV1 }>;

export type SparedHeldAgentTransaction = Readonly<{
    held: SessionHeldAgentV1;
    handOff(): void;
    abandon(): Promise<void>;
}>;

/**
 * Custody of a crashed runner's held primary Agent between the runner's exit
 * and its respawn. The exit observation spares the Agent's tree (`resolve`);
 * the respawn owner then either hands it to the new runner (`handOver`, which
 * adopts it) or ends it on every give-up (`end`: no restart, Stop, already
 * running, startup failure, respawn not attempted). An end never retires a live
 * owner of the Session, so a racing replacement keeps the Agent it adopted.
 */
export function createSparedHeldAgentCustody(input: Readonly<{
    ownerRemainder: Pick<OwnerRemainderPort, 'end'>;
    /**
     * Ends the crashed runner's turn the way its exit would have (the exit's
     * exact-turn end), once the spared Agent is ended instead of adopted.
     */
    endTurn: (tracked: Pick<TrackedSession, 'pid' | 'sessionRunnerPid' | 'happySessionId' | 'activeTurnId'>) => Promise<void>;
    /** Keeps an accepted runner's handed-over Agent on record across a daemon restart. */
    persistHeldAgents?: (runner: TrackedSession) => void;
    probe?: typeof probeAdoptableSessionHolder;
    /**
     * A Session placed on a target (`managedTargetPlacement`): its holder and
     * Agent run there, so their pids are the target's. The probe and the end of
     * a spared Agent go through the target's custody; nothing on this Machine is
     * signalled for them.
     */
    target?: Readonly<{
        probe(owner: HeldAgentOwner, held: SessionHeldAgentV1): Promise<boolean>;
        end(tracked: TrackedSession, held: SessionHeldAgentV1): Promise<void>;
        /**
         * Serves a reattached runner's relay again at the address its placement names
         * (the previous daemon's relay ended with it); returns its release, or `null`
         * when the target could not be reached.
         */
        serveRelay?(tracked: TrackedSession, recovery: SessionTargetRelayRecovery): Promise<(() => void) | null>;
    }>;
}>) {
    type Spared = Pick<TrackedSession, 'trackingKey' | 'pid' | 'sessionRunnerPid' | 'happySessionId' | 'activeTurnId'>
        & { held: SessionHeldAgentV1 | Promise<void> | null; placedOwner: TrackedSession | null };
    const spared = new Map<string, Spared>();
    const adoptable = (entry: Spared | undefined): SessionHeldAgentV1 | null =>
        entry?.held && !(entry.held instanceof Promise) ? entry.held : null;
    /** Relays served again for runners this daemon reattached, by tracked Session: released when that runner exits. */
    const restoredRelays = new Map<TrackedSession, () => void>();
    const releaseRelay = (tracked: TrackedSession): boolean => {
        const release = restoredRelays.get(tracked);
        restoredRelays.delete(tracked);
        release?.();
        return release !== undefined;
    };
    const probe = input.probe ?? probeAdoptableSessionHolder;
    /**
     * The one answer to "is this held Agent alive?": its holder answers with the recorded holder and
     * Agent identity (PIDs alone are reused, quickly on Windows), through the target for a placed Session.
     */
    const isHeldAgentAlive = async (owner: HeldAgentOwner, held: SessionHeldAgentV1): Promise<boolean> =>
        sessionAgentRunsInManagedTarget(owner)
            ? input.target !== undefined && await input.target.probe(owner, held)
            : await probe(held);
    const end = async (sessionId: string): Promise<void> => {
        const turn = spared.get(sessionId);
        if (!turn) return;
        const held = turn.held;
        if (held instanceof Promise) return await held;
        // Give-up withdraws adoption immediately. The turn stays here until its journal accepts it.
        turn.held = Promise.resolve().then(async () => {
            if (held) {
                if (turn.placedOwner) await input.target?.end(turn.placedOwner, held);
                else await stopDetachedLocalSessionHolder(held);
                const result = await input.ownerRemainder.end({ kind: 'session', sessionId });
                logger.infoFile('[DAEMON RUN] Ended the held Agent of a crashed runner that is not respawned',
                    { sessionId, status: result.status, target: Boolean(turn.placedOwner) });
            }
            if (turn.activeTurnId) await input.endTurn(turn);
            spared.delete(sessionId);
        }).catch(error => {
            // Terminal settlement can re-enter with the same turn after the refusal.
            turn.held = null;
            throw error;
        });
        await turn.held;
    };
    return Object.freeze({
        isHeldAgentAlive,
        /**
         * After a daemon restart: a reattached placed runner whose held primary Agent
         * names its relay gets that relay served again, so the runner reaches its target
         * (and stops its Agents through their holders) as before the restart.
         */
        async restoreRelays(trackedSessions: Iterable<TrackedSession>): Promise<void> {
            const serveRelay = input.target?.serveRelay;
            if (!serveRelay) return;
            await Promise.all([...trackedSessions].map(async tracked => {
                if (!tracked.reattachedFromDiskMarker || !tracked.spawnOptions?.managedTargetPlacement || restoredRelays.has(tracked)) return;
                const held = tracked.heldAgentsV1?.find(agent => agent.role === 'primary');
                const controllerSocket = tracked.controllerWorkspaceRelaySocketPath;
                const recovery = controllerSocket ? { kind: 'controller' as const, socketPath: controllerSocket }
                    : held?.relaySocketPath ? { kind: 'workspace' as const, socketPath: held.relaySocketPath, held } : null;
                if (!recovery) return;
                const release = await serveRelay(tracked, recovery);
                if (release) restoredRelays.set(tracked, release);
                else logger.warn('[DAEMON RUN] Session target relay not restored for a reattached runner',
                    { sessionId: tracked.happySessionId, agentPlacement: recovery.kind });
            }));
        },
        async spare(tracked: TrackedSession): Promise<SparedHeldAgentTransaction | null> {
            // A crashed runner's restored relay ends with it; a respawn places the Session anew.
            releaseRelay(tracked);
            const sessionId = tracked.happySessionId?.trim();
            if (!sessionId) return null;
            const previous = spared.get(sessionId);
            const previouslyHeld = adoptable(previous);
            if (previous && !previouslyHeld) return null;
            const own = tracked.heldAgentsV1?.find(agent => agent.role === 'primary');
            // A replacement that ends before it was accepted never owned the Agent: the respawn
            // cycle still does, and its next replacement takes the same Agent over.
            const pending = own ? undefined : previous;
            const held = own ?? previouslyHeld;
            const placed = sessionAgentRunsInManagedTarget(tracked);
            if (!held || modelAddressEndsWithRunner(tracked)) return null;
            const canRecover = placed
                ? await isHeldAgentAlive(tracked, held)
                : await probe(held, { acceptExitedTail: true });
            if (!canRecover || spared.get(sessionId) !== previous || adoptable(previous) !== previouslyHeld) return null;
            if (pending) return Object.freeze({ held, handOff: () => undefined, abandon: async () => undefined });
            const evidence = resolveTrackedSessionExitSettlementEvidence(tracked);
            spared.set(sessionId, { trackingKey: tracked.trackingKey, pid: evidence.pid, sessionRunnerPid: evidence.sessionRunnerPid,
                happySessionId: sessionId, activeTurnId: evidence.activeTurnId, held, placedOwner: placed ? tracked : null });
            logger.infoFile('[DAEMON RUN] Sparing the held Agent of a crashed runner for its respawn', { sessionId, pid: tracked.pid });
            let settled = false;
            return Object.freeze({
                held,
                handOff: () => { settled = true; },
                abandon: async () => {
                    if (settled) return;
                    settled = true;
                    await end(sessionId);
                },
            });
        },
        /**
         * The respawn's new runner was accepted. The Agent is on its record from here, also before
         * the runner reports it: if it ends without taking the Agent over, its exit spares the
         * Agent again and a Stop ends it. Returns the runner whose record still holds the Agent's
         * turn: the first one that died, however many replacements ended before this one.
         */
        handOver(sessionId: string, runner: TrackedSession | null): SessionTrackingKey | null {
            const entry = spared.get(sessionId);
            const agent = adoptable(entry);
            if (!entry || !agent) return null;
            if (!runner) return entry.trackingKey;
            spared.delete(sessionId);
            if (runner.heldAgentsV1?.length) return entry.trackingKey;
            // The previous placement's relay ended with its runner.
            const { relaySocketPath: _relaySocketPath, ...held } = agent;
            runner.heldAgentsV1 = [held];
            input.persistHeldAgents?.(runner);
            return entry.trackingKey;
        },
        /**
         * A final runner exit with no spare releases any surviving local primary Agent.
         * A placed Session's runner that this daemon
         * reattached without restoring its relay ran without its placement (relay and authority
         * ended with the previous daemon), so it could not stop its target-held Agent through
         * its holder: that Agent is ended in its target. A runner this daemon placed, or whose
         * relay it restored, stopped its Agents itself (the restored relay is released).
         */
        async endStranded(tracked: TrackedSession): Promise<void> {
            const released = releaseRelay(tracked);
            const held = tracked.heldAgentsV1?.find(agent => agent.role === 'primary');
            if (!held) return;
            if (!sessionAgentRunsInManagedTarget(tracked)) {
                await stopDetachedLocalSessionHolder(held);
                return;
            }
            if (released || !tracked.reattachedFromDiskMarker || !input.target) return;
            await input.target.end(tracked, held);
            logger.infoFile('[DAEMON RUN] Ended the target-held Agent of a reattached runner that left without it', { sessionId: tracked.happySessionId });
        },
        /** Whether a crashed runner's Agent waits for this Session's next runner, with its turn. */
        isKept: (sessionId: string): boolean => adoptable(spared.get(sessionId)) !== null,
        readAdoptableHeldAgent(sessionId: string): SpawnSessionOptions['adoptSessionHolder'] {
            const entry = spared.get(sessionId);
            const held = adoptable(entry);
            if (!held) return undefined;
            return { socketPath: held.socketPath, holderPid: held.holderPid, agentPid: held.agentPid,
                ...(entry?.activeTurnId ? { turnId: entry.activeTurnId } : {}) };
        },
        end,
    });
}
