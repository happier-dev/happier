import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';

/** Callers that only need the name can subscribe to metadata instead of the full record. */
export type SessionNameSource = Pick<Session | SessionListRenderableSession, 'id' | 'metadata'>;

export function getSessionDisplayTitle(session: SessionNameSource | null | undefined): string | null {
    const metadata = session?.metadata as Readonly<{
        summary?: Readonly<{ text?: unknown }> | null;
        summaryText?: unknown;
        name?: unknown;
    }> | null | undefined;
    const summaryText = metadata?.summary?.text ?? metadata?.summaryText;
    if (typeof summaryText === 'string' && summaryText.trim()) {
        return summaryText.trim();
    }
    const name = metadata?.name;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
}
