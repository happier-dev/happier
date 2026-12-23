import type { SessionTurnMutationV1 } from '@happier-dev/protocol';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionTeamCredentialBindingRejectionV1Schema, type SessionTeamCredentialBindingRejectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';

export type RuntimeSessionTurnMutationV1 = Exclude<SessionTurnMutationV1, Readonly<{ action: 'end_session' }>>;

/** Runtime acceptance may arrive before the exact Turn begin enters publication. */
export function createSessionTurnBeginPublication() {
    const updates = new Map<string, Promise<void>>();
    const waitersByTurnId = new Map<string, Set<() => void>>();
    return {
        record(turnId: string, publication: Promise<void>) {
            updates.set(turnId, publication);
            for (const wake of waitersByTurnId.get(turnId) ?? []) wake();
        },
        read(turnId: string) { return updates.get(turnId); },
        forget(turnId: string) { updates.delete(turnId); },
        async waitUntilOffered(turnId: string, signal: AbortSignal): Promise<void> {
            if (signal.aborted || updates.has(turnId)) return;
            await new Promise<void>(resolve => {
                const waiters = waitersByTurnId.get(turnId) ?? new Set<() => void>();
                const done = () => {
                    signal.removeEventListener('abort', done);
                    waiters.delete(done);
                    if (waiters.size === 0) waitersByTurnId.delete(turnId);
                    resolve();
                };
                waiters.add(done);
                waitersByTurnId.set(turnId, waiters);
                signal.addEventListener('abort', done, { once: true });
            });
        },
    };
}

export type SessionTurnMutationRejectionDiagnostic = Readonly<{
    code: 'session_team_credential_binding_rejected';
    reason?: SessionTeamCredentialBindingRejectionV1;
}> | Readonly<{ code: 'concurrent_interactive_runs_limit' }>;

export function readRejectionDiagnostic(value: unknown): SessionTurnMutationRejectionDiagnostic | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (record.code === 'concurrent_interactive_runs_limit') return { code: record.code };
    if (record.code !== 'session_team_credential_binding_rejected') return undefined;
    const reason = SessionTeamCredentialBindingRejectionV1Schema.safeParse(record.reason);
    return { code: record.code, ...(reason.success ? { reason: reason.data } : {}) };
}

/** Reads the archived/withdrawn binding reason carried by Home's Turn publication refusal. */
export function isWithdrawnTeamTurnPublication(cause: SessionRuntimeIssueV1['failureCause']): boolean {
    return cause?.phase === 'turn_start' && cause.code === 'session_team_credential_binding_rejected'
        && cause.providerErrorCode === 'access_removed';
}

/** Home's final refusal ends publication; it is not a retryable missing acknowledgement. */
export class SessionTurnPublicationRejectedError extends Error {
    readonly failureCause: NonNullable<SessionRuntimeIssueV1['failureCause']> & Readonly<{ code: string }>;

    constructor(diagnostic?: unknown) {
        const rejection = readRejectionDiagnostic(diagnostic);
        const accessRemoved = rejection?.code === 'session_team_credential_binding_rejected'
            && rejection.reason === 'access_removed';
        super(accessRemoved ? 'Team access was withdrawn.'
            : rejection?.code === 'concurrent_interactive_runs_limit' ? 'Concurrent interactive run limit reached.'
            : rejection ? 'Home refused this Session’s Team credential access.' : 'Home rejected Turn publication.');
        this.name = 'SessionTurnPublicationRejectedError';
        this.failureCause = {
            code: rejection?.code ?? 'session_turn_mutation_rejected',
            phase: 'turn_start',
            failureReason: accessRemoved ? 'permission_denied'
                : rejection?.code === 'concurrent_interactive_runs_limit' ? 'usage_limit' : 'unknown',
            retryable: false,
            ...(rejection?.code === 'session_team_credential_binding_rejected' && rejection.reason
                ? { providerErrorCode: rejection.reason } : {}),
        };
    }
}
