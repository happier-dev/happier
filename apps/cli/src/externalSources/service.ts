import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';

import type {
  ExternalSourceConfigV1,
  ExternalSourceSessionActionRequestV1,
  ExternalSourceSessionActionResponseV1,
  ExternalSourceSessionOpenResponseV1,
  ExternalSourceSessionV1,
  ExternalSourcesSnapshotResponseV1,
  ExternalSourcesDiagnosticsResponseV1,
  ExternalSourcesBackupsResponseV1,
  ExternalSourcesConfigMutationResponseV1,
} from '@happier-dev/protocol';

import {
  ConfigRepository,
  type ConfigurationIssue,
} from './configuration';
import {
  CoreStore,
  displayTitle,
  establishBaseline,
  isConversationUnread,
  isUnread,
  needsAttention,
  presentation,
  validateExperience,
  validateMonitoring,
  withManualEnd,
  withRead,
  withoutManualEnd,
  type ExperienceSettings,
  type MonitoringSettings,
  type SessionState,
  type SourceConfig,
  type SourceConnection,
} from './index';
import { importInbox } from './importInbox';
import { NotificationLedger, type Notice } from './notifications';
import { createDiagnostics } from './diagnostics';
import { validateNotifications } from './notificationPreferences';
import { inspectApplication, launchCapability, resolveInstalledApplication, type LaunchProfile } from './launch';

export type ExternalSourcesServiceDeps = Readonly<{
  nowMs?: () => number;
  deliverNotice?: (notice: Notice) => Promise<boolean>;
  importIntervalMs?: number;
  openExternal?: (target: Readonly<{ url?: string; appPath?: string }>) => Promise<boolean>;
  resolveInstalledApplication?: typeof resolveInstalledApplication;
  inspectApplication?: typeof inspectApplication;
  version?: string;
  platform?: string;
  arch?: string;
}>;

type PreferencesRecord = Record<string, unknown>;

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function defaultPreferences(): PreferencesRecord {
  return {};
}

async function defaultOpenExternal(target: Readonly<{ url?: string; appPath?: string }>): Promise<boolean> {
  const value = target.url ?? target.appPath;
  if (!value) return false;
  const command = process.platform === 'darwin'
    ? { file: 'open', args: [value] }
    : process.platform === 'win32'
      ? { file: 'cmd.exe', args: ['/d', '/s', '/c', `start "" "${value.replaceAll('"', '""')}"`] }
      : { file: 'xdg-open', args: [value] };
  return await new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      child = spawn(command.file, command.args, {
        shell: false,
        detached: false,
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child?.kill('SIGKILL');
      } catch {
        // ignore
      }
      finish(false);
    }, 1500);
    timer.unref?.();
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

export class ExternalSourcesService {
  private readonly config: ConfigRepository;
  private readonly store: CoreStore;
  private readonly ledger: NotificationLedger;
  private readonly inboxCursors = new Map<string, string>();
  private readonly directoryErrors = new Set<string>();
  private preferences: PreferencesRecord = defaultPreferences();
  private sources: SourceConfig[] = [];
  private monitoring: MonitoringSettings = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
  private experience: ExperienceSettings = validateExperience({});
  private configurationIssues: ConfigurationIssue[] = [];
  private initialized = false;
  private initializedBaseline = false;
  private queue: Promise<unknown> = Promise.resolve();
  private lastImportAtMs = 0;

  constructor(
    readonly root: string,
    private readonly deps: ExternalSourcesServiceDeps = {},
  ) {
    this.config = new ConfigRepository(root);
    this.store = new CoreStore(root);
    this.ledger = new NotificationLedger(join(root, 'notifications.json'));
  }

  private nowMs(): number {
    return (this.deps.nowMs ?? Date.now)();
  }

  private nowSec(): number {
    return this.nowMs() / 1000;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const task = this.queue.then(work);
    this.queue = task.catch(() => undefined);
    return task;
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    const loaded = await this.config.initialize();
    this.preferences = { ...loaded.preferences };
    this.sources = loaded.sources ?? [];
    this.configurationIssues = loaded.issues;
    try {
      this.monitoring = validateMonitoring(this.preferences.monitoring ?? {});
    } catch {
      this.monitoring = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
    }
    try {
      this.experience = validateExperience(this.preferences.experience ?? {});
    } catch {
      this.experience = validateExperience({});
    }
    this.initialized = true;
  }

  private persistPreferences(): Promise<void> {
    return this.config.savePreferences(this.preferences);
  }

