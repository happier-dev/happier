import type { NormalizedMessage } from '../../raw/index.js';

/** A full tool snapshot the runtime published: live progress (never stored) or a later stored revision. */
export function readRuntimeFullToolSnapshotKind(message: Pick<NormalizedMessage, 'meta'>): 'tool-progress' | 'tool-call' | null {
    const meta = message.meta;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
    const record = meta as Record<string, unknown>;
    if (record.source !== 'runtime') return null;
    const snapshot = record.runtimeToolSnapshotV1;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
    const snapshotRecord = snapshot as Record<string, unknown>;
    if (snapshotRecord.v !== 1 || snapshotRecord.mode !== 'full') return null;
    return record.runtimeEventKind === 'tool-progress' || record.runtimeEventKind === 'tool-call'
        ? record.runtimeEventKind
        : null;
}

/**
 * Whether a message whose row was already applied still updates its tool card: live progress shares the
 * row's id, and a stored call that was written again adds what was unknown when its card first appeared.
 */
export function updatesAppliedToolCall(message: NormalizedMessage): boolean {
    return readRuntimeFullToolSnapshotKind(message) === 'tool-progress'
        || (message.isAuthoritativeUpdate === true && message.role === 'agent'
            && message.content.length === 1 && message.content[0]?.type === 'tool-call');
}
