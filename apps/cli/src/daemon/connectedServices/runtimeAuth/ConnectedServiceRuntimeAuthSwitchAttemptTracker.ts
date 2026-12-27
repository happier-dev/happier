import type { ConnectedServiceRuntimeAuthCredentialRefreshResult } from '../refresh/refreshTypes';

type SwitchAttemptKeyInput = Readonly<{
  sessionId: string;
  serviceId: string;
  groupId: string;
  profileId?: string | null;
  credentialRevision?: string | null;
}>;

type CredentialRefreshAttemptKeyInput = Readonly<{
  sessionId: string;
  serviceId: string;
  profileId: string;
  credentialRevision?: string | null;
  reason: string;
}>;

type SwitchAttemptEntry = Readonly<{
  switches: number;
  updatedAtMs: number;
}>;

function normalizeString(value: string): string {
  return value.trim();
}

function sessionGroupKeyFor(input: SwitchAttemptKeyInput): string {
  return `${normalizeString(input.sessionId)}\0${normalizeString(input.serviceId)}\0${normalizeString(input.groupId)}`;
}

function failureEdgeKeyFor(input: SwitchAttemptKeyInput): string {
  const profileId = typeof input.profileId === 'string' ? normalizeString(input.profileId) : '';
  const credentialRevision = typeof input.credentialRevision === 'string'
    ? normalizeString(input.credentialRevision)
    : '';
  return `${sessionGroupKeyFor(input)}\0${profileId}\0${credentialRevision}`;
}

function credentialRefreshKeyFor(input: CredentialRefreshAttemptKeyInput): string {
  const credentialRevision = typeof input.credentialRevision === 'string'
    ? normalizeString(input.credentialRevision)
    : '';
  return `${normalizeString(input.sessionId)}\0${normalizeString(input.serviceId)}\0${normalizeString(input.profileId)}\0${credentialRevision}\0${normalizeString(input.reason)}`;
}

