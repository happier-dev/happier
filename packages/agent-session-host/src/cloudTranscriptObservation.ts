import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionTurnV1, SessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionCloudTranscriptObservationResultV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import {
    getSessionCommittedTranscriptLocalIds,
    type CommittedTranscriptLocalIdBaseline,
} from './committedTranscriptLocalIdBaseline.js';
import {
    projectRuntimeTranscriptEvent,
    useSessionScopedRuntimeToolIds,
    type RuntimeTranscriptProjectionSession,
} from './projectRuntimeTranscriptEvent.js';
import { AsyncLock } from './asyncLock.js';
import { RuntimeTranscriptRequiredAdmissionError } from './runtimeTranscriptAdmissionError.js';

type CloudRecoveryTurn = Pick<SessionTurnV1, 'turnId' | 'agentTurnId' | 'status'>;
type CloudRecoveryTurnProjection = Pick<SessionTurnsProjectionV1, 'latestTurnId'>
    & Readonly<{ turns: readonly CloudRecoveryTurn[] }>;

// A person waits at most this long for an answer, and an idle Turn costs one reading a minute. Our choice, no vendor's number.
const LONGEST_READING_GAP_MS = 60_000;
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** What the Sessions of this process share on one vendor account: until when the vendor wants no reading, and the next free place. */
type CloudAccountPace = { heldUntilMs: number; heldCode: string; nextReadingAtMs: number };
const cloudAccountPaces = new Map<string, CloudAccountPace>();

function readCloudAccountPace(accountKey: string | undefined): CloudAccountPace {
    const known = accountKey === undefined ? undefined : cloudAccountPaces.get(accountKey);
    if (known) return known;
    const pace: CloudAccountPace = { heldUntilMs: 0, heldCode: 'target_unavailable', nextReadingAtMs: 0 };
    if (accountKey !== undefined) cloudAccountPaces.set(accountKey, pace);
    return pace;
}

/** Resolves true when somebody's own look has just read. Without a gap, only that look ends the wait. */
function waitForNextReading(gapMs: number | null, signal: AbortSignal, onLook: (looked: () => void) => void): Promise<boolean> {
    return new Promise(resolve => {
        const settle = (looked: boolean) => {
            clearTimeout(timer);
            signal.removeEventListener('abort', stop);
            resolve(looked);
        };
        const stop = () => settle(false);
        const timer = gapMs === null ? undefined : setTimeout(settle, Math.min(gapMs, LONGEST_TIMER_MS), false);
        signal.addEventListener('abort', stop, { once: true });
        onLook(() => settle(true));
    });
}

