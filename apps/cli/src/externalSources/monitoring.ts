import type { SessionState } from './types';
import type { ManualEnd, MonitoringSettings, SessionPresentation, SourceConnection, SourceProfile, TransportHealth } from './monitoringTypes';

const MAX_RECORDS = 1000;
const MAX_TIMESTAMP = 253402300799;
const own = (value: object, key: string): boolean => Object.hasOwn(value, key);

export function defaultMonitoring(): MonitoringSettings {
 return { staleAfterSeconds: 120, profiles: {}, manualEnds: {} };
}

function record(input: unknown): Record<string, unknown> {
 if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a monitoring settings object');
 const prototype = Object.getPrototypeOf(input);
 if (prototype !== Object.prototype && prototype !== null) throw new Error('Expected a plain monitoring object');
 return input as Record<string, unknown>;
}

function entries(input: unknown): [string, unknown][] {
 const values = Object.entries(record(input));
 if (values.length > MAX_RECORDS) throw new Error('Too many monitoring records');
 return values;
}

function timestamp(input: unknown): number {
 if (typeof input !== 'number' || !Number.isFinite(input) || input < 0 || input > MAX_TIMESTAMP) throw new Error('Invalid monitoring timestamp');
 return input;
}

export function validateMonitoring(input: unknown): MonitoringSettings {
 const value = record(input);
 const staleAfterSeconds = own(value, 'staleAfterSeconds') ? value.staleAfterSeconds : 120;
 if (typeof staleAfterSeconds !== 'number' || !Number.isInteger(staleAfterSeconds) || staleAfterSeconds < 30 || staleAfterSeconds > 86400) throw new Error('Invalid monitoring threshold');
 const profiles = Object.fromEntries(entries(own(value, 'profiles') ? value.profiles : {}).map(([key, raw]): [string, SourceProfile] => {
  const profile = record(raw);
  if (profile.entrypoint !== 'desktop' && profile.entrypoint !== 'cli') throw new Error('Invalid source entrypoint');
  if (own(profile, 'cliPath')) {
   if (typeof profile.cliPath !== 'string' || profile.cliPath.length > 4096 || profile.cliPath.includes('\0')) throw new Error('Invalid CLI path');
   return [key, { entrypoint: profile.entrypoint, cliPath: profile.cliPath }];
  }
  return [key, { entrypoint: profile.entrypoint }];
 }));
 const manualEnds = Object.fromEntries(entries(own(value, 'manualEnds') ? value.manualEnds : {}).map(([key, raw]): [string, ManualEnd] => {
  const end = record(raw);
  if (typeof end.runId !== 'string' || !end.runId.length || end.runId.length > 1024 || end.runId.includes('\0')) throw new Error('Invalid manual end run ID');
  return [key, { runId: end.runId, endedAt: timestamp(end.endedAt) }];
 }));
 return { staleAfterSeconds, profiles, manualEnds };
}

export function profileFor(settings: MonitoringSettings, sourceId: string): SourceProfile {
 return own(settings.profiles, sourceId) ? settings.profiles[sourceId] : { entrypoint: 'desktop' };
}

export function presentation(session: SessionState, settings: MonitoringSettings, nowSec: number, connection?: SourceConnection): SessionPresentation {
 const base = { lastKnownKind: session.kind, lastUpdatedAt: session.updatedAt };
 const end = own(settings.manualEnds, session.id) ? settings.manualEnds[session.id] : undefined;
 if (end?.runId === session.runId) return { kind: 'tracking-ended', ...base, manualEndedAt: end.endedAt, reason: 'manual' };
 if (session.kind === 'started' || session.kind === 'resumed' || session.kind === 'waiting') {
  if(connection?.live&&(!connection.live.observedSessionIds||connection.live.observedSessionIds.includes(session.sessionId))){
   const live=connection.live;
   if(live.state==='connected'&&live.checkedAt<=nowSec+60&&nowSec-live.checkedAt<settings.staleAfterSeconds){
    if(live.waitingSessionIds?.includes(session.sessionId))return{kind:'waiting',...base,lastUpdatedAt:live.checkedAt};
    if(live.activeSessionIds.includes(session.sessionId))return{kind:live.waitingSessionIds&&session.kind==='waiting'?'resumed':session.kind,...base,lastUpdatedAt:live.checkedAt};
   }
   return{kind:'unconfirmed',...base,reason:'unavailable'};
  }
  if (connection?.directoryError) return { kind: 'unconfirmed', ...base, reason: 'unavailable' };
  if (session.updatedAt > nowSec + 60) return { kind: 'unconfirmed', ...base, reason: 'clock-skew' };
  if (nowSec - session.updatedAt >= settings.staleAfterSeconds) return { kind: 'unconfirmed', ...base, reason: 'stale' };
 }
 return { kind: session.kind, ...base };
}

export function withManualEnd(settings: MonitoringSettings, session: SessionState, nowSec: number): MonitoringSettings {
 const end: ManualEnd = { runId: session.runId, endedAt: timestamp(nowSec) };
 const manualEnds = Object.fromEntries([...Object.entries(settings.manualEnds).filter(([id]) => id !== session.id), [session.id, end] as [string, ManualEnd]]
  .sort((a, b) => b[1].endedAt - a[1].endedAt).slice(0, MAX_RECORDS));
 return { ...settings, manualEnds };
}

export function withoutManualEnd(settings: MonitoringSettings, id: string): MonitoringSettings {
 return { ...settings, manualEnds: Object.fromEntries(Object.entries(settings.manualEnds).filter(([key]) => key !== id)) };
}

export function transportHealth(source: { id: string; enabled: boolean }, sessions: readonly SessionState[], settings: MonitoringSettings, connection: SourceConnection | undefined, nowSec: number): TransportHealth {
 if (!source.enabled) return { state: 'disabled' };
 if (connection?.directoryError) return { state: 'unavailable' };
 const observed = sessions.filter(session => session.sourceId === source.id);
 if (!observed.length) return { state: 'unseen' };
 const lastEventAt = Math.max(...observed.map(session => session.updatedAt));
 const recent = lastEventAt <= nowSec + 60 && nowSec - lastEventAt < settings.staleAfterSeconds;
 return { state: recent ? 'recent' : 'quiet', lastEventAt };
}
