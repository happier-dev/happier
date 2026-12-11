/** The identity of one Session message's reply, shared by the reply transport and the store that holds returned answers. */
export type SessionMessageReplyKey = Readonly<{ sessionId: string; localId: string }>;

export function sessionMessageReplyKey(input: SessionMessageReplyKey): string {
    return JSON.stringify([input.sessionId, input.localId]);
}