export function createCloudTranscriptObservation(input: Readonly<{
    committedLocalIds: Set<string>;
    projectReplayEvent: (event: AgentSessionRuntimeEvent, signal: AbortSignal, recoveredTurnId?: string) => Promise<boolean>;
    readCloudTranscript: NonNullable<AgentSessionRuntime['readCloudTranscript']>;
    readTurns?: (signal: AbortSignal) => Promise<CloudRecoveryTurnProjection | null>;
    loadCommittedLocalIds?: (options: Readonly<{ signal: AbortSignal }>) => Promise<CommittedTranscriptLocalIdBaseline>;
    /** The vendor account this Session reads with. */
    accountKey?: string;
    lifetime: AbortSignal;
    keepActiveReplyScope?: true;
    readActiveTurnId?: () => string | null;
    observeTerminalTurn: (event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>) => void;
}>) {
    const lock = new AsyncLock();
    const committed = input.committedLocalIds;
    let hasBaseline = input.loadCommittedLocalIds === undefined;
    let cursor: string | null = null;
    let retainedTurn: Parameters<NonNullable<AgentSessionRuntime['readCloudTranscript']>>[0]['retainedTurn'] | null;
    let looked: (() => void) | undefined;
    const pace = readCloudAccountPace(input.accountKey);
    /** Null while only a person's look can go on. */
    let gap: number | null = 0;
    const longerGap = () => Math.min((gap ?? 0) * 2, LONGEST_READING_GAP_MS);
    type Reading = SessionCloudTranscriptObservationResultV1 & { retry?: true };
    const unavailable: Reading = { status: 'unavailable', code: 'target_unavailable' };

    const read = (demand?: AbortSignal, automatic = false) => lock.inLock(async (): Promise<Reading> => {
        const signal = demand ? AbortSignal.any([demand, input.lifetime]) : input.lifetime;
        if (signal.aborted) return unavailable;
        const heldForSignIn = pace.heldCode === 'credential_unavailable' || pace.heldCode === 'provider_endpoint_auth_required';
        if (pace.heldUntilMs > Date.now() && (automatic || !heldForSignIn)) {
            return { status: 'unavailable', code: pace.heldCode, retry: true };
        }
        try {
            if (retainedTurn === undefined && input.readTurns) {
                const turns = await input.readTurns(signal);
                if (!turns || signal.aborted) return unavailable;
                const latest = turns.turns.find(turn => turn.turnId === turns.latestTurnId);
                retainedTurn = latest?.agentTurnId && latest.status !== 'completed'
                    ? { turnId: latest.turnId, agentTurnId: latest.agentTurnId }
                    : null;
            }
            const result = await input.readCloudTranscript({ after: cursor, signal, ...(retainedTurn ? { retainedTurn } : {}) });
            if (signal.aborted) return unavailable;
            if (result.status !== 'replay') {
                // A zero advisory keeps the follower's own gap without pausing all readers of the account.
                if (result.retryAfterMs !== undefined && result.retryAfterMs !== 0) {
                    const until = Date.now() + (result.retryAfterMs ?? longerGap());
                    if (until >= pace.heldUntilMs) {
                        pace.heldUntilMs = until;
                        pace.heldCode = result.diagnostic.code;
                    }
                }
                return { status: result.status, code: result.diagnostic.code,
                    ...(result.retryAfterMs === undefined ? {} : { retry: true as const }) };
            }
            if (result.events.length > 0 && !hasBaseline && input.loadCommittedLocalIds) {
                const baseline = await input.loadCommittedLocalIds({ signal });
                if (signal.aborted || !baseline.complete) return unavailable;
                if (baseline.localIds !== committed) {
                    for (const localId of baseline.localIds) committed.add(localId);
                }
                hasBaseline = true;
            }
            for (const event of result.events) {
                const { turnId, ...historical } = event;
                const assistantReply = event.kind === 'transcript-message-committed' && event.role === 'assistant';
                const exactReply = assistantReply && input.keepActiveReplyScope && turnId !== undefined && turnId === input.readActiveTurnId?.();
                // A recovered reply can name its settled turn without participating in live settlement.
                const recoveredTurnId = assistantReply && !exactReply && turnId === retainedTurn?.turnId ? turnId : undefined;
                if (!await input.projectReplayEvent(exactReply ? event : historical, signal, recoveredTurnId)) return unavailable;
            }
            if (signal.aborted) return unavailable;
            if (result.terminalTurn) input.observeTerminalTurn(result.terminalTurn);
            cursor = result.nextCursor;
            return { status: 'observed' as const };
        } catch (error) {
            if (signal.aborted || error instanceof RuntimeTranscriptRequiredAdmissionError) return unavailable;
            throw error;
        }
    });

    return {
        async observe(demand?: AbortSignal): Promise<SessionCloudTranscriptObservationResultV1> {
            try {
                const { retry: _retry, ...result } = await read(demand);
                return result;
            } finally {
                looked?.();
            }
        },
        /** Reads a running Turn of a vendor without a live path, until the Turn or the Session ends. */
        async followTurn(intervalMs: number, turn: AbortSignal, reportFailure: (error: unknown) => void, spacingMs = 0): Promise<void> {
            const signal = AbortSignal.any([turn, input.lifetime]);
            const wait = (ms: number | null) => waitForNextReading(ms, signal, resolve => { looked = resolve; });
            gap = intervalMs;
            while (!signal.aborted) {
                let hasLooked = await wait(gap);
                if (!hasLooked && !signal.aborted) {
                    const now = Date.now();
                    const readAt = Math.max(now, pace.heldUntilMs, pace.nextReadingAtMs);
                    pace.nextReadingAtMs = readAt + spacingMs;
                    if (readAt > now) hasLooked = await wait(readAt - now);
                }
                if (hasLooked) {
                    gap = intervalMs;
                    continue;
                }
                if (signal.aborted) return;
                const known = committed.size;
                const result = await read(signal, true).catch(error => {
                    reportFailure(error);
                    return unavailable;
                });
                // A missing local credential needs a person's action. A vendor refusal can recover at the next read.
                gap = result.status === 'unavailable' && result.code === 'credential_unavailable' && !result.retry ? null
                    : committed.size === known ? longerGap() : intervalMs;
            }
        },
    };
}

export type CloudTranscriptProjection = Readonly<{
    session: RuntimeTranscriptProjectionSession;
    provider: string;
    onReplyCommitted?: (turnId: string, sequence: number) => void;
    readTurns?: (signal: AbortSignal) => Promise<CloudRecoveryTurnProjection | null>;
    loadCommittedLocalIds?: (options: Readonly<{ signal: AbortSignal }>) => Promise<CommittedTranscriptLocalIdBaseline>;
}>;

export function prepareCloudTranscriptProjection(input: CloudTranscriptProjection):
    Omit<Parameters<typeof createCloudTranscriptObservation>[0], 'lifetime' | 'readCloudTranscript' | 'observeTerminalTurn'> {
    useSessionScopedRuntimeToolIds(input.session);
    return {
        ...(input.onReplyCommitted ? { keepActiveReplyScope: true as const } : {}),
        committedLocalIds: getSessionCommittedTranscriptLocalIds(input.session),
        projectReplayEvent: async (event, signal, recoveredTurnId) => {
            const projection = await projectRuntimeTranscriptEvent({
                session: input.session, provider: input.provider, event,
                replayCloudTranscript: recoveredTurnId === undefined ? true : { recoveredTurnId },
                admission: { signal, requireDelivery: true },
            });
            if (event.kind === 'transcript-message-committed' && event.turnId
                && projection.projected && projection.finalAssistantMessageSeq !== undefined) {
                input.onReplyCommitted?.(event.turnId, projection.finalAssistantMessageSeq);
            }
            return projection.projected;
        },
        readTurns: input.readTurns,
        loadCommittedLocalIds: input.loadCommittedLocalIds,
    };
}