function normalizeSwitches(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

export class ConnectedServiceRuntimeAuthSwitchAttemptTracker {
  private readonly attemptsByKey = new Map<string, SwitchAttemptEntry>();
  private readonly sessionSwitchTimestampsByKey = new Map<string, number[]>();
  private readonly credentialRefreshAttemptsByKey = new Map<string, Readonly<{
    attemptedAtMs: number;
    pending?: Promise<ConnectedServiceRuntimeAuthCredentialRefreshResult>;
  }>>();
  private readonly successfulCredentialRefreshAttemptsByKey = new Map<string, number>();

  constructor(private readonly deps: Readonly<{
    nowMs: () => number;
    windowMs: number;
  }>) {}

  private isFresh(entry: SwitchAttemptEntry, nowMs: number): boolean {
    const windowMs = Math.max(0, Math.trunc(this.deps.windowMs));
    return windowMs === 0 || nowMs - entry.updatedAtMs <= windowMs;
  }

  resolveSwitchesThisTurn(input: SwitchAttemptKeyInput & Readonly<{
    reportedSwitchesThisTurn: number;
  }>): number {
    const nowMs = this.deps.nowMs();
    const key = failureEdgeKeyFor(input);
    const entry = this.attemptsByKey.get(key);
    const reported = normalizeSwitches(input.reportedSwitchesThisTurn);
    if (!entry) return reported;
    if (!this.isFresh(entry, nowMs)) {
      this.attemptsByKey.delete(key);
      return reported;
    }
    return Math.max(reported, entry.switches);
  }

  recordSwitchResult(input: SwitchAttemptKeyInput & Readonly<{
    resultStatus: string;
  }>): void {
    if (input.resultStatus !== 'switched') return;
    const nowMs = this.deps.nowMs();
    const key = failureEdgeKeyFor(input);
    const existing = this.attemptsByKey.get(key);
    const existingSwitches = existing && this.isFresh(existing, nowMs) ? existing.switches : 0;
    this.attemptsByKey.set(key, {
      switches: existingSwitches + 1,
      updatedAtMs: nowMs,
    });
    const sessionGroupKey = sessionGroupKeyFor(input);
    const existingTimestamps = this.sessionSwitchTimestampsByKey.get(sessionGroupKey) ?? [];
    this.sessionSwitchTimestampsByKey.set(sessionGroupKey, [...existingTimestamps, nowMs]);
  }

  countRecordedSwitchesInWindow(input: SwitchAttemptKeyInput & Readonly<{
    windowMs: number;
  }>): number {
    const nowMs = this.deps.nowMs();
    const windowMs = Math.max(0, Math.trunc(input.windowMs));
    const key = sessionGroupKeyFor(input);
    const recent = (this.sessionSwitchTimestampsByKey.get(key) ?? []).filter((timestamp) =>
      windowMs === 0 || nowMs - timestamp <= windowMs,
    );
    if (recent.length > 0) {
      this.sessionSwitchTimestampsByKey.set(key, recent);
      return recent.length;
    }
    this.sessionSwitchTimestampsByKey.delete(key);
    return 0;
  }

  hasFreshCredentialRefreshAttempt(input: CredentialRefreshAttemptKeyInput): boolean {
    const nowMs = this.deps.nowMs();
    const key = credentialRefreshKeyFor(input);
    const attempt = this.credentialRefreshAttemptsByKey.get(key);
    if (!attempt) return false;
    if (attempt.pending || this.isFresh({ switches: 1, updatedAtMs: attempt.attemptedAtMs }, nowMs)) return true;
    this.credentialRefreshAttemptsByKey.delete(key);
    return false;
  }

  hasFreshSuccessfulCredentialRefreshAttempt(input: CredentialRefreshAttemptKeyInput): boolean {
    const nowMs = this.deps.nowMs();
    const key = credentialRefreshKeyFor(input);
    const attemptedAtMs = this.successfulCredentialRefreshAttemptsByKey.get(key);
    if (attemptedAtMs === undefined) return false;
    if (this.isFresh({ switches: 1, updatedAtMs: attemptedAtMs }, nowMs)) return true;
    this.successfulCredentialRefreshAttemptsByKey.delete(key);
    return false;
  }

  getPendingCredentialRefreshAttempt(input: CredentialRefreshAttemptKeyInput): Promise<ConnectedServiceRuntimeAuthCredentialRefreshResult> | undefined {
    return this.credentialRefreshAttemptsByKey.get(credentialRefreshKeyFor(input))?.pending;
  }

  recordCredentialRefreshAttempt(
    input: CredentialRefreshAttemptKeyInput,
    pending?: Promise<ConnectedServiceRuntimeAuthCredentialRefreshResult>,
  ): void {
    const key = credentialRefreshKeyFor(input);
    const attempt = { attemptedAtMs: this.deps.nowMs(), pending };
    this.credentialRefreshAttemptsByKey.set(key, attempt);
    if (!pending) return;
    const markSettled = () => {
      if (this.credentialRefreshAttemptsByKey.get(key) === attempt) {
        this.credentialRefreshAttemptsByKey.set(key, { attemptedAtMs: attempt.attemptedAtMs });
      }
    };
    void pending.then(markSettled, markSettled);
  }

  recordCredentialRefreshSuccess(input: CredentialRefreshAttemptKeyInput): void {
    this.successfulCredentialRefreshAttemptsByKey.set(credentialRefreshKeyFor(input), this.deps.nowMs());
  }

  clearSession(sessionIdRaw: string): void {
    const sessionId = normalizeString(sessionIdRaw);
    if (!sessionId) return;
    const prefix = `${sessionId}\0`;
    for (const key of this.attemptsByKey.keys()) {
      if (key.startsWith(prefix)) this.attemptsByKey.delete(key);
    }
    for (const key of this.sessionSwitchTimestampsByKey.keys()) {
      if (key.startsWith(prefix)) this.sessionSwitchTimestampsByKey.delete(key);
    }
    for (const key of this.credentialRefreshAttemptsByKey.keys()) {
      if (key.startsWith(prefix)) this.credentialRefreshAttemptsByKey.delete(key);
    }
    for (const key of this.successfulCredentialRefreshAttemptsByKey.keys()) {
      if (key.startsWith(prefix)) this.successfulCredentialRefreshAttemptsByKey.delete(key);
    }
  }
}
