import type { SessionState, SourceConfig } from './types';
import type { MonitoringSettings, SourceConnection } from './monitoringTypes';
import type { NotificationPreferences } from './notificationPreferences';
import { atomicJSON, readJSON } from './eventStore';
import { presentation } from './monitoring';
import { sanitizeTitle } from './title';
export { defaultNotifications, validateNotifications } from './notificationPreferences';
export type { NotificationPreferences } from './notificationPreferences';

export interface Notice {
 key: string;
 sourceId: string;
 sessionId: string;
 sessionKey: string;
 runId: string;
 kind: 'completed' | 'failed' | 'cancelled' | 'waiting' | 'unconfirmed';
 sequence: number;
 sourceName: string;
 title?: string;
}
interface Observation {
 sources: SourceConfig[];
 sessions: SessionState[];
 transitions?: SessionState[];
 monitoring: MonitoringSettings;
 connections?: Record<string, SourceConnection>;
 preferences: NotificationPreferences;
 aliases?: Record<string, string>;
 nowSec: number;
 baseline?: boolean;
}
interface ObservationResult { attempted: number; failed: number; storageError: boolean }
const terminal = (kind: string): kind is 'completed' | 'failed' | 'cancelled' => kind === 'completed' || kind === 'failed' || kind === 'cancelled';

function noticeKey(session: SessionState, kind: Notice['kind']): string {
 return JSON.stringify(terminal(kind)
  ? [session.sourceId, session.sessionId, session.runId, kind]
  : [session.sourceId, session.sessionId, session.runId, kind, session.sequence]);
}

function candidates(input: Observation, includeTransitions: boolean): Notice[] {
 const sources = new Map(input.sources.filter(source => source.enabled).map(source => [source.id, source]));
 const notices: Notice[] = [];
 const add = (session: SessionState, attention: boolean) => {
  const source = sources.get(session.sourceId);
  if (!source) return;
  const connection = input.connections && Object.hasOwn(input.connections, session.sourceId) ? input.connections[session.sourceId] : undefined;
  const kind = presentation(session, input.monitoring, input.nowSec, connection).kind;
  if (!(terminal(kind) && input.preferences.terminal) && !(attention && input.preferences.attention && (kind === 'waiting' || kind === 'unconfirmed'))) return;
  // presentation's manual override excludes even a matching real terminal run.
  const selectedKind = kind as Notice['kind'];
  const alias = input.aliases && Object.hasOwn(input.aliases, session.id) ? sanitizeTitle(input.aliases[session.id]) : undefined;
  const title = input.preferences.showTitles ? alias ?? sanitizeTitle(session.title) : undefined;
  notices.push({ key: noticeKey(session, selectedKind), sourceId: session.sourceId, sessionId: session.sessionId, sessionKey: session.id, runId: session.runId, kind: selectedKind, sequence: session.sequence, sourceName: source.name, ...(title === undefined ? {} : { title }) });
 };
 // Accepted intermediate terminal states must survive a following run in the same consume.
 if (includeTransitions) for (const session of input.transitions ?? []) if (terminal(session.kind)) add(session, false);
 for (const session of input.sessions) if (terminal(session.kind)) add(session, false);
 for (const session of input.sessions) if (!terminal(session.kind)) add(session, true);
 return notices;
}

function validStoredKey(input: unknown): input is string {
 if (typeof input !== 'string') return false;
 try {
  const parts: unknown = JSON.parse(input);
  if (!Array.isArray(parts) || !parts.slice(0, 3).every(value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024 && !value.includes('\0'))) return false;
  const valid = terminal(parts[3]) ? parts.length === 4
   : (parts[3] === 'waiting' || parts[3] === 'unconfirmed') && parts.length === 5 && Number.isSafeInteger(parts[4]) && parts[4] >= 1;
  return valid && JSON.stringify(parts) === input;
 } catch { return false; }
}

export function validateNotificationJournal(input: unknown, limit = 10000): string[] {
 if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid notification journal');
 const value = input as Record<string, unknown>;
 if (
  Object.keys(value).length !== 2
  || value.version !== 1
  || !Array.isArray(value.keys)
  || value.keys.length > limit
  || !value.keys.every(validStoredKey)
  || new Set(value.keys).size !== value.keys.length
 ) throw new Error('Invalid notification journal');
 return value.keys as string[];
}

/** An append-only reservation journal. Only one ledger should own a journal path. */
export class NotificationLedger {
 private keys = new Set<string>();
 private loaded = false;
 private invalidJournal = false;
 private mode: string | undefined;
 private existingJournal = false;
 private baselinePending = false;
 private queue: Promise<unknown> = Promise.resolve();

 constructor(readonly filePath: string, readonly limit = 10000) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid notification ledger limit');
 }

 observe(input: Observation, deliver: (notice: Notice) => Promise<boolean>): Promise<ObservationResult> {
  const task = this.queue.then(() => this.observeSerial(input, deliver));
  this.queue = task.catch(() => {});
  return task;
 }

 private async load(): Promise<boolean> {
  if (this.invalidJournal) return false;
  if (this.loaded) return true;
  try {
   const raw = await readJSON(this.filePath);
   if (raw !== undefined) {
    this.keys = new Set(validateNotificationJournal(raw, this.limit));
    this.existingJournal = true;
   }
   this.loaded = true;
   return true;
  } catch {
   // Unknown data stays untouched until an explicit repair outside this module.
   this.invalidJournal = true;
   return false;
  }
 }

 private async reserve(keys: Iterable<string>, forceWrite = false): Promise<boolean> {
  const next = new Set([...this.keys, ...keys]);
  if (next.size > this.limit) return false;
  if (next.size === this.keys.size && !forceWrite) return true;
  try {
   await atomicJSON(this.filePath, { version: 1, keys: [...next] });
   this.keys = next;
   return true;
  } catch { return false; }
 }

 private async observeSerial(input: Observation, deliver: (notice: Notice) => Promise<boolean>): Promise<ObservationResult> {
  const result: ObservationResult = { attempted: 0, failed: 0, storageError: false };
  const mode = JSON.stringify([input.preferences.enabled, input.preferences.attention, input.preferences.terminal]);
  if (!input.preferences.enabled) {
   this.mode = mode;
   return result;
  }
  if (!await this.load()) return { ...result, storageError: true };
  if (input.baseline || this.baselinePending || this.mode !== mode) {
   // An existing journal proves this is recovery, rather than first installation.
   // Baseline the current snapshot, but let unacknowledged durable terminals pass
   // through normal reservation/delivery, including terminals still current.
   const recovering = !input.baseline && !this.baselinePending && this.mode === undefined && this.existingJournal;
   this.mode = undefined;
   this.baselinePending = !recovering;
   const outboxKeys = new Set(candidates({ ...input, sessions: [] }, true).map(notice => notice.key));
   const baseline = recovering
    ? candidates(input, false).filter(notice => !outboxKeys.has(notice.key))
    : candidates(input, true);
   if (!await this.reserve(baseline.map(notice => notice.key), true)) return { ...result, storageError: true };
   this.mode = mode;
   this.baselinePending = false;
   if (!recovering) return result;
  }
  for (const notice of candidates(input, true)) {
   if (this.keys.has(notice.key)) continue;
   if (!await this.reserve([notice.key])) {
    result.storageError = true;
    break;
   }
   result.attempted++;
   try { if (!await deliver(notice)) result.failed++; }
   catch { result.failed++; }
  }
  return result;
 }
}
