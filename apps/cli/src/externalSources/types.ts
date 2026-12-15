export type EventKind = 'started' | 'waiting' | 'resumed' | 'completed' | 'failed' | 'cancelled';
export interface SourceConfig { id: string; name: string; color: string; adapter: string; enabled: boolean }
export interface PetEvent { protocolVersion: 1; eventId: string; sourceId: string; sessionId: string; runId: string; sequence: number; occurredAt: number | string; kind: EventKind; title?: string }
export interface SessionState { id: string; sourceId: string; sessionId: string; runId: string; sequence: number; updatedAt: number; kind: EventKind; retiredRuns: string[]; eventIds: string[]; title?: string }
export interface Snapshot { version: 1; sessions: SessionState[]; pending: PetEvent[]; notificationTransitions?: SessionState[] }
