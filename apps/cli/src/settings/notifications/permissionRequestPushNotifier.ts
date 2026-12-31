import type { AccountSettings } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import { resolveAgentRequestKind, type AgentRequestKind } from '@/agent/permissions/requestKind';
import { logger } from '@/ui/logger';
import { setBoundedMap } from '@/utils/collections/lru';

import { summarizeToolInputForNotification } from '@happier-dev/protocol/activity/agentRequestSummary';
import { sendAgentRequestPushNotificationAsync, type PermissionRequestPushSender } from './permissionRequestPush';
import type { FollowEventV1, FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionQuestionContextV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import type { LiveActivityRequestFacts } from '@/notifications/activity/activityNotificationEvent';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

type RequestNotificationAdmission = Readonly<{
  turnId?: string;
  questionV1?: SessionQuestionContextV1;
  /** Facts of a request that is still open, never the cleared form. */
  liveActivityRequest?: Exclude<LiveActivityRequestFacts, Readonly<{ cleared: true }>>;
  admittedRulePolicies?: readonly FollowPolicyV1[];
  isCurrent: () => boolean;
  onNotifiedAt?: (notifiedAtMs: number) => void;
}>;

type Entry = {
  state: 'idle' | 'sending' | 'retrying' | 'sent';
  kind: AgentRequestKind;
  toolName: string;
  toolDetails: string | null;
  createdAtMs: number;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | null;
};

export class PermissionRequestPushNotifier {
  private readonly pushSender: PermissionRequestPushSender;
  private readonly getSettings: () => AccountSettings | null;
  private readonly readNotificationAccountOperation?: () => SavedSecretOperationContextV1 | undefined;
  private readonly getSettingsSecretsReadKeys: () => ReadonlyArray<Uint8Array | null | undefined>;
  private readonly getSessionTitle: () => string | null;
  private readonly getAgentDisplayName: () => string | null;
  private readonly sessionId: string;
  private readonly logPrefix: string;
  private readonly retryDelaysMs: readonly number[];
  private readonly maxRetryMs: number;
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly getRequestFollowEvent: (requestId: string) => FollowEventV1 | null | undefined;
  private readonly prepareRequestNotification?: (requestId: string) => Promise<RequestNotificationAdmission | null>;

  private readonly entries = new Map<string, Entry>();

  constructor(params: {
    pushSender: PermissionRequestPushSender;
    getSettings: () => AccountSettings | null;
    readNotificationAccountOperation?: () => SavedSecretOperationContextV1 | undefined;
    getSettingsSecretsReadKeys?: () => ReadonlyArray<Uint8Array | null | undefined>;
    getSessionTitle?: () => string | null;
    getAgentDisplayName?: () => string | null;
    sessionId: string;
    logPrefix: string;
    retryDelaysMs?: readonly number[];
    maxRetryMs?: number;
    maxEntries?: number;
    nowMs?: () => number;
    getRequestFollowEvent?: (requestId: string) => FollowEventV1 | null | undefined;
    prepareRequestNotification?: (requestId: string) => Promise<RequestNotificationAdmission | null>;
  }) {
    this.pushSender = params.pushSender;
    this.getSettings = params.getSettings;
    this.readNotificationAccountOperation = params.readNotificationAccountOperation;
    this.getSettingsSecretsReadKeys = params.getSettingsSecretsReadKeys ?? (() => []);
    this.getSessionTitle = params.getSessionTitle ?? (() => null);
    this.getAgentDisplayName = params.getAgentDisplayName ?? (() => null);
    this.sessionId = params.sessionId;
    this.logPrefix = params.logPrefix;
    this.retryDelaysMs = params.retryDelaysMs ?? configuration.permissionRequestPushRetryDelaysMs;
    this.maxRetryMs = params.maxRetryMs ?? configuration.permissionRequestPushRetryMaxMs;
    // The notifier needs at least one cache slot to track in-flight send + retries.
    // Clamp to 1 to avoid disabling pushes when configured to 0.
    this.maxEntries = Math.max(1, Math.floor(params.maxEntries ?? configuration.permissionRequestPushDedupeMaxEntries));
    this.nowMs = params.nowMs ?? (() => Date.now());
    this.getRequestFollowEvent = params.getRequestFollowEvent ?? (() => undefined);
    this.prepareRequestNotification = params.prepareRequestNotification;
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.entries.clear();
  }

  markCompleted(permissionId: string, readWorkingTurn?: () => number | null): void {
    const existing = this.entries.get(permissionId) ?? null;
    if (!existing) return;
    if (existing.timer) clearTimeout(existing.timer);
    this.entries.delete(permissionId);
    if (!readWorkingTurn || (existing.state !== 'sent' && existing.state !== 'sending')) return;
    const turnStartedAtMs = readWorkingTurn();
    if (turnStartedAtMs === null) return;
    void sendAgentRequestPushNotificationAsync({
      pushSender: this.pushSender,
      sessionId: this.sessionId,
      sessionTitle: this.readSessionTitle(),
      requestId: permissionId,
      toolName: existing.toolName,
      kind: existing.kind,
      settings: this.getSettings(),
      settingsSecretsReadKeys: this.getSettingsSecretsReadKeys(),
      readNotificationAccountOperation: this.readNotificationAccountOperation,
      liveActivityRequest: { cleared: true, turnStartedAtMs },
      isCurrent: () => readWorkingTurn() === turnStartedAtMs,
    });
  }

  markAlreadyNotified(permissionId: string): void {
    const now = this.nowMs();
    const existing = this.entries.get(permissionId) ?? null;
    const next: Entry = existing
      ? { ...existing, state: 'sent', attempts: Math.max(existing.attempts, 1), timer: null }
      : { state: 'sent', kind: 'permission', toolName: 'unknown_tool', toolDetails: null, createdAtMs: now, attempts: 1, timer: null };
    setBoundedMap(this.entries, permissionId, next, this.maxEntries);
  }

  notify(params: { permissionId: string; toolName: string; toolInput?: unknown; requestKind?: AgentRequestKind; createdAtMs?: number }): void {
    const now = this.nowMs();
    const createdAtMs = typeof params.createdAtMs === 'number' ? params.createdAtMs : now;
    const kind = params.requestKind ?? resolveAgentRequestKind(params.toolName);
    const toolDetails = summarizeToolInputForNotification(params.toolName, params.toolInput);

    const existing = this.entries.get(params.permissionId) ?? null;
    if (existing) {
      // Keep the latest tool name for logging/payload readability.
      if (existing.toolName !== params.toolName || existing.kind !== kind || existing.toolDetails !== toolDetails) {
        setBoundedMap(
          this.entries,
          params.permissionId,
          { ...existing, toolName: params.toolName, kind, toolDetails },
          this.maxEntries,
        );
      } else if (this.maxEntries > 0) {
        // Refresh insertion order to avoid stale eviction.
        setBoundedMap(this.entries, params.permissionId, existing, this.maxEntries);
      }

      if (existing.state === 'sent' || existing.state === 'sending' || existing.state === 'retrying') {
        return;
      }
    }

    const base: Entry = existing ?? {
      state: 'idle',
      kind,
      toolName: params.toolName,
      toolDetails,
      createdAtMs,
      attempts: 0,
      timer: null,
    };
    setBoundedMap(this.entries, params.permissionId, base, this.maxEntries);
    void this.trySendNow(params.permissionId).catch(() => {});
  }

  private resolveNextRetryDelayMs(attemptsAfterFailure: number): number | null {
    const idx = Math.max(0, attemptsAfterFailure - 1);
    const delay = this.retryDelaysMs[idx];
    if (typeof delay !== 'number') return null;
    return Math.max(0, Math.floor(delay));
  }

  /** An older request gets no push from this process any more. */
  isTooOldToSend(createdAtMs: number): boolean {
    const ageMs = this.nowMs() - createdAtMs;
    return !Number.isFinite(ageMs) || ageMs < 0 || ageMs > this.maxRetryMs;
  }

  private async trySendNow(permissionId: string): Promise<void> {
    const entry = this.entries.get(permissionId) ?? null;
    if (!entry) return;
    if (entry.state === 'sent' || entry.state === 'sending') return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }

    const now = this.nowMs();
    if (this.isTooOldToSend(entry.createdAtMs)) {
      this.entries.delete(permissionId);
      return;
    }

    const nextEntry: Entry = { ...entry, state: 'sending', attempts: entry.attempts + 1, timer: null };
    setBoundedMap(this.entries, permissionId, nextEntry, this.maxEntries);
    const admission = this.prepareRequestNotification ? await this.prepareRequestNotification(permissionId) : undefined;
    if (this.entries.get(permissionId) !== nextEntry) return;
    // The original request may settle or pass to a manager while source policy is read.
    const followEvent = this.getRequestFollowEvent(permissionId);
    if (admission === null || admission?.isCurrent() === false || followEvent === null) {
      this.entries.delete(permissionId);
      return;
    }
    const settings = this.getSettings();
    const result = await sendAgentRequestPushNotificationAsync({
      pushSender: this.pushSender,
      sessionId: this.sessionId,
      sessionTitle: this.readSessionTitle(),
      agentDisplayName: this.readAgentDisplayName(),
      requestId: permissionId,
      turnId: admission?.turnId,
      questionV1: admission?.questionV1,
      toolName: entry.toolName,
      kind: entry.kind,
      settings,
      settingsSecretsReadKeys: this.getSettingsSecretsReadKeys(),
      readNotificationAccountOperation: this.readNotificationAccountOperation,
      toolInput: admission?.liveActivityRequest?.toolInput,
      toolDetails: entry.toolDetails,
      liveActivityRequest: admission?.liveActivityRequest,
      followEvent,
      admittedRulePolicies: admission?.admittedRulePolicies,
      isCurrent: admission?.isCurrent,
    });

    const after = this.entries.get(permissionId) ?? null;
    // Completion or replacement can retire this attempt while delivery is in flight.
    if (after !== nextEntry) return;

    if (result.status === 'delivered') {
      setBoundedMap(this.entries, permissionId, { ...after, state: 'sent', timer: null }, this.maxEntries);
      try {
        admission?.onNotifiedAt?.(now);
      } catch {
        // ignore
      }
      return;
    }

    if (result.status === 'skipped') {
      setBoundedMap(this.entries, permissionId, { ...after, state: 'idle', timer: null }, this.maxEntries);
      return;
    }

    const retryDelayMs = this.resolveNextRetryDelayMs(after.attempts);
    if (retryDelayMs === null) {
      // Give up; keep a bounded record to avoid immediate spam if the same pending publish repeats.
      setBoundedMap(this.entries, permissionId, { ...after, state: 'idle', timer: null }, this.maxEntries);
      return;
    }

    const timer = setTimeout(() => {
      void this.trySendNow(permissionId).catch(() => {});
    }, retryDelayMs);
    timer.unref?.();
    setBoundedMap(this.entries, permissionId, { ...after, state: 'retrying', timer }, this.maxEntries);

    logger.debug(`${this.logPrefix} Scheduling request push retry`, {
      permissionId,
      kind: entry.kind,
      attempt: after.attempts,
      retryDelayMs,
    });
  }

  private readSessionTitle(): string | null {
    try {
      return this.getSessionTitle();
    } catch {
      return null;
    }
  }

  private readAgentDisplayName(): string | null {
    try {
      return this.getAgentDisplayName();
    } catch {
      return null;
    }
  }
}
