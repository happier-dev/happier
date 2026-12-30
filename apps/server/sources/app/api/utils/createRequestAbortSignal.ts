import type { FastifyReply } from "fastify";

/** Ends when the caller leaves before the answer was sent. */
export function createRequestAbortSignal(reply: FastifyReply, controller = new AbortController()): AbortSignal {
    const abortIfUnfinished = () => {
        if (!reply.raw.writableFinished) controller.abort();
    };
    if (reply.raw.destroyed) abortIfUnfinished();
    else reply.raw.once("close", abortIfUnfinished);
    return controller.signal;
}
