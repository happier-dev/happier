type PendingRequest = Readonly<{
    targetId?: string;
    sessionId?: string;
    cleanup(): void;
    resolve(result: unknown): void;
    reject(error: Error): void;
}>;

/** Correlates issued CDP requests until reply, cancellation, deadline, or source retirement. */
export function createPendingCdpRequests<Id extends number | string>() {
    const pending = new Map<Id, PendingRequest>();

    function take(id: Id): PendingRequest | undefined {
        const request = pending.get(id);
        if (!request) return undefined;
        pending.delete(id);
        request.cleanup();
        return request;
    }

    function reject(id: Id, error: Error): void {
        take(id)?.reject(error);
    }

    return {
        has: (id: Id) => pending.has(id),
        resolve: (id: Id, result: unknown) => take(id)?.resolve(result),
        reject,
        rejectAll(error: Error, scope?: Readonly<{ targetId: string } | { sessionId: string }>) {
            for (const [id, request] of pending) {
                if (!scope || ('targetId' in scope ? request.targetId === scope.targetId : request.sessionId === scope.sessionId)) {
                    reject(id, error);
                }
            }
        },
        send(input: Readonly<{
            id: Id;
            signal?: AbortSignal;
            deadlineMs?: number;
            targetId?: string;
            sessionId?: string;
            abortError: () => Error;
            timeoutError: () => Error;
            sendError: () => Error;
            dispatch: () => void | Promise<void>;
        }>): Promise<unknown> {
            const { id, signal, deadlineMs } = input;
            return new Promise((resolve, rejectResult) => {
                let timeout: ReturnType<typeof setTimeout> | undefined;
                const onAbort = () => reject(id, input.abortError());
                pending.set(id, {
                    targetId: input.targetId,
                    sessionId: input.sessionId,
                    resolve,
                    reject: rejectResult,
                    cleanup() {
                        if (timeout !== undefined) clearTimeout(timeout);
                        signal?.removeEventListener('abort', onAbort);
                    },
                });
                signal?.addEventListener('abort', onAbort, { once: true });
                if (deadlineMs !== undefined) {
                    timeout = setTimeout(() => reject(id, input.timeoutError()), Math.max(0, deadlineMs - Date.now()));
                }
                try {
                    void input.dispatch()?.catch(() => reject(id, input.sendError()));
                } catch {
                    reject(id, input.sendError());
                }
            });
        },
    };
}