  private async pollInboxes(nowMs: number): Promise<void> {
    const nowSec = nowMs / 1000;
    const inboxes = readRecord(this.preferences.inboxes);
    const intervalMs = this.deps.importIntervalMs ?? 0;
    if (intervalMs > 0 && nowMs - this.lastImportAtMs < intervalMs) return;
    this.lastImportAtMs = nowMs;
    for (const [sourceId, rawRoot] of Object.entries(inboxes)) {
      if (typeof rawRoot !== 'string' || !isAbsolute(rawRoot)) {
        this.directoryErrors.add(sourceId);
        continue;
      }
      if (!this.sources.some((source) => source.id === sourceId)) continue;
      const key = `${sourceId}\0${rawRoot}`;
      try {
        let cursor = this.inboxCursors.get(key) ?? '';
        for (let pass = 0; pass < 4; pass += 1) {
          const result = await importInbox(rawRoot, sourceId, this.root, cursor || undefined);
          cursor = result.nextCursor ?? '';
          if (!result.nextCursor) break;
        }
        this.inboxCursors.set(key, cursor);
        this.directoryErrors.delete(sourceId);
      } catch {
        this.directoryErrors.add(sourceId);
      }
    }
    // A source removed from configuration should not keep its stale error forever.
    for (const sourceId of [...this.directoryErrors]) {
      if (!this.sources.some((source) => source.id === sourceId)) this.directoryErrors.delete(sourceId);
    }
    void nowSec;
  }

  private connections(): Record<string, SourceConnection> {
    return Object.fromEntries(this.sources.map((source) => [
      source.id,
      { directoryError: this.directoryErrors.has(source.id) },
    ]));
  }

  private async refresh(nowMs: number): Promise<void> {
    await this.initialize();
    await this.pollInboxes(nowMs);
    await this.store.consumeEvents(this.sources);
    if (!this.experience.baselineEstablished) {
      this.experience = establishBaseline(this.experience, this.store.sessions);
      this.preferences = { ...this.preferences, experience: this.experience };
      if (!this.initializedBaseline) {
        this.initializedBaseline = true;
        await this.persistPreferences().catch(() => undefined);
      }
    }
    const nowSec = nowMs / 1000;
    const preferences = this.experience.notifications;
    await this.ledger.observe({
      sources: this.sources,
      sessions: this.store.sessions,
      transitions: this.store.acceptedTransitions,
      monitoring: this.monitoring,
      connections: this.connections(),
      preferences,
      aliases: this.experience.aliases,
      nowSec,
    }, async (notice) => {
      if (!this.deps.deliverNotice) return false;
      return await this.deps.deliverNotice(notice);
    }).catch(() => undefined);
    await this.store.acknowledgeNotificationTransitions(this.store.notificationTransitions).catch(() => undefined);
  }

