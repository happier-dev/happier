import type { EventKind } from './types';

export interface SourceProfile { entrypoint: 'desktop' | 'cli'; cliPath?: string }
export interface ManualEnd { runId: string; endedAt: number }
export interface MonitoringSettings {
  staleAfterSeconds: number;
  profiles: Record<string, SourceProfile>;
  manualEnds: Record<string, ManualEnd>;
}
export type PresentationKind = EventKind | 'unconfirmed' | 'tracking-ended';
export interface SessionPresentation {
  kind: PresentationKind;
  lastKnownKind: EventKind;
  lastUpdatedAt: number;
  manualEndedAt?: number;
  reason?: 'stale' | 'clock-skew' | 'manual' | 'unavailable';
}
export interface AuthReport {
  adapter: string;
  entrypoint: 'desktop' | 'cli';
  cliPath?: string;
  state: 'unchecked' | 'credentials-present' | 'unauthenticated' | 'unsupported' | 'error';
  checkedAt?: number;
  code?: 'missing-binary' | 'invalid-binary' | 'timeout' | 'unrecognized-output' | 'spawn-error';
}
export interface SourceConnection { live?:{state:'connected'|'unavailable';checkedAt:number;activeSessionIds:string[];waitingSessionIds?:string[];observedSessionIds?:string[];recognizedSessions?:number};directoryError?: boolean; auth?: AuthReport }
export interface TransportHealth { state: 'disabled' | 'unavailable' | 'unseen' | 'recent' | 'quiet'; lastEventAt?: number }
