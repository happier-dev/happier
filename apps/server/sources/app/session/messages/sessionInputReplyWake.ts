import { z } from 'zod';
import type { Server } from 'socket.io';

/** Server-side (cluster) notice that an original input's reply custody or Pending delivery, or its Session's lifecycle, changed. */
export const SESSION_INPUT_REPLY_CHANGED_EVENT = 'happier:session-input-reply-changed:v1';

/** A Session-wide change (archive, delete, a committed Pending change, a possibly lost cluster push) omits the localId. */
export type SessionInputReplyChange = Readonly<{ sessionId: string; localId?: string }>;

const changeSchema = z.object({ sessionId: z.string().min(1), localId: z.string().min(1).optional() }).strict();

/** Reuse the authenticated server-side adapter path; this event is never accepted from a client socket. */
export function registerSessionInputReplyChangedHandler(
    io: Pick<Server, 'on' | 'off'>,
    receive: (change: SessionInputReplyChange) => void,
): () => void {
    const handler = (raw: unknown) => {
        const parsed = changeSchema.safeParse(raw);
        if (parsed.success) receive(parsed.data);
    };
    io.on(SESSION_INPUT_REPLY_CHANGED_EVENT, handler);
    return () => { io.off(SESSION_INPUT_REPLY_CHANGED_EVENT, handler); };
}
