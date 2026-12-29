import type { SessionRuntimeTeamCredentialDenialDetailsV1, SessionRuntimeUsageLimitDetailsV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { ConnectedAccountQuotaFailureRequestV1 } from '@happier-dev/protocol';
import type { ProviderBrokerApplicationFailure, SessionBrokerApplicationOutcomeRecorder } from './providerBrokerApplicationFailure';
import { logger } from '@/ui/logger';
import type { MachineCarrierFailureDiagnostic } from '@/daemon/peer/iroh/machineCarrier';

export function recordSessionBrokerApplicationEvidenceRead(input: Readonly<{
  sessionId: string;
  turnId: string;
  pid: number;
  processStartTimeMs?: number;
}> & (Readonly<{ outcome: 'hit' }> | Readonly<{
  outcome: 'miss';
  reason: 'no_evidence' | 'turn_mismatch' | 'pid_mismatch';
  /** Fixed native carrier stage; a diagnostic, never a denial or authority fact. */
  carrierFailure?: MachineCarrierFailureDiagnostic;
}>)): void {
  try {
    logger.infoFile('[provider-broker-application]', {
      stage: 'evidence_read', sessionId: input.sessionId, turnId: input.turnId, pid: input.pid,
      ...(input.processStartTimeMs !== undefined ? { processStartTimeMs: input.processStartTimeMs } : {}),
      outcome: input.outcome, ...(input.outcome === 'miss' ? { reason: input.reason, ...input.carrierFailure } : {}),
    });
  } catch { /* Diagnostics cannot change the refusal read outcome. */ }
}

export type SessionBrokerApplicationFailureEvidence = Readonly<{
  denial: SessionRuntimeTeamCredentialDenialDetailsV1 | null;
  carrierFailure?: MachineCarrierFailureDiagnostic;
  managedGatewayFailure?: ManagedGatewayFailure;
  requestAuthUsageLimit?: SessionRuntimeUsageLimitDetailsV1;
  /** The limit the Provider named when it refused this turn's request through the gateway. */
  providerLimit?: ProviderLimit;
}>;

type ProviderLimit = ConnectedAccountQuotaFailureRequestV1['normalizedFailure']['evidence'];

type ManagedGatewayFailure = Readonly<{
  code: Extract<ProviderBrokerApplicationFailure['reasonCode'], 'broker_unavailable' | 'resource_unavailable'>;
  actionCause?: ProviderBrokerApplicationFailure['failureCause'];
}>;

type SessionManagedGatewayFailure =
  | Readonly<{ kind: 'managed_gateway'; refusal: ManagedGatewayFailure }>
  | Readonly<{ kind: 'provider_limit'; limit: ProviderLimit }>;

type SessionBrokerFailure =
  | Readonly<{ kind: 'team'; denial: SessionRuntimeTeamCredentialDenialDetailsV1 }>
  | SessionManagedGatewayFailure;

type SessionBrokerOutcome = SessionBrokerFailure | Readonly<{ kind: 'team_success'; resourceId: string }>;

/** In-memory evidence owned by one host Session lifetime, never Agent state. */
export function createSessionBrokerApplicationEvidence(input: Readonly<{
  sessionId: string;
  pid: number;
  processStartTimeMs?: number;
  readActiveTurnId(): string | null;
  isCurrent(): boolean;
}>) {
  let lastOutcome: Readonly<{ turnId: string; outcome: SessionBrokerOutcome }> | null = null;
  let readCarrierFailure: (() => Promise<MachineCarrierFailureDiagnostic | undefined>) | undefined;

  function beginOutcomeCapture(): (outcome: SessionBrokerOutcome | null) => void {
    const turnId = input.readActiveTurnId();
    const admitted = !!turnId && input.isCurrent();
    const record = (outcome: 'captured' | 'skipped', reason?: 'no_admitted_turn' | 'turn_mismatch' | 'pid_mismatch') => {
      try {
        logger.infoFile('[provider-broker-application]', { stage: 'evidence_capture', sessionId: input.sessionId,
          turnId, pid: input.pid, ...(input.processStartTimeMs !== undefined ? { processStartTimeMs: input.processStartTimeMs } : {}),
          outcome, ...(reason ? { reason } : {}) });
      } catch { /* Diagnostics cannot change refusal custody. */ }
    };
    // Retain a recorder even without an admitted turn so only a refusal
    // reports missing attribution. Successful probes stay quiet.
    return outcome => {
      const failure = outcome && outcome.kind !== 'team_success';
      if (!turnId) { if (failure) record('skipped', 'no_admitted_turn'); return; }
      if (!admitted || !input.isCurrent()) { if (failure) record('skipped', 'pid_mismatch'); return; }
      if (input.readActiveTurnId() !== turnId) { if (failure) record('skipped', 'turn_mismatch'); return; }
      if (outcome) {
        lastOutcome = { turnId, outcome };
        if (failure) record('captured');
      } else if (lastOutcome?.turnId === turnId) lastOutcome = null;
    };
  }

  return {
    /** The Session's current carrier. A request that ends before stream
     * admission never reaches `beginRequest`; this read may record its refusal. */
    observeCarrierFailure(read: () => Promise<MachineCarrierFailureDiagnostic | undefined>): void {
      readCarrierFailure = read;
    },
    beginRequest(): SessionBrokerApplicationOutcomeRecorder {
      const capture = beginOutcomeCapture();
      return (denial, successfulResourceId) => capture(denial ? { kind: 'team', denial }
        : successfulResourceId ? { kind: 'team_success', resourceId: successfulResourceId } : null);
    },
    beginManagedGatewayRequest(): (failure: SessionManagedGatewayFailure | null) => void {
      return beginOutcomeCapture();
    },
    readSuccessfulTeamResource(turnId: string): string | null {
      return input.isCurrent() && lastOutcome?.turnId === turnId && lastOutcome.outcome.kind === 'team_success'
        ? lastOutcome.outcome.resourceId : null;
    },
    async readFailureEvidence(turnId: string): Promise<SessionBrokerApplicationFailureEvidence> {
      const current = input.isCurrent();
      const readFailure = () => current && lastOutcome?.turnId === turnId && lastOutcome.outcome.kind !== 'team_success'
        ? lastOutcome.outcome : null;
      let failure = readFailure();
      let carrierFailure: MachineCarrierFailureDiagnostic | undefined;
      // Only an unexplained failure asks the carrier. Its native stage names
      // where it closed and never becomes a refusal; Home's own refusal does.
      if (current && !failure) {
        try { carrierFailure = await readCarrierFailure?.(); } catch { /* Diagnostic only. */ }
        failure = readFailure();
        if (failure) carrierFailure = undefined;
      }
      const reason = failure ? undefined : !current ? 'pid_mismatch' : lastOutcome && lastOutcome.turnId !== turnId ? 'turn_mismatch' : 'no_evidence';
      recordSessionBrokerApplicationEvidenceRead({
        sessionId: input.sessionId, turnId, pid: input.pid,
        ...(input.processStartTimeMs !== undefined ? { processStartTimeMs: input.processStartTimeMs } : {}),
        ...(reason ? { outcome: 'miss', reason, ...(carrierFailure ? { carrierFailure } : {}) } : { outcome: 'hit' }),
      });
      return {
        denial: failure?.kind === 'team' ? failure.denial : null,
        ...(failure?.kind === 'managed_gateway' ? { managedGatewayFailure: failure.refusal } : {}),
        ...(failure?.kind === 'provider_limit' ? { providerLimit: failure.limit } : {}),
        ...(carrierFailure ? { carrierFailure } : {}),
      };
    },
  };
}

export type SessionBrokerApplicationEvidence = ReturnType<typeof createSessionBrokerApplicationEvidence>;
