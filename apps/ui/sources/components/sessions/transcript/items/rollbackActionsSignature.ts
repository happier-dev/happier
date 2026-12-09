import type { Message } from "@happier-dev/session-core/messages";

const fragmentByMessage = new WeakMap<Message, string>();

type CachedSignatureForIds = {
    messages: (Message | undefined)[];
    fragments: string[];
    signature: string;
};

const signatureCacheByIds = new WeakMap<readonly string[], CachedSignatureForIds>();

function readMessageSignatureFragment(message: Message | undefined): string {
    if (!message || message.kind === 'tool-call' || message.kind === 'agent-event') {
        return '';
    }
    const cached = fragmentByMessage.get(message);
    if (cached !== undefined) return cached;
    const seq = typeof message.seq === 'number' && Number.isFinite(message.seq) ? Math.trunc(message.seq) : '';
    const fragment = message.kind === 'user-text'
        ? `${message.id}:u:${seq}:${message.text}${typeof message.displayText === 'string' ? `:${message.displayText}` : ''}|`
        : `${message.id}:${message.kind}:${seq}|`;
    fragmentByMessage.set(message, fragment);
    return fragment;
}

/**
 * Only `user-text` rows (point rollback targets + restored draft text) and non-tool,
 * non-event rows (`agent-text` anchors for latest-turn rollback) can affect
 * `resolveTranscriptRollbackActions`. Tool-call and agent-event arrivals during a
 * streaming turn never alter rollback actions and must not invalidate downstream memos.
 */
export function buildRollbackActionsInputSignature(params: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
}>): string {
    const { messageIdsOldestFirst, messagesById } = params;
    const len = messageIdsOldestFirst.length;
    if (len === 0) return '';

    const cached = signatureCacheByIds.get(messageIdsOldestFirst);
    if (cached && cached.messages.length === len) {
        let changed = false;
        for (let i = 0; i < len; i += 1) {
            const message = messagesById[messageIdsOldestFirst[i]!];
            if (message === cached.messages[i]) continue;
            const nextFragment = readMessageSignatureFragment(message);
            cached.messages[i] = message;
            if (nextFragment !== cached.fragments[i]) {
                cached.fragments[i] = nextFragment;
                changed = true;
            }
        }
        if (!changed) return cached.signature;
        let signature = '';
        for (let i = 0; i < len; i += 1) {
            const frag = cached.fragments[i]!;
            if (frag.length > 0) signature += frag;
        }
        cached.signature = signature;
        return signature;
    }

    const messages = new Array<Message | undefined>(len);
    const fragments = new Array<string>(len);
    let signature = '';
    for (let i = 0; i < len; i += 1) {
        const message = messagesById[messageIdsOldestFirst[i]!];
        messages[i] = message;
        const fragment = readMessageSignatureFragment(message);
        fragments[i] = fragment;
        if (fragment.length > 0) signature += fragment;
    }
    signatureCacheByIds.set(messageIdsOldestFirst, { messages, fragments, signature });
    return signature;
}