  async getSnapshot(): Promise<ExternalSourcesSnapshotResponseV1> {
    return this.serial(async () => {
      const nowMs = this.nowMs();
      try {
        await this.refresh(nowMs);
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'External sources snapshot failed.' };
      }
      const nowSec = nowMs / 1000;
      const connections = this.connections();
      const sourceById = new Map(this.sources.map((source) => [source.id, source]));
      const sessions: ExternalSourceSessionV1[] = [];
      for (const session of this.store.sessions) {
        const source = sourceById.get(session.sourceId);
        if (!source || !source.enabled) continue;
        const connection = connections[session.sourceId];
        const view = presentation(session, this.monitoring, nowSec, connection);
        if (view.kind === 'tracking-ended') continue;
        const waiting = needsAttention(session, this.monitoring, nowSec, connection) || view.kind === 'unconfirmed';
        const conversationUnread = isConversationUnread(session, this.experience, this.monitoring, nowSec, connection);
        const unread = isUnread(session, this.experience, this.monitoring, nowSec, connection);
        const title = displayTitle(session, this.experience.aliases);
        // Capsule-relevant sessions: active work, waiting attention, or unread
        // terminal results. Read completed sessions remain available in source
        // settings but do not occupy the pet capsule tray.
        const active = view.kind === 'started' || view.kind === 'resumed' || view.kind === 'unconfirmed';
        const terminalUnread = ['completed', 'failed', 'cancelled'].includes(view.kind) && conversationUnread;
        if (!active && !waiting && !terminalUnread) continue;
        sessions.push({
          id: session.id,
          sourceId: session.sourceId,
          sourceName: source.name,
          sourceColor: source.color,
          sourceAdapter: source.adapter,
          sessionId: session.sessionId,
          runId: session.runId,
          sequence: session.sequence,
          kind: session.kind,
          presentation: view.kind,
          ...(view.reason ? { presentationReason: view.reason } : {}),
          updatedAtMs: Math.max(0, Number.isFinite(view.lastUpdatedAt) ? view.lastUpdatedAt * 1000 : nowMs),
          title,
          unread,
          waiting,
        });
      }
      sessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
      return {
        ok: true,
        v: 1,
        generatedAtMs: nowMs,
        sources: this.sources.map((source): ExternalSourceConfigV1 => ({
          id: source.id,
          name: source.name,
          color: source.color,
          adapter: source.adapter,
          enabled: source.enabled,
        })),
        sessions,
        notifications: { ...this.experience.notifications },
        configurationIssues: this.configurationIssues.map((issue) => ({
          file: issue.file,
          code: issue.code,
          backups: [...issue.backups],
        })),
      };
    });
  }

  private findSession(request: ExternalSourceSessionActionRequestV1): SessionState | null {
    return this.store.sessions.find((session) => (
      session.sourceId === request.sourceId
      && session.sessionId === request.sessionId
      && (request.runId === undefined || session.runId === request.runId)
    )) ?? null;
  }

  async openSession(raw: unknown): Promise<ExternalSourceSessionOpenResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const source = this.sources.find((candidate) => candidate.id === session.sourceId);
      if (!source || !source.enabled) {
        return { ok: false, errorCode: 'unsupported', error: 'Source is not enabled.' };
      }
      const launches = readRecord(this.preferences.launches);
      const profileRecord = launches[source.id];
      const profile: LaunchProfile = profileRecord && typeof profileRecord === 'object' && !Array.isArray(profileRecord)
        ? profileRecord as LaunchProfile
        : {};
      const inspect = this.deps.inspectApplication ?? inspectApplication;
      const discover = this.deps.resolveInstalledApplication ?? resolveInstalledApplication;
      const evidence = profile.appPath
        ? await inspect(source.adapter, profile.appPath).catch(() => undefined)
        : await discover(source.adapter).catch(() => undefined);
      if (!evidence || evidence.adapter !== source.adapter) {
        return { ok: false, errorCode: 'unsupported', error: 'No verified application is configured.' };
      }
      const capability = launchCapability(source.adapter, session.sessionId, profile, evidence);
      let target: Readonly<{ url?: string; appPath?: string }>;
      let opened: ExternalSourceSessionOpenResponseV1 & { ok: true };
      if (capability.level === 'session' && capability.url) {
        target = { url: capability.url };
        opened = { ok: true, opened: 'session' };
      } else if (capability.level === 'application' && capability.path) {
        target = { appPath: capability.path };
        opened = { ok: true, opened: 'application' };
      } else if (!profile.appPath && !profile.appKey) {
        // No configured launch profile: use the verified installed host as an
        // application-level fallback, never as a precise session jump.
        target = { appPath: evidence.appPath };
        opened = { ok: true, opened: 'application' };
      } else {
        return { ok: false, errorCode: 'unsupported', error: 'Configured application verification failed.' };
      }
      const open = this.deps.openExternal ?? defaultOpenExternal;
      const success = await open(target).catch(() => false);
      if (!success) {
        return { ok: false, errorCode: 'launch_failed', error: 'Unable to open the external application.' };
      }
      // Opening succeeded: only now acknowledge unread state. A launch failure
      // above returns without clearing the capsule's unread marker.
      const next = withRead(this.experience, session);
      const previous = this.experience;
      this.experience = next;
      this.preferences = { ...this.preferences, experience: next };
      await this.persistPreferences().catch(() => {
        this.experience = previous;
        this.preferences = { ...this.preferences, experience: previous };
      });
      return opened;
    });
  }

  async markRead(raw: unknown): Promise<ExternalSourceSessionActionResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const next = withRead(this.experience, session);
      const previous = this.experience;
      this.experience = next;
      this.preferences = { ...this.preferences, experience: next };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previous;
        this.preferences = { ...this.preferences, experience: previous };
        return { ok: false, errorCode: 'internal_error', error: 'Unable to persist read state.' };
      }
      return { ok: true };
    });
  }

  async manualEnd(raw: unknown): Promise<ExternalSourceSessionActionResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const nextMonitoring = withManualEnd(this.monitoring, session, this.nowSec());
      const previousMonitoring = this.monitoring;
      const previousPreferences = this.preferences;
      this.monitoring = nextMonitoring;
      this.preferences = { ...this.preferences, monitoring: nextMonitoring };
      try {
        await this.persistPreferences();
      } catch {
        this.monitoring = previousMonitoring;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to persist tracking state.' };
      }
      return { ok: true };
    });
  }

  async clearManualEnd(raw: unknown): Promise<ExternalSourceSessionActionResponseV1> {
    return this.serial(async () => {
      const parsed = validateActionRequest(raw);
      if (!parsed) return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      await this.initialize();
      await this.refresh(this.nowMs());
      const session = this.findSession(parsed);
      if (!session) return { ok: false, errorCode: 'not_found', error: 'Source session was not found.' };
      const nextMonitoring = withoutManualEnd(this.monitoring, session.id);
      const previousMonitoring = this.monitoring;
      const previousPreferences = this.preferences;
      this.monitoring = nextMonitoring;
      this.preferences = { ...this.preferences, monitoring: nextMonitoring };
      try {
        await this.persistPreferences();
      } catch {
        this.monitoring = previousMonitoring;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to persist tracking state.' };
      }
      return { ok: true };
    });
  }

  async getDiagnostics(): Promise<ExternalSourcesDiagnosticsResponseV1> {
    return this.serial(async () => {
      try {
        await this.refresh(this.nowMs());
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'External sources diagnostics failed.' };
      }
      const connections = this.connections();
      const report = createDiagnostics({
        version: this.deps.version ?? process.env.HAPPIER_CLI_VERSION ?? 'unknown',
        platform: this.deps.platform ?? process.platform,
        arch: this.deps.arch ?? process.arch,
        sources: this.sources,
        sessions: this.store.sessions,
        connections,
        errors: this.configurationIssues.map((issue) => `config-${issue.code}`),
      });
      return {
        ok: true,
        report: {
          schemaVersion: 1 as const,
          generatedAt: report.generatedAt,
          version: report.version,
          platform: report.platform,
          arch: report.arch,
          sources: report.sources as unknown as Array<Record<string, unknown>>,
          sessions: report.sessions as unknown as Array<Record<string, unknown>>,
          counts: report.counts as Record<string, number>,
          errors: report.errors,
        },
      };
    });
  }

  async listBackups(): Promise<ExternalSourcesBackupsResponseV1> {
    return this.serial(async () => {
      try {
        await this.initialize();
        const [preferences, sources] = await Promise.all([
          this.config.listBackups('preferences'),
          this.config.listBackups('sources'),
        ]);
        return { ok: true, preferences, sources };
      } catch {
        return { ok: false, errorCode: 'internal_error', error: 'Unable to list configuration backups.' };
      }
    });
  }

  async restoreBackup(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if ((record.file !== 'preferences' && record.file !== 'sources')
        || typeof record.id !== 'string' || !record.id || record.id.length > 1000
        || Object.keys(record).some((key) => !['file', 'id'].includes(key))) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      try {
        await this.initialize();
        await this.config.restore(record.file, record.id);
        const loaded = await this.config.initialize();
        this.preferences = { ...loaded.preferences };
        this.sources = loaded.sources ?? [];
        this.configurationIssues = loaded.issues;
        try {
          this.monitoring = validateMonitoring(this.preferences.monitoring ?? {});
        } catch {
          this.monitoring = { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
        }
        try {
          this.experience = validateExperience(this.preferences.experience ?? {});
        } catch {
          this.experience = validateExperience({});
        }
        return { ok: true };
      } catch (error) {
        const code = (error as Error).message;
        if (code === 'Unknown backup' || code === 'Invalid backup ID' || code === 'Invalid backup') {
          return { ok: false, errorCode: 'not_found', error: 'Configuration backup was not found.' };
        }
        return { ok: false, errorCode: 'internal_error', error: 'Unable to restore configuration backup.' };
      }
    });
  }

  async saveNotifications(raw: unknown): Promise<ExternalSourcesConfigMutationResponseV1> {
    return this.serial(async () => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      const record = raw as Record<string, unknown>;
      if (!record.notifications || typeof record.notifications !== 'object' || Array.isArray(record.notifications)
        || Object.keys(record).some((key) => key !== 'notifications')) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      let notifications;
      try {
        notifications = validateNotifications(record.notifications);
      } catch {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }
      await this.initialize();
      const nextExperience = { ...this.experience, notifications };
      const previousExperience = this.experience;
      const previousPreferences = this.preferences;
      this.experience = nextExperience;
      this.preferences = { ...this.preferences, experience: nextExperience };
      try {
        await this.persistPreferences();
      } catch {
        this.experience = previousExperience;
        this.preferences = previousPreferences;
        return { ok: false, errorCode: 'internal_error', error: 'Unable to save notification preferences.' };
      }
      return { ok: true };
    });
  }
}

function validateActionRequest(raw: unknown): ExternalSourceSessionActionRequestV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).some((key) => !['sourceId', 'sessionId', 'runId'].includes(key))) return null;
  if (typeof record.sourceId !== 'string' || !record.sourceId || record.sourceId.length > 1024) return null;
  if (typeof record.sessionId !== 'string' || !record.sessionId || record.sessionId.length > 1024) return null;
  if (record.runId !== undefined && (typeof record.runId !== 'string' || !record.runId || record.runId.length > 1024)) {
    return null;
  }
  return {
    sourceId: record.sourceId,
    sessionId: record.sessionId,
    ...(typeof record.runId === 'string' ? { runId: record.runId } : {}),
  };
}

export function defaultExternalSourcesRoot(happyHomeDir: string): string {
  return join(happyHomeDir, 'external-sources');
}

