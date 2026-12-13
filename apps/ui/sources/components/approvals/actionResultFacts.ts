import { SessionSectionSetResultV1Schema } from '@happier-dev/protocol/actions/sessionFolders';

export type AcknowledgedActionInverse = Readonly<{
    actionId: 'session.folder.set';
    input: Readonly<{ sessionIds: readonly [string]; folderId: string | null }>;
}>;

export type AcknowledgedActionResult = Readonly<{
    kind: 'session_section_changed';
    sessionId: string;
    folderId: string | null;
    previousFolderId: string | null;
    inverse: AcknowledgedActionInverse | null;
}>;

/** Checked on activation, never while rendering a result card. */
export function resolveAcknowledgedActionInverse(
    fact: AcknowledgedActionResult,
    currentSectionId: string | null,
): AcknowledgedActionInverse | null {
    return currentSectionId === fact.folderId ? fact.inverse : null;
}

/** Only a known Action's strict committed result supplies host-derived inverse intent. */
export function readAcknowledgedActionResult(input: Readonly<{
    actionId: string;
    result: unknown;
}>): AcknowledgedActionResult | null {
    if (input.actionId !== 'session.folder.set') return null;
    const envelope = input.result && typeof input.result === 'object' && 'ok' in input.result
        ? input.result : null;
    const parsed = SessionSectionSetResultV1Schema.safeParse(envelope
        ? envelope.ok === true && 'result' in envelope ? envelope.result : null
        : input.result);
    // A move card describes one Session; a multi-Session move has no single inverse to offer.
    if (!parsed.success || !('results' in parsed.data) || parsed.data.results.length !== 1) return null;
    const entry = parsed.data.results[0]!;
    if (!entry.ok) return null;
    const { sessionId, folderId, previousFolderId } = entry;
    return {
        kind: 'session_section_changed', sessionId, folderId, previousFolderId,
        inverse: folderId === previousFolderId ? null : {
            actionId: 'session.folder.set', input: { sessionIds: [sessionId], folderId: previousFolderId },
        },
    };
}
